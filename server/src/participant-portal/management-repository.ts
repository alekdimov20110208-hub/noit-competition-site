// SPDX-License-Identifier: GPL-3.0-only
import type { TransactionPool } from "../db/transaction.ts";
import { portalTransaction as inTransaction } from "./transaction.ts";
import { TransactionOutcomeUnknownError } from "../db/transaction.ts";
import { PortalError } from "./contracts.ts";
import { requireOperationalProfile, safeDatabaseFailure } from "./repository.ts";
import { lifecycleContext } from "./lifecycle-repository.ts";
import type { LifecycleSource } from "./native-validation.ts";
import type { ManagementSnapshot, ReviewCandidate, ReviewAction } from "./management.ts";

export interface ReviewBatchItem {
  id: string; fingerprint: string; groupId: string | null; personId: string | null; distinctPersonAcknowledged: boolean;
}
export interface ReviewReceipt {
  outcome: "UNKNOWN" | "COMMITTED"; operationKey?: string; intentFingerprint?: string;
  effect?: { batchId: string; action: ReviewAction; count: number };
  results?: { requestId: string; revision: number; requestVersion: number; action: ReviewAction; outcome: "APPLIED" }[];
}
export interface ManagementContext {
  snapshot: ManagementSnapshot;
  operationalQueue(): Promise<LifecycleSource | null>;
  detail(requestId: string, revision: number | null): Promise<Record<string, unknown>>;
  receipt(key: string): Promise<ReviewReceipt>;
  hashes(candidates: ReviewCandidate[]): Promise<Map<string, string>>;
  execute(key: string, fingerprint: string, action: ReviewAction, items: ReviewBatchItem[]): Promise<ReviewReceipt>;
}
export function createManagementRepository(pool: TransactionPool) {
  async function withSnapshot<T>(eventId: string, userId: string, work: (context: ManagementContext) => Promise<T>): Promise<T> {
    try {
      return await inTransaction(pool, async tx => {
        await tx.query("SET LOCAL lock_timeout='2s'"); await tx.query("SET LOCAL statement_timeout='5s'");
        const call = async <V>(sql: string, values: unknown[]): Promise<V> => {
          const row = (await tx.query(sql,values)).rows[0] as { result?: V } | undefined;
          if (!row || row.result === undefined || row.result === null) throw new PortalError(503,"CONTROLS_UNAVAILABLE");
          return row.result;
        };
        // The narrow definer acquires Event then current member/user locks.
        const snapshot = await call<ManagementSnapshot>("SELECT budograph_private.portal_management_snapshot($1::uuid,$2::text) result",[eventId,userId]);
        if (snapshot.eventId !== eventId || typeof snapshot.memberId !== "string" || !Array.isArray(snapshot.items) || snapshot.items.length > 200)
          throw new PortalError(503,"CONTROLS_UNAVAILABLE");
        await requireOperationalProfile(tx, eventId);
        return work({ snapshot,
          async operationalQueue() {
            // Read only after the management snapshot has locked this Event and member.
            const mode = await call<string>(
              "SELECT attendance_mode AS result FROM public.portal_event_state WHERE event_id=$1", [eventId]);
            if (mode === "MANUAL") return null;
            if (mode !== "DERIVED") throw new PortalError(503,"CONTROLS_UNAVAILABLE");
            return lifecycleContext(tx,eventId,userId).source();
          },
          detail: (requestId, revision) => call("SELECT budograph_private.portal_management_detail($1::uuid,$2::text,$3::uuid,$4::integer) result",[eventId,userId,requestId,revision]),
          receipt: key => call("SELECT budograph_private.portal_review_receipt($1::uuid,$2::text,$3::uuid) result",[eventId,userId,key]),
          async hashes(candidates) {
            // Only trusted SQL facts plus explicit choices are hashed; never caller facts.
            const rows = (await tx.query("SELECT value->>'id' id,encode(sha256(convert_to((value-'fingerprint')::text,'UTF8')),'hex') fingerprint FROM jsonb_array_elements($1::jsonb)",[JSON.stringify(candidates)])).rows as { id: string; fingerprint: string }[];
            if (rows.length !== candidates.length || rows.some(r => !/^[a-f0-9]{64}$/.test(r.fingerprint))) throw new PortalError(503,"CONTROLS_UNAVAILABLE");
            return new Map(rows.map(r => [r.id,r.fingerprint]));
          },
          execute: (key,fingerprint,action,items) => call("SELECT budograph_private.portal_review_batch($1::uuid,$2::text,$3::uuid,$4::text,$5::text,$6::jsonb) result",[eventId,userId,key,fingerprint,action,JSON.stringify(items)]),
        });
      });
    } catch (e) {
      if (e instanceof TransactionOutcomeUnknownError) throw new PortalError(503,"OUTCOME_UNKNOWN");
      if ((e as { code?: string })?.code === "55P03") throw new PortalError(409,"REVIEW_CONFLICT");
      return safeDatabaseFailure(e);
    }
  }
  return { withSnapshot };
}
