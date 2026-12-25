// SPDX-License-Identifier: GPL-3.0-only
// Synthetic local model. These identifiers confer no application authority.
declare const idBrand: unique symbol;
export type Id<K extends string> = string & { readonly [idBrand]: K };
export type EventId = Id<'event'>;
export type InstructorId = Id<'instructor'>;
export type ClubId = Id<'club'>;
export type GroupId = Id<'group'>;
export type ZoneId = Id<'zone'>;
export type SegmentId = Id<'segment'>;
export type PoolId = Id<'pool'>;
export type TaskId = Id<'task'>;
export type MemberRefId = Id<'membership-reference'>;
export type SessionId = Id<'training-session'>;
export type ChangeId = Id<'operational-change'>;
export type ProposalId = Id<'response-draft'>;
import type { DisciplineKey } from "../../events/domain-profiles.ts";
import type { PracticeType, EquipmentType } from "../../events/training-catalog.ts";
export type { PracticeType, EquipmentType };
export type Confirmation = 'pending' | 'confirmed' | 'declined';
export interface Interval { readonly startAt: string; readonly endAt: string }
interface Owned<K extends string> {
  readonly id: Id<K>;
  readonly eventId: EventId;
  readonly version: number;
}
export interface SeminarEvent {
  readonly id: EventId;
  readonly label: string;
  readonly discipline: DisciplineKey;
  readonly startDate: string;
  readonly endDate: string;
  readonly timeZone: string;
  readonly organizerRefId: MemberRefId;
  readonly venueId: 'VENUE-SYN-01';
  readonly operatingWindows: readonly { readonly date: string; readonly startTime: string; readonly endTime: string }[];
}
export interface MembershipReference extends Owned<'membership-reference'> {
  readonly label: string;
  readonly declaredRole: 'ORGANIZER' | 'MEMBER';
}
export interface Instructor extends Owned<'instructor'> {
  readonly label: string;
  readonly discipline: DisciplineKey;
  readonly capabilities: readonly {
    readonly practiceType: PracticeType;
    readonly allowedGroupIds: readonly GroupId[];
    readonly evidenceState: 'synthetic-confirmed' | 'organizer-confirmed' | 'unknown';
    readonly verifiedByMemberRefId: MemberRefId;
  }[];
  readonly availability: readonly { readonly interval: Interval; readonly state: 'available' | 'unavailable' | 'unknown' }[];
}
export interface Club extends Owned<'club'> { readonly label: string; readonly confirmation: Confirmation }
export interface ParticipantGroup extends Owned<'group'> {
  readonly label: string;
  readonly expectedHeadcount: number;
  readonly discipline: DisciplineKey;
  readonly rankScope: string; // Inert audience label; no federation rank comparison.
  readonly compositionConfirmed: boolean;
}
export interface PhysicalSegment extends Owned<'segment'> { readonly label: string }
export interface TatamiZone extends Owned<'zone'> {
  readonly label: string;
  readonly configuredCapacity: number;
  readonly usableAreaM2?: number;
  readonly availability: readonly Interval[];
}
export interface EquipmentPool extends Owned<'pool'> {
  readonly label: string;
  readonly equipmentType: EquipmentType;
  readonly totalUnits: number;
  readonly unavailableUnits: number;
  readonly venueId: 'VENUE-SYN-01';
}
export interface TrainingSession extends Owned<'training-session'> {
  readonly title: string;
  readonly practiceType: PracticeType;
  readonly interval: Interval;
  readonly status: 'planned' | 'cancelled' | 'completed';
}
export interface OrganizationalTaskReference extends Owned<'task'> {
  readonly title: string;
  readonly deadline: string;
  readonly deadlineTime: string;
  readonly assignedMemberRefId: MemberRefId;
  readonly status: 'not-started' | 'in-progress' | 'blocked' | 'completed';
}
export interface SeminarPolicy {
  readonly id: 'SYN-SEMINAR-OPS';
  readonly version: '1';
  readonly ownerMemberRefId: MemberRefId;
  readonly policyOrigin: 'synthetic-organizer-configuration' | 'organizer-configuration';
  readonly groupMembershipAssumption: 'disjoint';
  readonly requiredLeadCount: 1;
  readonly setupMinutes: number;
  readonly instructorBreakMinutes: number;
  readonly groupBreakMinutes: number;
  readonly zoneTurnaroundMinutes: number;
  readonly equipmentTurnaroundMinutes: number;
  readonly equipmentRequirements: readonly {
    readonly practiceType: 'jo' | 'bokken';
    readonly equipmentType: EquipmentType;
    readonly unitsPerParticipant: number;
  }[];
}
interface Link { readonly eventId: EventId }
export type OperationalRelationship =
  | (Link & { readonly kind: 'teaching_assignment'; readonly sessionId: SessionId; readonly instructorId: InstructorId; readonly role: 'lead' | 'assistant'; readonly confirmation: Confirmation; readonly sourceRevision: string })
  | (Link & { readonly kind: 'session_group'; readonly sessionId: SessionId; readonly groupId: GroupId })
  | (Link & { readonly kind: 'group_club_contribution'; readonly groupId: GroupId; readonly clubId: ClubId; readonly expectedCount: number })
  | (Link & { readonly kind: 'zone_segment'; readonly zoneId: ZoneId; readonly segmentId: SegmentId })
  | (Link & { readonly kind: 'session_zone_allocation'; readonly sessionId: SessionId; readonly zoneId: ZoneId; readonly mode: 'exclusive' })
  | (Link & { readonly kind: 'equipment_reservation'; readonly sessionId: SessionId; readonly poolId: PoolId; readonly quantity: number })
  | (Link & { readonly kind: 'task_session_link'; readonly taskId: TaskId; readonly sessionId: SessionId; readonly relation: 'review_on_change'; readonly version: number })
  | (Link & { readonly kind: 'task_prerequisite'; readonly prerequisiteTaskId: TaskId; readonly dependentTaskId: TaskId; readonly semantics: 'finish-to-start' });
export interface SeminarSnapshot {
  readonly schemaVersion: 'budograph.seminar-foundation.v1';
  readonly synthetic: boolean;
  readonly revision: string;
  readonly event: SeminarEvent;
  readonly policy: SeminarPolicy;
  readonly membershipReferences: readonly MembershipReference[];
  readonly instructors: readonly Instructor[];
  readonly clubs: readonly Club[];
  readonly groups: readonly ParticipantGroup[];
  readonly physicalSegments: readonly PhysicalSegment[];
  readonly zones: readonly TatamiZone[];
  readonly equipmentPools: readonly EquipmentPool[];
  readonly sessions: readonly TrainingSession[];
  readonly taskReferences: readonly OrganizationalTaskReference[];
  readonly relationships: readonly OperationalRelationship[];
}
// Representations only: there is no change recorder, propagation or execution.
export interface InstructorUnavailableChange {
  readonly id: ChangeId;
  readonly eventId: EventId;
  readonly kind: 'instructor_unavailable';
  readonly instructorId: InstructorId;
  readonly interval: Interval;
  readonly recordedRevision: string;
}
export interface ResponseDraft {
  readonly id: ProposalId;
  readonly eventId: EventId;
  readonly changeId: ChangeId;
  readonly state: 'draft';
  readonly humanApprovalRequired: true;
  readonly baseRevision: string;
  readonly draftRevision: string;
  readonly operations: readonly {
    readonly kind: 'replace_lead_instructor';
    readonly sessionId: SessionId;
    readonly instructorId: InstructorId;
  }[];
}
export type ValidationCode = 'INVALID_SCHEMA' | 'INVALID_ID' | 'DUPLICATE_ID' | 'MISSING_REFERENCE' |
  'CROSS_EVENT' | 'INVALID_INTERVAL' | 'OUTSIDE_EVENT' | 'INVALID_NUMBER' | 'INVALID_DATE' |
  'UNSUPPORTED_RELATIONSHIP' | 'DUPLICATE_RELATIONSHIP' | 'INVALID_CARDINALITY' |
  'INCONSISTENT_COMPOSITION' | 'SELF_DEPENDENCY' | 'TASK_CYCLE' | 'INPUT_LIMIT_EXCEEDED';
export interface ValidationError { readonly code: ValidationCode; readonly path: string }
export type StructuralResult<T> = { readonly ok: true; readonly scope: 'structural-only'; readonly value: T } |
  { readonly ok: false; readonly error: ValidationError };
