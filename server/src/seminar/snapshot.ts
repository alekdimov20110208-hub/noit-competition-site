import { operationalReview } from "./operational.ts";
import { resolveProfile } from "../events/domain-profiles.ts";
import type { TransactionDatabase } from "../db/transaction.ts";
import type { EventRow } from "../events/model.ts";
import type {
  SeminarSnapshot,
  OperationalRelationship,
} from "./domain/types.ts";
import { validateSeminarSnapshot } from "./domain/validation.ts";
import { evaluateProgram } from "./domain/program.ts";
import {
  localInstant,
  window,
  fail,
  collections,
  parseEntity,
  type Program,
} from "./model.ts";
export type TaskRow = {
  id: string;
  title: string;
  deadline: string;
  deadline_time: string | null;
  assigned_member_id: string | null;
  status: "not-started" | "in-progress" | "blocked" | "completed";
  version: number;
};
export type TaskLink = { session_id: string; task_id: string };
export async function taskContext(db: TransactionDatabase, eventId: string) {
  const tasks = (
    await db.query(
      `SELECT id,title,to_char(deadline,'YYYY-MM-DD') AS deadline,deadline_time,assigned_member_id,status,version FROM public.task WHERE event_id=$1 AND deleted_at IS NULL ORDER BY id FOR SHARE`,
      [eventId],
    )
  ).rows as TaskRow[];
  const links = (
    await db.query(
      "SELECT session_id,task_id FROM public.seminar_task_link WHERE event_id=$1 ORDER BY session_id,task_id",
      [eventId],
    )
  ).rows as TaskLink[];
  return { tasks, links };
}
export function validateProgram(p: Program, event: EventRow): void {
  const seen = new Set<string>();
  let nodes = 1;
  const caps = {
    instructors: 20,
    clubs: 100,
    groups: 50,
    zones: 20,
    equipmentPools: 50,
    sessions: 100,
  };
  for (const key of collections) {
    if (p[key].length > caps[key]) fail("INPUT_LIMIT_EXCEEDED");
    nodes += p[key].length;
    for (const e of p[key]) {
      if (seen.has(e.id)) fail("DUPLICATE_ID");
      seen.add(e.id);
      if (event.profile) {
        const { id, ...fields } = e;
        parseEntity(key, fields, id, event.profile);
      }
    }
  }
  if (nodes > 400 || Buffer.byteLength(JSON.stringify(p)) > 800000)
    fail("INPUT_LIMIT_EXCEEDED");
  const ref = (key: (typeof collections)[number], id: string | null) => {
    if (id !== null && !p[key].some((x) => x.id === id))
      fail("MISSING_REFERENCE");
  };
  for (const g of p.groups) {
    ref("clubs", g.clubId);
    if (g.compositionConfirmed && !g.clubId) fail("GROUP_CLUB_REQUIRED");
  }
  for (const z of p.zones)
    if (z.sharedWith) {
      const root = p.zones.find((other) => other.id === z.sharedWith);
      if (
        !root ||
        root.sharedWith ||
        z.configuredCapacity > root.configuredCapacity
      )
        fail("INVALID_SHARED_ZONE");
    }
  for (const i of p.instructors) {
    for (const g of i.groupIds) ref("groups", g);
    if (new Set(i.practiceTypes).size !== i.practiceTypes.length)
      fail("DUPLICATE_RELATIONSHIP");
  }
  for (const entity of [...p.instructors, ...p.zones])
    entity.availability = entity.availability.map((a) =>
      window(a, event.timezone, event.start_date, event.end_date),
    );
  for (const s of p.sessions) {
    window(
      { startLocal: s.startLocal, endLocal: s.endLocal, state: "available" },
      event.timezone,
      event.start_date,
      event.end_date,
    );
    ref("instructors", s.instructorId);
    ref("zones", s.zoneId);
    for (const g of s.groupIds) ref("groups", g);
    for (const e of s.equipment) ref("equipmentPools", e.poolId);
    if (new Set(s.equipment.map((e) => e.poolId)).size !== s.equipment.length)
      fail("DUPLICATE_RELATIONSHIP");
  }
  for (const n of Object.values(p.policy))
    if (!Number.isSafeInteger(n) || n < 0 || n > 1440) fail("INVALID_BUFFER");
}
export function buildSnapshot(
  p: Program,
  event: EventRow,
  revision: number,
  actor: string,
  tasks: TaskRow[],
  taskLinks: TaskLink[],
) {
  validateProgram(p, event);
  const incomplete = p.sessions
    .filter((s) => !s.instructorId || !s.zoneId || !s.groupIds.length)
    .map((s) => s.id);
  const complete = p.sessions.filter((s) => !incomplete.includes(s.id));
  const eventId = event.id,
    owned = (id: string) => ({ id, eventId, version: 1 });
  const stamp = (s: string) => localInstant(s, event.timezone);
  const availability = (a: { startLocal: string; endLocal: string }) => ({
    startAt: stamp(a.startLocal),
    endAt: stamp(a.endLocal),
  });
  const relationships: unknown[] = [];
  for (const g of p.groups)
    if (g.clubId)
      relationships.push({
        kind: "group_club_contribution",
        eventId,
        groupId: g.id,
        clubId: g.clubId,
        expectedCount: g.expectedHeadcount,
      });
  for (const z of p.zones)
    relationships.push({
      kind: "zone_segment",
      eventId,
      zoneId: z.id,
      segmentId: z.sharedWith ?? z.id,
    });
  for (const s of complete) {
    relationships.push({
      kind: "teaching_assignment",
      eventId,
      sessionId: s.id,
      instructorId: s.instructorId,
      role: "lead",
      confirmation: s.assignmentConfirmed ? "confirmed" : "pending",
      sourceRevision: String(revision),
    });
    relationships.push({
      kind: "session_zone_allocation",
      eventId,
      sessionId: s.id,
      zoneId: s.zoneId,
      mode: "exclusive",
    });
    for (const groupId of s.groupIds)
      relationships.push({
        kind: "session_group",
        eventId,
        sessionId: s.id,
        groupId,
      });
    for (const e of s.equipment)
      relationships.push({
        kind: "equipment_reservation",
        eventId,
        sessionId: s.id,
        poolId: e.poolId,
        quantity: e.quantity,
      });
  }
  const liveTasks = new Set(tasks.map((t) => t.id));
  if (taskLinks.some((l) => !liveTasks.has(l.task_id)))
    fail("LINKED_TASK_REMOVED", 409);
  for (const l of taskLinks) {
    if (!p.sessions.some((s) => s.id === l.session_id))
      fail("MISSING_REFERENCE");
    if (complete.some((s) => s.id === l.session_id))
      relationships.push({
        kind: "task_session_link",
        eventId,
        taskId: l.task_id,
        sessionId: l.session_id,
        relation: "review_on_change",
        version: 1,
      });
  }
  for (const e of p.taskEdges) {
    if (
      !liveTasks.has(e.prerequisiteTaskId) ||
      !liveTasks.has(e.dependentTaskId)
    )
      fail("MISSING_TASK_REFERENCE");
    relationships.push({
      kind: "task_prerequisite",
      eventId,
      ...e,
      semantics: "finish-to-start",
    });
  }
  const operatingWindows = [];
  let day = event.start_date;
  while (day <= event.end_date) {
    if (operatingWindows.length >= 100) fail("EVENT_TOO_LONG");
    operatingWindows.push({ date: day, startTime: "00:00", endTime: "23:59" });
    if (day === event.end_date) break;
    const next = new Date(day + "T12:00:00Z");
    next.setUTCDate(next.getUTCDate() + 1);
    day = next.toISOString().slice(0, 10);
  }
  const discipline = event.profile
    ? (resolveProfile(event.profile)?.key ?? fail("UNSUPPORTED_PROFILE", 409))
    : "aikido";
  const raw = {
    schemaVersion: "budograph.seminar-foundation.v1",
    synthetic: false,
    revision: String(revision),
    event: {
      id: eventId,
      label: event.name,
      discipline,
      startDate: event.start_date,
      endDate: event.end_date,
      timeZone: event.timezone,
      organizerRefId: actor,
      venueId: "VENUE-SYN-01",
      operatingWindows,
    },
    policy: {
      id: "SYN-SEMINAR-OPS",
      version: "1",
      ownerMemberRefId: actor,
      policyOrigin: "organizer-configuration",
      groupMembershipAssumption: "disjoint",
      requiredLeadCount: 1,
      ...p.policy,
      equipmentRequirements:
        discipline !== "aikido"
          ? []
          : [
              {
                practiceType: "jo",
                equipmentType: "jo",
                unitsPerParticipant: 1,
              },
              {
                practiceType: "bokken",
                equipmentType: "bokken",
                unitsPerParticipant: 1,
              },
            ],
    },
    membershipReferences: [
      ...new Set([
        actor,
        ...tasks.flatMap((t) =>
          t.assigned_member_id ? [t.assigned_member_id] : [],
        ),
      ]),
    ].map((id) => ({
      ...owned(id),
      label: "Event task assignment",
      declaredRole: id === actor ? "ORGANIZER" : "MEMBER",
    })),
    instructors: p.instructors.map((i) => ({
      ...owned(i.id),
      label: i.label,
      discipline,
      capabilities: i.practiceTypes.map((practiceType) => ({
        practiceType,
        allowedGroupIds: i.groupIds,
        evidenceState: i.capabilityConfirmed
          ? "organizer-confirmed"
          : "unknown",
        verifiedByMemberRefId: actor,
      })),
      availability: i.availability.map((a) => ({
        interval: availability(a),
        state: a.state,
      })),
    })),
    clubs: p.clubs.map((c) => ({
      ...owned(c.id),
      label: c.label,
      confirmation: c.confirmation,
    })),
    groups: p.groups.map((g) => ({
      ...owned(g.id),
      label: g.label,
      expectedHeadcount: g.expectedHeadcount,
      discipline,
      rankScope: "Organizer-defined group",
      compositionConfirmed: g.compositionConfirmed,
    })),
    physicalSegments: p.zones
      .filter((z) => !z.sharedWith)
      .map((z) => ({ ...owned(z.id), label: z.label })),
    zones: p.zones.map((z) => ({
      ...owned(z.id),
      label: z.label,
      configuredCapacity: z.configuredCapacity,
      availability: z.availability
        .filter((a) => a.state === "available")
        .map(availability),
    })),
    equipmentPools: p.equipmentPools.map((e) => ({
      ...owned(e.id),
      label: e.label,
      equipmentType: e.equipmentType,
      totalUnits: e.totalUnits,
      unavailableUnits: e.unavailableUnits,
      venueId: "VENUE-SYN-01",
    })),
    sessions: complete.map((s) => ({
      ...owned(s.id),
      title: s.title,
      practiceType: s.practiceType,
      interval: { startAt: stamp(s.startLocal), endAt: stamp(s.endLocal) },
      status: "planned",
    })),
    taskReferences: tasks.map((t) => ({
      ...owned(t.id),
      version: t.version,
      title: t.title,
      deadline: t.deadline,
      deadlineTime: t.deadline_time?.slice(0, 5) ?? "23:59",
      assignedMemberRefId: t.assigned_member_id ?? actor,
      status: t.status,
    })),
    relationships: relationships as OperationalRelationship[],
  };
  const checked = validateSeminarSnapshot(raw);
  if (!checked.ok) fail("STRUCTURE_" + checked.error.code);
  const snapshot = (checked as { ok: true; value: SeminarSnapshot }).value;
  const {
    evaluation: validation,
    demands,
    warnings,
    policyBlocked,
  } = operationalReview(
    p,
    event.profile,
    event.timezone,
    complete,
    evaluateProgram(snapshot),
  );
  return {
    snapshot,
    incomplete,
    policyBlocked,
    validation: {
      ...validation,
      ...(event.profile &&
      (warnings.length ||
        p.sessions.some((s) => s.equipment.some((e) => e.demand)) ||
        p.equipmentPools.some((e) => e.supplyUnknown))
        ? { demands, warnings }
        : {}),
      ...(incomplete.length || !p.sessions.length
        ? {
            outcome: validation.outcome === "conflict" ? "conflict" : "unknown",
          }
        : {}),
      draftSessionIds: incomplete,
      empty: p.sessions.length === 0,
    },
  };
}
