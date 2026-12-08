import { NextFunction, Response } from 'express';

import { AuthService } from '@services/auth.service';
import { Container } from 'typedi';
import { JsonWebTokenError, TokenExpiredError } from 'jsonwebtoken';
import { GoogleLoginBodyWithLanguage, GoogleLoginRequest, RefreshTokenRequest, RequestWithUser } from '@interfaces/auth.interface';
import { User } from '@interfaces/users.interface';
import { getGoogleUserInfo, getGoogleUserInfoFromCode } from '@/external/googleapis';
import { UserService } from '@/services/users.service';
import { UserProfileModel } from '@/models/user_profile.model';
import { Auth } from 'googleapis';
import { HttpException } from '@/exceptions/HttpException';
import { isAdmin } from '@/utils/admin';
import { logger } from '@/utils/logger';

export class AuthController {
  public authService = Container.get(AuthService);
  public userService = Container.get(UserService);

  public refreshToken = async (req: RefreshTokenRequest, res: Response, next: NextFunction) => {
    try {
      const { refresh_token } = req.body;
      const { sessionToken, refreshToken: newRefreshToken } = await this.authService.refreshToken(refresh_token);
      return res.status(200).json({
        data: {
          sessionToken,
          refreshToken: newRefreshToken
        }, message: 'refresh_token'
      });
    } catch (error) {
      if (error instanceof TokenExpiredError) {
        return res.status(401).json({ message: 'Token expired' });
      }
      if (error instanceof JsonWebTokenError || (error instanceof HttpException && error.status === 401)) {
        return res.status(401).json({ message: 'Invalid refresh token' });
      }
      // Not a 401: the app signs the user out on one, and this may be a database hiccup.
      logger.error(`Token refresh failed: ${error}`);
      return res.status(503).json({ message: 'Service temporarily unavailable' });
    }
  }

  public logOut = async (req: RequestWithUser, res: Response, next: NextFunction) => {
    try {
      const userData: User = req.user;
      await this.authService.logout(userData);
      return res.status(200).json({
        data: {
          sessionToken: null,
          refreshToken: null
        }, message: 'logout'
      });
    } catch (error) {
      next(error);
    }
  };

  public me = async (req: RequestWithUser, res: Response, next: NextFunction) => {
    try {
      const userData: User = req.user;
      const userProfile = await this.userService.getUserProfile(userData._id);
      return res.status(200).json({
        data: {
          ...userProfile,
          email: userData.email,
          _id: userData._id,
          is_admin: isAdmin(userData.email),
        }, message: 'user_info'
      });
    } catch (error) {
      next(error);
    }
  };

  public googleLogin = async (req: GoogleLoginRequest, res: Response, next: NextFunction) => {
    try {
      const body: GoogleLoginBodyWithLanguage = req.body;
      if (!body.code && !body.credential) {
        throw new HttpException(400, 'credential is required');
      }
      const language = body.language || 'en';
      const googleUser: Auth.TokenPayload = body.code
        ? await getGoogleUserInfoFromCode(body.code, body.redirect_uri)
        : await getGoogleUserInfo(body);
      const email = googleUser.email;
      // Check if user exists
      let user = await this.userService.findUserByEmail(email);
      if (!user) {
        user = await this.userService.createUserFromGoogle(googleUser);
      }
      const avatar = await this.userService.fetchAvatarFromURL(googleUser.picture);
      await UserProfileModel.updateOne({
        user_id: user._id,
      }, {
        $set: {
          first_name: googleUser.given_name,
          last_name: googleUser.family_name,
          language: language,
          // Left as it was when the picture could not be fetched.
          ...(avatar && { avatar }),
        }
      }, {
        // Creates the profile if an earlier sign-up stopped between the user and the profile.
        upsert: true,
      })
      await this.userService.clearUserProfileCache(user._id);
      const updatedUserProfile = await this.userService.getUserProfile(user._id);
      const { sessionToken, refreshToken, user: loggedInUser } = await this.authService.login(user);
      user = {
        ...updatedUserProfile,
        ...loggedInUser,
        email: user.email
      }
      return res.status(200).json({ data: { user: { ...user, is_admin: isAdmin(user.email) }, sessionToken, refreshToken }, message: 'login' });
    } catch (error) {
      next(error);
    }
  }

}
