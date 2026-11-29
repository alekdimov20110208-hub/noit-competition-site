// SPDX-License-Identifier: GPL-3.0-only
import type { InstructorId,SessionId,GroupId,TaskId,ClubId,ZoneId,PoolId,EventId,InstructorUnavailableChange,ValidationError,Confirmation,TrainingSession,OrganizationalTaskReference } from './types.ts';
import type { ProgramEvaluation,ComputedInterval } from './program-types.ts';
export type ImpactNode = {readonly kind:'instructor';readonly id:InstructorId} |
  {readonly kind:'session';readonly id:SessionId}|{readonly kind:'group';readonly id:GroupId}|
  {readonly kind:'task';readonly id:TaskId}|{readonly kind:'club';readonly id:ClubId}|
  {readonly kind:'zone';readonly id:ZoneId}|{readonly kind:'pool';readonly id:PoolId};
export type CausalRelation = 'required_teaching_assignment'|'session_group'|'review_on_change'|'task_prerequisite';
export type ContextRelation = 'group_club_contribution'|'session_zone_allocation'|'equipment_reservation';
export type WitnessRelation = CausalRelation|ContextRelation;
export interface WitnessIndexEntry {
  readonly target:ImpactNode;
  readonly predecessor:ImpactNode;
  readonly relationship:WitnessRelation;
  readonly purpose:'causal'|'context_only';
  readonly fullNodeCount:number;
}
export interface DetailedWitness {
  readonly target:ImpactNode;
  readonly purpose:'causal'|'context_only';
  readonly nodes:readonly ImpactNode[];
  readonly relationships:readonly WitnessRelation[];
  readonly fullNodeCount:number;
  readonly omittedNodeCount:number;
  readonly pathTruncated:boolean;
}
export interface ImpactProvenance {
  readonly engineVersion:'ds02.3.0';
  readonly eventId:EventId;
  readonly schemaVersion:'budograph.seminar-foundation.v1';
  readonly snapshotRevision:string;
  readonly changeRecordedRevision:string;
  readonly revisionRelation:'matches_snapshot'|'different_revision_review_required';
  readonly policyRef:string;
  readonly canonicalSnapshotSha256:string;
  readonly canonicalChangeSha256:string;
  readonly assessmentInputSha256:string;
  readonly digestMeaning:'content identity only; no authorization, freshness or approval guarantee';
}
export interface MissingAssignment {
  readonly rule:'R12';
  readonly code:'REQUIRED_INSTRUCTOR_UNAVAILABLE';
  readonly instructorId:InstructorId;
  readonly sessionId:SessionId;
  readonly role:'lead';
  readonly previousConfirmation:Confirmation;
  readonly assignmentSourceRevision:string;
  readonly originalSessionInterval:TrainingSession['interval'];
  readonly overlapInterval:ComputedInterval;
  readonly missingRequiredLeadCount:1;
  readonly resolution:'pending_human_resolution';
  readonly explanation:string;
}
export interface ImpactAssessment {
  readonly ok:true;
  readonly scope:'instructor-unavailability-impact-only';
  readonly outcome:'pending_resolution'|'no_causal_disruption';
  readonly rootChange:InstructorUnavailableChange;
  readonly provenance:ImpactProvenance;
  readonly scenario:{readonly kind:'read-only-explicit-unavailability-overlay';readonly sourceSnapshotUnchanged:true;readonly createsRevision:false;readonly overridesHistoricalFacts:false};
  readonly directSessionIds:readonly SessionId[];
  readonly affectedGroupIds:readonly GroupId[];
  readonly directReviewTaskIds:readonly TaskId[];
  readonly transitiveReviewTaskIds:readonly TaskId[];
  readonly reviewTaskIds:readonly TaskId[];
  readonly contextOnly:{readonly clubIds:readonly ClubId[];readonly zoneIds:readonly ZoneId[];readonly equipmentPoolIds:readonly PoolId[];readonly propagation:'terminal_informational_only'};
  readonly unaffected:{readonly sessionIds:readonly SessionId[];readonly groupIds:readonly GroupId[];readonly taskIds:readonly TaskId[];readonly otherInstructorIds:readonly InstructorId[];readonly clubsOutsideContext:readonly ClubId[];readonly zonesOutsideContext:readonly ZoneId[];readonly poolsOutsideContext:readonly PoolId[];readonly meaning:'outside this change projection; not proof of operational validity'};
  readonly counts:{readonly disruptedSessions:number;readonly affectedGroups:number;readonly directReviewTasks:number;readonly transitiveReviewTasks:number;readonly reviewTasks:number;readonly contextClubs:number;readonly contextZones:number;readonly contextPools:number;readonly unaffectedSessions:number;readonly unaffectedTasks:number;readonly participantCount:'not_computed'};
  readonly missingRequiredAssignments:readonly MissingAssignment[];
  readonly taskReviewProjection:readonly {readonly taskId:TaskId;readonly category:'direct'|'transitive';readonly originalStatus:OrganizationalTaskReference['status'];readonly requiresReview:true}[];
  readonly witnessIndex:readonly WitnessIndexEntry[];
  readonly witnesses:readonly DetailedWitness[];
  readonly detail:{readonly pageIndex:number;readonly pageSize:50;readonly maxPathNodes:50;readonly totalWitnesses:number;readonly totalPages:number;readonly returnedWitnesses:number;readonly witnessesOmittedOnThisPage:number;readonly totalOverlongPaths:number;readonly pathsTruncatedOnThisPage:number;readonly hasNextPage:boolean;readonly detailsTruncated:boolean;readonly exactIdsAndCountsPreserved:true};
  readonly validation:{readonly basis:'unchanged_input_snapshot';readonly program:ProgramEvaluation;readonly explicitChangeAssessment:'R12 missingRequiredAssignments is separate and authoritative for this declared unavailability'};
  readonly humanEventApproval:'not_evaluated';
}
export interface InvalidImpact {
  readonly ok:false;
  readonly scope:'instructor-unavailability-impact-only';
  readonly outcome:'invalid_input';
  readonly error:{readonly stage:'snapshot'|'change'|'request';readonly code:ValidationError['code']|'INVALID_PAGE';readonly path:string};
}
export type ImpactResult = ImpactAssessment|InvalidImpact;
