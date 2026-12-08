import { Response } from 'express';

// Event names of POST /chat/message/stream. creators-ai reads the same names.
export enum ChatStreamEvent {
  SESSION = 'session',
  DELTA = 'delta',
  TITLE = 'title',
  DONE = 'done',
  ERROR = 'error',
}

// A comment line sent while the model is quiet, so Cloudflare and the browser keep the connection open.
const SSE_PING_INTERVAL_MS = 15_000;

export function openEventStream(res: Response) {
  res.status(200).set({
    'Content-Type': 'text/event-stream; charset=utf-8',
    // no-transform stops the compression() middleware (and Cloudflare) from holding chunks back.
    'Cache-Control': 'no-cache, no-transform',
    'X-Accel-Buffering': 'no',
  });
  res.flushHeaders();

  // The reader can leave at any time; writing after that must be a no-op, not an error.
  const write = (chunk: string) => {
    if (!res.writableEnded && !res.destroyed) res.write(chunk);
  };
  const ping = setInterval(() => write(': ping\n\n'), SSE_PING_INTERVAL_MS);
  res.on('close', () => clearInterval(ping));

  return {
    send: (event: ChatStreamEvent, data: object) => write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`),
    close: () => {
      clearInterval(ping);
      if (!res.writableEnded) res.end();
    },
  };
}
