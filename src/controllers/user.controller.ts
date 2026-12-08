import { NextFunction, Response } from 'express';
import { User } from '@interfaces/users.interface';
import { RequestWithUser, UpdateProfileRequest } from '@/interfaces/auth.interface';
import { UserProfileModel } from '@/models/user_profile.model';
import { UserService } from '@/services/users.service';
import { AccountService } from '@/services/account.service';
import { HttpException } from '@/exceptions/HttpException';
import { Container } from 'typedi';

export class UserController {
  private userService = Container.get(UserService);
  private accountService = Container.get(AccountService);

  public getProfile = async (req: RequestWithUser, res: Response, next: NextFunction) => {
    try {
      const user: User = req.user;
      const profile = await UserProfileModel.findOne({ user_id: user._id });
      return res.status(200).json({ data: profile });
    } catch (error) {
      next(error);
    }
  }

  private allowedLanguages = ['en', 'hi', 'mr', 'ta', 'kn', 'ml', 'gu', 'or', 'bn', 'pa'];
  public updateProfile = async (req: UpdateProfileRequest, res: Response, next: NextFunction) => {
    try {
      const user: User = req.user;
      const { language } = req.body;
      if (!this.allowedLanguages.includes(language)) {
        throw new HttpException(400, 'Language not allowed');
      }
      const profile = await UserProfileModel.findOneAndUpdate({ user_id: user._id }, { language }, { new: true });
      await this.userService.clearUserProfileCache(user._id);
      return res.status(200).json({ data: profile });
    } catch (error) {
      next(error);
    }
  }

  public deleteAccount = async (req: RequestWithUser, res: Response, next: NextFunction) => {
    try {
      await this.accountService.deleteAccount(req.user);
      return res.status(200).json({ message: 'account deleted' });
    } catch (error) {
      next(error);
    }
  }
}
