// SPDX-License-Identifier: GPL-3.0-only
import { randomUUID } from "node:crypto";
import type { AuthenticatedUser } from "../auth/session.ts";
import { inTransaction, type TransactionPool } from "../db/transaction.ts";
import { privateIdentifier } from "../operations/crypto.ts";
import { STAGING } from "../staging/target.ts";
import { businessId, record, revision, PortalError } from "./contracts.ts";
import { credentialDigest, type CredentialKind } from "./access.ts";
import {
  issueWindow,
  matchesMac,
  readWindow,
  type PilotRelease,
} from "./profile.ts";
import { lockedSource, scopeCurrent } from "./eligibility.ts";
import { createPortalRepository, safeDatabaseFailure } from "./repository.ts";
import {
  guardedPortalPool,
  portalTransaction,
  type PortalGuard,
} from "./transaction.ts";
import { createPortalControls } from "./rate-controls.ts";
import type { PortalConfig } from "./model.ts";

export const passCookie = "__Host-bg_pilot";
const invalid = () => new PortalError(403, "TEST_PASS_REQUIRED");
const inactive = () => new PortalError(404, "NOT_FOUND");
const unsupported = () => new PortalError(503, "CONTROLS_UNAVAILABLE");

export function testerCookie(header: string | undefined) {
  const values = (header ?? "")
    .split(";")
    .map((v) => v.trim())
    .filter((v) => v.startsWith(passCookie + "="));
  return values.length === 1 ? values[0]!.slice(passCookie.length + 1) : null;
}
export function testerHeader(value: string, expires: number) {
  return (
    passCookie +
    "=" +
    value +
    "; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=" +
    Math.max(0, Math.floor((expires - Date.now()) / 1000))
  );
}

// One extra credential for a synthetic tester. OPEN → PAUSED and the first
// MANUAL → DERIVED transition each advance the SQL version once but do not
// cancel an existing invitation. CLOSE denies all requests immediately. Any
// subsequent reopening advances the generation and requires fresh passes.
function generation(
  config: Pick<PortalConfig, "attendanceMode" | "availability" | "version">,
) {
  return (
    config.version -
    Number(config.attendanceMode === "DERIVED") -
    Number(config.availability === "PAUSED")
  );
}

export function prepareController(
  pool: TransactionPool,
  release: PilotRelease,
  key: string,
) {
  return async (user: AuthenticatedUser, event: string, input: unknown) => {
    const body = record(input, ["acknowledgeSynthetic"]);
    if (!user?.sessionId || body.acknowledgeSynthetic !== true)
      throw new PortalError(403, "EXPLICIT_APPROVAL_REQUIRED");
    const id = user.sessionId;
    try {
      return await inTransaction(pool, async (tx) => {
        const found = await tx.query(
          `SELECT 1 FROM public.session s
          JOIN public."user" u ON u.id=s."userId"
          JOIN public.event_member m ON m.user_id=u.id JOIN public.event e ON e.id=m.event_id
          WHERE e.id=$1 AND e.archived_at IS NULL AND s.id=$2 AND u.id=$3 AND u.active AND u."emailVerified"
            AND m.active AND m.deactivated_at IS NULL AND m.access_role='ORGANIZER' AND s."expiresAt">clock_timestamp()
          FOR SHARE OF s,u,m,e`,
          [businessId(event), id, user.id],
        );
        if (found.rows.length !== 1)
          throw new PortalError(403, "ORGANIZER_REQUIRED");
        return issueWindow(release, key, id);
      });
    } catch (error) {
      return safeDatabaseFailure(error);
    }
  };
}

// No trusted chain of proxy addresses is assumed. The SQL windows cover all
// networks together. This early, process-local ceiling also bounds invalid
// requests, before acquiring any lease. It is not the durable quota.
export function admission(
  maxActive: number,
  perMinute: number,
  maxWaiting = 0,
  waitMs = 1800,
) {
  const samples: number[] = [];
  const waiting = new Set<() => void>();
  let active = 0;
  const full = () => new PortalError(429, "RATE_LIMITED", 1);
  return async function run<T>(work: () => Promise<T>, waitForRead = false) {
    const now = performance.now();
    while (samples.length && samples[0]! <= now - 60000) samples.shift();
    if (samples.length >= perMinute)
      throw new PortalError(
        429,
        "RATE_LIMITED",
        Math.max(1, Math.ceil((samples[0]! + 60000 - now) / 1000)),
      );
    // Only read requests may wait, with no lease or transaction held.
    // Charge admission once. A queued read gets the same authority checks
    // at execution time. Never defer or automatically retry a command.
    if (active >= maxActive) {
      if (!waitForRead || waiting.size >= maxWaiting) throw full();
      samples.push(now);
      await new Promise<void>((grant, reject) => {
        const advance = () => {
          clearTimeout(timer);
          waiting.delete(advance);
          grant();
        };
        const timer = setTimeout(() => {
          waiting.delete(advance);
          reject(full());
        }, waitMs);
        waiting.add(advance);
      });
    } else {
      samples.push(now);
      active++;
    }
    try {
      return await work();
    } finally {
      const advance = waiting.values().next().value;
      if (advance) advance();
      else active--;
    }
  };
}

interface Pass {
  event: string;
  ticket: string;
  slot: string;
  expires: number;
  generation: number;
  returning: boolean;
}
export interface PilotScope {
  readonly guard: PortalGuard;
  readonly issued: number;
  readonly binding: string;
  readonly pass?: Pass;
  readonly alias?: string;
  digest(kind: CredentialKind, event: string, value: unknown): string;
}

export function createHostedPilot(
  pool: TransactionPool,
  release: PilotRelease,
  key: string,
) {
  const lease = readWindow(release, key);
  if (!lease || STAGING.offline || release.origin !== STAGING.origin)
    throw unsupported();
  const { context, digest, issued, expires } = lease;
  const repo = createPortalRepository(pool);
  const mac = (event: string, text: string) =>
    privateIdentifier(
      key,
      "portal-invite-v1",
      JSON.stringify([release.window, event, text]),
    );
  function clock(until = expires) {
    const now = Date.now();
    if (now < issued || now >= expires) throw inactive();
    if (now >= until) throw invalid();
  }

  // The issuer's revocable Better Auth session is the emergency stop shared
  // by every instance. Never read or transmit session tokens. The row locks
  // order sign-out and already-started portal operations. New sessions cannot
  // re-enable a previous authorization, even after restart.
  const global: PortalGuard = {
    async check(tx) {
      clock();
      const found = await tx.query(
        `SELECT 1 FROM public.session s JOIN public."user" u ON u.id=s."userId"
        WHERE u.active AND u."emailVerified" AND s."expiresAt">clock_timestamp()
        AND encode(sha256(convert_to($1::text || s.id,'UTF8')),'hex')=$2
        AND EXISTS(SELECT 1 FROM public.event_member m JOIN public.event e ON e.id=m.event_id
          WHERE m.user_id=u.id AND m.active AND m.deactivated_at IS NULL AND m.access_role='ORGANIZER' AND e.archived_at IS NULL)
        AND clock_timestamp()>=to_timestamp($3::double precision/1000)
        AND clock_timestamp()<to_timestamp($4::double precision/1000)
        FOR SHARE OF s,u`,
        [context, digest, issued, expires],
      );
      if (found.rows.length !== 1) throw inactive();
    },
    async finish(tx) {
      await global.check(tx);
    },
  };

  function scope(pass?: Pass): PilotScope {
    const guard: PortalGuard = !pass
      ? global
      : {
          async check(tx) {
            clock(pass.expires);
            await global.check(tx);
            const event = await tx.query(
              "SELECT id FROM public.event WHERE id=$1 AND archived_at IS NULL FOR UPDATE",
              [pass.event],
            );
            if (event.rows.length !== 1) throw invalid();
            const source = await repo.source(pass.event, undefined, tx);
            if (
              !source?.state?.publicEntryEnabled ||
              source.state.config.availability === "CLOSED" ||
              generation(source.state.config) !== pass.generation ||
              !scopeCurrent(source, true)
            )
              throw invalid();
          },
          async finish(tx) {
            await global.finish(tx);
            clock(pass.expires);
          },
        };
    return Object.freeze({
      guard,
      issued,
      binding: digest,
      ...(pass ? { pass, alias: syntheticAlias(pass.slot) } : {}),
      digest(kind: CredentialKind, event: string, value: unknown) {
        if (!pass || event !== pass.event) throw invalid();
        const raw = credentialDigest(kind, event, value);
        // The separate personal code can be used again with a fresh organizer
        // pass for this same registration. Sessions cannot cross passes.
        return privateIdentifier(
          key,
          "portal-credential-v1",
          JSON.stringify([
            kind,
            event,
            pass.slot,
            kind === "SESSION" ? pass.ticket : null,
            raw,
          ]),
        );
      },
    });
  }

  function authorize(event: string, value: unknown): PilotScope {
    clock();
    if (typeof value !== "string" || value.length > 180) throw invalid();
    const parts =
      /^([NR])\.([a-f0-9]{32})\.([1-9]\d{0,9})\.([1-9]\d{12})\.([a-f0-9]{64})$/.exec(
        value,
      );
    if (!parts || !matchesMac(mac(event, value.slice(0, -65)), parts[5]!))
      throw invalid();
    const until = Number(parts[4]);
    if (until > expires) throw invalid();
    clock(until);
    const slot = parts[2]!.replace(
      /^(.{8})(.{4})(.{4})(.{4})(.{12})$/,
      "$1-$2-$3-$4-$5",
    );
    return scope({
      event,
      slot,
      ticket: value,
      expires: until,
      generation: Number(parts[3]),
      returning: parts[1] === "R",
    });
  }

  const admin = scope();
  const adminPool = guardedPortalPool(pool, global);
  async function invite(
    user: AuthenticatedUser,
    event: string,
    input: unknown,
  ) {
    const b = record(input, [
      "expectedConfigVersion",
      "acknowledgeSynthetic",
      "requestId",
    ]);
    if (b.acknowledgeSynthetic !== true || !user?.sessionId)
      throw new PortalError(403, "EXPLICIT_APPROVAL_REQUIRED");
    const expected = revision(b.expectedConfigVersion);
    const returning = b.requestId !== null;
    const slot = returning ? businessId(b.requestId) : randomUUID();
    try {
      return await portalTransaction(adminPool, async (tx) => {
        const { source } = await lockedSource(tx, repo, event, user.id);
        const state = source.state;
        if (
          !state?.publicEntryEnabled ||
          !scopeCurrent(source, true) ||
          state.config.version !== expected ||
          state.config.availability === "CLOSED" ||
          (!returning && state.config.availability !== "OPEN")
        )
          throw new PortalError(409, "STALE_CONFIG");
        if (returning) {
          const result = (
            await tx.query(
              `SELECT budograph_private.portal_management_detail($1,$2,$3,NULL)->'item' AS item`,
              [event, user.id, slot],
            )
          ).rows[0] as
            | {
                item?: {
                  id: string;
                  workflow: string;
                  declaration?: { displayName?: string };
                };
              }
            | undefined;
          if (
            !result?.item ||
            result.item.id !== slot ||
            result.item.workflow === "DRAFT" ||
            result.item.declaration?.displayName !== syntheticAlias(slot)
          )
            throw inactive();
        }
        const until = Math.min(expires, Date.now() + 2 * 60 * 60 * 1000);
        const text = [
          returning ? "R" : "N",
          slot.replaceAll("-", ""),
          generation(state.config),
          until,
        ].join(".");
        return {
          pass: text + "." + mac(event, text),
          expiresAt: new Date(until).toISOString(),
        };
      });
    } catch (error) {
      return safeDatabaseFailure(error);
    }
  }
  async function redeem(event: string, input: unknown) {
    const { pass } = authorize(event, record(input, ["pass"]).pass);
    if (!pass) throw invalid();
    const credential = scope(pass);
    try {
      const authorized = createPortalRepository(
        guardedPortalPool(pool, credential.guard),
      );
      await createPortalControls(authorized, key).organizerRead(event);
    } catch (error) {
      return safeDatabaseFailure(error);
    }
    return testerHeader(pass.ticket, pass.expires);
  }
  return {
    admin,
    authorize,
    invite,
    redeem,
    clock,
    expires,
    participant: admission(2, 240, 12),
    organizer: admission(3, 240),
    emergency: admission(1, 30),
  };
}

export function syntheticAlias(slot: string) {
  return "Aikido " + slot.replaceAll("-", "").slice(0, 10).toUpperCase();
}
export type HostedPilot = ReturnType<typeof createHostedPilot>;
