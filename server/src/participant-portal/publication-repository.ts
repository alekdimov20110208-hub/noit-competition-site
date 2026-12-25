// SPDX-License-Identifier: GPL-3.0-only
import { portalTransaction as inTransaction } from "./transaction.ts";
import { TransactionOutcomeUnknownError, type TransactionDatabase, type TransactionPool } from "../db/transaction.ts";
import { PortalError } from "./contracts.ts";
import { requireOperationalProfile } from "./repository.ts";
import { lifecycleFailure } from "./lifecycle-repository.ts";
import type { LifecycleSource } from "./native-validation.ts";
import type { PublicationCandidate, PublicationHead, PreviewContext } from "./publication.ts";
import type { ApprovedPublication, VerifiedParticipant } from "./personal-schedule.ts";

export interface PublicationActor { userId: string; sessionId: string }
export interface PublicationFacts {
  source: LifecycleSource; head: PublicationHead; basisDigest: string;
}
export interface PreviewFacts extends PublicationFacts { organizer: PreviewContext["organizer"] }
type OwnFacts = (PublicationFacts & { participant: VerifiedParticipant; approval: ApprovedPublication }) |
  { hidden: "STALE" | "NO_PUBLICATION" | "SUSPENDED" | "WITHDRAWAL_PENDING" };
export type PublicationEffect = {
  action: "PUBLISH" | "SUSPEND"; state: "ACTIVE" | "SUSPENDED";
  revision: number; epoch: number; versionId: string;
};
export type Receipt = { outcome: "UNKNOWN" } |
  { outcome: "COMMITTED"; operationKey: string; fingerprint: string; effect: PublicationEffect };

async function row<T>(tx: TransactionDatabase, sql: string, values: unknown[]): Promise<T> {
  const result = await tx.query(sql,values);
  const value = (result.rows[0] as { result?: T } | undefined)?.result;
  if (result.rows.length !== 1 || !value) throw new PortalError(503,"CONTROLS_UNAVAILABLE");
  return value;
}

function organizerContext(tx: TransactionDatabase, event: string, actor: PublicationActor) {
  const scope = [event,actor.userId,actor.sessionId];
  return {
    state: () => row<{ head: PublicationHead; fresh: boolean }>(tx,
      "SELECT budograph_private.portal_publication_context($1::uuid,$2::text,$3::text,false) result",scope),
    preview: async () => {
      const facts = await row<PreviewFacts>(tx,
        "SELECT budograph_private.portal_publication_context($1::uuid,$2::text,$3::text,true) result",scope);
      await requireOperationalProfile(tx,event,facts.source);
      return facts;
    },
    receipt: (key:string) => row<Receipt>(tx,
      "SELECT budograph_private.portal_publication_receipt($1::uuid,$2::text,$3::text,$4::uuid) result",[...scope,key]),
    commit: (key:string, fingerprint:string, action:PublicationEffect["action"], head:PublicationHead,
      reason:string|null, candidate:PublicationCandidate|null) => row<Receipt>(tx,
      "SELECT budograph_private.portal_publication_commit($1::uuid,$2::text,$3::text,$4::uuid,$5::text,$6::text,$7::jsonb,true,$8::text,$9::jsonb) result",
      [...scope,key,fingerprint,action,JSON.stringify(head),reason,candidate && JSON.stringify(candidate)]),
  };
}
export function createPublicationRepository(pool: TransactionPool) {
  return {
    async organizer<T>(event:string, actor:PublicationActor, work:(ctx:ReturnType<typeof organizerContext>)=>Promise<T>) {
      try { return await inTransaction(pool,tx => work(organizerContext(tx,event,actor))); }
      catch (error) {
        if (error instanceof TransactionOutcomeUnknownError) throw error;
        return lifecycleFailure(error);
      }
    },
    async own(event:string, sessionHash:string) {
      try {
        return await inTransaction(pool,async tx => {
          const facts = await row<OwnFacts>(tx,
            "SELECT budograph_private.portal_publication_self($1::uuid,$2::text) result",[event,sessionHash]);
          if (!("hidden" in facts)) {
            try { await requireOperationalProfile(tx,event,facts.source); }
            catch (error) {
              if (error instanceof PortalError && error.code === "UNSUPPORTED_CONFIGURATION")
                return { hidden: "STALE" } as const;
              throw error;
            }
          }
          return facts;
        });
      } catch (error) { return lifecycleFailure(error); }
    },
  };
}
