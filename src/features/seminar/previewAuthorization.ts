export interface PreviewGrant {
  userId: string;
  eventId: string;
  membershipId: string;
  scope: "synthetic-memory-only";
  version: 1;
}
type GateFetch = (
  url: string,
  init: RequestInit,
) => Promise<Pick<Response, "ok" | "json">>;
/** The latest request owns both visible grants and returned authorization.
 * A superseded response cannot authorize, even if transport ignores abort. */
export class PreviewAuthorization {
  readonly key: string;
  private controller = new AbortController();
  private sequence = 0;
  readonly userId: string | null;
  readonly eventId: string | null;
  constructor(userId: string | null, eventId: string | null) {
    this.userId = userId;
    this.eventId = eventId;
    this.key = `${userId ?? ""}:${eventId ?? ""}`;
  }
  activate() {
    if (this.controller.signal.aborted) this.controller = new AbortController();
  }
  invalidate() {
    ++this.sequence;
    this.controller.abort();
  }
  async check(
    isCurrent: () => boolean,
    publish: (grant: PreviewGrant | null) => void,
    fetcher: GateFetch = fetch,
  ): Promise<PreviewGrant> {
    const sequence = ++this.sequence,
      controller = this.controller;
    const current = () =>
      isCurrent() &&
      controller === this.controller &&
      !controller.signal.aborted &&
      sequence === this.sequence;
    try {
      if (!this.userId || !this.eventId || !current())
        throw Error("PREVIEW_DENIED");
      const response = await fetcher(
        `/api/events/${this.eventId}/seminar-preview`,
        {
          credentials: "same-origin",
          cache: "no-store",
          signal: AbortSignal.any([
            controller.signal,
            AbortSignal.timeout(10000),
          ]),
        },
      );
      if (!response.ok) throw Error("PREVIEW_DENIED");
      const data = (await response.json()) as { preview?: PreviewGrant | null };
      const grant = data?.preview;
      if (
        !grant ||
        grant.userId !== this.userId ||
        grant.eventId !== this.eventId ||
        typeof grant.membershipId !== "string" ||
        !grant.membershipId ||
        grant.scope !== "synthetic-memory-only" ||
        grant.version !== 1
      )
        throw Error("PREVIEW_DENIED");
      if (!current()) throw Error("PREVIEW_SUPERSEDED");
      publish(grant);
      return grant;
    } catch (error) {
      if (!current()) throw Error("PREVIEW_SUPERSEDED");
      publish(null);
      throw error;
    }
  }
}
