// SPDX-License-Identifier: GPL-3.0-only
import type { AuthorizationDatabase } from "../authorization/events.ts";
import { clientNetwork, createSharedControls } from "../operations/limits.ts";
import { privateIdentifier } from "../operations/crypto.ts";
import { PortalError } from "./contracts.ts";

type Scope = "START15" | "START24" | "MUTATION" | "READ_SESSION" | "READ_EVENT" | "REVIEW_PREVIEW" | "REVIEW_WRITE";
export function createPortalControls(database: AuthorizationDatabase, hmacKey: string, trustedNetwork = true, sharedNetwork = false) {
  if (!/^[A-Za-z0-9+/]{43}=$/.test(hmacKey) || Buffer.from(hmacKey, "base64").length !== 32)
    throw new PortalError(503, "CONTROLS_UNAVAILABLE");
  const rule = (scope: Scope, eventId: string, subject: string) => ({
    key: privateIdentifier(hmacKey, "portal-v1:" + scope, JSON.stringify([eventId, subject])), scope,
  });
  const shared = createSharedControls(database,hmacKey,false);
  // 0016 already provides atomic DB-clock, fixed-from-first-admission budgets.
  // Never use a peer supplied by an untrusted forwarding chain. Only existing,
  // admitted events can reach these rules. No per-guess counter is created.
  function budgets(event:string, operation:"start"|"exchange"){
    const maximum=operation==="start"?[5,60,100]:[10,90,300];
    return [10000,900000,86400000].flatMap((ms,i)=>{
      const name="portal-d3-v2:"+operation+":"+ms;
      return [shared.rule(name+":event",event,maximum[i]!,ms),
        shared.rule(name+":all","all",2*maximum[i]!,ms)];
    });
  }
  async function requireRules(rules: { key: string; scope: Scope }[] | ReturnType<typeof budgets>, entry=false) {
    let value: unknown;
    try { value = (await database.query(entry?"SELECT budograph_private.consume_limits($1::jsonb) result":"SELECT budograph_private.consume_portal_limits($1::jsonb) result", [JSON.stringify(rules)])).rows[0]; }
    catch (error) { if (error instanceof PortalError) throw error; throw new PortalError(503, "CONTROLS_UNAVAILABLE"); }
    const result = (value as { result?: { allowed?: unknown; retryAfter?: unknown } } | undefined)?.result;
    if (typeof result?.allowed !== "boolean" || !Number.isInteger(result.retryAfter) || (result.retryAfter as number) < (result.allowed ? 0 : 1))
      throw new PortalError(503, "CONTROLS_UNAVAILABLE");
    if (!result.allowed) throw new PortalError(429, "RATE_LIMITED", result.retryAfter as number);
  }
  return {
    async start(eventId: string, ip: string, operation:"start"|"exchange"="start") {
      if(sharedNetwork)return requireRules(budgets(eventId,operation),true);
      let network: string;
      try { if (!trustedNetwork) throw Error(); network = clientNetwork(ip); }
      catch { throw new PortalError(503, "CONTROLS_UNAVAILABLE"); }
      await requireRules([rule("START15", eventId, network), rule("START24", eventId, network)]);
    },
    async mutation(eventId: string, codeId: string) { await requireRules([rule("MUTATION", eventId, codeId)]); },
    async read(eventId: string, sessionId: string) {
      await requireRules([rule("READ_SESSION", eventId, sessionId), rule("READ_EVENT", eventId, "all")]);
    },
    async organizerRead(eventId: string) { await requireRules([rule("READ_EVENT", eventId, "all")]); },
    async organizerPreview(eventId: string, actorId: string) { await requireRules([rule("REVIEW_PREVIEW", eventId, actorId)]); },
    async organizerReviewWrite(eventId: string, actorId: string, emergency=false) {
      // Suspension has its own budget even after normal approval writes run out.
      await requireRules([rule("REVIEW_WRITE", eventId, emergency ? JSON.stringify(["suspend",actorId]) : actorId)]);
    },
  };
}
export type PortalControls = ReturnType<typeof createPortalControls>;
