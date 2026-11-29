// SPDX-License-Identifier: GPL-3.0-only
// Node admission/digest boundary and bounded synchronous local controller.
import {createHash} from 'node:crypto';
import {types as nodeTypes} from 'node:util';
import {validateSeminarSnapshot,validateChangeRepresentation,validateResponseDraft} from './validation.ts';
import {analyzeInstructorChange} from './impact.ts';
import {evaluateAdmittedProgram} from './program-evaluate.ts';
import {ascii} from './program-arithmetic.ts';
import {assignmentProjection,canonicalResponseValue,enumerateResponse,evaluateResponseOperations,orderedOperations} from './response-core.ts';
import type {SeminarSnapshot,InstructorUnavailableChange,ResponseDraft,MemberRefId,TaskId} from './types.ts';
import type {ImpactAssessment} from './impact-types.ts';
import type {WorkflowCode,WorkflowResult,ResponseSession,ResponsePreview,CandidatePlan,ConsentRequirement,ConsentEvidence,ApprovalRecord,LocalReceipt,ReviewPolicy,LocalStateView,HistoryEntry,Replacement,AppliedOutcome} from './response-types.ts';

class Refusal extends Error {readonly code:WorkflowCode;readonly reasons:readonly string[];constructor(code:WorkflowCode,...reasons:string[]){super(code);this.code=code;this.reasons=reasons;}}
const refuse=(code:WorkflowCode,...reasons:string[]):never=>{throw new Refusal(code,...reasons);};
function result<T>(action:()=>T):WorkflowResult<T>{try{return Object.freeze({ok:true,value:action()});}catch(e){if(!(e instanceof Refusal))throw e;return Object.freeze({ok:false,code:e.code,reasons:Object.freeze([...e.reasons])});}}
const digest=(value:unknown)=>createHash('sha256').update(canonicalResponseValue(value)).digest('hex');
function freeze<T>(value:T):T {if(value!==null&&typeof value==='object'&&!Object.isFrozen(value)){for(const v of Object.values(value))freeze(v);Object.freeze(value);}return value;}
type Flat=Record<string,string|number|boolean>;
function flat(input:unknown,keys:readonly string[]):Flat {
  if(input===null||typeof input!=='object'||nodeTypes.isProxy(input)||Array.isArray(input))return refuse('INVALID_REQUEST');
  const proto=Object.getPrototypeOf(input);if(proto!==Object.prototype&&proto!==null)return refuse('INVALID_REQUEST');
  const descriptors=Object.getOwnPropertyDescriptors(input),actual=Reflect.ownKeys(input);
  if(actual.length!==keys.length||actual.some(k=>typeof k!=='string'||!keys.includes(k)))return refuse('INVALID_REQUEST');
  const out:Flat={};let size=0;
  for(const k of keys){const d=descriptors[k];if(!d||!('value'in d)||!d.enumerable)return refuse('INVALID_REQUEST');const v:unknown=d.value;
    if(typeof v!=='string'&&typeof v!=='boolean'&&typeof v!=='number')return refuse('INVALID_REQUEST');
    if(typeof v==='string'){size+=v.length;if(v.length>1024)return refuse('INVALID_REQUEST');}
    if(typeof v==='number'&&!Number.isFinite(v))return refuse('INVALID_REQUEST');out[k]=v;
  }if(size>8192)return refuse('INVALID_REQUEST');return out;
}
function str(r:Flat,k:string):string {const v=r[k];if(typeof v!=='string'||!v.length)return refuse('INVALID_REQUEST',k);return v;}
function revision(value:string):string {if(!/^[1-9][0-9]{0,18}$/.test(value)||BigInt(value)>9223372036854775807n)return refuse('INVALID_REQUEST','revision');return value;}
function increment(value:string):string {const n=BigInt(value)+1n;if(n>9223372036854775807n)return refuse('REVISION_EXHAUSTED');return String(n);}
function time(now:number):void {if(!Number.isSafeInteger(now)||now<0||now>253402300799999||Object.is(now,-0))refuse('INVALID_TIME');}
function policy(input:unknown):ReviewPolicy {
  const r=flat(input,['id','version','ttlMs']);if(r.id!=='SYN-LOCAL-REVIEW')return refuse('INVALID_INPUT','review policy');
  const version=revision(str(r,'version')),ttlMs=r.ttlMs;
  if(typeof ttlMs!=='number'||!Number.isSafeInteger(ttlMs)||ttlMs<1||ttlMs>86400000)return refuse('INVALID_INPUT','review ttl');
  return freeze({id:'SYN-LOCAL-REVIEW',version,ttlMs});
}
interface DraftRecord {
  readonly base:SeminarSnapshot;readonly representation:ResponseDraft;readonly proposalRevision:string;
  readonly sourceDigest:string;readonly sourceReadSetDigest:string;readonly sourceEpoch:number;
  readonly policyRefs:readonly string[];readonly plan:CandidatePlan;readonly impact:ImpactAssessment;
  readonly createdAt:number;readonly expiresAt:number;readonly consent:readonly ConsentEvidence[];
  readonly status:'draft'|'approved'|'rejected'|'applied';readonly currentApprovalId:string|null;
}
interface Memory {
  readonly source:SeminarSnapshot;readonly policy:ReviewPolicy;readonly epoch:number;readonly sourceReadHealthy:boolean;readonly reviewPolicyReadHealthy:boolean;
  readonly draftCounter:number;readonly approvalCounter:number;readonly consentCounter:number;
  readonly drafts:ReadonlyMap<string,DraftRecord>;readonly approvals:ReadonlyMap<string,ApprovalRecord>;
  readonly receipts:ReadonlyMap<string,{readonly fingerprint:string;readonly receipt:LocalReceipt}>;
  readonly history:readonly HistoryEntry[];readonly reviewTaskIds:readonly TaskId[];readonly lastAt:number;
}
const ref=(p:ReviewPolicy)=>`${p.id}/v${p.version}`;
const seminarRef=(s:SeminarSnapshot)=>`${s.policy.id}/v${s.policy.version}`;
function readSet(m:Memory,c:InstructorUnavailableChange):string{return digest({snapshot:m.source,change:c,sourceEpoch:m.epoch,reviewPolicy:m.policy});}
function append(m:Memory,kind:HistoryEntry['kind'],at:number,actorId:string,draftId:string|null,evidence:HistoryEntry['evidence']=null):Memory {
  time(at);if(at<m.lastAt)return refuse('INVALID_TIME','time must not move backward');if(m.history.length>=128)return refuse('CAPACITY_LIMIT','history');
  return {...m,lastAt:at,history:[...m.history,freeze({sequence:m.history.length+1,kind,at,actorId,draftId,sourceRevision:m.source.revision,evidence})]};
}
function getImpact(s:SeminarSnapshot,c:InstructorUnavailableChange):ImpactAssessment {const r=analyzeInstructorChange(s,c);if(!r.ok)return refuse('INVALID_INPUT',r.error.code);return r;}

// This precommit kernel is independently testable; it never mutates a store/input.
export function prepareAppliedSnapshot(source:SeminarSnapshot,change:InstructorUnavailableChange,operations:readonly Replacement[]):WorkflowResult<SeminarSnapshot> {
  return result(()=>{
    const projected=assignmentProjection(source,operations,'confirmed');
    const next={...projected,revision:increment(source.revision),relationships:projected.relationships.map(r=>r.kind==='teaching_assignment'&&r.role==='lead'&&operations.some(o=>o.sessionId===r.sessionId)?{...r,sourceRevision:increment(r.sourceRevision)}:r)};
    const admitted=validateSeminarSnapshot(next);if(!admitted.ok)return refuse('FINAL_STATE_INVALID',admitted.error.code);
    const validation=evaluateAdmittedProgram(admitted.value);if(validation.outcome!=='constraints_satisfied')return refuse('FINAL_STATE_INVALID',...new Set(validation.findings.map(f=>f.code)));
    if(getImpact(admitted.value,change).directSessionIds.length)return refuse('FINAL_STATE_INVALID','CANCELLATION_UNRESOLVED');
    return admitted.value;
  });
}

class LocalController implements ResponseSession {
  #memory:Memory;
  readonly #change:InstructorUnavailableChange;
  constructor(source:SeminarSnapshot,change:InstructorUnavailableChange,p:ReviewPolicy){
    this.#change=change;this.#memory={source,policy:p,epoch:0,sourceReadHealthy:true,reviewPolicyReadHealthy:true,draftCounter:0,approvalCounter:0,consentCounter:0,drafts:new Map(),approvals:new Map(),receipts:new Map(),history:[],reviewTaskIds:[],lastAt:0};
  }
  #commit<T>(m:Memory,value:T):T {const frozen=freeze(value);this.#memory=m;return frozen;}
  #fenceRead(kind:'source'|'review'):void {const field=kind==='source'?'sourceReadHealthy':'reviewPolicyReadHealthy';if(this.#memory[field])this.#memory={...this.#memory,epoch:this.#memory.epoch+1,[field]:false};}
  #actor(r:Flat):MemberRefId {
    if(r.eventId!==this.#change.eventId)return refuse('CROSS_EVENT');
    if(r.actorId!==this.#memory.source.event.organizerRefId)return refuse('UNAUTHORIZED_SYNTHETIC_ACTOR');
    return this.#memory.source.event.organizerRefId;
  }
  #at(now:number):void {time(now);if(now<this.#memory.lastAt)refuse('INVALID_TIME','time must not move backward');}
  #draft(id:string):DraftRecord {const d=this.#memory.drafts.get(id);if(!d)return refuse('DRAFT_NOT_FOUND');return d;}
  #current(d:DraftRecord,m=this.#memory):boolean{return m.sourceReadHealthy&&m.reviewPolicyReadHealthy&&d.sourceEpoch===m.epoch&&d.sourceDigest===digest(m.source)&&d.sourceReadSetDigest===readSet(m,this.#change);}
  #requireCurrent(d:DraftRecord):void {if(!this.#current(d))refuse('STALE_SOURCE');}
  #requireEditable(d:DraftRecord):void {if(d.status==='rejected')refuse('REJECTED');if(d.status==='applied')refuse('ALREADY_APPLIED');}
  #requireTime(d:DraftRecord,now:number):void {this.#at(now);if(now>=d.expiresAt)refuse('EXPIRED_REVIEW');}
  #requirements(d:DraftRecord):readonly ConsentRequirement[] {
    return d.representation.operations.map(o=>{
      const interval=d.base.sessions.find(s=>s.id===o.sessionId)!.interval;
      return {instructorId:o.instructorId,sessionId:o.sessionId,role:'lead',interval,assignmentBindingDigest:digest({eventId:d.base.event.id,draftId:d.representation.id,proposalRevision:d.proposalRevision,sourceReadSetDigest:d.sourceReadSetDigest,operation:o,interval,role:'lead'})};
    });
  }
  #draftDigest(d:DraftRecord):string {
    return digest({representation:d.representation,proposalRevision:d.proposalRevision,sourceDigest:d.sourceDigest,sourceReadSetDigest:d.sourceReadSetDigest,sourceEpoch:d.sourceEpoch,policyRefs:d.policyRefs,plan:d.plan,createdAt:d.createdAt,expiresAt:d.expiresAt,consent:d.consent,requiredConsent:this.#requirements(d),impactedTaskIds:d.impact.reviewTaskIds});
  }
  #bound(r:Flat):DraftRecord {const d=this.#draft(str(r,'draftId'));if(r.draftRevision!==d.representation.draftRevision||r.draftDigest!==this.#draftDigest(d))return refuse('STALE_DRAFT');return d;}
  #blockers(d:DraftRecord,m:Memory,now:number):readonly string[] {
    const reasons=[...d.plan.blockingReasons];
    if(!this.#current(d,m))reasons.push('STALE_SOURCE');
    if(now>=d.expiresAt)reasons.push('EXPIRED_REVIEW');
    if(d.status==='rejected')reasons.push('REJECTED');if(d.status==='applied')reasons.push('ALREADY_APPLIED');
    for(const requirement of this.#requirements(d)){
      const evidence=d.consent.find(e=>e.sessionId===requirement.sessionId&&e.assignmentBindingDigest===requirement.assignmentBindingDigest&&e.proposalRevision===d.proposalRevision);
      if(!evidence)reasons.push('CONSENT_PENDING');else if(evidence.decision!=='accepted')reasons.push(`CONSENT_${evidence.decision.toUpperCase()}`);
    }
    return [...new Set(reasons)].sort(ascii);
  }
  #preview(d:DraftRecord,m:Memory,now:number):ResponsePreview {
    time(now);const blockingReasons=this.#blockers(d,m,now);
    return freeze({representation:d.representation,proposalRevision:d.proposalRevision,workflowStatus:d.status,digest:this.#draftDigest(d),sourceDigest:d.sourceDigest,sourceReadSetDigest:d.sourceReadSetDigest,sourceEpoch:d.sourceEpoch,policyRefs:d.policyRefs,
      beforeAfter:d.representation.operations.map(o=>({sessionId:o.sessionId,beforeInstructorId:d.base.relationships.flatMap(r=>r.kind==='teaching_assignment'&&r.role==='lead'&&r.sessionId===o.sessionId?[r.instructorId]:[])[0]!,afterInstructorId:o.instructorId,interval:d.base.sessions.find(s=>s.id===o.sessionId)!.interval,role:'lead' as const,newConfirmation:'pending' as const})),
      plan:d.plan,requiredConsent:this.#requirements(d),recordedConsent:d.consent,impactedTaskIds:d.impact.reviewTaskIds,pendingAssignmentValidation:evaluateAdmittedProgram(assignmentProjection(d.base,d.representation.operations,'pending')),
      freshness:{createdAt:d.createdAt,expiresAt:d.expiresAt,assessedAt:now,sourceCurrent:this.#current(d,m),changeRevisionReviewRequired:d.base.revision!==this.#change.recordedRevision},approvalEligibility:{eligible:blockingReasons.length===0,blockingReasons,changeRevisionAcknowledgmentRequired:d.base.revision!==this.#change.recordedRevision},currentApprovalId:d.currentApprovalId,humanApproval:'explicit exact approval required; proposal is not approval'});
  }
  #replaceDraft(m:Memory,d:DraftRecord):Memory {const drafts=new Map(m.drafts);drafts.set(d.representation.id,freeze(d));return {...m,drafts};}
  getState():LocalStateView {return this.#stateView(this.#memory);}
  getDraft(id:string,now:number):WorkflowResult<ResponsePreview>{return result(()=>{this.#at(now);return this.#preview(this.#draft(id),this.#memory,now);});}
  createDraft(request:unknown,now:number):WorkflowResult<ResponsePreview>{return result(()=>{
    const r=flat(request,['eventId','actorId']),actor=this.#actor(r);this.#at(now);
    const m=this.#memory;if(!m.sourceReadHealthy||!m.reviewPolicyReadHealthy)return refuse('STALE_SOURCE','fresh source and policy reads required');if(m.drafts.size>=16)return refuse('CAPACITY_LIMIT','drafts');
    const end=BigInt(now)+BigInt(m.policy.ttlMs);if(end>253402300799999n)return refuse('INVALID_TIME','review expansion');
    const impact=getImpact(m.source,this.#change),plan=enumerateResponse(m.source,this.#change,impact,analyzeInstructorChange);
    const raw={id:`RP${m.draftCounter+1}`,eventId:m.source.event.id,changeId:this.#change.id,state:'draft',humanApprovalRequired:true,baseRevision:m.source.revision,draftRevision:'1',operations:plan.operations};
    const legacy=validateResponseDraft(raw,m.source,this.#change);if(!legacy.ok)return refuse('INVALID_INPUT',legacy.error.code);
    const d:DraftRecord={base:m.source,representation:legacy.value,proposalRevision:'1',sourceDigest:digest(m.source),sourceReadSetDigest:readSet(m,this.#change),sourceEpoch:m.epoch,policyRefs:[seminarRef(m.source),ref(m.policy)],plan,impact,createdAt:now,expiresAt:Number(end),consent:[],status:'draft',currentApprovalId:null};
    const next=append(this.#replaceDraft({...m,draftCounter:m.draftCounter+1},d),'draft_created',now,actor,d.representation.id);
    return this.#commit(next,this.#preview(d,next,now));
  });}
  reviseDraft(request:unknown,operations:unknown,now:number):WorkflowResult<ResponsePreview>{return result(()=>{
    const r=flat(request,['eventId','actorId','draftId','draftRevision','draftDigest']),actor=this.#actor(r),d=this.#bound(r);this.#requireEditable(d);this.#requireTime(d,now);this.#requireCurrent(d);
    const checked=validateResponseDraft({...d.representation,operations},d.base,this.#change);if(!checked.ok)return refuse('INVALID_INPUT',checked.error.code);
    const ordered=orderedOperations(d.base,checked.value.operations),plan=evaluateResponseOperations(d.base,this.#change,d.impact,ordered,analyzeInstructorChange);
    const updated:DraftRecord={...d,representation:{...checked.value,operations:ordered,draftRevision:increment(d.representation.draftRevision)},proposalRevision:increment(d.proposalRevision),plan,consent:[],status:'draft',currentApprovalId:null};
    const next=append(this.#replaceDraft(this.#memory,updated),'draft_revised',now,actor,d.representation.id);
    return this.#commit(next,this.#preview(updated,next,now));
  });}
  recordConsent(request:unknown,now:number):WorkflowResult<ResponsePreview>{return result(()=>{
    const r=flat(request,['eventId','actorId','draftId','draftRevision','draftDigest','instructorId','sessionId','startAt','endAt','role','assignmentBindingDigest','evidenceRevision','decision']),actor=this.#actor(r),d=this.#bound(r);this.#requireEditable(d);this.#requireTime(d,now);this.#requireCurrent(d);
    const required=this.#requirements(d).find(x=>x.sessionId===r.sessionId);
    if(!required||r.instructorId!==required.instructorId||r.role!==required.role||r.startAt!==required.interval.startAt||r.endAt!==required.interval.endAt||r.assignmentBindingDigest!==required.assignmentBindingDigest)return refuse('CONSENT_MISMATCH');
    if(r.decision!=='accepted'&&r.decision!=='declined'&&r.decision!=='unknown')return refuse('INVALID_REQUEST','decision');
    const previous=d.consent.find(x=>x.sessionId===r.sessionId),expected=previous?increment(previous.evidenceRevision):'1';
    if(revision(str(r,'evidenceRevision'))!==expected)return refuse('EVIDENCE_REVISION_CONFLICT');
    const m=this.#memory;if(m.consentCounter>=128)return refuse('CAPACITY_LIMIT','consent history');
    const evidence:ConsentEvidence={...required,id:`CONSENT-${m.consentCounter+1}`,eventId:d.base.event.id,draftId:d.representation.id,proposalRevision:d.proposalRevision,recordedAgainstDraftRevision:d.representation.draftRevision,evidenceRevision:expected,decision:r.decision,recordedBy:actor,recordedAt:now,simulation:d.base.synthetic?'SIMULATED instructor consent; no real communication':'organizer-recorded consent obtained outside BudoGraph'};
    const updated:DraftRecord={...d,representation:{...d.representation,draftRevision:increment(d.representation.draftRevision)},consent:[...d.consent.filter(x=>x.sessionId!==required.sessionId),evidence].sort((a,b)=>ascii(a.sessionId,b.sessionId)),status:'draft',currentApprovalId:null};
    const next=append(this.#replaceDraft({...m,consentCounter:m.consentCounter+1},updated),'consent_recorded',now,actor,d.representation.id,freeze(evidence));
    return this.#commit(next,this.#preview(updated,next,now));
  });}
  approve(request:unknown,now:number):WorkflowResult<ApprovalRecord>{return result(()=>{
    const r=flat(request,['eventId','actorId','draftId','draftRevision','draftDigest','sourceReadSetDigest','seminarPolicyRef','reviewPolicyRef','approve','acknowledgeChangeRevision']),actor=this.#actor(r),d=this.#bound(r);this.#requireEditable(d);this.#requireTime(d,now);this.#requireCurrent(d);
    if(r.approve!==true)return refuse('APPROVAL_REQUIRED');
    if(r.sourceReadSetDigest!==d.sourceReadSetDigest||r.seminarPolicyRef!==seminarRef(d.base)||r.reviewPolicyRef!==ref(this.#memory.policy))return refuse('STALE_SOURCE');
    const blockers=this.#blockers(d,this.#memory,now);if(blockers.length)return refuse('BLOCKED',...blockers);
    if(typeof r.acknowledgeChangeRevision!=='boolean')return refuse('INVALID_REQUEST');
    if(d.base.revision!==this.#change.recordedRevision&&r.acknowledgeChangeRevision!==true)return refuse('BLOCKED','CHANGE_REVISION_REVIEW_REQUIRED');
    const m=this.#memory;if(m.approvals.size>=32)return refuse('CAPACITY_LIMIT','approvals');
    const body={id:`APPROVAL-${m.approvalCounter+1}`,eventId:d.base.event.id,actorId:actor,draftId:d.representation.id,draftRevision:d.representation.draftRevision,draftDigest:this.#draftDigest(d),sourceReadSetDigest:d.sourceReadSetDigest,sourceRevision:d.base.revision,sourceEpoch:d.sourceEpoch,seminarPolicyRef:seminarRef(d.base),reviewPolicyRef:ref(m.policy),consentDigest:digest(d.consent),approvedAt:now,expiresAt:d.expiresAt,acknowledgeChangeRevision:r.acknowledgeChangeRevision,authority:d.base.synthetic?'synthetic organizer declaration; not application authentication' as const:'authenticated organizer approval' as const};
    const approval:ApprovalRecord=freeze({...body,approvalDigest:digest(body)}),approvals=new Map(m.approvals);approvals.set(approval.id,approval);
    const updated:DraftRecord={...d,status:'approved',currentApprovalId:approval.id};
    const next=append(this.#replaceDraft({...m,approvalCounter:m.approvalCounter+1,approvals},updated),'approved',now,actor,d.representation.id,approval);
    return this.#commit(next,approval);
  });}
  reject(request:unknown,now:number):WorkflowResult<ResponsePreview>{return result(()=>{
    const r=flat(request,['eventId','actorId','draftId','draftRevision','draftDigest']),actor=this.#actor(r),d=this.#bound(r);this.#requireEditable(d);this.#at(now);
    const updated:DraftRecord={...d,status:'rejected',currentApprovalId:null},next=append(this.#replaceDraft(this.#memory,updated),'rejected',now,actor,d.representation.id);
    return this.#commit(next,this.#preview(updated,next,now));
  });}
  apply(request:unknown,now:number):WorkflowResult<AppliedOutcome>{return result(()=>{
    const r=flat(request,['eventId','actorId','draftId','draftRevision','draftDigest','approvalId','approvalDigest','operationKey']);
    if(r.eventId!==this.#change.eventId)return refuse('CROSS_EVENT');
    const operationKey=str(r,'operationKey');if(!/^[A-Za-z0-9._-]{1,64}$/.test(operationKey))return refuse('INVALID_REQUEST','operation key');
    const actorText=str(r,'actorId'),scopeKey=canonicalResponseValue([r.eventId,actorText,'apply_response',operationKey]),fingerprint=digest(r);
    const old=this.#memory.receipts.get(scopeKey);if(old){if(old.fingerprint!==fingerprint)return refuse('OPERATION_KEY_CONFLICT');return freeze({receipt:old.receipt,replayed:true});}
    const actor=this.#actor(r),d=this.#bound(r);this.#requireEditable(d);this.#requireTime(d,now);this.#requireCurrent(d);
    const a=this.#memory.approvals.get(str(r,'approvalId'));
    if(!a)return refuse('APPROVAL_REQUIRED');
    if(a.approvalDigest!==r.approvalDigest)return refuse('INVALID_APPROVAL');
    if(d.currentApprovalId!==a.id||a.draftId!==d.representation.id||a.draftRevision!==d.representation.draftRevision||a.draftDigest!==this.#draftDigest(d)||a.actorId!==actor||a.sourceReadSetDigest!==readSet(this.#memory,this.#change)||a.consentDigest!==digest(d.consent))return refuse('STALE_APPROVAL');
    if(now>=a.expiresAt)return refuse('EXPIRED_REVIEW');
    const blockers=this.#blockers(d,this.#memory,now);if(blockers.length)return refuse('BLOCKED',...blockers);
    if(this.#memory.receipts.size>=32)return refuse('CAPACITY_LIMIT','receipts');
    const prepared=prepareAppliedSnapshot(this.#memory.source,this.#change,d.representation.operations);if(!prepared.ok)return refuse(prepared.code,...prepared.reasons);
    const m=this.#memory,reviewTaskIds=[...new Set([...m.reviewTaskIds,...d.impact.reviewTaskIds])].sort(ascii);
    const receipt:LocalReceipt=freeze({id:`RECEIPT-${digest(scopeKey)}`,eventId:m.source.event.id,actorId:actor,scope:'apply_response',operationKey,requestFingerprint:fingerprint,draftId:d.representation.id,draftDigest:this.#draftDigest(d),approvalId:a.id,beforeRevision:m.source.revision,afterRevision:prepared.value.revision,appliedAt:now,operations:d.representation.operations,reviewTaskIds,guarantee:'bounded in-memory lifetime only; not durable distributed exactly-once'});
    const receipts=new Map(m.receipts);receipts.set(scopeKey,{fingerprint,receipt});
    const updated:DraftRecord={...d,status:'applied'};
    const next=append(this.#replaceDraft({...m,source:prepared.value,epoch:m.epoch+1,receipts,reviewTaskIds},updated),'applied',now,actor,d.representation.id,receipt);
    return this.#commit(next,{receipt,replayed:false});
  });}
  refreshSource(input:unknown,now:number):WorkflowResult<LocalStateView>{return result(()=>{
    this.#at(now);
    try{
      const checked=validateSeminarSnapshot(input);if(!checked.ok)return refuse('INVALID_INPUT',checked.error.code);
      if(checked.value.event.id!==this.#change.eventId)return refuse('CROSS_EVENT');
      getImpact(checked.value,this.#change);
      const next=append({...this.#memory,source:checked.value,epoch:this.#memory.epoch+1,sourceReadHealthy:true},'source_refreshed',now,'explicit-local-source-refresh',null);
      return this.#commit(next,this.#stateView(next));
    }catch(e){
      // Failed authoritative synthetic reads invalidate freshness, never the program.
      if(e instanceof Refusal)this.#fenceRead('source');
      throw e;
    }
  });}
  refreshReviewPolicy(input:unknown,now:number):WorkflowResult<LocalStateView>{return result(()=>{
    this.#at(now);
    try{
      const next=append({...this.#memory,policy:policy(input),epoch:this.#memory.epoch+1,reviewPolicyReadHealthy:true},'review_policy_refreshed',now,'explicit-local-policy-refresh',null);
      return this.#commit(next,this.#stateView(next));
    }catch(e){if(e instanceof Refusal)this.#fenceRead('review');throw e;}
  });}
  #stateView(m:Memory):LocalStateView{return freeze({source:m.source,rootChange:this.#change,sourceEpoch:m.epoch,sourceReadHealthy:m.sourceReadHealthy,reviewPolicyReadHealthy:m.reviewPolicyReadHealthy,reviewPolicy:m.policy,reviewTaskIds:m.reviewTaskIds,history:m.history,receipts:[...m.receipts.values()].map(x=>x.receipt),draftIds:[...m.drafts.keys()].sort(ascii),lastAcceptedTime:m.lastAt});}
}
export function createResponseSession(snapshot:unknown,change:unknown,reviewPolicy:unknown):WorkflowResult<ResponseSession>{return result(()=>{
  const s=validateSeminarSnapshot(snapshot);if(!s.ok)return refuse('INVALID_INPUT',s.error.code);
  const c=validateChangeRepresentation(change,s.value);if(!c.ok)return refuse('INVALID_INPUT',c.error.code);
  getImpact(s.value,c.value);
  return new LocalController(s.value,c.value,policy(reviewPolicy));
});}
