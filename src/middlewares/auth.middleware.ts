import { NextFunction, Response } from 'express';
import { verify, TokenExpiredError, JsonWebTokenError } from 'jsonwebtoken';
import { SECRET_KEY } from '@config';
import { HttpException } from '@exceptions/HttpException';
import { DataStoredInToken, RequestWithGuest, RequestWithUser } from '@interfaces/auth.interface';
import { logger } from '@/utils/logger';
import { UserService } from '@/services/users.service';
import { SessionDBService } from '@/dbservice/session';
import { GuestModel } from '@/models/guest.model';
import { HttpStatusCode } from 'axios';

const getAuthorization = (req: RequestWithUser): string | null => {
  const header = req.headers?.['authorization'];
  const token = req.cookies?.['Authorization'] || header?.split('Bearer ')[1];
  // A cookie written as "j:{...}" arrives as an object, which would reach the database as a query.
  return typeof token === 'string' ? token : null;
}

export const AuthMiddleware = async (req: RequestWithUser, res: Response, next: NextFunction) => {
  if (req.guest) {
    logger.info('Guest session detected, skipping authentication middleware');
    return next();
  }
  const userService = new UserService();
  const sessionDBService = new SessionDBService();

  try {
    const token = getAuthorization(req);

    if (token) {
      const session = await sessionDBService.getSessionBySessionToken(token);
      if (session) {
        const { _id } = (verify(token, SECRET_KEY)) as DataStoredInToken;

        const findUser = await userService.getUserFromID(_id);

        if (findUser) {
          req.user = findUser;
          return next();
        } else {
          logger.error('User not found for user id: ' + _id);
          return next(new HttpException(401, 'Wrong authentication token'));
        }
      } else {
        logger.error('Session not found for the presented token');
        return next(new HttpException(401, 'Wrong authentication token'));
      }
    } else {
      logger.error('Session token not found');
      return next(new HttpException(401, 'Wrong authentication token'));
    }
  } catch (error: any) {
    if (error instanceof TokenExpiredError) {
      return next(new HttpException(401, 'Token expired'));
    }
    if (error instanceof JsonWebTokenError) {
      return next(new HttpException(401, 'Wrong authentication token'));
    }
    // The database or Redis failed. Not a 401: the apps sign the user out on one.
    logger.error(`Auth lookup failed: ${error}`);
    return next(new HttpException(503, 'Service temporarily unavailable'));
  }
};

export const GuestMiddleware = async (req: RequestWithGuest, res: Response, next: NextFunction) => {
  try {
    const token = req.headers['x-guest-token'] as string;
    if (token && token.trim() !== '') {
      const guest = await GuestModel.findOne({ session_uuid: token });
      if (guest) {
        req.guest = guest; // No user associated with guest session
        return next();
      } else {
        logger.error('Guest session not found for the presented token');
        return next(new HttpException(HttpStatusCode.BadRequest, 'Unexpected error occurred'));
      }
    }
    return next();
  } catch (error) {
    // A failed lookup is a server problem, not "no credentials". Falling through here made
    // AuthMiddleware answer 401 "Wrong authentication token" for a valid guest during a DB error.
    logger.error(`Error in guest middleware: ${error}`);
    return next(new HttpException(HttpStatusCode.ServiceUnavailable, 'Service temporarily unavailable'));
  }
}

