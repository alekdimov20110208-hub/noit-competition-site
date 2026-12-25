// SPDX-License-Identifier: GPL-3.0-only
// Trusted repository facts only. No browser payload, authority, persistence or override.
import { modeMatches,registrationKey } from "../events/registration-fields.ts";
import type { EventRow } from "../events/model.ts";
import type { Program } from "../seminar/model.ts";
import { buildSnapshot, type TaskRow, type TaskLink } from "../seminar/snapshot.ts";
import { PortalError } from "./contracts.ts";
import { intakePolicy } from "./policy.ts";
import { readSnapshot, readData, compatibleGroup, canonicalJson } from "./validation.ts";
import { readReviewedDeclaration } from "./review-contract.ts";
import { projectAdmitted } from "./projection.ts";
import { programFacts } from "./public-config.ts";
import type { ProgramFacts } from "./model.ts";
import type { PortalSnapshot, PortalData, Mutable } from "./model.ts";

function compatibleProfile(source: ParticipationSource) {
  const {disciplineKey,fieldPolicy}=source.portal.config;
  if (!fieldPolicy.sport) return disciplineKey==="aikido" && (!source.event.profile || registrationKey(source.event.profile)==="aikido");
  return registrationKey(source.event.profile)===disciplineKey && fieldPolicy.sport.profileVersion===source.event.profile?.version;
}
export interface ParticipationSource {
  digest: string; memberId: string; now: string;
  event: EventRow; program: Program; programRevision: number;
  tasks: TaskRow[]; links: TaskLink[]; portal: PortalSnapshot;
}

/** Prepare only the first full-roster transition. Historical notice versions are
 * read through the accepted admission contract, never replaced with today's version.
 * This adapter deliberately exposes no CONFIRM/CORRECTION/WITHDRAWAL/REMOVE handler. */
export function prepareParticipation(source: ParticipationSource) {
  const s = readSnapshot(source.portal,intakePolicy);
  const mapped=programFacts({id:source.event.id,name:source.event.name,startDate:source.event.start_date,
    endDate:source.event.end_date,timeZone:source.event.timezone,version:source.event.version,
    archived:source.event.archived_at!==null,registrationAvailable:true,
    programRevision:source.programRevision,program:structuredClone(source.program)});
  const ordered=(facts:ProgramFacts)=>({...facts,
    groups:[...facts.groups].sort((a,b)=>a.id.localeCompare(b.id)),
    clubs:[...facts.clubs].sort((a,b)=>a.id.localeCompare(b.id)),
    sessions:facts.sessions.map(x=>({...x,groupIds:[...x.groupIds].sort()})).sort((a,b)=>a.id.localeCompare(b.id)),
    equipmentRules:[...facts.equipmentRules].sort((a,b)=>a.practiceType.localeCompare(b.practiceType))});
  if(canonicalJson(ordered(mapped))!==canonicalJson(ordered(s.program)))
    throw new PortalError(409,"SOURCE_INCONSISTENT");
  if(!compatibleProfile(source))throw new PortalError(409,"UNSUPPORTED_CONFIGURATION");
  if (s.config.attendanceMode !== "MANUAL" || s.people.length ||
      s.completeness !== "COMPLETE" || source.event.id !== s.config.eventId ||
      source.programRevision !== s.program.revision ||
      s.requests.some(r=>r.pendingRevision!==null && r.workflow!=="READY_FOR_CUTOVER"))
    throw new PortalError(409,"RECONCILIATION_REQUIRED");
  const data = structuredClone({config:s.config,requests:s.requests,people:s.people}) as Mutable<PortalData>;
  const roots = data.requests.filter(r=>r.workflow==="READY_FOR_CUTOVER").sort((a,b)=>a.id.localeCompare(b.id));
  if (!roots.length || roots.length>intakePolicy.maxActiveParticipants)
    throw new PortalError(409,"ROSTER_LIMIT");
  const increment = (v:number) => {
    if(v>=intakePolicy.maxRevision)throw new PortalError(409,"REVISION_EXHAUSTED");return v+1;
  };
  for (const root of roots) {
    const review=root.review, revision=root.revisions.find(r=>r.revision===root.pendingRevision);
    if(!review || !revision || revision.kind!=="INITIAL" || !revision.declaration ||
        review.configVersion!==s.config.version || review.programRevision!==s.program.revision ||
        review.requestRevision!==root.pendingRevision || revision.createdAt>source.now ||
        root.canonicalPersonId!==null || review.resolution==="EXISTING" ||
        data.people.some(p=>p.id===review.personId))throw new PortalError(409,"STALE_REVIEW");
    if(!s.admissionContracts?.some(a=>a.requestId===root.id && a.revision===revision.revision))
      throw new PortalError(409,"CONTRACT_UNPROVEN");
    const declaration=readReviewedDeclaration(s,root,revision,intakePolicy);
    compatibleGroup(review.groupId,declaration.clubId,s.config,s.program);
    if(!modeMatches(declaration.answers?.mode,s.program.groups.find(g=>g.id===review.groupId)?.mode))
      throw new PortalError(409,"INCOMPATIBLE_GROUP");
    if((root.suspectedDuplicate || review.resolution==="DISTINCT") &&
        !(review.resolution==="DISTINCT" && review.distinctPersonAcknowledged))
      throw new PortalError(409,"DUPLICATE_REVIEW_REQUIRED");
    data.people.push({id:review.personId,eventId:s.config.eventId,version:1,status:"ACTIVE",
      primaryRequestId:root.id,acceptedRequestId:root.id,acceptedRevision:revision.revision,
      groupId:review.groupId,clubId:declaration.clubId,blockId:declaration.blockId,
      accessEpoch:1,confirmedByMemberId:source.memberId,confirmedAt:source.now,removedAt:null,removalReason:null});
    root.canonicalPersonId=review.personId;root.pendingRevision=null;root.workflow="CLOSED";
    root.lastDecision="ACCEPTED";root.review=null;root.version=increment(root.version);
  }
  data.config.attendanceMode="DERIVED";data.config.version=increment(data.config.version);
  const admitted=readData(data,intakePolicy,s.program);
  const projection=projectAdmitted(s,admitted,"CANDIDATE");
  const program=structuredClone(source.program);
  for(const g of program.groups){
    const count=projection.groupCounts.find(x=>x.groupId===g.id);
    if(!count)throw new PortalError(409,"SOURCE_INCOMPLETE");g.expectedHeadcount=count.count;
  }
  // buildSnapshot normalizes nested availability in place. Both levels are
  // detached, including tasks/links; evaluation never changes repository facts.
  const result=buildSnapshot(structuredClone(program),structuredClone(source.event),
    source.programRevision,source.memberId,structuredClone(source.tasks),structuredClone(source.links));
  const blockers=result.validation.findings.map(f=>({rule:f.rule,code:f.code,
    ...(f.code==="EQUIPMENT_OVERLOAD"?{deficit:f.deficit,totalDemand:f.totalDemand,availableSupply:f.availableSupply}:{}),
    ...("actual" in f?{actual:f.actual}:{}),...("required" in f?{required:f.required}:{})}));
  return {data:admitted,program,projection,validation:result.validation,
    summary:{active:admitted.people.filter(p=>p.status==="ACTIVE").length,
      uniqueEdges:new Set(projection.edges.map(e=>canonicalJson([e.eventId,e.personId,e.sessionId]))).size,
      counts:projection.countReplacements,inventoryOrReservationEffects:"NONE" as const,
      nativeOutcome:result.validation.outcome,blockers,actualAttendance:"NOT_EVALUATED" as const},
    acceptable:result.validation.outcome==="constraints_satisfied" && result.incomplete.length===0 && !result.validation.empty};
}

// 03D.1B adapters. The accepted prepareParticipation implementation above and
// all pure/native engines remain unchanged. No browser proof is admitted here.
import { createHash } from "node:crypto";
import { planPortalTransition } from "./transitions.ts";
import { readDeclaration } from "./validation.ts";
import type { PortalCommand,PortalConfig } from "./model.ts";
export type LifecycleAction="CONFIRM"|"REJECT"|"DUPLICATE"|"REMOVE";
export type RemovalReason="WITHDRAWAL"|"ORGANIZER_REMOVAL"|"DUPLICATE_RESOLUTION";
export interface LifecycleSelection {
 action:LifecycleAction;requestId:string;requestVersion:number;reviewedRevision:number;
 groupId:string|null;targetRequestId:string|null;distinctPersonAcknowledged:boolean;reason:RemovalReason|null;
}
export interface LifecycleChoice extends LifecycleSelection {personVersion:number|null;personId:string|null}
export interface NativeProof {
 sourceDigest:string;programRevision:number;attendanceEpoch:number;eventVersion:number;contractId:string;
 nativeDigest:string;outcome:"VALID"|"CONFLICTED";blockers:Record<string,unknown>[];
}
export interface NativeEvaluationFact {
 outcome:"VALID"|"CONFLICTED";program_revision:number;attendance_epoch:number;source_digest:string;
 native_digest:string;sql_basis_digest:string;blockers:Record<string,unknown>[];
}
export interface LifecycleSource extends ParticipationSource {
 nativeGate:{state:"VALID"|"CONFLICTED"|"STALE";version:number;program_revision:number;attendance_epoch:number;event_version:number;contract_id:string;evaluation_id:string;last_conflict_id:string|null};
 nativeEvaluation:NativeEvaluationFact;lastConflict:NativeEvaluationFact|null;
 rootMeta:{id:string;accessExpired:boolean;privacyExpiresAt:string|null}[];
}
export const nativeHash=(value:unknown)=>createHash("sha256").update(canonicalJson(value)).digest("hex");
function lifecycleSource(source:LifecycleSource){
 const s=readSnapshot(source.portal,intakePolicy);
 const mapped=programFacts({id:source.event.id,name:source.event.name,startDate:source.event.start_date,endDate:source.event.end_date,
  timeZone:source.event.timezone,version:source.event.version,archived:source.event.archived_at!==null,registrationAvailable:true,
  programRevision:source.programRevision,program:structuredClone(source.program)});
 const ordered=(facts:ProgramFacts)=>({...facts,groups:[...facts.groups].sort((a,b)=>a.id.localeCompare(b.id)),clubs:[...facts.clubs].sort((a,b)=>a.id.localeCompare(b.id)),
  sessions:facts.sessions.map(x=>({...x,groupIds:[...x.groupIds].sort()})).sort((a,b)=>a.id.localeCompare(b.id)),equipmentRules:[...facts.equipmentRules].sort((a,b)=>a.practiceType.localeCompare(b.practiceType))});
 if(canonicalJson(ordered(mapped))!==canonicalJson(ordered(s.program)) || source.digest!==s.source.completeCollectionDigest || source.event.id!==s.config.eventId ||
  source.nativeGate.program_revision!==source.programRevision || source.nativeGate.attendance_epoch!==s.source.attendanceEpoch || source.nativeGate.event_version!==source.event.version)
  throw new PortalError(409,"SOURCE_INCONSISTENT");
 if(s.config.attendanceMode!=="DERIVED" || !compatibleProfile(source))throw new PortalError(409,"RECONCILIATION_REQUIRED");
 projectAdmitted(s,s,"CURRENT");return s;
}
/** Registration compatibility is checked against immutable admission facts.
 * Current operational mode/revision is checked separately, never substituted
 * for a historical notice/version or written into its immutable declaration. */
function lifecycleDeclaration(s:PortalSnapshot,requestId:string,reviewed:number){
 const root=s.requests.find(x=>x.id===requestId),rev=root?.revisions.find(x=>x.revision===reviewed);
 const binding=s.admissionContracts?.find(x=>x.requestId===requestId&&x.revision===reviewed);
 if(!root || !rev?.declaration || !binding || binding.contractId!==binding.currentContractId || binding.admittedConfig.version!==rev.configVersionSeen)
  throw new PortalError(409,"CONTRACT_UNPROVEN");
 const material=(c:PortalConfig)=>({eventId:c.eventId,block:c.block,allowedGroupIds:c.allowedGroupIds,disciplineKey:c.disciplineKey,fieldPolicy:c.fieldPolicy});
 if(canonicalJson(material(binding.admittedConfig))!==canonicalJson(material(s.config)))throw new PortalError(409,"RECONCILIATION_REQUIRED");
 return readDeclaration(rev.declaration,intakePolicy,binding.admittedConfig,s.program);
}
function nativeCandidate(source:LifecycleSource,program:ParticipationSource["program"],programRevision:number,attendanceEpoch:number){
 const result=buildSnapshot(structuredClone(program),structuredClone(source.event),programRevision,source.memberId,structuredClone(source.tasks),structuredClone(source.links));
 const keys=["rule","code","status","sessionIds","entityIds","poolId","interval","deficit","actual","required","totalDemand","availableSupply"] as const;
 const blockers=result.validation.findings.map(f=>Object.fromEntries(keys.flatMap(k=>k in f?[[k,(f as unknown as Record<string,unknown>)[k]]]:[])));
 const valid=result.validation.outcome==="constraints_satisfied" && result.incomplete.length===0 && !result.validation.empty && blockers.length===0;
 const knownConflict=result.validation.outcome==="conflict" && result.incomplete.length===0 && !result.validation.empty && blockers.length>0 && blockers.every(f=>f.status==="conflict"&&/^R0[3-9]$/.test(String(f.rule)));
 const proof:NativeProof|null=valid||knownConflict?{sourceDigest:source.digest,programRevision,attendanceEpoch,eventVersion:source.event.version,
  contractId:source.nativeGate.contract_id,nativeDigest:nativeHash(result.snapshot),outcome:valid?"VALID":"CONFLICTED",blockers}:null;
 return {validation:result.validation,blockers,valid,knownConflict,proof};
}
export function prepareLifecycle(source:LifecycleSource,selection:LifecycleSelection,personId:string,operationKey:string){
 const s=lifecycleSource(source),root=s.requests.find(x=>x.id===selection.requestId);
 if(!root || root.version!==selection.requestVersion)throw new PortalError(409,"STALE_REQUEST");
 const own=s.people.find(x=>x.id===root.canonicalPersonId);
 const target=selection.action==="DUPLICATE"?s.people.find(x=>x.primaryRequestId===selection.targetRequestId&&x.status==="ACTIVE"):own;
 if(selection.action!=="REMOVE" && source.rootMeta.find(x=>x.id===root.id)?.accessExpired!==false)throw new PortalError(409,"ACCESS_EXPIRED");
 const choice:LifecycleChoice={...selection,personVersion:target?.version??null,personId:selection.action==="CONFIRM"?(own?.id??personId):null};
 const base={operationKey,expectedSource:s.source,requestId:root.id,expectedRequestVersion:root.version,expectedPersonVersion:target?.version??null,reviewedRevision:selection.reviewedRevision};
 let data:PortalData;
 if(selection.action==="CONFIRM"){
  if(source.nativeGate.state!=="VALID")throw new PortalError(409,"NATIVE_REVALIDATION_REQUIRED");
  const rev=root.revisions.find(x=>x.revision===root.pendingRevision);
  if(root.workflow!=="PENDING" || root.pendingRevision!==selection.reviewedRevision || !rev || rev.kind==="WITHDRAWAL")throw new PortalError(409,"STALE_REVIEW");
  const d=lifecycleDeclaration(s,root.id,selection.reviewedRevision),g=s.program.groups.find(x=>x.id===selection.groupId);
  if(!g || !modeMatches(d.answers?.mode,g.mode) || !s.config.allowedGroupIds.includes(g.id) || g.clubId!==d.clubId || d.blockId!==s.config.block.id)throw new PortalError(409,"INCOMPATIBLE_GROUP");
  if(own && (own.status!=="ACTIVE" || own.primaryRequestId!==root.id || rev.kind!=="CORRECTION" || rev.baseParticipationVersion!==own.version))throw new PortalError(409,"STALE_PERSON");
  if(!own && (root.canonicalPersonId!==null || rev.kind!=="INITIAL" || s.people.some(x=>x.id===personId)))throw new PortalError(409,"KNOWN_DUPLICATE");
  if(!own && root.suspectedDuplicate && !selection.distinctPersonAcknowledged)throw new PortalError(409,"DUPLICATE_REVIEW_REQUIRED");
  const mutable=structuredClone({config:s.config,requests:s.requests,people:s.people}) as Mutable<PortalData>;
  const r=mutable.requests.find(x=>x.id===root.id)!;
  const inc=(v:number)=>{if(v>=intakePolicy.maxRevision)throw new PortalError(409,"REVISION_EXHAUSTED");return v+1;};
  if(own){const p=mutable.people.find(x=>x.id===own.id)!;p.version=inc(p.version);p.acceptedRevision=rev.revision;p.groupId=g.id;p.clubId=d.clubId;p.blockId=d.blockId;p.confirmedByMemberId=source.memberId;p.confirmedAt=source.now;}
  else mutable.people.push({id:personId,eventId:s.config.eventId,version:1,status:"ACTIVE",primaryRequestId:root.id,acceptedRequestId:root.id,acceptedRevision:rev.revision,
   groupId:g.id,clubId:d.clubId,blockId:d.blockId,accessEpoch:1,confirmedByMemberId:source.memberId,confirmedAt:source.now,removedAt:null,removalReason:null});
  r.canonicalPersonId=own?.id??personId;r.pendingRevision=null;r.workflow="CLOSED";r.review=null;r.lastDecision="ACCEPTED";r.version=inc(r.version);
  data=readData(mutable,intakePolicy,s.program);
 }else{
  let command:PortalCommand;
  if(selection.action==="REJECT")command={...base,kind:"REJECT"};
  else if(selection.action==="DUPLICATE"){
   if(!target)throw new PortalError(409,"INVALID_TRANSITION");command={...base,kind:"DUPLICATE",personId:target.id};
  }else{
   if(!selection.reason)throw new PortalError(400,"INVALID_INPUT");command={...base,kind:"REMOVE",reason:selection.reason};
  }
  const plan=planPortalTransition(s,command,{now:source.now,principal:{kind:"ORGANIZER",id:source.memberId},priorReceipt:null},intakePolicy);
  if(!plan.ok)throw new PortalError(409,plan.error.code);data=plan.value.proposedData;
 }
 const projection=projectAdmitted(s,data,"CANDIDATE"),program=structuredClone(source.program);
 for(const g of program.groups){const c=projection.groupCounts.find(x=>x.groupId===g.id);if(!c)throw new PortalError(409,"SOURCE_INCOMPLETE");g.expectedHeadcount=c.count;}
 const changed=selection.action==="CONFIRM"||selection.action==="REMOVE";
 if(changed&&(source.programRevision>=intakePolicy.maxRevision||s.source.attendanceEpoch>=intakePolicy.maxRevision))throw new PortalError(409,"REVISION_EXHAUSTED");
 const native=changed?nativeCandidate(source,program,source.programRevision+1,s.source.attendanceEpoch+1):null;
 return {choice,data,projection,program,proof:native?.proof??null,valid:native?.valid??false,knownConflict:native?.knownConflict??false,
  acceptable:!changed || native!.valid || selection.action==="REMOVE"&&native!.knownConflict,
  summary:{action:selection.action,beforeActive:s.people.filter(x=>x.status==="ACTIVE").length,active:data.people.filter(x=>x.status==="ACTIVE").length,
   counts:projection.countReplacements,uniqueEdges:new Set(projection.edges.map(e=>canonicalJson([e.eventId,e.personId,e.sessionId]))).size,
   nativeOutcome:native?.validation.outcome??"NOT_EVALUATED",blockers:native?.blockers??[],inventoryOrReservationEffects:"NONE" as const,actualAttendance:"NOT_EVALUATED" as const}};
}
export type ResourceKind="equipmentPools"|"sessions";
export type ResourceAction="RESOURCE_EDIT"|"RESOURCE_RECHECK";
export function prepareResourceRestoration(source:LifecycleSource,kind:ResourceKind,entityId:string,value:unknown,action:ResourceAction){
 const s=lifecycleSource(source);
 if(!["CONFLICTED","STALE"].includes(source.nativeGate.state) || !source.nativeGate.last_conflict_id || source.lastConflict?.outcome!=="CONFLICTED")throw new PortalError(409,"RESTORATION_NOT_REQUIRED");
 const program=structuredClone(source.program),rows=program[kind],index=rows.findIndex(x=>x.id===entityId),old=rows[index];
 if(index<0 || !old || !value || typeof value!=="object" || Array.isArray(value))throw new PortalError(409,"INVALID_RESOURCE_DELTA");
 const next=value as Record<string,unknown>,prior=old as unknown as Record<string,unknown>;
 const omit=(r:Record<string,unknown>,keys:string[])=>Object.fromEntries(Object.entries(r).filter(([k])=>!keys.includes(k)));
 if(next.id!==entityId)throw new PortalError(409,"INVALID_RESOURCE_DELTA");
 if(action==="RESOURCE_RECHECK"){
  if(canonicalJson(old)!==canonicalJson(next))throw new PortalError(409,"INVALID_RESOURCE_DELTA");
 }else{
  const allowed=kind==="equipmentPools"?["totalUnits","unavailableUnits"]:["equipment"];
  if(canonicalJson(omit(prior,allowed))!==canonicalJson(omit(next,allowed)) || canonicalJson(old)===canonicalJson(next))throw new PortalError(409,"INVALID_RESOURCE_DELTA");
  if(kind==="sessions"){
   const a=prior.equipment as {poolId:string;quantity:number}[],z=next.equipment as {poolId:string;quantity:number}[];
   if(!Array.isArray(z) || z.length!==a.length || z.some((x,i)=>x.poolId!==a[i]!.poolId || !Number.isSafeInteger(x.quantity) || x.quantity<0 || x.quantity>100000 || Object.keys(x).sort().join()!=="poolId,quantity"))throw new PortalError(409,"INVALID_RESOURCE_DELTA");
  }else if(!Number.isSafeInteger(next.totalUnits)||!Number.isSafeInteger(next.unavailableUnits)||(next.totalUnits as number)<0||(next.totalUnits as number)>100000||(next.unavailableUnits as number)<0||(next.unavailableUnits as number)>(next.totalUnits as number))throw new PortalError(409,"INVALID_RESOURCE_DELTA");
  // Both branches were parsed by the existing native entity shape validator.
  (rows as unknown as Record<string,unknown>[])[index]=structuredClone(next);
 }
 const native=nativeCandidate(source,program,source.programRevision+(action==="RESOURCE_EDIT"?1:0),s.source.attendanceEpoch);
 return {...native,program,acceptable:action==="RESOURCE_EDIT"?native.valid:native.valid||native.knownConflict};
}

// Shared pure adapters for publication. Keep the 03D transition paths unchanged.
export { lifecycleSource, lifecycleDeclaration, nativeCandidate };
