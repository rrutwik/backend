import { logger } from "@/utils/logger";
import { HumanMessage, AIMessage, AIMessageChunk, BaseMessage, SystemMessage } from "@langchain/core/messages";
import { MessageRole, MessageType } from "@/models/chat_session.model";
import { ChatGoogleGenerativeAI } from "@langchain/google-genai";
import { GEMINI_API_KEY, GEMINI_MODEL_NAME } from "@/config";
import Redis from "ioredis";
import { sha256, } from "@langchain/core/utils/hash";
import { ChatBot } from "@/interfaces/chatbot.interface";
import { Message } from "@/interfaces/message.interface";
import { concat } from "@langchain/core/utils/stream";
import { env } from "@/env";
import RedisCache from "@/utils/rediscache";


const modelName = GEMINI_MODEL_NAME;
if (!GEMINI_API_KEY) {
  // Failed replies refund the user's credit, so a missing key would otherwise go unnoticed.
  logger.error("GEMINI_API_KEY is not set: every chat reply will fail (users get a refund and an apology message).");
}
export const FALLBACK_REPLY = "Sorry, I couldn't reply just now. Please try again in a moment. Your credit has been returned.";
// One entry for every language a user can pick (see UserController.allowedLanguages).
const languageMapping: Record<string, string> = {
  en: "English",
  hi: "Hindi",
  mr: "Marathi",
  bn: "Bengali",
  te: "Telugu",
  kn: "Kannada",
  ml: "Malayalam",
  ta: "Tamil",
  gu: "Gujarati",
  or: "Oriya",
  pa: "Punjabi"
}
const DEFAULT_LANGUAGE = "English";
// How many earlier messages the model is shown.
const HISTORY_MESSAGES = 5;
// Retries only cover opening the stream. The library default (6) keeps the user waiting for minutes.
const MODEL_MAX_RETRIES = 1;
// Ceiling on what one reply can cost. Generous: the model's thinking counts against it too.
const MAX_OUTPUT_TOKENS = 8192;
// How long a response for the same chat-name request is reused.
const NAME_CACHE_TTL_SECONDS = 400;
const redisUrl = env.REDIS_URL;

const client = new Redis(redisUrl, {
  // Bounded, so a Redis outage fails the lookup instead of holding the reply open.
  maxRetriesPerRequest: 3,
  enableReadyCheck: true,
  keyPrefix: "backend_redis_client_ai_agent:",
  db: 0
});

let cacheClient: RedisCache | null = null;

function getCacheClient() {
  if (cacheClient) return cacheClient;
  cacheClient = new RedisCache(client, { ttl: NAME_CACHE_TTL_SECONDS });
  cacheClient.makeDefaultKeyEncoder(sha256);
  return cacheClient;
}

export interface ReplyRequest {
  history: Message[];
  message: string;
  botPrompt: string;
  userLanguage: string;
  signal: AbortSignal;
  onDelta: (text: string) => void;
}

export interface AgentReply {
  text: string;
  usageMetadata?: unknown;
}

export class Agent {
  private model = new ChatGoogleGenerativeAI({
    apiKey: GEMINI_API_KEY,
    temperature: 0,
    model: modelName,
    streaming: true,
    maxRetries: MODEL_MAX_RETRIES,
    maxOutputTokens: MAX_OUTPUT_TOKENS,
    cache: getCacheClient(),
    callbacks: [{
      handleLLMError(error, runId) {
        logger.error(`${modelName} error: ${error} for runId: ${runId}`);
      },
    }]
  });

  private getHistory(messages: Message[]): BaseMessage[] {
    const history: BaseMessage[] = [];
    messages.slice(-HISTORY_MESSAGES).forEach((message) => {
      // Gemini rejects empty message parts, and the apology text is not something the model said.
      if (!message.text || message.type === MessageType.ERROR || message.text === FALLBACK_REPLY) return;
      if (message.role === MessageRole.USER) {
        history.push(new HumanMessage(message.text));
      } else if (message.role === MessageRole.ASSISTANT) {
        history.push(new AIMessage(message.text));
      } else if (message.role === MessageRole.SYSTEM) {
        history.push(new SystemMessage(message.text));
      } else {
        throw new Error("Invalid message role");
      }
    });
    return history;
  }

  // No prompt templates here: braces typed into a bot prompt must reach the model as they are.
  private buildPrompt({ history, message, botPrompt, userLanguage }: ReplyRequest): BaseMessage[] {
    const past = this.getHistory(history);
    // Gemini accepts exactly one system message and it must come first, so everything that is
    // a system message (the bot prompt, the language instruction, any stored system notes) is merged into one.
    const systemText = [
      botPrompt,
      `You are given chat history for reference with new user message. Reply in ${languageMapping[userLanguage] ?? DEFAULT_LANGUAGE} language while keeping your tone gentle and compassionate.`,
      ...past.filter((m) => m instanceof SystemMessage).map((m) => m.text)
    ].join("\n\n");

    return [
      new SystemMessage(systemText),
      ...past.filter((m) => !(m instanceof SystemMessage)),
      new HumanMessage(message)
    ];
  }

  public async streamReply(request: ReplyRequest): Promise<AgentReply> {
    const stream = await this.model.stream(this.buildPrompt(request), { signal: request.signal });

    let reply: AIMessageChunk | null = null;
    for await (const chunk of stream) {
      reply = reply ? concat(reply, chunk) : chunk;
      if (chunk.text) request.onDelta(chunk.text);
    }

    // A cut-off stream must not be saved as a finished answer.
    request.signal.throwIfAborted();
    // A blocked answer can end the stream normally with nothing in it; that is a failure, not a reply.
    if (!reply?.text.trim()) {
      throw new Error("The model returned an empty reply");
    }
    return { text: reply.text, usageMetadata: reply.usage_metadata };
  }

  // Returns "" when no name could be suggested.
  public async suggestChatSessionNameFromFirstMessage(message: string, bot: ChatBot, signal: AbortSignal): Promise<string> {
    try {
      const output = await this.model.invoke([
        new SystemMessage("You are given a message from a user and a bot name and description and religion of the bot. Suggest a name for this chat session based on the message. Only suggest a name, do not add any additional text."),
        new HumanMessage(`Message: ${message}\nBot Name: ${bot.name}\nBot Religion: ${bot.religion}\nBot Description: ${bot.description}`)
      ], { signal });
      return output.text.trim();
    } catch (error) {
      // The chat already carries a name taken from the message, so a failure here only keeps that one.
      logger.error(`Could not suggest chat session name: ${error}`);
      return "";
    }
  }
}
