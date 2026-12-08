import { logger } from "@/utils/logger";
import { HumanMessage, AIMessage, AIMessageChunk, BaseMessage, SystemMessage } from "@langchain/core/messages";
import { MessageRole, MessageType } from "@/models/chat_session.model";
import { ChatGoogleGenerativeAI, GoogleGenerativeAIChatInput } from "@langchain/google-genai";
import { GEMINI_API_KEY, GEMINI_FALLBACK_MODEL_NAME, GEMINI_MODEL_NAME } from "@/config";
import { buildSystemPrompt } from "@/external/agents/prompt";
import { Message } from "@/interfaces/message.interface";
import { concat } from "@langchain/core/utils/stream";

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
const HISTORY_MESSAGES = 20;
// Retries only cover opening the stream. The library default (6) keeps the user waiting for minutes.
const MODEL_MAX_RETRIES = 1;
// Ceiling on what one reply can cost. Generous: the model's thinking counts against it too.
const MAX_OUTPUT_TOKENS = 8192;
// Google's filters are off unless asked for. Only high-probability harm is blocked, because a stricter
// level would also refuse people describing their pain, and scripture that speaks of war.
const SAFETY_SETTINGS = [
  "HARM_CATEGORY_HARASSMENT",
  "HARM_CATEGORY_HATE_SPEECH",
  "HARM_CATEGORY_SEXUALLY_EXPLICIT",
  "HARM_CATEGORY_DANGEROUS_CONTENT",
].map((category) => ({ category, threshold: "BLOCK_ONLY_HIGH" })) as GoogleGenerativeAIChatInput["safetySettings"];

// No temperature or other sampling settings: current Gemini models ignore them and will start refusing them.
const createModel = (model: string) => new ChatGoogleGenerativeAI({
  apiKey: GEMINI_API_KEY,
  model,
  streaming: true,
  maxRetries: MODEL_MAX_RETRIES,
  maxOutputTokens: MAX_OUTPUT_TOKENS,
  safetySettings: SAFETY_SETTINGS,
  callbacks: [{
    handleLLMError(error, runId) {
      logger.error(`${model} error: ${error} for runId: ${runId}`);
    },
  }]
});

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
  // The fallback only takes over while nothing has been written yet, so a reply is never half from each.
  private model = createModel(GEMINI_MODEL_NAME).withFallbacks([createModel(GEMINI_FALLBACK_MODEL_NAME)]);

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
    // a system message (the guide's prompt and rules, any stored system notes) is merged into one.
    const systemText = [
      buildSystemPrompt(botPrompt, languageMapping[userLanguage] ?? DEFAULT_LANGUAGE),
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
}
