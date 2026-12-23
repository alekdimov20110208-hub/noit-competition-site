// SPDX-License-Identifier: GPL-3.0-only
import type { AuthorizationDatabase } from "../authorization/events.ts";
import { clientNetwork } from "../operations/limits.ts";
import { privateIdentifier } from "../operations/crypto.ts";
import { PortalError } from "./contracts.ts";

type Scope = "START15" | "START24" | "MUTATION" | "READ_SESSION" | "READ_EVENT" | "REVIEW_PREVIEW" | "REVIEW_WRITE";
export function createPortalControls(database: AuthorizationDatabase, hmacKey: string, trustedNetwork = true, sharedNetwork = false) {
  if (!/^[A-Za-z0-9+/]{43}=$/.test(hmacKey) || Buffer.from(hmacKey, "base64").length !== 32)
    throw new PortalError(503, "CONTROLS_UNAVAILABLE");
  const rule = (scope: Scope, eventId: string, subject: string) => ({
    key: privateIdentifier(hmacKey, "portal-v1:" + scope, JSON.stringify([eventId, subject])), scope,
  });
  async function requireRules(rules: { key: string; scope: Scope }[]) {
    let value: unknown;
    try { value = (await database.query("SELECT budograph_private.consume_portal_limits($1::jsonb) result", [JSON.stringify(rules)])).rows[0]; }
    catch (error) { if (error instanceof PortalError) throw error; throw new PortalError(503, "CONTROLS_UNAVAILABLE"); }
    const result = (value as { result?: { allowed?: unknown; retryAfter?: unknown } } | undefined)?.result;
    if (typeof result?.allowed !== "boolean" || !Number.isInteger(result.retryAfter) || (result.retryAfter as number) < 0)
      throw new PortalError(503, "CONTROLS_UNAVAILABLE");
    if (!result.allowed) throw new PortalError(429, "RATE_LIMITED", result.retryAfter as number);
  }
  return {
    async start(eventId: string, ip: string) {
      let network: string;
      try { if (!trustedNetwork) throw Error(); network = sharedNetwork ? "d3:all" : clientNetwork(ip); }
      catch { throw new PortalError(503, "CONTROLS_UNAVAILABLE"); }
      await requireRules([rule("START15", eventId, network), rule("START24", eventId, network)]);
    },
    async mutation(eventId: string, codeId: string) { await requireRules([rule("MUTATION", eventId, codeId)]); },
    async read(eventId: string, sessionId: string) {
      await requireRules([rule("READ_SESSION", eventId, sessionId), rule("READ_EVENT", eventId, "all")]);
    },
    async organizerRead(eventId: string) { await requireRules([rule("READ_EVENT", eventId, "all")]); },
    async organizerPreview(eventId: string, actorId: string) { await requireRules([rule("REVIEW_PREVIEW", eventId, actorId)]); },
    async organizerReviewWrite(eventId: string, actorId: string) { await requireRules([rule("REVIEW_WRITE", eventId, actorId)]); },
  };
}
export type PortalControls = ReturnType<typeof createPortalControls>;
