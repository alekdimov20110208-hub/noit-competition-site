// SPDX-License-Identifier: GPL-3.0-only
import { AsyncLocalStorage } from "node:async_hooks";
import type { AuthenticatedUser } from "../auth/session.ts";
import type { TransactionDatabase } from "../db/transaction.ts";
import { privateIdentifier } from "../operations/crypto.ts";
import { STAGING } from "../staging/target.ts";
import { PortalError } from "./contracts.ts";
import { credentialDigest, type CredentialKind } from "./access.ts";
import type { PortalRelease } from "./profile.ts";
import type { PortalGuard } from "./transaction.ts";

// The approved notice is part of the immutable 0022 admission contract.
// Only the server can introduce this edition on a new configuration.
// Preflight checks both existing and historical notices before installation.
// This is a format discriminator, never a credential or proof of consent.
export const hostedNotice = "BudoGraph · 18+ · v1 | ";
export function currentContract(notice: string | null | undefined) {
  return (
    typeof notice === "string" &&
    notice.startsWith(hostedNotice) &&
    notice.slice(hostedNotice.length).trim().length > 0
  );
}

type Context = {
  event: string;
  actor: AuthenticatedUser | null;
  intent: "read" | "write" | "stop" | "intake" | "start";
};

const unavailable = () => new PortalError(404, "NOT_FOUND");
const denied = () => new PortalError(403, "ORGANIZER_REQUIRED");
const historical = () => new PortalError(409, "HISTORICAL_READ_ONLY");

async function state(tx: TransactionDatabase, event: string) {
  // The event lock precedes this *separate* statement, so a preceding
  // transaction cannot change the active contract underneath a command.
  const row = (
    await tx.query(
      `SELECT public_entry_enabled AS exposed, public_info->>'noticeText' AS notice,
       block_end_at>clock_timestamp() AS accepting, availability,
       registration_contract_id IS NOT NULL AND (discipline_key='aikido' OR (discipline_key IN ('karate','boxing','bjj') AND field_policy->'sport' @> '{"version":1,"profileVersion":1}'::jsonb))
       AND field_policy @> '{"contactEmail":false,"experienceText":false,"personalEquipment":false}'::jsonb AS supported
     FROM public.portal_event_state WHERE event_id=$1`,
      [event],
    )
  ).rows[0] as
    | {
        exposed: boolean;
        accepting: boolean;
        availability: string;
        notice: string | null;
        supported: boolean;
      }
    | undefined;
  return (
    row && {
      availability: row.availability,
      exposed: row.exposed,
      accepting: row.accepting,
      current: row.supported === true && currentContract(row.notice),
    }
  );
}

async function active(
  tx: TransactionDatabase,
  actor: AuthenticatedUser,
  event: string,
) {
  if (!actor.sessionId) throw denied();
  const found = await tx.query(
    `SELECT 1 FROM public.session s
      JOIN public."user" u ON u.id=s."userId"
      JOIN public.event_member m ON m.user_id=u.id
      WHERE m.event_id=$1 AND s.id=$2 AND u.id=$3 AND u.active AND u."emailVerified"
        AND m.active AND m.deactivated_at IS NULL AND m.access_role='ORGANIZER'
        AND s."expiresAt">clock_timestamp() FOR SHARE OF s,u,m`,
    [event, actor.sessionId, actor.id],
  );
  if (found.rows.length !== 1) throw denied();
}

export function createHostedPortal(release: PortalRelease, key: string) {
  if (
    release.mode !== "D3_PERMANENT" ||
    STAGING.offline ||
    release.origin !== STAGING.origin
  )
    throw new PortalError(503, "CONTROLS_UNAVAILABLE");
  const contexts = new AsyncLocalStorage<Context>();
  function context() {
    const scope = contexts.getStore();
    if (!scope) throw new PortalError(503, "CONTROLS_UNAVAILABLE");
    return scope;
  }
  const guard: PortalGuard = {
    async check(tx) {
      const { event, actor, intent } = context();
      const locked = await tx.query(
        "SELECT id FROM public.event WHERE id=$1 AND archived_at IS NULL FOR UPDATE",
        [event],
      );
      if (locked.rows.length !== 1) throw actor ? denied() : unavailable();
      if (actor) await active(tx, actor, event);
      const config = await state(tx, event);
      if (!actor) {
        if (!config?.current || !config.exposed) throw unavailable();
        // Refused starts on a paused or closed link must not spend any
        // admission budget for a later reopening. SQL still enforces the version.
        if (intent === "start" && config.availability !== "OPEN")
          throw new PortalError(
            409,
            config.availability === "PAUSED"
              ? "REGISTRATION_PAUSED"
              : "REGISTRATION_CLOSED",
          );
        if ((intent === "intake" || intent === "start") && !config.accepting)
          throw new PortalError(409, "REGISTRATION_CLOSED");
      } else if (config && !config.current && intent === "write")
        throw historical();
    },
    async finish(tx) {
      const { event, actor } = context();
      if (actor) await active(tx, actor, event);
    },
  };
  return Object.freeze({
    origin: release.origin,
    // Short-lived organizer previews stay release-bound. Personal credentials
    // survive legitimate restarts and subsequent builds of this protocol.
    binding: privateIdentifier(
      key,
      "portal-preview-d3-v2",
      JSON.stringify([release.commit, release.source]),
    ),
    guard,
    run<T>(request: Context, work: () => Promise<T>) {
      return contexts.run(Object.freeze(request), work);
    },
    // A duplicate POST can never obtain another request or a second copy
    // of its secret. The operation key is not a bearer credential.
    requestId(event: string, keyId: string) {
      const current = context();
      if (
        current.actor ||
        current.event !== event ||
        current.intent !== "start"
      )
        throw unavailable();
      const hex = privateIdentifier(
        key,
        "portal-start-d3-v2",
        JSON.stringify([event, keyId]),
      );
      const bytes = Buffer.from(hex.slice(0, 32), "hex");
      bytes[6] = (bytes[6]! & 15) | 64;
      bytes[8] = (bytes[8]! & 63) | 128;
      return bytes
        .toString("hex")
        .replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5");
    },
    digest(kind: CredentialKind, event: string, value: unknown) {
      const current = context();
      if (current.actor || event !== current.event) throw unavailable();
      return privateIdentifier(
        key,
        "portal-personal-d3-v2",
        JSON.stringify([kind, event, credentialDigest(kind, event, value)]),
      );
    },
    // The seminar service already holds the event and organizer locks.
    async restoration(tx: TransactionDatabase, event: string) {
      if (!(await state(tx, event))?.current) throw historical();
    },
    participant: admission(2, 240, 12),
    organizer: admission(3, 240),
    emergencyAuth: admission(2, 120),
    emergency: admission(1, 30),
  });
}

export type HostedPortal = ReturnType<typeof createHostedPortal>;

// No trusted chain of proxy addresses is assumed. The durable SQL limits cover all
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
