import type { FastifyInstance } from "fastify";
import { databaseDiagnostic } from "../db/diagnostics.ts";

export type CheckDatabase = () => Promise<void>;

export function registerHealthRoutes(
  app: FastifyInstance,
  checkDatabase: CheckDatabase,
) {
  app.get("/api/health/live", async () => ({ status: "ok" }));

  app.get("/api/health/ready", async (request, reply) => {
    try {
      await checkDatabase();
      return { status: "ok" };
    } catch (error) {
      request.log.warn(
        { dependency: "postgresql", category: databaseDiagnostic(error) ?? "QUERY_FAILED" },
        "Database readiness check failed",
      );
      return reply.code(503).send({ status: "unavailable" });
    }
  });
}
