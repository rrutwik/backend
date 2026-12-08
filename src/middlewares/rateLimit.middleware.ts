import { NextFunction, Request, Response } from 'express';
import { cache } from '@/cache';
import { HttpException } from '@/exceptions/HttpException';
import { RequestWithUser } from '@/interfaces/auth.interface';
import { logger } from '@/utils/logger';

enum LimitBy {
  IP = 'ip',
  /** Only after AuthMiddleware. */
  USER = 'user',
}

interface Rule {
  name: string;
  limit: number;
  windowSeconds: number;
  by: LimitBy;
}

const MINUTE = 60;
const QUARTER_HOUR = 15 * MINUTE;
const DAY = 24 * 60 * MINUTE;

// Cloudflare puts the visitor's address in this header; without it (local runs) Express's is used.
const clientIp = (req: Request) => (req.headers['cf-connecting-ip'] as string) || req.ip;

const rateLimit = ({ name, limit, windowSeconds, by }: Rule) => async (req: Request, res: Response, next: NextFunction) => {
  const who = by === LimitBy.USER ? (req as RequestWithUser).user._id.toString() : clientIp(req);
  try {
    const count = await cache.increment(`ratelimit:${name}:${who}`, windowSeconds * 1000);
    if (count > limit) {
      res.setHeader('Retry-After', windowSeconds);
      return next(new HttpException(429, 'Too many requests, please try again later'));
    }
  } catch (error) {
    // Redis trouble must not take the API down with it.
    logger.error(`Rate limit check failed: ${error}`);
  }
  next();
};

// Limits per address are generous: many mobile users share one.
export const loginLimit = rateLimit({ name: 'login', limit: 60, windowSeconds: QUARTER_HOUR, by: LimitBy.IP });
export const refreshLimit = rateLimit({ name: 'refresh', limit: 200, windowSeconds: QUARTER_HOUR, by: LimitBy.IP });
export const searchLimit = rateLimit({ name: 'search', limit: 120, windowSeconds: MINUTE, by: LimitBy.IP });

// Each message is a paid model call.
export const chatLimits = [
  rateLimit({ name: 'chat-minute', limit: 15, windowSeconds: MINUTE, by: LimitBy.USER }),
  rateLimit({ name: 'chat-day', limit: 300, windowSeconds: DAY, by: LimitBy.USER }),
];
