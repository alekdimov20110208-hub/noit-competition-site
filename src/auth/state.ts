export interface CurrentUser {
  readonly id: string;
  readonly name: string;
  readonly email: string;
}

export type AuthError =
  "invalid" | "unavailable" | "unexpected" | "verification";
export class AuthFailure extends Error {
  readonly code: AuthError;
  constructor(code: AuthError) {
    super("Authentication request failed.");
    this.code = code;
  }
}

export type AuthState =
  | { status: "loading"; user: null; error: null }
  | {
      status: "authenticated";
      user: CurrentUser;
      error: null;
      accountBusy?: boolean;
    }
  | { status: "reconnecting"; user: CurrentUser | null; error: AuthError | null }
  | { status: "unauthenticated"; user: null; error: AuthError | null };

export interface AuthTransport {
  currentUser(): Promise<CurrentUser | null>;
  signIn(email: string, password: string): Promise<void>;
  signOut(): Promise<void>;
}

export function readCurrentUser(value: unknown): CurrentUser {
  if (typeof value !== "object" || value === null || !("user" in value)) {
    throw new AuthFailure("unexpected");
  }
  const user = value.user;
  if (typeof user !== "object" || user === null)
    throw new AuthFailure("unexpected");
  if (
    !("id" in user) ||
    typeof user.id !== "string" ||
    !user.id ||
    !("name" in user) ||
    typeof user.name !== "string" ||
    !("email" in user) ||
    typeof user.email !== "string" ||
    !user.email
  )
    throw new AuthFailure("unexpected");
  return Object.freeze({ id: user.id, name: user.name, email: user.email });
}

function safeFailure(error: unknown): AuthError {
  return error instanceof AuthFailure ? error.code : "unexpected";
}

export class AuthController {
  private state: AuthState = { status: "loading", user: null, error: null };
  private listeners = new Set<() => void>();
  private checking: Promise<void> | null = null;
  private revision = 0;
  private submitting = false;
  private sessionChangePending = false;
  private accountBusy = false;
  private lastRevalidation = -Infinity;

  private transport: AuthTransport;
  constructor(transport: AuthTransport) {
    this.transport = transport;
  }

  getSnapshot = (): AuthState => this.state;
  getRevision = () => this.revision;
  isVerified = () => this.state.status === "authenticated" && !this.submitting;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  private publish(state: AuthState) {
    this.state =
      state.status === "authenticated"
        ? {
            status: state.status,
            user: state.user,
            error: null,
            ...(this.accountBusy ? { accountBusy: true } : {}),
          }
        : state;
    for (const listener of this.listeners) listener();
  }

  // A protected backend read's 401 is authoritative. Invalidate outstanding
  // identity checks so an earlier /api/me response cannot restore stale data.
  expireSession = () => {
    ++this.revision;
    this.publish({ status: "unauthenticated", user: null, error: null });
  };

  setAccountBusy = (busy: boolean) => {
    this.accountBusy = busy;
    if (this.state.status === "authenticated") this.publish(this.state);
  };

  // Bypass a coalesced read started before a write. A later logout/expiry wins.
  refreshIdentity = async (
    expectedId: string,
  ): Promise<AuthError | "expired" | null> => {
    if (this.state.user?.id !== expectedId || this.submitting) return "expired";
    const revision = ++this.revision;
    try {
      const user = await this.transport.currentUser();
      if (revision !== this.revision || this.state.user?.id !== expectedId)
        return "expired";
      if (!user || user.id !== expectedId) {
        this.expireSession();
        return "expired";
      }
      this.publish({
        status: "authenticated",
        user: readCurrentUser({ user }),
        error: null,
      });
      return null;
    } catch (error) {
      // A confirmed write with failed refresh must not become optimistic identity.
      if (revision === this.revision)
        this.publish({ status: "reconnecting", user: this.state.user, error: safeFailure(error) });
      return revision === this.revision ? safeFailure(error) : "expired";
    }
  };

  refresh = (): Promise<void> => {
    if (this.submitting) return Promise.resolve();
    if (this.checking) return this.checking;
    const revision = this.revision;
    const previous = this.state.user;
    this.publish({ status: "reconnecting", user: previous, error: null });
    const check = async () => {
      try {
        const current = await this.transport.currentUser();
        const user = current ? readCurrentUser({ user: current }) : null;
        if (revision !== this.revision) return;
        if (previous && user && previous.id !== user.id) ++this.revision;
        this.publish(
          user
            ? {
                status: "authenticated",
                user: readCurrentUser({ user }),
                error: null,
              }
            : { status: "unauthenticated", user: null, error: null },
        );
      } catch (error) {
        if (revision !== this.revision) return;
        this.publish({
          status: "reconnecting",
          user: previous,
          error: safeFailure(error),
        });
      }
    };
    const checking: Promise<void> = check().finally(() => {
      if (this.checking === checking) this.checking = null;
    });
    this.checking = checking;
    return checking;
  };

  // Cookie changes in another tab are a new identity epoch, not passive focus
  // freshness. Never join a request made with the former account's cookie.
  sessionChanged = (): Promise<void> => {
    ++this.revision;
    this.checking = null;
    if (this.submitting) {
      this.sessionChangePending = true;
      this.publish({ status: "reconnecting", user: this.state.user, error: null });
      return Promise.resolve();
    }
    return this.refresh();
  };

  private finishSubmission() {
    this.submitting = false;
    if (this.sessionChangePending) {
      this.sessionChangePending = false;
      void this.refresh();
    }
  }

  // Focus and visibility often describe the same transition. Manual recovery,
  // login and profile verification remain explicit, immediate operations.
  revalidate = (): Promise<void> => {
    if (this.checking) return this.checking;
    const now = Date.now();
    if (now - this.lastRevalidation < 1_000) return Promise.resolve();
    this.lastRevalidation = now;
    return this.refresh();
  };

  signIn = async (
    email: string,
    password: string,
  ): Promise<AuthError | null> => {
    if (this.submitting) return null;
    this.submitting = true;
    ++this.revision;
    try {
      await this.transport.signIn(email.trim(), password);
      const user = await this.transport.currentUser();
      if (!user) throw new AuthFailure("unexpected");
      if (!this.sessionChangePending) this.publish({
        status: "authenticated",
        user: readCurrentUser({ user }),
        error: null,
      });
      return null;
    } catch (error) {
      if (!this.sessionChangePending)
        this.publish({ status: "unauthenticated", user: null, error: null });
      return safeFailure(error);
    } finally {
      this.finishSubmission();
    }
  };

  signOut = async (): Promise<AuthError | null> => {
    // Avoid competing cookie rotation and logout responses in this browser.
    if (this.state.status === "authenticated" && this.state.accountBusy)
      return "unexpected";
    if (this.submitting) return null;
    this.submitting = true;
    ++this.revision;
    try {
      // Keep the current identity until the server confirms invalidation.
      await this.transport.signOut();
      this.publish({ status: "unauthenticated", user: null, error: null });
      return null;
    } catch (error) {
      this.publish({ status: "reconnecting", user: this.state.user, error: safeFailure(error) });
      return safeFailure(error);
    } finally {
      this.finishSubmission();
    }
  };
}
