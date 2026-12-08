import { NextFunction, Request, Response } from 'express';
import { HttpException } from '@exceptions/HttpException';
import { logger } from '@utils/logger';

export const ErrorMiddleware = (error: HttpException, req: Request, res: Response, next: NextFunction) => {
  try {
    const status: number = error.status || 500;
    const message: string = error.message || 'Internal Server Error';
    logger.error(`${error} ${JSON.stringify(error)}`);
    logger.error(`[${req.method}] ${req.path} >> StatusCode:: ${status}, Message:: ${message}`);
    // A stream that has already started cannot be given a status; Express closes it.
    if (res.headersSent) return next(error);
    res.status(status).json({ message });
  } catch (error) {
    next(error);
  }
};
