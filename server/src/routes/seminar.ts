import type { FastifyInstance } from "fastify";
import type { AuthIntegration } from "./auth.ts";
import { requireAuthenticatedUser } from "../auth/session.ts";
import type { SeminarService } from "../seminar/service.ts";
import { collections, fail, type Collection } from "../seminar/model.ts";
export function registerSeminar(
  app: FastifyInstance,
  auth: AuthIntegration,
  service: SeminarService,
) {
  const origins = new Set(
    auth.taskMutationOrigins ?? [new URL(auth.baseURL).origin],
  );
  type Params = {
    eventId: string;
    collection: string;
    entityId: string;
    responseId: string;
    operation: string;
  };
  app.get<{ Params: Params }>("/api/events/:eventId/seminar", async (req) =>
    service.read(
      await requireAuthenticatedUser(auth.auth, req),
      req.params.eventId,
    ),
  );
  const route = (
    method: "POST" | "PUT" | "DELETE",
    suffix: string,
    work: (
      user: Awaited<ReturnType<typeof requireAuthenticatedUser>>,
      p: Params,
      body: unknown,
    ) => Promise<unknown>,
  ) =>
    app.route<{ Params: Params }>({
      method,
      url: "/api/events/:eventId/seminar" + suffix,
      bodyLimit: 131072,
      async handler(req) {
        const user = await requireAuthenticatedUser(auth.auth, req);
        if (
          !origins.has(req.headers.origin ?? "") ||
          req.headers["sec-fetch-site"] === "cross-site"
        )
          fail("UNTRUSTED_ORIGIN", 403);
        if (Object.keys(req.query as object).length) fail("INVALID_INPUT");
        return work(user, req.params, req.body);
      },
    });
  route("POST", "/enable", (u, p, b) => service.enable(u, p.eventId, b));
  for (const method of ["POST", "PUT", "DELETE"] as const)
    route(
      method,
      method === "POST"
        ? "/entities/:collection"
        : "/entities/:collection/:entityId",
      (u, p, b) => {
        if (!collections.includes(p.collection as Collection))
          fail("INVALID_COLLECTION");
        return service.entity(
          u,
          p.eventId,
          p.collection as Collection,
          method === "POST" ? null : p.entityId,
          method,
          b,
        );
      },
    );
  route("PUT", "/policy", (u, p, b) => service.policy(u, p.eventId, b));
  route("POST", "/task-links", (u, p, b) => service.link(u, p.eventId, b));
  route("DELETE", "/task-links", (u, p, b) =>
    service.link(u, p.eventId, b, true),
  );
  route("PUT", "/task-dependencies", (u, p, b) =>
    service.taskEdge(u, p.eventId, b),
  );
  route("POST", "/proposals", (u, p, b) => service.propose(u, p.eventId, b));
  route("POST", "/proposals/:responseId/:operation", (u, p, b) => {
    if (!["consent", "approve", "apply"].includes(p.operation))
      fail("INVALID_INPUT");
    return service.respond(
      u,
      p.eventId,
      p.responseId,
      p.operation as "consent" | "approve" | "apply",
      b,
    );
  });
}
