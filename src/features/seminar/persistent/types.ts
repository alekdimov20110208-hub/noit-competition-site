import type {
  Booking,
  GroupPolicy,
  SessionPolicy,
  PracticeType,
  SpaceType,
  EquipmentType,
} from "../../../../server/src/events/training-catalog.ts";
import type { ProfileBinding } from "../../../../server/src/events/domain-profiles.ts";
export type Availability = {
  startLocal: string;
  endLocal: string;
  state: "available" | "unavailable" | "unknown";
};
export type Instructor = {
  id: string;
  label: string;
  practiceTypes: string[];
  groupIds: string[];
  capabilityConfirmed: boolean;
  availability: Availability[];
};
export type Club = {
  id: string;
  label: string;
  confirmation: "pending" | "confirmed" | "declined";
};
export type Group = GroupPolicy & {
  id: string;
  label: string;
  expectedHeadcount: number;
  clubId: string | null;
  compositionConfirmed: boolean;
};
export type Zone = {
  space?: SpaceType;
  sharedWith?: string;
  id: string;
  label: string;
  configuredCapacity: number;
  availability: Availability[];
};
export type Pool = {
  id: string;
  label: string;
  equipmentType: EquipmentType;
  supplyUnknown?: boolean;
  totalUnits: number;
  unavailableUnits: number;
};
export type Session = SessionPolicy & {
  id: string;
  title: string;
  practiceType: PracticeType;
  startLocal: string;
  endLocal: string;
  instructorId: string | null;
  groupIds: string[];
  zoneId: string | null;
  equipment: Booking[];
  assignmentConfirmed: boolean;
};
export type Program = {
  instructors: Instructor[];
  clubs: Club[];
  groups: Group[];
  zones: Zone[];
  equipmentPools: Pool[];
  sessions: Session[];
  taskEdges: { prerequisiteTaskId: string; dependentTaskId: string }[];
  policy: Record<string, number>;
};
export type Collection =
  "instructors" | "clubs" | "groups" | "zones" | "equipmentPools" | "sessions";
export type Proposal = {
  id: string;
  version: number;
  stale: boolean;
  change: {
    instructorId: string;
    interval: { startAt: string; endAt: string };
  };
  impact: {
    ok: boolean;
    directSessionIds: string[];
    reviewTaskIds: string[];
    affectedGroupIds?: string[];
    contextOnly?: { zoneIds: string[]; equipmentPoolIds: string[] };
    paths?: unknown[];
  };
  preview: {
    digest: string;
    workflowStatus: string;
    plan: {
      blockingReasons: string[];
      operations: { sessionId: string; instructorId: string }[];
    };
    requiredConsent: { sessionId: string; instructorId: string }[];
    recordedConsent: { sessionId: string; decision: string }[];
    approvalEligibility: { eligible: boolean; blockingReasons: string[] };
    beforeAfter: {
      sessionId: string;
      beforeInstructorId: string;
      afterInstructorId: string;
    }[];
  };
  approval: { id: string; approvalDigest: string } | null;
};
export type SeminarView = {
  enabled: true;
  event: {
    profile?: ProfileBinding;
    id: string;
    name: string;
    startDate: string;
    endDate: string;
    timezone: string;
  };
  revision: number;
  program: Program;
  validation: {
    outcome: string;
    empty: boolean;
    draftSessionIds: string[];
    demands?: {
      sessionId: string;
      poolId: string;
      required: number | null;
      reserved: number;
      available: number | null;
    }[];
    warnings?: { sessionId: string; code: string; text: string }[];
    findings: {
      actual?: number;
      required?: number;
      deficit?: number;
      expectedLabel?: string;
      observedLabel?: string;
      dimension?: string;
      code: string;
      status: string;
      sessionIds: string[];
      entityIds: string[];
      explanation: string;
      totalDemand?: number;
      availableSupply?: number;
    }[];
  };
  tasks: { id: string; title: string; status: string }[];
  taskLinks: { session_id: string; task_id: string }[];
  responses: Proposal[];
  history: {
    id: string;
    action: string;
    evidence: Record<string, unknown>;
    created_at: string;
  }[];
};
