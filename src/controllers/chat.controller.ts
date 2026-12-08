import { NextFunction, Response } from 'express';

import { AuthService } from '@services/auth.service';
import { Container } from 'typedi';
import { HandleMessageRequest, RequestWithUser } from '@interfaces/auth.interface';
import { User } from '@interfaces/users.interface';
import { UserService } from '@/services/users.service';
import { ChatSessionService, StartedReply } from '@/services/chatsession.service';
import { logger } from '@/utils/logger';
import { ChatSessionModel } from '@/models/chat_session.model';
import { INSUFFICIENT_CREDITS_CODE, InsufficientCreditsException } from '@/exceptions/InsufficientCreditsException';
import { ChatStreamEvent, openEventStream } from '@/utils/sse';
import { boundedInt } from '@/utils/query';

const DEFAULT_CHATS_LIMIT = 10;
const MAX_CHATS_LIMIT = 100;
const MAX_CHATS_OFFSET = 100_000;

export class ChatController {
  public authService = Container.get(AuthService);
  public userService = Container.get(UserService);
  public chatSessionService = Container.get(ChatSessionService);

  private startReply(req: HandleMessageRequest) {
    return this.chatSessionService.startReply({
      userId: req.user._id.toString(),
      chatUUID: req.body.chat_id,
      chatbotId: req.body.chatbot_id,
      message: req.body.message,
    });
  }

  // Only for failures of startReply, which happen before anything is streamed.
  private refuseMessage(error: any, res: Response, next: NextFunction) {
    if (error instanceof InsufficientCreditsException) {
      return res.status(error.status).json({ status: INSUFFICIENT_CREDITS_CODE, message: error.message });
    }
    logger.error(`error: ${error} errorstack: ${error.stack}`);
    return next(error);
  }

  // Answers once the message is saved; the app then polls the chat for the reply.
  // Kept for app versions cached in browsers that do not stream.
  public handleMessageOfUser = async (req: HandleMessageRequest, res: Response, next: NextFunction) => {
    try {
      const reply = await this.startReply(req);
      res.status(200).json({ message: `message added to session ${reply.chat._id}`, data: reply.chat });
      void reply.run();
    } catch (error) {
      this.refuseMessage(error, res, next);
    }
  };

  // Same as above, but the reply is sent back as it is written (Server-Sent Events).
  // The reply is generated and saved even if the reader disconnects.
  public streamMessageOfUser = async (req: HandleMessageRequest, res: Response, next: NextFunction) => {
    let reply: StartedReply;
    try {
      reply = await this.startReply(req);
    } catch (error) {
      return this.refuseMessage(error, res, next);
    }

    const stream = openEventStream(res);
    const { _id, uuid, name, chatbot_id } = reply.chat;
    stream.send(ChatStreamEvent.SESSION, {
      chat: { _id, uuid, name, chatbot_id },
      user_message: reply.userMessage,
      reply_id: reply.replyId,
      credits: reply.credits,
    });
    await reply.run({
      onDelta: (text) => stream.send(ChatStreamEvent.DELTA, { text }),
      onDone: (message) => stream.send(ChatStreamEvent.DONE, { message }),
      onFailed: (message, credits) => stream.send(ChatStreamEvent.ERROR, { message, credits }),
      onTitle: (title) => stream.send(ChatStreamEvent.TITLE, { name: title }),
    });
    stream.close();
  };

  public getMessagesOfSession = async (req: RequestWithUser, res: Response, next: NextFunction) => {
    try {
      const user: User = req.user;
      const sessionId = String(req.params.sessionId);
      const chatSession = await this.chatSessionService.getSessionByUUID(sessionId, user._id);
      if (!chatSession) {
        logger.error(`error: chat session not found`);
        return res.status(404).json({ message: 'session not found' });
      }
      const messages = await this.chatSessionService.getMessagesForSession(chatSession);
      return res.status(200).json({ messages, session_id: chatSession._id });
    } catch (error) {
      logger.error(`error: ${error} errorstack: ${error.stack} error message: ${error.message}`);
      next(error);
    }
  }

  public getChats = async (req: RequestWithUser, res: Response, next: NextFunction) => {
    try {
      const user: User = req.user;
      if (!user) {
        throw new Error('User not found');
      }
      const limit = boundedInt(req.query.limit, DEFAULT_CHATS_LIMIT, 1, MAX_CHATS_LIMIT);
      const offset = boundedInt(req.query.offset, 0, 0, MAX_CHATS_OFFSET);

      // The app asks for this list when it opens, which makes it the place to return stuck credits.
      await this.chatSessionService.recoverUserReplies(user._id.toString());

      const [chatSessions, total] = await Promise.all([
        ChatSessionModel.find({
          user_id: user._id,
          deleted_at: null,
        }, {
          name: 1,
          uuid: 1,
          updatedAt: 1,
          can_message: 1,
          chatbot_id: 1
        }, {
          sort: {
            updatedAt: -1
          }
        })
        .populate({
          path: 'chatbot_id',
          select: {
            name: 1
          }
        })
        .skip(offset)
        .limit(limit),
        ChatSessionModel.countDocuments({
          user_id: user._id,
          deleted_at: null,
        })
      ]);
      return res.status(200).json({
        data: {
          records: chatSessions,
          limit: limit,
          offset: offset,
          total: total
        }
      });
    } catch (error) {
      next(error);
    }
  }

  public getChat = async (req: RequestWithUser, res: Response, next: NextFunction) => {
    try {
      const user: User = req.user;
      if (!user) {
        throw new Error('User not found');
      }
      const chatSessionUUID = req.params.id;
      // Scoped to the signed-in user: without user_id any logged-in user could read any chat by uuid.
      const findChat = () => ChatSessionModel.findOne({
        uuid: chatSessionUUID,
        user_id: user._id,
        deleted_at: null,
      }).populate({
        path: 'chatbot_id',
        select: 'name', // Specifies that only the 'name' field should be populated
      });
      let chatSession = await findChat();
      if (chatSession && await this.chatSessionService.recoverIfStale(chatSession)) {
        chatSession = await findChat();
      }
      if (!chatSession) {
        return res.status(404).json({ message: 'session not found' });
      }
      return res.status(200).json({
        data: chatSession,
      });
    } catch (error) {
      next(error);
    }
  }

  public renameChat = async (req: RequestWithUser, res: Response, next: NextFunction) => {
    try {
      const user: User = req.user;
      const name = typeof req.body?.name === 'string' ? req.body.name.trim().slice(0, 80) : '';
      if (!name) {
        return res.status(400).json({ message: 'name is required' });
      }
      const chatSession = await ChatSessionModel.findOneAndUpdate(
        { uuid: req.params.id, user_id: user._id, deleted_at: null },
        { $set: { name } },
        { new: true, projection: { name: 1, uuid: 1, updatedAt: 1 } }
      );
      if (!chatSession) {
        return res.status(404).json({ message: 'session not found' });
      }
      return res.status(200).json({ data: chatSession });
    } catch (error) {
      next(error);
    }
  }

  public deleteChat = async (req: RequestWithUser, res: Response, next: NextFunction) => {
    try {
      const user: User = req.user;
      // Soft delete: the chat disappears from the app but stays in the database (restorable by clearing deleted_at).
      const result = await ChatSessionModel.updateOne(
        { uuid: req.params.id, user_id: user._id, deleted_at: null },
        { $set: { deleted_at: new Date() } }
      );
      if (result.matchedCount === 0) {
        return res.status(404).json({ message: 'session not found' });
      }
      return res.status(200).json({ message: 'deleted' });
    } catch (error) {
      next(error);
    }
  }
}
