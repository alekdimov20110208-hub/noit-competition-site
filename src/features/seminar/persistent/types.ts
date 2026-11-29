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
export type Group = {
  id: string;
  label: string;
  expectedHeadcount: number;
  clubId: string | null;
  compositionConfirmed: boolean;
};
export type Zone = {
  id: string;
  label: string;
  configuredCapacity: number;
  availability: Availability[];
};
export type Pool = {
  id: string;
  label: string;
  equipmentType: "jo" | "bokken";
  totalUnits: number;
  unavailableUnits: number;
};
export type Session = {
  id: string;
  title: string;
  practiceType: "tai-jutsu" | "jo" | "bokken";
  startLocal: string;
  endLocal: string;
  instructorId: string | null;
  groupIds: string[];
  zoneId: string | null;
  equipment: { poolId: string; quantity: number }[];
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
    findings: {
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
