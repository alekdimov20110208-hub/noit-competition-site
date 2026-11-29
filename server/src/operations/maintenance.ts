import type { FastifyInstance } from "fastify";
import { EmailDeliveryError, type TransactionalEmailService } from "../email/service.ts";

// Process-lifetime controls. No public toggle, bypass token or authentication work.
export function registerMaintenanceGate(app: FastifyInstance, enabled: boolean) {
  if (!enabled) return;
  app.addHook("onRequest", async (request, reply) => {
    reply.header("x-budograph-maintenance", "active");
    const path = request.url.split("?", 1)[0];
    const health = (request.method === "GET" || request.method === "HEAD") &&
      (path === "/api/health/live" || path === "/api/health/ready");
    if (health) return;
    return reply.code(503).header("retry-after", "60").send({ status: "maintenance" });
  });
}

// Keep durable enqueue/reserve behavior; stop every external delivery entry point.
export function pauseEmailDispatch(service: TransactionalEmailService, paused: boolean): TransactionalEmailService {
  if (!paused) return service;
  return {
    ...service,
    async send() { throw new EmailDeliveryError(); },
    ...(service.dispatch ? { dispatch: async () => ({ accepted: 0, deferred: 0 }) } : {}),
  };
}
