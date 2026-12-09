import type { AuthController } from "./state.ts";

// Every protected browser transport passes this boundary. It adds no authority:
// the backend still validates the real session and permissions on every request.
export function sessionFetch(auth: AuthController, request: typeof fetch, origin: string): typeof fetch {
  return async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input), origin);
    const publicPath = url.pathname === "/api/me" ||
      url.pathname === "/api/registration" ||
      url.pathname.startsWith("/api/health/") ||
      (/^\/api\/auth\//.test(url.pathname) &&
        !["/api/auth/update-user", "/api/auth/change-password"].includes(url.pathname)) ||
      /^\/api\/invitations\/[A-Za-z0-9_-]+(?:\/register)?$/.test(url.pathname);
    if (url.origin !== origin || !url.pathname.startsWith("/api/") || publicPath)
      return request(input, init);
    if (!auth.isVerified()) throw new TypeError("Session verification unavailable.");
    const revision = auth.getRevision(), identity = auth.getSnapshot().user?.id;
    const response = await request(input, init);
    const sameIdentity = () => revision === auth.getRevision() && identity === auth.getSnapshot().user?.id;
    if (!sameIdentity()) throw new TypeError("Session verification changed.");
    if (response.status === 401 && sameIdentity()) auth.expireSession();
    const responseRevision = auth.getRevision();
    // Consume the body before releasing it to callers, closing the response/body
    // race across logout or account changes. Never expose a former account body.
    const body = await response.arrayBuffer();
    if (auth.getRevision() !== responseRevision) throw new TypeError("Session verification changed.");
    if (response.status !== 401 && (!sameIdentity() || !auth.isVerified()))
      throw new TypeError("Session verification changed.");
    return new Response([204,205,304].includes(response.status) ? null : body, {
      status: response.status, statusText: response.statusText, headers: response.headers,
    });
  };
}
