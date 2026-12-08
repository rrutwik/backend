import { NextFunction, Request, Response } from 'express';
import { HttpException } from '@/exceptions/HttpException';

// Google's terms do not allow the free Gemini tier to serve these places. Remove this check if the
// API key moves to a paid plan.
const FREE_TIER_BLOCKED_COUNTRIES = new Set([
  // European Union
  'AT', 'BE', 'BG', 'HR', 'CY', 'CZ', 'DK', 'EE', 'FI', 'FR', 'DE', 'GR', 'HU', 'IE', 'IT', 'LV', 'LT', 'LU', 'MT', 'NL', 'PL', 'PT', 'RO', 'SK', 'SI', 'ES', 'SE',
  // Parts of the EU that have their own country code
  'AX', 'GF', 'GP', 'MF', 'MQ', 'RE', 'YT',
  // Rest of the EEA, Switzerland, United Kingdom
  'IS', 'LI', 'NO', 'CH', 'GB',
]);

// "Unavailable For Legal Reasons". The apps show their own message for it.
const REGION_BLOCKED_STATUS = 451;

export const regionMiddleware = (req: Request, res: Response, next: NextFunction) => {
  // Cloudflare puts the visitor's country in this header; without it (local runs) the request is allowed.
  const country = req.headers['cf-ipcountry'];
  if (typeof country === 'string' && FREE_TIER_BLOCKED_COUNTRIES.has(country)) {
    return next(new HttpException(REGION_BLOCKED_STATUS, 'Chat is not available in your country yet'));
  }
  next();
};
