import { DatabaseException } from "@/exceptions/DependencyException";
import { HttpException } from "@/exceptions/HttpException";
import { InsufficientCreditsException } from "@/exceptions/InsufficientCreditsException";
import { Agent, AgentReply, FALLBACK_REPLY } from "@/external/agents/agent";
import { ChatBot } from "@/interfaces/chatbot.interface";
import { ChatSession, Generation } from "@/interfaces/chatsession.interface";
import { Message } from "@/interfaces/message.interface";
import { ChatBotModel } from "@/models/chat_bot.model";
import { ChatSessionModel, GenerationStatus, MessageRole, MessageType } from "@/models/chat_session.model";
import { UserProfileModel } from "@/models/user_profile.model";
import { UserService } from "@/services/users.service";
import { logger } from "@/utils/logger";
import { beginReply, isDraining, ReplyHandle } from "@/utils/replyRegistry";
import { randomUUID } from "crypto";
import { throttle } from "lodash";
import { isValidObjectId, Types } from "mongoose";
import Container, { Service } from "typedi";

// Longest message a user can send. creators-ai limits its input box to the same number.
const MAX_MESSAGE_LENGTH = 4000;
// Length of the name a new chat gets from its first message, until the model suggests one.
const PLACEHOLDER_NAME_LENGTH = 40;
// Longest suggested chat name that is stored.
const MAX_NAME_LENGTH = 80;
// A reply that takes longer than this is aborted...
const GENERATION_TIMEOUT_MS = 60_000;
// ...and refunded, unless this much of it was already written: then it is kept and charged.
const MIN_KEPT_REPLY_LENGTH = 500;
// The same limit for the chat name suggestion.
const TITLE_TIMEOUT_MS = 15_000;
// While a reply is being written the chat is stamped this often...
const HEARTBEAT_INTERVAL_MS = 5_000;
// ...and with no stamp for this long, the process writing it is considered gone.
const STALE_REPLY_MS = 30_000;
// Chats locked by the previous release carry no heartbeat; unlock them once untouched this long.
const LEGACY_LOCK_MS = 5 * 60_000;
// How often the partial reply is saved while it streams.
const PERSIST_INTERVAL_MS = 500;

export interface SendMessageInput {
  userId: string;
  chatUUID?: unknown;
  chatbotId?: unknown;
  message: unknown;
}

export interface ReplyListeners {
  onDelta?: (text: string) => void;
  onDone?: (reply: Message) => void;
  onFailed?: (reply: Message, credits: number) => void;
  onTitle?: (name: string) => void;
}

export interface StartedReply {
  /** The chat as saved, ending with the user's new message (older app versions rely on that). */
  chat: ChatSession;
  userMessage: Message;
  replyId: string;
  /** Balance after this message was charged. */
  credits: number;
  /** Writes the reply. Must be called exactly once; it never rejects. */
  run: (listeners?: ReplyListeners) => Promise<void>;
}

interface ReplyJob {
  userId: string;
  /** The chat's uuid. */
  chatId: string;
  generation: Generation;
  message: string;
  history: Message[];
  bot: ChatBot;
  language: string;
  /** Set for a new chat: the temporary name that a suggested one may replace. */
  placeholderName?: string;
  handle: ReplyHandle;
}

@Service()
export class ChatSessionService {
    private agent = new Agent();

    public async getSessionByUUID(uuid: string, userId: string): Promise<ChatSession> {
      return await (ChatSessionModel.findOne({ uuid: uuid, user_id: userId, deleted_at: null }).populate('chatbot_id').exec());
    }

    public async getMessagesForSession(session: ChatSession): Promise<Message[]> {
        try {
            return session.messages.map((message) => ({
              ...message,
              createdAt: message.createdAt || new Date(),
              updatedAt: message.updatedAt || new Date(),
            }));
        } catch (error) {
            const errorMessage = `Error while getting messages for session: ${session._id}`;
            logger.error(errorMessage);
            throw new DatabaseException(error);
        }
    }

    // Everything that can refuse a message happens here, before any response is streamed:
    // validate, lock the chat, take the credit, save the messages.
    public async startReply(input: SendMessageInput): Promise<StartedReply> {
      const message = typeof input.message === 'string' ? input.message.trim() : '';
      if (!message) throw new HttpException(400, 'message is required');
      if (message.length > MAX_MESSAGE_LENGTH) throw new HttpException(400, 'message is too long');
      if (isDraining()) throw new HttpException(503, 'The server is restarting, please try again');

      const handle = beginReply();
      try {
        return await this.prepareReply(input, message, handle);
      } catch (error) {
        handle.done();
        throw error;
      }
    }

    private async prepareReply(input: SendMessageInput, message: string, handle: ReplyHandle): Promise<StartedReply> {
      const { userId } = input;
      // First, so a credit stuck on a dead reply is back before the balance is checked.
      await this.recoverUserReplies(userId);
      const profile = await UserProfileModel.findOne({ user_id: userId });
      if (!profile) throw new HttpException(404, 'profile not found');
      // Cheap early answer; the charge below is what actually enforces the balance.
      if (profile.credits <= 0) throw new InsufficientCreditsException();

      const generation: Generation = {
        id: randomUUID(),
        status: GenerationStatus.RUNNING,
        reply_id: new Types.ObjectId(),
        heartbeat_at: new Date(),
      };
      const chatUUID = typeof input.chatUUID === 'string' ? input.chatUUID : '';
      const { session, bot } = chatUUID
        ? await this.lockChat(chatUUID, userId, generation)
        : await this.createLockedChat(input.chatbotId, userId, message, generation);
      const chatId = session.uuid;
      const isNewChat = !chatUUID;

      const charged = await UserProfileModel.findOneAndUpdate(
        { user_id: userId, credits: { $gt: 0 } },
        { $inc: { credits: -1 }, $push: { pending_charges: generation.id } },
        { new: true }
      );
      if (!charged) {
        if (isNewChat) {
          await ChatSessionModel.deleteOne({ uuid: chatId });
        } else {
          await this.settleFailure(chatId, userId, generation);
        }
        throw new InsufficientCreditsException();
      }

      try {
        await Container.get(UserService).clearUserProfileCache(userId);
        const now = new Date();
        const userMessage: Message = {
          _id: new Types.ObjectId().toString(), role: MessageRole.USER, type: MessageType.TEXT, text: message, createdAt: now, updatedAt: now,
        };
        const replyMessage = {
          _id: generation.reply_id, role: MessageRole.ASSISTANT, type: MessageType.TEXT, text: '', createdAt: now, updatedAt: now,
        };
        const updated = await ChatSessionModel.findOneAndUpdate(
          { uuid: chatId, 'generation.id': generation.id },
          { $push: { messages: { $each: [userMessage, replyMessage] } } },
          { new: true }
        );
        const chat = updated.toObject() as ChatSession;
        chat.messages = chat.messages.slice(0, -1);

        const job: ReplyJob = {
          userId,
          chatId,
          generation,
          message,
          history: session.messages ?? [],
          bot,
          language: profile.language ?? 'en',
          placeholderName: isNewChat ? session.name : undefined,
          handle,
        };
        return {
          chat,
          userMessage,
          replyId: generation.reply_id.toString(),
          credits: charged.credits,
          run: (listeners = {}) => this.generate(job, listeners)
            // Recovery picks the chat up later if even the failure path could not be saved.
            .catch((error) => logger.error(`Reply for chat ${chatId} was not settled: ${error}`))
            .finally(handle.done),
        };
      } catch (error) {
        await this.settleFailure(chatId, userId, generation);
        throw error;
      }
    }

    private async lockChat(uuid: string, userId: string, generation: Generation) {
      const session = await ChatSessionModel.findOne({ uuid, user_id: userId, deleted_at: null });
      if (!session) throw new HttpException(404, 'session not found');
      const bot = await ChatBotModel.findById(session.chatbot_id);
      if (!bot) throw new HttpException(404, 'chatbot not found');
      await this.recoverIfStale(session);

      // The filter is the lock: of two simultaneous messages only one finds can_message still true.
      const locked = await ChatSessionModel.findOneAndUpdate(
        { uuid, can_message: true },
        { $set: { can_message: false, generation } },
        { new: true }
      );
      if (!locked) throw new HttpException(409, 'A reply is already being written in this chat');
      return { session: locked, bot };
    }

    private async createLockedChat(chatbotId: unknown, userId: string, message: string, generation: Generation) {
      if (typeof chatbotId !== 'string' || !isValidObjectId(chatbotId)) throw new HttpException(400, 'chatbot_id is required');
      const bot = await ChatBotModel.findById(chatbotId);
      if (!bot) throw new HttpException(404, 'chatbot not found');
      const session = await ChatSessionModel.create({
        user_id: userId,
        chatbot_id: chatbotId,
        name: message.slice(0, PLACEHOLDER_NAME_LENGTH),
        can_message: false,
        generation,
      });
      return { session, bot };
    }

    private async generate(job: ReplyJob, listeners: ReplyListeners): Promise<void> {
      const { chatId, userId, generation, handle } = job;
      const title = job.placeholderName ? this.nameChat(job, listeners) : Promise.resolve();
      // A shutdown aborts the reply as well, so the timeout is remembered separately.
      let timedOut = false;
      const timeout = setTimeout(() => {
        timedOut = true;
        handle.abort();
      }, GENERATION_TIMEOUT_MS);
      const heartbeat = setInterval(() => {
        ChatSessionModel.updateOne({ uuid: chatId, 'generation.id': generation.id }, { $set: { 'generation.heartbeat_at': new Date() } })
          .catch((error) => logger.error(`Heartbeat failed for chat ${chatId}: ${error}`));
      }, HEARTBEAT_INTERVAL_MS);

      let text = '';
      // Saves run one after another, so an older partial text can never land on top of a newer one.
      let saving: Promise<unknown> = Promise.resolve();
      const persist = throttle(() => {
        const partial = text;
        saving = saving
          .then(() => ChatSessionModel.updateOne(
            { uuid: chatId, 'generation.id': generation.id },
            { $set: { 'messages.$[reply].text': partial } },
            { arrayFilters: [{ 'reply._id': generation.reply_id }] }
          ))
          .catch((error) => logger.error(`Could not save partial reply for chat ${chatId}: ${error}`));
      }, PERSIST_INTERVAL_MS);

      try {
        let reply: AgentReply;
        try {
          reply = await this.agent.streamReply({
            history: job.history,
            message: job.message,
            botPrompt: job.bot.prompt,
            userLanguage: job.language,
            signal: handle.signal,
            onDelta: (delta) => {
              text += delta;
              persist();
              listeners.onDelta?.(delta);
            },
          });
        } catch (error) {
          if (!timedOut || text.length < MIN_KEPT_REPLY_LENGTH) throw error;
          logger.warn(`Reply for chat ${chatId} timed out; keeping what was written`);
          reply = { text };
        }
        persist.cancel();
        await saving;
        listeners.onDone?.(await this.complete(job, reply));
      } catch (error) {
        logger.error(`Reply failed for chat ${chatId}: ${error} ${error.stack}`);
        persist.cancel();
        await saving;
        const credits = await this.settleFailure(chatId, userId, generation);
        listeners.onFailed?.(this.replyMessage(generation, FALLBACK_REPLY, MessageType.ERROR), credits);
      } finally {
        clearTimeout(timeout);
        clearInterval(heartbeat);
        await title;
      }
    }

    private replyMessage(generation: Generation, text: string, type: MessageType): Message {
      return { _id: generation.reply_id.toString(), role: MessageRole.ASSISTANT, type, text, updatedAt: new Date() };
    }

    private async complete({ chatId, userId, generation }: ReplyJob, reply: AgentReply): Promise<Message> {
      const result = await ChatSessionModel.updateOne(
        { uuid: chatId, 'generation.id': generation.id, 'generation.status': GenerationStatus.RUNNING },
        {
          $set: {
            can_message: true,
            'generation.status': GenerationStatus.COMPLETED,
            'messages.$[reply].text': reply.text,
            'messages.$[reply].usage_metadata': reply.usageMetadata,
            'messages.$[reply].updatedAt': new Date(),
          },
        },
        { arrayFilters: [{ 'reply._id': generation.reply_id }] }
      );
      if (result.matchedCount === 0) throw new Error('The reply was already given up on');

      // The answer is saved, so a failure here must not send it down the refund path.
      await UserProfileModel.updateOne({ user_id: userId }, { $pull: { pending_charges: generation.id } })
        .catch((error) => logger.error(`Could not clear the charge of chat ${chatId}: ${error}`));
      return this.replyMessage(generation, reply.text, MessageType.TEXT);
    }

    // Shows the error bubble, returns the credit and unlocks the chat. Safe to run any number of times:
    // each step only matches what is still undone. Returns the user's balance.
    private async settleFailure(chatId: string, userId: string, generation: Generation): Promise<number> {
      const current = { uuid: chatId, 'generation.id': generation.id };
      await ChatSessionModel.updateOne(
        { ...current, 'generation.status': GenerationStatus.RUNNING },
        {
          $set: {
            'generation.status': GenerationStatus.FAILED,
            'messages.$[reply].text': FALLBACK_REPLY,
            'messages.$[reply].type': MessageType.ERROR,
            'messages.$[reply].updatedAt': new Date(),
          },
        },
        { arrayFilters: [{ 'reply._id': generation.reply_id }] }
      );
      if (await ChatSessionModel.exists({ ...current, 'generation.status': GenerationStatus.FAILED })) {
        await UserProfileModel.updateOne(
          { user_id: userId, pending_charges: generation.id },
          { $inc: { credits: 1 }, $pull: { pending_charges: generation.id } }
        );
        await Container.get(UserService).clearUserProfileCache(userId);
        await ChatSessionModel.updateOne(current, { $set: { can_message: true } });
      }
      const profile = await UserProfileModel.findOne({ user_id: userId }, { credits: 1 });
      return profile?.credits ?? 0;
    }

    // Settles every dead reply of a user, including in deleted chats, which are never opened again:
    // without this their credit would stay charged.
    public async recoverUserReplies(userId: string): Promise<void> {
      try {
        const locked = await ChatSessionModel.find(
          { user_id: userId, can_message: false, 'generation.id': { $exists: true } },
          { name: 1, uuid: 1, user_id: 1, can_message: 1, generation: 1 }
        );
        for (const session of locked) {
          await this.recoverIfStale(session);
        }
      } catch (error) {
        // Housekeeping only: it must not stop the request that triggered it.
        logger.error(`Could not recover replies of user ${userId}: ${error}`);
      }
    }

    // A restart or crash in the middle of a reply would leave the chat locked for good.
    // Returns true when it changed the chat.
    public async recoverIfStale(session: ChatSession): Promise<boolean> {
      if (session.can_message) return false;
      const { generation } = session;
      if (generation?.id) {
        if (Date.now() - new Date(generation.heartbeat_at).getTime() < STALE_REPLY_MS) return false;
        await this.settleFailure(session.uuid, session.user_id.toString(), generation);
        return true;
      }
      if (Date.now() - new Date(session.updatedAt).getTime() < LEGACY_LOCK_MS) return false;
      // No record of a charge on these, so there is nothing safe to refund.
      await ChatSessionModel.updateOne(
        { uuid: session.uuid, can_message: false, generation: null },
        { $set: { can_message: true, 'messages.$[empty].text': FALLBACK_REPLY, 'messages.$[empty].type': MessageType.ERROR } },
        { arrayFilters: [{ 'empty.role': MessageRole.ASSISTANT, 'empty.text': '' }] }
      );
      return true;
    }

    // Runs next to the reply so that naming a new chat never delays it.
    private async nameChat(job: ReplyJob, listeners: ReplyListeners): Promise<void> {
      try {
        const suggested = await this.agent.suggestChatSessionNameFromFirstMessage(job.message, job.bot, AbortSignal.timeout(TITLE_TIMEOUT_MS));
        const name = suggested.slice(0, MAX_NAME_LENGTH);
        if (!name) return;
        // Only while the chat still has its temporary name: the user may have renamed it meanwhile.
        const result = await ChatSessionModel.updateOne({ uuid: job.chatId, name: job.placeholderName }, { $set: { name } });
        if (result.modifiedCount) listeners.onTitle?.(name);
      } catch (error) {
        logger.error(`Could not name chat ${job.chatId}: ${error}`);
      }
    }
}
