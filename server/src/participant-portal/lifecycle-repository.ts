// SPDX-License-Identifier: GPL-3.0-only
import { portalTransaction as inTransaction } from "./transaction.ts";
import {type TransactionPool,type TransactionDatabase } from "../db/transaction.ts";
import { PortalError } from "./contracts.ts";
import { requireOperationalProfile, safeDatabaseFailure } from "./repository.ts";
import type { LifecycleSource,LifecycleChoice,NativeProof,ResourceKind,ResourceAction,LifecycleAction } from "./native-validation.ts";
export interface LifecycleEffect {
 action:LifecycleAction|ResourceAction;requestId?:string;revision?:number;requestVersion?:number;
 active:number;counts:{groupId:string;count:number}[];uniqueEdges:number;programRevision:number;attendanceEpoch:number;
 nativeState:"VALID"|"CONFLICTED"|"STALE";sourceDigest:string;nativeDigest?:string;collection?:ResourceKind;entityId?:string;
}
export interface LifecycleReceipt {outcome:"UNKNOWN"|"COMMITTED";operationKey?:string;intentFingerprint?:string;effect?:LifecycleEffect}
export interface LifecycleContext {
 source():Promise<LifecycleSource>;
 receipt(key:string):Promise<LifecycleReceipt>;
 execute(key:string,fingerprint:string,digest:string,choice:LifecycleChoice,counts:readonly {groupId:string;count:number}[],proof:NativeProof|null,conflictApproved:boolean):Promise<LifecycleReceipt>;
 resource(key:string,fingerprint:string,digest:string,kind:ResourceKind,entityId:string,action:ResourceAction,expected:number,value:unknown,proof:NativeProof):Promise<LifecycleReceipt>;
}
export function lifecycleContext(tx:TransactionDatabase,event:string,user:string):LifecycleContext {
 async function call<T>(sql:string,args:unknown[]):Promise<T>{
  const row=(await tx.query(sql,args)).rows[0] as {result?:T}|undefined;
  if(!row || row.result===undefined || row.result===null)throw new PortalError(503,"CONTROLS_UNAVAILABLE");return row.result;
 }
 return {
  source:async()=>{
    const source=await call<LifecycleSource>("SELECT budograph_private.portal_lifecycle_snapshot($1::uuid,$2::text) result",[event,user]);
    await requireOperationalProfile(tx,event,source);
    return source;
  },
  receipt:key=>call("SELECT budograph_private.portal_lifecycle_receipt($1::uuid,$2::text,$3::uuid) result",[event,user,key]),
  execute:(key,fingerprint,digest,choice,counts,proof,conflictApproved)=>call(
   "SELECT budograph_private.portal_lifecycle_commit($1::uuid,$2::text,$3::uuid,$4::text,$5::text,$6::jsonb,$7::jsonb,$8::jsonb,$9::boolean) result",
   [event,user,key,fingerprint,digest,JSON.stringify(choice),JSON.stringify(counts),proof===null?null:JSON.stringify(proof),conflictApproved]),
  resource:(key,fingerprint,digest,kind,entityId,action,expected,value,proof)=>call(
   "SELECT budograph_private.portal_resource_restore($1::uuid,$2::text,$3::uuid,$4::text,$5::text,$6::text,$7::uuid,$8::text,$9::integer,$10::jsonb,$11::jsonb) result",
   [event,user,key,fingerprint,digest,kind,entityId,action,expected,JSON.stringify(value),JSON.stringify(proof)]),
 };
}
export function lifecycleFailure(error:unknown):never {
 if((error as {code?:string})?.code==="55P03" || (error as {code?:string})?.code==="40P01")throw new PortalError(409,"REVIEW_CONFLICT");
 return safeDatabaseFailure(error);
}
export function createLifecycleRepository(pool:TransactionPool){
 return {async transaction<T>(event:string,user:string,work:(ctx:LifecycleContext)=>Promise<T>):Promise<T>{
  try{return await inTransaction(pool,tx=>work(lifecycleContext(tx,event,user)));}
  catch(error){return lifecycleFailure(error);}
 }};
}
