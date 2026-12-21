import { fromNodeHeaders } from "better-auth/node";
import type { FastifyRequest } from "fastify";

export interface AuthenticatedUser {
  readonly id: string;
  readonly name: string;
  readonly email: string;
  readonly sessionId?: string;
}

export interface SessionAuth {
  options?: { emailAndPassword?: { requireEmailVerification?: boolean } };
  api: {
    getSession(options: {
      headers: Headers;
      query?: { disableCookieCache?: boolean; disableRefresh?: boolean };
    }): Promise<{
      session?: unknown;
      user: {
        id: string;
        name: string;
        email: string;
        active: boolean;
        emailVerified?: boolean;
      };
    } | null>;
  };
}

export class UnauthorizedError extends Error {
  readonly statusCode = 401;

  constructor() {
    super("Authentication required.");
    this.name = "UnauthorizedError";
  }
}

export async function getAuthenticatedUser(
  auth: SessionAuth,
  request: Pick<FastifyRequest, "headers">,
  bindSession = false,
): Promise<AuthenticatedUser | null> {
  const session = await auth.api.getSession({
    headers: fromNodeHeaders(request.headers),
    query: bindSession ? { disableCookieCache: true, disableRefresh: true } : { disableCookieCache: true },
  });
  if (!session || session.user.active !== true) return null;
  if (
    auth.options?.emailAndPassword?.requireEmailVerification &&
    session.user.emailVerified !== true
  )
    return null;
  const { id, name, email } = session.user;
  if (bindSession) {
    const value = session.session;
    if (!value || typeof value !== "object" || !("id" in value)) return null;
    const sessionId = value.id;
    if (typeof sessionId !== "string" || !sessionId) return null;
    return Object.freeze({ id, name, email, sessionId });
  }
  return Object.freeze({ id, name, email });
}

export async function requireAuthenticatedUser(
  auth: SessionAuth,
  request: Pick<FastifyRequest, "headers">,
): Promise<AuthenticatedUser> {
  const user = await getAuthenticatedUser(auth, request);
  if (!user) throw new UnauthorizedError();
  return user;
}
