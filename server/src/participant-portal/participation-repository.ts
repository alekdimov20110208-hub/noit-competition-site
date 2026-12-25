// SPDX-License-Identifier: GPL-3.0-only
import { portalTransaction as inTransaction } from "./transaction.ts";
import { TransactionOutcomeUnknownError, type TransactionPool } from "../db/transaction.ts";
import { PortalError } from "./contracts.ts";
import { requireOperationalProfile, safeDatabaseFailure } from "./repository.ts";
import type { ParticipationSource } from "./native-validation.ts";

export interface ParticipationReceipt {
  outcome: "UNKNOWN" | "COMMITTED"; operationKey?: string; intentFingerprint?: string;
  effect?: {active:number;counts:{groupId:string;count:number}[];uniqueEdges:number;
    programRevision:number;attendanceEpoch:number;sourceDigest:string};
}
export function createParticipationRepository(pool:TransactionPool) {
  async function transaction<T>(event:string,user:string,work:(ctx:{
    source():Promise<ParticipationSource>;receipt(key:string):Promise<ParticipationReceipt>;
    execute(key:string,fingerprint:string,digest:string,counts:readonly {groupId:string;count:number}[],complete:boolean,discrepancies:boolean):Promise<ParticipationReceipt>;
  })=>Promise<T>) {
    try {
      return await inTransaction(pool,async tx=>{
        const call=async <V>(sql:string,args:unknown[]):Promise<V>=>{
          const row=(await tx.query(sql,args)).rows[0] as {result?:V}|undefined;
          if(!row || row.result===undefined || row.result===null)throw new PortalError(503,"CONTROLS_UNAVAILABLE");
          return row.result;
        };
        // Each entry point locks Event and CURRENT user/member. A commit/recovery
        // caller checks receipt before asking for a new-operation source snapshot.
        return work({
          source:async()=>{
            const source=await call<ParticipationSource>("SELECT budograph_private.portal_participation_snapshot($1::uuid,$2::text) result",[event,user]);
            await requireOperationalProfile(tx,event,source);
            return source;
          },
          receipt:key=>call("SELECT budograph_private.portal_cutover_receipt($1::uuid,$2::text,$3::uuid) result",[event,user,key]),
          execute:(key,fingerprint,digest,counts,complete,discrepancies)=>call(
            "SELECT budograph_private.portal_cutover($1::uuid,$2::text,$3::uuid,$4::text,$5::text,$6::jsonb,$7::boolean,$8::boolean) result",
            [event,user,key,fingerprint,digest,JSON.stringify(counts),complete,discrepancies]),
        });
      });
    } catch(e) {
      if(e instanceof TransactionOutcomeUnknownError)throw new PortalError(503,"OUTCOME_UNKNOWN");
      if((e as {code?:string})?.code==="55P03" || (e as {code?:string})?.code==="40P01")throw new PortalError(409,"REVIEW_CONFLICT");
      return safeDatabaseFailure(e);
    }
  }
  return {transaction};
}
