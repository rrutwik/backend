import { NextFunction, Request, Response, Router } from 'express';
import { ChatBotController } from '@/controllers/chatbot.controller';
import { Routes } from '@/interfaces/routes.interface';
import { ValidationMiddleware } from '@/middlewares/validation.middleware';
import { CreateChatBotDto, UpdateChatBotDto } from '@/dtos/chatbot.dto'; // Define these DTOs as needed.
import { AuthMiddleware } from '@/middlewares/auth.middleware';
import { RequestWithUser } from '@/interfaces/auth.interface';
import { isAdmin } from '@/utils/admin';

const AdminMiddleware = (req: RequestWithUser, res: Response, next: NextFunction) => {
  // 403, not 401: the apps sign the user out on a 401.
  if (!isAdmin(req.user?.email)) {
    return res.status(403).json({ message: "Forbidden" });
  }
  next();
}

export class AdminRoute implements Routes {
  public path = '/admin/';
  public router = Router();
  public chatBotController = new ChatBotController();

  constructor() {
    this.initializeRoutes();
  }

  private initializeRoutes() {
    this.router.post(`${this.path}chatbot`, AuthMiddleware, AdminMiddleware, ValidationMiddleware(CreateChatBotDto), this.chatBotController.createChatBot);
    this.router.get(`${this.path}chatbot`, AuthMiddleware, AdminMiddleware, this.chatBotController.getAllChatBotsAdmin);
    this.router.get(`${this.path}chatbot/:id`, AuthMiddleware, AdminMiddleware, this.chatBotController.getChatBotById);
    this.router.put(`${this.path}chatbot/:id`, AuthMiddleware, AdminMiddleware, ValidationMiddleware(UpdateChatBotDto), this.chatBotController.updateChatBot);
  }
}
