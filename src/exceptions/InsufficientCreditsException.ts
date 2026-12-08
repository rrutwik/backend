import { HttpException } from './HttpException';

// creators-ai opens the "add credits" screen when it sees this code in the response body.
export const INSUFFICIENT_CREDITS_CODE = '1000';

export class InsufficientCreditsException extends HttpException {
  constructor() {
    super(400, 'Recharge First');
  }
}
