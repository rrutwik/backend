import { NextFunction, Request, Response } from 'express';
import { HttpException } from '@exceptions/HttpException';
import { logger } from '@utils/logger';

export const ErrorMiddleware = (error: HttpException, req: Request, res: Response, next: NextFunction) => {
  try {
    const status: number = error.status || 500;
    // Our own messages are written for the user; any other server error may describe internals.
    const message = error instanceof HttpException || status < 500 ? error.message || 'Request failed' : 'Something went wrong';
    // Not the whole error object: some carry the request body or a token.
    logger.error(`[${req.method}] ${req.path} >> StatusCode:: ${status}, ${error.name}: ${error.message}`);
    if (status >= 500) logger.error(error.stack);
    // A stream that has already started cannot be given a status; Express closes it.
    if (res.headersSent) return next(error);
    res.status(status).json({ message });
  } catch (error) {
    next(error);
  }
};
