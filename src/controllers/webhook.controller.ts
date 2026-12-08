import { logger } from "@/utils/logger";
import { NextFunction, Request, Response } from "express";

export class WebHookController {
  public whatsapp = async (req: Request, res: Response, next: NextFunction) => {
    try {
      // The body holds people's numbers and messages, so only the call is logged.
      logger.info(`whatsapp webhook called`);
      const challenge = req.query["hub.challenge"];
      // As plain text: whatever the caller sends is echoed back and must not run as a page.
      return res.status(200).type('text/plain').send(typeof challenge === 'string' ? challenge : '');
    } catch (error) {
      next(error);
    }
  }
}
