import { Router } from 'express';
import { UserController } from '@/controllers/user.controller';
import { Routes } from '@interfaces/routes.interface';
import { AuthMiddleware } from '@/middlewares/auth.middleware';

export class UserRoute implements Routes {
  public path = '/user/';
  public router = Router();
  public user = new UserController();

  constructor() {
    this.initializeRoutes();
  }

  private initializeRoutes() {
    this.router.get(`${this.path}profile`, AuthMiddleware, this.user.getProfile);
    this.router.put(`${this.path}profile`, AuthMiddleware, this.user.updateProfile);
    this.router.delete(`${this.path}account`, AuthMiddleware, this.user.deleteAccount);
  }
}
