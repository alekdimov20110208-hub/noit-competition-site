// SPDX-License-Identifier: GPL-3.0-only
import { createHash,randomUUID,timingSafeEqual } from "node:crypto";
import type { AuthenticatedUser } from "../auth/session.ts";
import type { TransactionPool,TransactionDatabase } from "../db/transaction.ts";
import { requireOperational } from "./eligibility.ts";
import type { HostedPortal } from "./hosted.ts";
import { privateIdentifier } from "../operations/crypto.ts";
import { parseEntity,type Collection } from "../seminar/model.ts";
import { PortalError,record,businessId,revision,boundedDto } from "./contracts.ts";
import { PortalDomainError } from "./model.ts";
import { canonicalJson,readSnapshot } from "./validation.ts";
import { intakePolicy } from "./policy.ts";
import { projectAdmitted } from "./projection.ts";
import { createPortalRepository } from "./repository.ts";
import { createPortalControls } from "./rate-controls.ts";
import { createLifecycleRepository,lifecycleContext,type LifecycleReceipt,type LifecycleEffect } from "./lifecycle-repository.ts";
import { prepareLifecycle,prepareResourceRestoration,type LifecycleSelection,type LifecycleSource,type ResourceAction,type ResourceKind } from "./native-validation.ts";

export type LifecycleOutwardReceipt={outcome:"UNKNOWN"}|{outcome:"COMMITTED";operationKey:string;effect:LifecycleEffect};
export function outwardLifecycleReceipt(r:LifecycleReceipt):LifecycleOutwardReceipt {
 if(r.outcome==="UNKNOWN")return {outcome:"UNKNOWN"};
 const e=r.effect;
 if(r.outcome!=="COMMITTED"||!r.operationKey||!e||!["CONFIRM","REJECT","DUPLICATE","REMOVE","RESOURCE_EDIT","RESOURCE_RECHECK"].includes(e.action)||
  !["VALID","CONFLICTED","STALE"].includes(e.nativeState)||!Number.isSafeInteger(e.active)||e.active<0||e.active>60||
  !Array.isArray(e.counts)||e.counts.length<1||e.counts.length>2||e.counts.some(c=>!Number.isSafeInteger(c.count)||c.count<0||c.count>60)||
  !Number.isSafeInteger(e.uniqueEdges)||e.uniqueEdges<0||e.uniqueEdges>360||!Number.isSafeInteger(e.programRevision)||e.programRevision<1||
  !Number.isSafeInteger(e.attendanceEpoch)||e.attendanceEpoch<0||!/^[a-f0-9]{64}$/.test(e.sourceDigest))throw new PortalError(503,"CONTROLS_UNAVAILABLE");
 businessId(r.operationKey);e.counts.forEach(c=>businessId(c.groupId));
 if(e.requestId)businessId(e.requestId);if(e.entityId)businessId(e.entityId);
 return boundedDto({outcome:"COMMITTED",operationKey:r.operationKey,effect:e});
}
function native<T>(work:()=>T):T {
 try{return work();}catch(e){if(e instanceof PortalError)throw e;if(e instanceof PortalDomainError)throw new PortalError(409,e.code);throw new PortalError(409,"NATIVE_INPUT_UNAVAILABLE");}
}
function selection(input:unknown):LifecycleSelection {
 const b=record(input,["action","requestId","requestVersion","reviewedRevision","groupId","targetRequestId","distinctPersonAcknowledged","reason"],["action","requestId","requestVersion","reviewedRevision"]);
 if(!["CONFIRM","REJECT","DUPLICATE","REMOVE"].includes(String(b.action)))throw new PortalError(400,"INVALID_INPUT");
 const action=b.action as LifecycleSelection["action"],groupId=b.groupId==null?null:businessId(b.groupId),targetRequestId=b.targetRequestId==null?null:businessId(b.targetRequestId),ack=b.distinctPersonAcknowledged??false;
 const reason=b.reason==null?null:b.reason;
 if(typeof ack!=="boolean" || (action==="CONFIRM"?groupId===null:groupId!==null) || (action==="DUPLICATE"?targetRequestId===null:targetRequestId!==null) ||
  (action==="REMOVE"?!["WITHDRAWAL","ORGANIZER_REMOVAL","DUPLICATE_RESOLUTION"].includes(String(reason)):reason!==null) || action!=="CONFIRM"&&ack)
  throw new PortalError(400,"INVALID_INPUT");
 return {action,requestId:businessId(b.requestId),requestVersion:revision(b.requestVersion),reviewedRevision:revision(b.reviewedRevision),groupId,targetRequestId,distinctPersonAcknowledged:ack,reason:reason as LifecycleSelection["reason"]};
}
interface Manifest {v:1;e:string;u:string;m:string;d:string;n:string;i:number;x:number;s:LifecycleSelection}
const operationHash=(v:unknown)=>createHash("sha256").update(canonicalJson(v)).digest("hex");
export function createLifecycleService(pool:TransactionPool,options:{hmacKey:string;trustedNetwork:boolean;hosted?:HostedPortal}){
 const repo=createLifecycleRepository(pool),sourceRepo=createPortalRepository(pool),controls=createPortalControls(sourceRepo,options.hmacKey,options.trustedNetwork);
 const sign=(payload:string)=>privateIdentifier(options.hmacKey,"participant-lifecycle-preview-v1",options.hosted?options.hosted.binding+":"+payload:payload);
 async function principal(user:AuthenticatedUser,eventInput:unknown){
  if(!user?.id)throw new PortalError(401,"ACCESS_UNAVAILABLE");
  const event=businessId(eventInput),source=await sourceRepo.source(event,user.id);
  if(!source||source.event.archived)throw new PortalError(403,"ORGANIZER_REQUIRED");return {event,actor:user.id};
 }
 function person(m:Manifest){
  const hex=privateIdentifier(options.hmacKey,"participant-lifecycle-person-v1",canonicalJson([m.e,m.m,m.d,m.n,m.s.requestId]));
  const bytes=Buffer.from(hex.slice(0,32),"hex");bytes[6]=(bytes[6]!&15)|64;bytes[8]=(bytes[8]!&63)|128;
  const s=bytes.toString("hex");return s.slice(0,8)+"-"+s.slice(8,12)+"-"+s.slice(12,16)+"-"+s.slice(16,20)+"-"+s.slice(20);
 }
 function decode(token:unknown):Manifest {
  if(typeof token!=="string"||token.length>8192)throw new PortalError(400,"INVALID_PREVIEW");
  const [p,mac,...rest]=token.split(".");
  if(rest.length||!p||!/^[A-Za-z0-9_-]+$/.test(p)||!mac||!/^[a-f0-9]{64}$/.test(mac)||!timingSafeEqual(Buffer.from(mac,"hex"),Buffer.from(sign(p),"hex")))throw new PortalError(403,"INVALID_PREVIEW");
  const bytes=Buffer.from(p,"base64url");if(bytes.toString("base64url")!==p)throw new PortalError(403,"INVALID_PREVIEW");
  let value:unknown;try{value=JSON.parse(bytes.toString("utf8"));}catch{throw new PortalError(403,"INVALID_PREVIEW");}
  const m=record(value,["v","e","u","m","d","n","i","x","s"]);
  if(m.v!==1||typeof m.u!=="string"||m.u.length<1||m.u.length>200||typeof m.d!=="string"||!/^[a-f0-9]{64}$/.test(m.d)||!Number.isSafeInteger(m.i)||!Number.isSafeInteger(m.x)||(m.x as number)-(m.i as number)!==300000)throw new PortalError(403,"INVALID_PREVIEW");
  return {v:1,e:businessId(m.e),u:m.u,m:businessId(m.m),d:m.d,n:businessId(m.n),i:m.i as number,x:m.x as number,s:selection(m.s)};
 }
 async function preview(user:AuthenticatedUser,eventInput:unknown,input:unknown){
  const {event,actor}=await principal(user,eventInput),chosen=selection(input);await controls.organizerPreview(event,actor);
  return repo.transaction(event,actor,async ctx=>{
   const source=await ctx.source(),at=Date.parse(source.now);
   if(options.hosted && chosen.action==="CONFIRM")requireOperational(source.portal.config);
   if(!Number.isSafeInteger(at)||!/^[a-f0-9]{64}$/.test(source.digest))throw new PortalError(503,"CONTROLS_UNAVAILABLE");
   const m:Manifest={v:1,e:event,u:actor,m:source.memberId,d:source.digest,n:randomUUID(),i:at,x:at+300000,s:chosen};
   const candidate=native(()=>prepareLifecycle(source,chosen,person(m),m.n)),payload=Buffer.from(JSON.stringify(m)).toString("base64url");
   return boundedDto({...candidate.summary,acceptable:candidate.acceptable,conflictedRemovalApprovalRequired:chosen.action==="REMOVE"&&candidate.knownConflict,
    expiresAt:new Date(m.x).toISOString(),token:payload+"."+sign(payload)});
  });
 }
 async function commit(user:AuthenticatedUser,eventInput:unknown,input:unknown){
  const {event,actor}=await principal(user,eventInput),b=record(input,["operationKey","token","approved","conflictedRemovalApproved"]),key=businessId(b.operationKey);
  if(typeof b.token!=="string"||b.token.length>8192||typeof b.approved!=="boolean"||typeof b.conflictedRemovalApproved!=="boolean")throw new PortalError(400,"INVALID_INPUT");
  const original={operationKey:key,token:b.token,approved:b.approved,conflictedRemovalApproved:b.conflictedRemovalApproved},fingerprint=operationHash(["portal-lifecycle-operation-v1",event,actor,original]);
  await controls.organizerReviewWrite(event,actor);
  return repo.transaction(event,actor,async ctx=>{
   const prior=await ctx.receipt(key);
   if(prior.outcome==="COMMITTED"){if(prior.intentFingerprint!==fingerprint)throw new PortalError(409,"IDEMPOTENCY_CONFLICT");return outwardLifecycleReceipt(prior);}
   const m=decode(b.token);if(m.e!==event||m.u!==actor)throw new PortalError(403,"INVALID_PREVIEW");
   if(!b.approved)throw new PortalError(409,"EXPLICIT_APPROVAL_REQUIRED");
   const source=await ctx.source(),now=Date.parse(source.now);
   if(options.hosted && m.s.action==="CONFIRM")requireOperational(source.portal.config);
   if(m.m!==source.memberId)throw new PortalError(403,"INVALID_PREVIEW");
   if(!Number.isSafeInteger(now)||now<m.i||now>=m.x)throw new PortalError(409,"PREVIEW_EXPIRED");
   if(m.d!==source.digest)throw new PortalError(409,"STALE_SOURCE");
   const candidate=native(()=>prepareLifecycle(source,m.s,person(m),key));
   if(!candidate.acceptable||((m.s.action==="CONFIRM"||m.s.action==="REMOVE")&&!candidate.proof))throw new PortalError(409,candidate.knownConflict?"NATIVE_CONFLICT":"NATIVE_INPUT_UNAVAILABLE");
   if(m.s.action==="REMOVE"&&candidate.knownConflict&&!b.conflictedRemovalApproved)throw new PortalError(409,"CONFLICT_APPROVAL_REQUIRED");
   return outwardLifecycleReceipt(await ctx.execute(key,fingerprint,source.digest,candidate.choice,candidate.projection.groupCounts,candidate.proof,b.conflictedRemovalApproved as boolean));
  });
 }
 async function receipt(user:AuthenticatedUser,eventInput:unknown,keyInput:unknown){
  const {event,actor}=await principal(user,eventInput),key=businessId(keyInput);await controls.organizerRead(event);
  return repo.transaction(event,actor,async ctx=>outwardLifecycleReceipt(await ctx.receipt(key)));
 }
 async function state(user:AuthenticatedUser,eventInput:unknown){
  const {event,actor}=await principal(user,eventInput);await controls.organizerRead(event);
  return repo.transaction(event,actor,async ctx=>{
   const source=await ctx.source(),s=readSnapshot(source.portal,intakePolicy),projection=projectAdmitted(s,s,"CURRENT"),g=source.nativeGate;
   const evidence=g.state==="STALE"?source.lastConflict:source.nativeEvaluation;
   return boundedDto({state:g.state,programRevision:source.programRevision,attendanceEpoch:s.source.attendanceEpoch,
    active:s.people.filter(x=>x.status==="ACTIVE").length,counts:projection.groupCounts,publicationHolds:projection.publicationBlockers,
    blockers:g.state==="VALID"?[]:evidence?.blockers??[],provenance:evidence?{evaluatedProgramRevision:evidence.program_revision,attendanceEpoch:evidence.attendance_epoch,sourceDigest:evidence.source_digest,nativeDigest:evidence.native_digest,sqlBasisDigest:evidence.sql_basis_digest}:null,
    actualAttendance:"NOT_EVALUATED",publicationPerformed:false});
  });
 }
 return {preview,commit,receipt,state};
}

export interface RestorationInput {expectedRevision:number;entity:unknown;restoration:{action:ResourceAction;operationKey:string}}
export function isRestorationInput(input:unknown):input is RestorationInput {
 return typeof input==="object"&&input!==null&&!Array.isArray(input)&&Object.prototype.hasOwnProperty.call(input,"restoration");
}
/** Called only by the existing authenticated/Origin-guarded Seminar entity PUT,
 * in its existing Event/current-user/Program transaction. No new resource API. */
export async function restoreResourceInTransaction(tx:TransactionDatabase,user:string,event:string,kind:Collection,entityId:string|null,method:"POST"|"PUT"|"DELETE",input:unknown,profile?:import("../events/domain-profiles.ts").ProfileBinding|null):Promise<LifecycleOutwardReceipt>{
 if(method!=="PUT"||!entityId||!(kind==="equipmentPools"||kind==="sessions"))throw new PortalError(409,"INVALID_RESOURCE_DELTA");
 const b=record(input,["expectedRevision","entity","restoration"]),r=record(b.restoration,["action","operationKey"]),expected=revision(b.expectedRevision),key=businessId(r.operationKey);
 if(r.action!=="RESOURCE_EDIT"&&r.action!=="RESOURCE_RECHECK")throw new PortalError(400,"INVALID_INPUT");
 const action=r.action,value=parseEntity(kind,b.entity,entityId,profile),fingerprint=operationHash(["portal-resource-operation-v1",event,user,kind,entityId,action,expected,value]);
 const ctx=lifecycleContext(tx,event,user),prior=await ctx.receipt(key);
 if(prior.outcome==="COMMITTED"){if(prior.intentFingerprint!==fingerprint)throw new PortalError(409,"IDEMPOTENCY_CONFLICT");return outwardLifecycleReceipt(prior);}
 const source:LifecycleSource=await ctx.source();
 if(source.programRevision!==expected)throw new PortalError(409,"STALE_SOURCE");
 const candidate=native(()=>prepareResourceRestoration(source,kind as ResourceKind,entityId,value,action));
 if(!candidate.acceptable||!candidate.proof)throw new PortalError(409,candidate.knownConflict?"NATIVE_CONFLICT":"NATIVE_INPUT_UNAVAILABLE");
 return outwardLifecycleReceipt(await ctx.resource(key,fingerprint,source.digest,kind as ResourceKind,entityId,action,expected,value,candidate.proof));
}
