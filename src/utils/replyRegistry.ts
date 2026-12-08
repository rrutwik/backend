// Replies still being written by this process. A reply keeps going after its HTTP request is gone, so
// closing the server does not wait for it; shutdown has to ask here before the process exits.

export interface ReplyHandle {
  signal: AbortSignal;
  abort: () => void;
  done: () => void;
}

const running = new Map<AbortController, Promise<void>>();
let draining = false;

export const isDraining = () => draining;

export function beginReply(): ReplyHandle {
  const controller = new AbortController();
  let finish: () => void;
  running.set(controller, new Promise<void>((resolve) => (finish = resolve)));
  return {
    signal: controller.signal,
    abort: () => controller.abort(),
    done: () => {
      running.delete(controller);
      finish();
    },
  };
}

// Refuses new replies and waits for the running ones. Any still going after `timeoutMs` are aborted,
// which sends them down the normal failure path (error bubble and refund) before this resolves.
export async function drainReplies(timeoutMs: number): Promise<void> {
  draining = true;
  const timer = setTimeout(() => running.forEach((_, controller) => controller.abort()), timeoutMs);
  await Promise.all(running.values());
  clearTimeout(timer);
}
