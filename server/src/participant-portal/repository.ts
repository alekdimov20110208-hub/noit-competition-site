// SPDX-License-Identifier: GPL-3.0-only
import type { TransactionPool, TransactionDatabase } from "../db/transaction.ts";
import { portalTransaction as inTransaction, hasGuard } from "./transaction.ts";
import { TransactionOutcomeUnknownError } from "../db/transaction.ts";
import type { EventSource, PublicInfo, GroupDisplay } from "./public-config.ts";
import type { PortalConfig } from "./model.ts";
import { PortalError } from "./contracts.ts";

export interface PortalState {
  config: PortalConfig; publicEntryEnabled: boolean; sourceEventVersion: number | null;
  sourceProgramRevision: number | null; publicInfo: PublicInfo | null; groupDisplay: GroupDisplay[] | null;
}
export interface PortalSource { event: EventSource; state: PortalState | null }
const procedures = {
  configure: "portal_configure($1::uuid,$2::text,$3::integer,$4::integer,$5::integer,$6::jsonb,$7::jsonb,$8::jsonb,$9::uuid,$10::text)",
  availability: "portal_set_availability($1::uuid,$2::text,$3::integer,$4::text,$5::uuid,$6::text)",
  start: "portal_start($1::uuid,$2::integer,$3::uuid,$4::uuid,$5::text,$6::uuid,$7::text)",
  exchange: "portal_exchange($1::uuid,$2::text,$3::uuid,$4::text)",
  refresh: "portal_refresh($1::uuid,$2::text,$3::integer,$4::uuid,$5::text)",
  logout: "portal_logout($1::uuid,$2::text,$3::uuid,$4::text)",
  change: "portal_submit_change($1::uuid,$2::text,$3::text,$4::integer,$5::integer,$6::integer,$7::jsonb,$8::uuid,$9::text)",
  submit: "portal_submit_initial($1::uuid,$2::text,$3::integer,$4::integer,$5::jsonb,$6::boolean,$7::uuid,$8::text)",
  revoke: "portal_revoke_request_access($1::uuid,$2::text,$3::uuid,$4::integer,$5::uuid,$6::text)",
  self: "portal_self($1::uuid,$2::text)",
  operation: "portal_operation($1::uuid,$2::text,$3::text,$4::text,$5::uuid)",
} as const;
const knownCodes = new Set(["ACCESS_UNAVAILABLE", "ORGANIZER_REQUIRED", "NOT_FOUND", "INVALID_INPUT", "UNSUPPORTED_CONFIGURATION",
  "STALE_CONFIG", "STALE_REQUEST", "STALE_SESSION", "STALE_ACCESS", "CONFIG_REFRESH_REQUIRED", "REVISION_EXHAUSTED",
  "IDEMPOTENCY_CONFLICT", "REGISTRATION_PAUSED", "REGISTRATION_CLOSED", "REQUEST_LIMIT_REACHED", "SESSION_LIMIT_REACHED",
  "CHANGE_PENDING", "INCOMPATIBLE_GROUP", "CONTROLS_UNAVAILABLE", "RECONCILIATION_REQUIRED", "ROSTER_LIMIT",
  "PARTICIPATION_INCONSISTENT", "STALE_SOURCE", "STALE_REVIEW", "CONTRACT_UNPROVEN", "DUPLICATE_REVIEW_REQUIRED", "DERIVED_WRITER_BLOCKED", "INVALID_RESOURCE_DELTA", "RESTORATION_NOT_REQUIRED", "NATIVE_GATE_INCONSISTENT", "LEGACY_NATIVE_PROVENANCE_UNPROVEN", "NATIVE_INPUT_UNAVAILABLE", "NATIVE_CONFLICT", "NATIVE_REVALIDATION_REQUIRED", "PUBLICATION_BLOCKED", "CONFLICT_APPROVAL_REQUIRED", "STALE_PERSON", "INVALID_TRANSITION", "KNOWN_DUPLICATE", "ACCESS_EXPIRED", "WITHDRAWAL_REMOVAL_REQUIRED"]);
export function safeDatabaseFailure(error: unknown): never {
  if (error instanceof PortalError) throw error;
  if (error instanceof TransactionOutcomeUnknownError) throw new PortalError(503, "OUTCOME_UNKNOWN");
  const e = error as { code?: string; message?: string; detail?: string } | null;
  if (e?.code === "P0021" && e.message && knownCodes.has(e.message) && [400,401,403,404,409,503].includes(Number(e.detail)))
    throw new PortalError(Number(e.detail), e.message);
  if (e?.code?.startsWith("22") || e?.code === "23514") throw new PortalError(400, "INVALID_INPUT");
  throw new PortalError(503, "CONTROLS_UNAVAILABLE");
}

export function createPortalRepository(pool: TransactionPool) {
  async function query(text: string, values: unknown[]) {
    // Independent rate charges are also portal writes. The controller must
    // still be active when the quota is debited, including after a restart.
    if (hasGuard(pool)) {
      try { return await inTransaction(pool, tx => tx.query(text, values)); }
      catch (error) { return safeDatabaseFailure(error); }
    }
    const client = await pool.connect().catch(safeDatabaseFailure);
    try { return await client.query(text, values); }
    catch (error) { return safeDatabaseFailure(error); }
    finally { client.release(); }
  }
  async function call<T>(procedure: keyof typeof procedures, values: unknown[], write = true, before?: (tx:TransactionDatabase)=>Promise<void>): Promise<T> {
    const execute = async (tx: TransactionDatabase) => {
      if (before) await before(tx);
      const row = (await tx.query(`SELECT budograph_private.${procedures[procedure]} AS result`, values)).rows[0] as { result?: T } | undefined;
      if (!row || row.result === undefined) throw new PortalError(503, "CONTROLS_UNAVAILABLE");
      return row.result;
    };
    try { return (write || hasGuard(pool)) ? await inTransaction(pool, execute) : await execute({ query }); }
    catch (error) {
      if(procedure === "start" && hasGuard(pool) && (error as {code?:string})?.code === "23505")
        throw new PortalError(409,"PASS_ALREADY_USED");
      return safeDatabaseFailure(error);
    }
  }
  async function source(eventId: string, organizerUserId?: string, tx?: TransactionDatabase): Promise<PortalSource | null> {
    if (!tx && hasGuard(pool)) {
      try { return await inTransaction(pool, db => source(eventId,organizerUserId,db)); }
      catch (error) { return safeDatabaseFailure(error); }
    }
    const row = (await (tx ?? { query }).query(`SELECT jsonb_build_object('id',e.id,'name',e.name,'startDate',to_char(e.start_date,'YYYY-MM-DD'),
      'endDate',to_char(e.end_date,'YYYY-MM-DD'),'timeZone',e.timezone,'version',e.version,'archived',e.archived_at IS NOT NULL,
      'registrationAvailable',((e.end_date+1)::timestamp AT TIME ZONE e.timezone)+interval '168 hours'>clock_timestamp(),
      'programRevision',p.revision,'program',p.document) event,
      CASE WHEN s.event_id IS NULL THEN NULL ELSE jsonb_build_object('config',jsonb_build_object('eventId',s.event_id,'version',s.config_version,
      'availability',s.availability,'attendanceMode',s.attendance_mode,'block',jsonb_build_object('id',s.block_id,'startAt',s.block_start_at,'endAt',s.block_end_at,'label',s.block_label),
      'allowedGroupIds',s.allowed_group_ids,'fieldPolicy',s.field_policy,'disciplineKey',s.discipline_key),'publicEntryEnabled',s.public_entry_enabled,
      'sourceEventVersion',s.source_event_version,'sourceProgramRevision',s.source_program_revision,'publicInfo',s.public_info,'groupDisplay',s.group_display) END state
      FROM public.event e JOIN public.seminar_program p ON p.event_id=e.id LEFT JOIN public.portal_event_state s ON s.event_id=e.id
      WHERE e.id=$1 AND ($2::text IS NULL OR EXISTS(SELECT 1 FROM public.event_member m JOIN public."user" u ON u.id=m.user_id
       WHERE m.event_id=e.id AND m.user_id=$2 AND m.active AND m.deactivated_at IS NULL AND m.access_role='ORGANIZER' AND u.active))`,
      [eventId, organizerUserId ?? null])).rows[0] as PortalSource | undefined;
    if (!row) return null;
    // PostgreSQL JSON timestamps use offsets; B1 requires canonical UTC instants.
    if (row.state) {
      const c = row.state.config;
      row.state.config = { ...c, block: { ...c.block,
        startAt: new Date(c.block.startAt).toISOString(), endAt: new Date(c.block.endAt).toISOString() } };
    }
    return row;
  }
  return { call, source, query };
}
export type PortalRepository = ReturnType<typeof createPortalRepository>;
