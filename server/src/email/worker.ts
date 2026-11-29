import type { FastifyInstance } from "fastify";

export function registerEmailWorker(
  app: FastifyInstance,
  operations: { dispatch(): Promise<unknown>; cleanup(): Promise<unknown> },
  interval = 5000,
  pauses: { dispatchPaused?: boolean; cleanupPaused?: boolean } = {},
) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running: Promise<unknown> | undefined;
  let stopped = false;
  let passes = 0;
  const tick = () => {
    if (stopped) return;
    running = (async () => {
      if (!pauses.dispatchPaused) await operations.dispatch();
      if (!stopped && !pauses.cleanupPaused && passes++ % 12 === 0) await operations.cleanup();
    })()
      .catch(() => app.log.error("Email worker pass failed"))
      .finally(() => {
        running = undefined;
        if (!stopped) {
          timer = setTimeout(tick, interval);
          timer.unref();
        }
      });
  };
  app.addHook("onReady", async () => {
    if (pauses.dispatchPaused && pauses.cleanupPaused) return;
    tick();
  });
  app.addHook("preClose", async () => {
    stopped = true;
    clearTimeout(timer);
  });
  app.addHook("onClose", async () => {
    stopped = true;
    clearTimeout(timer);
    await running;
  });
}
