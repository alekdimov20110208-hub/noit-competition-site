// SPDX-License-Identifier: GPL-3.0-only
import type { InstructorId, GroupId, ZoneId, SegmentId, PoolId, SessionId, ValidationError } from './types.ts';
export type Rule = 'R01'|'R02'|'R03'|'R04'|'R05'|'R06'|'R07'|'R08'|'R09';
export type Outcome = 'constraints_satisfied'|'conflict'|'unknown'|'invalid_input';
export type ReasonCode = 'ELIGIBILITY_UNKNOWN'|'ELIGIBILITY_MISMATCH'|'SPACE_TYPE_UNKNOWN'|'SPACE_TYPE_MISMATCH'|
  'SUPERVISION_UNCONFIRMED'|'SUPPLY_UNKNOWN'|'RESERVATION_SHORTFALL'|'SPACE_BLOCKED'| 'STRUCTURAL_INPUT'|'ARITHMETIC_BOUNDS'|'POLICY_OWNERSHIP_UNCONFIRMED'|
  'INSTRUCTOR_OVERLAP'|'INSTRUCTOR_BREAK'|'ASSIGNMENT_PENDING'|'ASSIGNMENT_DECLINED'|
  'LEAD_UNCONFIRMED'|'CAPABILITY_UNKNOWN'|'CAPABILITY_GROUP_MISMATCH'|
  'AVAILABILITY_MISSING'|'AVAILABILITY_UNKNOWN'|'AVAILABILITY_CONTRADICTORY'|'INSTRUCTOR_UNAVAILABLE'|
  'GROUP_OVERLAP'|'GROUP_BREAK'|'GROUP_COMPOSITION_UNKNOWN'|'CLUB_CONFIRMATION_UNKNOWN'|'CLUB_DECLINED'|
  'ZONE_OCCUPANCY'|'SHARED_SEGMENT_OCCUPANCY'|'ZONE_AVAILABILITY_UNKNOWN'|'CAPACITY_UNKNOWN'|'CAPACITY_EXCEEDED'|
  'EQUIPMENT_OVERLOAD'|'PRACTICE_POLICY_MISSING'|'PRACTICE_POLICY_INVALID'|'EQUIPMENT_DEMAND_UNKNOWN'|'EQUIPMENT_REQUIREMENT_SHORTFALL';
export interface ComputedInterval { readonly startAt: string; readonly endAt: string }
interface FindingBase {
  readonly rule: Rule;
  readonly status: 'conflict'|'unknown'|'invalid_input';
  readonly sessionIds: readonly SessionId[];
  readonly entityIds: readonly (InstructorId|GroupId|ZoneId|SegmentId|PoolId)[];
  readonly policyRef: string;
  readonly explanation: string;
}
export interface ConstraintFinding extends FindingBase {
  readonly code: Exclude<ReasonCode,'EQUIPMENT_OVERLOAD'>;
  readonly interval?: ComputedInterval;
  readonly actual?: number;
  readonly required?: number;
  readonly dimension?: string;
  readonly expectedLabel?: string;
  readonly observedLabel?: string;
  readonly structuralError?: ValidationError;
}
export interface EquipmentOverloadFinding extends FindingBase {
  readonly code: 'EQUIPMENT_OVERLOAD';
  readonly rule: 'R08';
  readonly status: 'conflict';
  readonly poolId: PoolId;
  readonly interval: ComputedInterval;
  readonly totalDemand: number;
  readonly availableSupply: number;
  readonly deficit: number;
}
export type ProgramFinding = ConstraintFinding|EquipmentOverloadFinding;
export interface ProgramEvaluation {
  readonly scope: 'program-resource-validation-only';
  readonly outcome: Outcome;
  readonly rules: readonly { readonly rule: Rule; readonly outcome: Outcome|'not_evaluated' }[];
  readonly findings: readonly ProgramFinding[];
  readonly context: 'synthetic-organizer-policy; no authentication, qualification or physical safety certification';
  readonly humanEventApproval: 'not_evaluated';
}
