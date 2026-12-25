// SPDX-License-Identifier: GPL-3.0-only
// Unwired, deterministic domain data and proposals. No authority or persistence.
export type UUID = string;
export type EventId = UUID;
export type PortalPersonId = UUID;
export type RequestId = UUID;
export type GroupId = UUID;
export type MemberId = UUID;

export type DomainCode =
  | "INVALID_INPUT" | "INVALID_POLICY" | "INPUT_LIMIT_EXCEEDED"
  | "INVALID_REFERENCE" | "INCOMPATIBLE_GROUP" | "UNREPRESENTABLE"
  | "SOURCE_INCOMPLETE" | "SOURCE_INCONSISTENT" | "DRIFT_DETECTED"
  | "STALE_SOURCE" | "STALE_REQUEST" | "STALE_PERSON" | "STALE_REVIEW"
  | "REVISION_EXHAUSTED" | "REVISION_LIMIT" | "CHANGE_PENDING"
  | "NO_PENDING_CHANGE" | "INVALID_TRANSITION" | "ATTENDANCE_MODE_REQUIRED"
  | "KNOWN_DUPLICATE" | "DUPLICATE_REVIEW_REQUIRED" | "DUPLICATE_CANONICAL_PERSON"
  | "REJOIN_REVIEW_REQUIRED" | "WITHDRAWAL_REMOVAL_REQUIRED"
  | "RECONCILIATION_REQUIRED" | "IDEMPOTENCY_CONFLICT" | "RECEIPT_SCOPE_MISMATCH"
  | "SCOPE_MISMATCH" | "INVALID_TIME";
export interface DomainFailure { readonly code: DomainCode; readonly path: string }
export type DomainResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: DomainFailure };
export class PortalDomainError extends Error {
  readonly code: DomainCode;
  readonly path: string;
  constructor(code: DomainCode, path: string) {
    super(code); this.name = "PortalDomainError"; this.code = code; this.path = path;
  }
}
export function reject(code: DomainCode, path = "$"): never {
  throw new PortalDomainError(code, path);
}
export function immutable<T>(value: T): T {
  if (value !== null && typeof value === "object") {
    for (const child of Object.values(value)) immutable(child);
    Object.freeze(value);
  }
  return value;
}
export function evaluate<T>(action: () => T): DomainResult<T> {
  try { return immutable({ ok: true as const, value: action() }); }
  catch (error) {
    return immutable({ ok: false as const, error: {
      code: error instanceof PortalDomainError ? error.code : "INVALID_INPUT",
      path: error instanceof PortalDomainError ? error.path : "$",
    } });
  }
}
export type Mutable<T> = T extends readonly (infer U)[] ? Mutable<U>[] :
  T extends object ? { -readonly [K in keyof T]: Mutable<T[K]> } : T;
/** Only already-admitted JSON data; never an arbitrary object/credential store. */
export function detached<T>(value: T): Mutable<T> {
  return JSON.parse(JSON.stringify(value)) as Mutable<T>;
}

export interface PortalPolicy {
  readonly maxActiveParticipants: number;
  readonly maxRequestRoots: number;
  readonly maxGroups: number;
  readonly maxSessions: number;
  readonly maxNonWithdrawalRevisions: number;
  readonly maxNameCodePoints: number;
  readonly maxNameBytes: number;
  readonly maxEmailChars: number;
  readonly maxExperienceCodePoints: number;
  readonly maxEquipmentItems: number;
  readonly maxEquipmentQuantity: number;
  readonly maxOtherLabelCodePoints: number;
  readonly maxInputBytes: number;
  readonly maxBlockLabelCodePoints: number;
  readonly maxDisciplineKeyChars: number;
  readonly maxRevision: number;
}
export interface EventFacts {
  readonly id: EventId; readonly version: number;
  readonly startDate: string; readonly endDate: string; readonly timeZone: string;
}
export interface GroupFacts extends Readonly<import("../events/training-catalog.ts").GroupPolicy> {
  readonly id: GroupId; readonly label: string;
  readonly expectedHeadcount: number; readonly clubId: UUID | null;
  readonly compositionConfirmed: boolean;
}
export interface ClubFacts {
  readonly id: UUID; readonly label: string;
  readonly confirmation: "pending" | "confirmed" | "declined";
}
export type PracticeType = import("../events/training-catalog.ts").PracticeType;
export type EquipmentType = "jo" | "bokken";
export interface SessionFacts {
  readonly id: UUID; readonly groupIds: readonly GroupId[];
  readonly practiceType: PracticeType; readonly startAt: string; readonly endAt: string;
}
export interface EquipmentRule {
  readonly practiceType: EquipmentType; readonly equipmentType: EquipmentType;
  readonly unitsPerParticipant: 1;
}
export interface ProgramFacts {
  readonly event: EventFacts; readonly revision: number; readonly groups: readonly GroupFacts[];
  readonly clubs: readonly ClubFacts[]; readonly sessions: readonly SessionFacts[];
  readonly equipmentRules: readonly EquipmentRule[];
}
export interface PortalConfig {
  readonly eventId: EventId; readonly version: number;
  readonly availability: "CLOSED" | "OPEN" | "PAUSED";
  readonly attendanceMode: "MANUAL" | "DERIVED";
  readonly block: { readonly id: UUID; readonly startAt: string;
    readonly endAt: string; readonly label: string };
  readonly allowedGroupIds: readonly GroupId[];
  readonly disciplineKey: string | null;
  readonly fieldPolicy: {
    readonly sport?: import("../events/registration-fields.ts").SportPolicy;
    readonly contactEmail: boolean; readonly experienceText: boolean;
    readonly preferredGroupId: boolean; readonly personalEquipment: boolean;
  };
}
export interface PersonalEquipment {
  readonly kind: EquipmentType | "other"; readonly quantity: number;
  readonly otherLabel: string | null;
}
export interface RegistrationDeclaration {
  readonly answers?: import("../events/registration-fields.ts").Answers;
  readonly displayName: string; readonly clubId: UUID; readonly blockId: UUID;
  readonly adultAttestation: true; readonly noticeVersion: number;
  readonly preferredGroupId: GroupId | null; readonly contactEmail: string | null;
  readonly experienceText: string | null;
  readonly personalEquipment: readonly PersonalEquipment[];
}
export type RevisionKind = "INITIAL" | "CORRECTION" | "WITHDRAWAL";
export interface RequestRevision {
  readonly revision: number; readonly kind: RevisionKind;
  readonly declaration: RegistrationDeclaration | null;
  readonly baseParticipationVersion: number | null;
  readonly createdAt: string; readonly configVersionSeen: number;
}
export interface ReviewSelection {
  readonly personId: PortalPersonId; readonly groupId: GroupId;
  readonly resolution: "NEW" | "EXISTING" | "DISTINCT";
  readonly distinctPersonAcknowledged: boolean;
}
export interface PreparedReview extends ReviewSelection {
  readonly requestRevision: number; readonly configVersion: number;
  readonly programRevision: number;
}
export interface RegistrationState {
  readonly id: RequestId; readonly eventId: EventId; readonly version: number;
  readonly workflow: "DRAFT" | "PENDING" | "READY_FOR_CUTOVER" | "CLOSED";
  readonly revisions: readonly RequestRevision[];
  readonly pendingRevision: number | null;
  readonly canonicalPersonId: PortalPersonId | null;
  readonly lastDecision: "NONE" | "ACCEPTED" | "REJECTED" | "DUPLICATE" | "REMOVED";
  readonly suspectedDuplicate: boolean; readonly review: PreparedReview | null;
}
export interface PersonParticipation {
  readonly id: PortalPersonId; readonly eventId: EventId; readonly version: number;
  readonly status: "ACTIVE" | "REMOVED"; readonly primaryRequestId: RequestId;
  readonly acceptedRequestId: RequestId; readonly acceptedRevision: number;
  readonly groupId: GroupId; readonly clubId: UUID; readonly blockId: UUID;
  readonly accessEpoch: number; readonly confirmedByMemberId: MemberId;
  readonly confirmedAt: string; readonly removedAt: string | null;
  readonly removalReason: "WITHDRAWAL" | "ORGANIZER_REMOVAL" | "DUPLICATE_RESOLUTION" | null;
}
export interface SourceStamp {
  readonly eventId: EventId; readonly eventVersion: number;
  readonly configVersion: number; readonly requestEpoch: number;
  readonly attendanceEpoch: number; readonly programRevision: number;
  readonly completeCollectionDigest: string;
}
export interface PortalData {
  readonly config: PortalConfig; readonly requests: readonly RegistrationState[];
  readonly people: readonly PersonParticipation[];
}
export interface PortalSnapshot extends PortalData {
  readonly source: SourceStamp;
  readonly completeness: "COMPLETE" | "INCOMPLETE" | "UNKNOWN";
  readonly program: ProgramFacts;
  /** Repository-proven immutable admission bindings; absent evidence stays strict. */
  readonly admissionContracts?: readonly AdmissionContractEvidence[];
}
export interface AdmissionContractEvidence {
  readonly requestId: RequestId; readonly revision: number;
  readonly contractId: UUID; readonly currentContractId: UUID;
  readonly admittedConfig: PortalConfig;
}
export type PrincipalFact =
  | { readonly kind: "REQUEST"; readonly id: RequestId }
  | { readonly kind: "ORGANIZER"; readonly id: MemberId };
export interface EffectReference {
  readonly requestId: RequestId | null; readonly requestRevision: number | null;
  readonly personId: PortalPersonId | null;
}
export interface ReceiptFact {
  readonly eventId: EventId; readonly principal: PrincipalFact;
  readonly operationKind: PortalCommand["kind"]; readonly operationKey: UUID;
  readonly fingerprint: string; readonly effect: EffectReference;
}
export interface TransitionContext {
  readonly now: string; readonly principal: PrincipalFact;
  readonly priorReceipt: ReceiptFact | null;
}
interface CommandBase {
  readonly operationKey: UUID; readonly expectedSource: SourceStamp;
}
interface RequestCommandBase extends CommandBase {
  readonly requestId: RequestId; readonly expectedRequestVersion: number;
  readonly expectedPersonVersion: number | null;
}
export type PortalCommand =
  | (RequestCommandBase & { readonly kind: "INITIAL" | "CORRECTION";
      readonly declaration: RegistrationDeclaration })
  | (RequestCommandBase & { readonly kind: "WITHDRAWAL" })
  | (RequestCommandBase & { readonly kind: "PREPARE" | "CONFIRM";
      readonly reviewedRevision: number; readonly selection: ReviewSelection })
  | (RequestCommandBase & { readonly kind: "REJECT";
      readonly reviewedRevision: number })
  | (RequestCommandBase & { readonly kind: "DUPLICATE";
      readonly reviewedRevision: number; readonly personId: PortalPersonId })
  | (RequestCommandBase & { readonly kind: "REMOVE";
      readonly reviewedRevision: number;
      readonly reason: "WITHDRAWAL" | "ORGANIZER_REMOVAL" | "DUPLICATE_RESOLUTION" })
  | (CommandBase & { readonly kind: "CUTOVER"; readonly requestIds: readonly RequestId[];
      readonly rosterCompleteAcknowledged: boolean; readonly discrepanciesAcknowledged: boolean });

export interface AttendanceEdge {
  readonly eventId: EventId; readonly personId: PortalPersonId; readonly sessionId: UUID;
}
export interface CountReplacement {
  readonly groupId: GroupId; readonly previous: number; readonly proposed: number;
}
export interface AttendanceProjection {
  readonly intent: "CURRENT" | "CANDIDATE";
  readonly basis: SourceStamp;
  readonly groupCounts: readonly { readonly groupId: GroupId; readonly count: number }[];
  readonly sessionCounts: readonly { readonly sessionId: UUID; readonly count: number }[];
  readonly edges: readonly AttendanceEdge[];
  readonly equipmentRequirements: readonly {
    readonly sessionId: UUID; readonly equipmentType: EquipmentType; readonly requiredUnits: number;
  }[];
  readonly countReplacements: readonly CountReplacement[];
  readonly publicationBlockers: readonly ("PENDING_WITHDRAWAL" | "PENDING_MATERIAL_CORRECTION")[];
  readonly personalScheduleHoldPersonIds: readonly PortalPersonId[];
  readonly nativeValidation: "NOT_EVALUATED";
  readonly actualAttendance: "NOT_EVALUATED";
  readonly inventoryOrReservationEffects: "NONE";
}
export interface TransitionPlan {
  readonly kind: "PROPOSED_TRANSITION" | "REPLAY_PLAN";
  readonly proposedData: PortalData;
  readonly preconditions: SourceStamp;
  readonly collectionRevisionIntents: {
    readonly requestEpoch: number; readonly attendanceEpoch: number;
    readonly configVersion: number;
  };
  readonly projection: AttendanceProjection | null;
  readonly receiptIntent: Omit<ReceiptFact, "effect"> & { readonly effect: EffectReference };
  readonly personalAccessRevocationRequired: readonly PortalPersonId[];
  readonly duplicateLinkGrantsPersonalAccess: false;
  readonly requirements: readonly string[];
  readonly assurances: {
    readonly authentication: "NOT_EVALUATED"; readonly authorization: "NOT_EVALUATED";
    readonly persistence: "NOT_PERFORMED"; readonly nativeValidation: "NOT_EVALUATED";
  };
}

