// SPDX-License-Identifier: GPL-3.0-only
import type {SeminarSnapshot,ResponseDraft,SessionId,InstructorId,MemberRefId,TaskId,InstructorUnavailableChange,Interval} from './types.ts';
import type {ProgramEvaluation,ProgramFinding} from './program-types.ts';
import type {ImpactAssessment,ImpactResult} from './impact-types.ts';
export type Replacement = ResponseDraft['operations'][number];
export type ImpactComputer=(snapshot:SeminarSnapshot,change:InstructorUnavailableChange)=>ImpactResult;
export interface CandidateEvaluation {
  readonly sessionId:SessionId;readonly instructorId:InstructorId;
  readonly suitability:'confirmed_constraints'|'rejected';
  readonly reasonCodes:readonly string[];
  readonly findings:readonly ProgramFinding[];
  readonly findingsTruncated:boolean;
  readonly consent:'not_inferred';
}
export interface CandidatePlan {
  readonly orderedSessionIds:readonly SessionId[];
  readonly operations:readonly Replacement[];
  readonly candidates:readonly CandidateEvaluation[];
  readonly unresolvedSessionIds:readonly SessionId[];
  readonly blockingReasons:readonly string[];
  readonly technicalValidation:ProgramEvaluation;
  readonly remainingDisruptedSessionIds:readonly SessionId[];
  readonly enumeration:{readonly evaluationBudget:256;readonly evaluations:number;readonly budgetExhausted:boolean;readonly strategy:'deterministic prefix enumeration; not a global optimum'};
  readonly technicalAssumption:'proposed confirmations are simulated only for constraint evaluation; consent remains separate';
}
export interface ReviewPolicy {readonly id:'SYN-LOCAL-REVIEW';readonly version:string;readonly ttlMs:number}
export interface ConsentRequirement {
  readonly instructorId:InstructorId;readonly sessionId:SessionId;readonly role:'lead';readonly interval:Interval;
  readonly assignmentBindingDigest:string;
}
export interface ConsentEvidence extends ConsentRequirement {
  readonly id:string;readonly eventId:SeminarSnapshot['event']['id'];readonly draftId:ResponseDraft['id'];
  readonly proposalRevision:string;readonly recordedAgainstDraftRevision:string;readonly evidenceRevision:string;
  readonly decision:'accepted'|'declined'|'unknown';readonly recordedBy:MemberRefId;readonly recordedAt:number;
  readonly simulation:'SIMULATED instructor consent; no real communication'|'organizer-recorded consent obtained outside BudoGraph';
}
export interface ApprovalRecord {
  readonly id:string;readonly eventId:SeminarSnapshot['event']['id'];readonly actorId:MemberRefId;
  readonly draftId:ResponseDraft['id'];readonly draftRevision:string;readonly draftDigest:string;
  readonly sourceReadSetDigest:string;readonly sourceRevision:string;readonly sourceEpoch:number;
  readonly seminarPolicyRef:string;readonly reviewPolicyRef:string;readonly consentDigest:string;
  readonly approvedAt:number;readonly expiresAt:number;readonly acknowledgeChangeRevision:boolean;
  readonly approvalDigest:string;readonly authority:'synthetic organizer declaration; not application authentication'|'authenticated organizer approval';
}
export interface LocalReceipt {
  readonly id:string;readonly eventId:SeminarSnapshot['event']['id'];readonly actorId:MemberRefId;
  readonly scope:'apply_response';readonly operationKey:string;readonly requestFingerprint:string;
  readonly draftId:ResponseDraft['id'];readonly draftDigest:string;readonly approvalId:string;
  readonly beforeRevision:string;readonly afterRevision:string;readonly appliedAt:number;
  readonly operations:readonly Replacement[];readonly reviewTaskIds:readonly TaskId[];
  readonly guarantee:'bounded in-memory lifetime only; not durable distributed exactly-once';
}
export interface ResponsePreview {
  readonly representation:ResponseDraft;
  readonly proposalRevision:string;
  readonly workflowStatus:'draft'|'approved'|'rejected'|'applied';
  readonly digest:string;
  readonly sourceDigest:string;readonly sourceReadSetDigest:string;readonly sourceEpoch:number;
  readonly policyRefs:readonly string[];
  readonly beforeAfter:readonly {readonly sessionId:SessionId;readonly beforeInstructorId:InstructorId;readonly afterInstructorId:InstructorId;readonly interval:Interval;readonly role:'lead';readonly newConfirmation:'pending'}[];
  readonly plan:CandidatePlan;
  readonly requiredConsent:readonly ConsentRequirement[];readonly recordedConsent:readonly ConsentEvidence[];
  readonly impactedTaskIds:readonly TaskId[];
  readonly pendingAssignmentValidation:ProgramEvaluation;
  readonly freshness:{readonly createdAt:number;readonly expiresAt:number;readonly assessedAt:number;readonly sourceCurrent:boolean;readonly changeRevisionReviewRequired:boolean};
  readonly approvalEligibility:{readonly eligible:boolean;readonly blockingReasons:readonly string[];readonly changeRevisionAcknowledgmentRequired:boolean};
  readonly currentApprovalId:string|null;
  readonly humanApproval:'explicit exact approval required; proposal is not approval';
}
export interface HistoryEntry {
  readonly sequence:number;readonly kind:'draft_created'|'draft_revised'|'consent_recorded'|'approved'|'rejected'|'applied'|'source_refreshed'|'review_policy_refreshed';
  readonly at:number;readonly draftId:string|null;readonly actorId:string;
  readonly sourceRevision:string;readonly evidence:ConsentEvidence|ApprovalRecord|LocalReceipt|null;
}
export interface LocalStateView {
  readonly source:SeminarSnapshot;readonly rootChange:InstructorUnavailableChange;readonly sourceEpoch:number;readonly sourceReadHealthy:boolean;readonly reviewPolicyReadHealthy:boolean;
  readonly reviewPolicy:ReviewPolicy;readonly reviewTaskIds:readonly TaskId[];
  readonly history:readonly HistoryEntry[];readonly receipts:readonly LocalReceipt[];
  readonly draftIds:readonly string[];readonly lastAcceptedTime:number;
}
export type WorkflowCode='INVALID_INPUT'|'INVALID_REQUEST'|'UNAUTHORIZED_SYNTHETIC_ACTOR'|'CROSS_EVENT'|'DRAFT_NOT_FOUND'|'STALE_DRAFT'|'STALE_SOURCE'|'EXPIRED_REVIEW'|'INVALID_TIME'|'CAPACITY_LIMIT'|'BLOCKED'|'REJECTED'|'ALREADY_APPLIED'|'CONSENT_MISMATCH'|'EVIDENCE_REVISION_CONFLICT'|'APPROVAL_REQUIRED'|'INVALID_APPROVAL'|'STALE_APPROVAL'|'OPERATION_KEY_CONFLICT'|'FINAL_STATE_INVALID'|'REVISION_EXHAUSTED';
export type WorkflowResult<T>={readonly ok:true;readonly value:T}|{readonly ok:false;readonly code:WorkflowCode;readonly reasons:readonly string[]};
export interface AppliedOutcome {readonly receipt:LocalReceipt;readonly replayed:boolean}
export interface ResponseSession {
  getState():LocalStateView;
  createDraft(request:unknown,now:number):WorkflowResult<ResponsePreview>;
  getDraft(id:string,now:number):WorkflowResult<ResponsePreview>;
  reviseDraft(request:unknown,operations:unknown,now:number):WorkflowResult<ResponsePreview>;
  recordConsent(request:unknown,now:number):WorkflowResult<ResponsePreview>;
  approve(request:unknown,now:number):WorkflowResult<ApprovalRecord>;
  reject(request:unknown,now:number):WorkflowResult<ResponsePreview>;
  apply(request:unknown,now:number):WorkflowResult<AppliedOutcome>;
  refreshSource(snapshot:unknown,now:number):WorkflowResult<LocalStateView>;
  refreshReviewPolicy(policy:unknown,now:number):WorkflowResult<LocalStateView>;
}
export interface AdmittedContext {readonly snapshot:SeminarSnapshot;readonly change:InstructorUnavailableChange;readonly impact:ImpactAssessment}
