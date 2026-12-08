import { Router } from 'express';
import { AuthController } from '@controllers/auth.controller';
import { UserRefreshTokenDto } from '@dtos/users.dto';
import { Routes } from '@interfaces/routes.interface';
import { AuthMiddleware } from '@middlewares/auth.middleware';
import { ValidationMiddleware } from '@middlewares/validation.middleware';
import { loginLimit, refreshLimit } from '@middlewares/rateLimit.middleware';

export class AuthRoute implements Routes {
  public path = '/auth/';
  public router = Router();
  public auth = new AuthController();

  constructor() {
    this.initializeRoutes();
  }

  private initializeRoutes() {
    this.router.post(`${this.path}logout`, AuthMiddleware, this.auth.logOut);
    this.router.get(`${this.path}me`, AuthMiddleware, this.auth.me);
    this.router.post(`${this.path}refresh_token`, refreshLimit, ValidationMiddleware(UserRefreshTokenDto), this.auth.refreshToken);
    // google auth
    this.router.post(`${this.path}google_login`, loginLimit, this.auth.googleLogin);
  }
}
