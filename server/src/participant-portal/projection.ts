// SPDX-License-Identifier: GPL-3.0-only
import { evaluate, reject, type PortalPolicy, type PortalSnapshot, type PortalData,
  type AttendanceProjection, type DomainResult } from "./model.ts";
import { readPolicy, readSnapshot, compatibleGroup } from "./validation.ts";

const compare = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
/** Admitted, detached facts only. CANDIDATE is an overlay, never Program activation. */
export function projectAdmitted(snapshot: PortalSnapshot, data: PortalData,
  intent: "CURRENT" | "CANDIDATE"): AttendanceProjection {
  if (data.config.attendanceMode !== "DERIVED") reject("ATTENDANCE_MODE_REQUIRED", "$config.attendanceMode");
  const groups = [...snapshot.program.groups].sort((a, b) => compare(a.id, b.id));
  const sessions = [...snapshot.program.sessions].sort((a, b) => compare(a.id, b.id));
  if (intent === "CURRENT" && groups.some(g => !g.compositionConfirmed))
    reject("RECONCILIATION_REQUIRED", "$program.groups.compositionConfirmed");
  const active = data.people.filter(p => p.status === "ACTIVE").sort((a, b) => compare(a.id, b.id));
  const edges: AttendanceProjection["edges"][number][] = [];
  const holds: string[] = [];
  const blockers = new Set<AttendanceProjection["publicationBlockers"][number]>();
  for (const person of active) {
    const root = data.requests.find(r => r.id === person.primaryRequestId);
    const accepted = root?.revisions.find(r => r.revision === person.acceptedRevision);
    const declaration = accepted?.declaration;
    if (!root || !declaration || root.canonicalPersonId !== person.id ||
        declaration.clubId !== person.clubId || declaration.blockId !== person.blockId ||
        person.blockId !== data.config.block.id)
      reject("SOURCE_INCONSISTENT", "$person.acceptedDeclaration");
    compatibleGroup(person.groupId, person.clubId, data.config, snapshot.program);
    for (const session of sessions) if (session.groupIds.includes(person.groupId))
      edges.push({ eventId: data.config.eventId, personId: person.id, sessionId: session.id });
    const pending = root.revisions.find(r => r.revision === root.pendingRevision);
    if (pending?.kind === "WITHDRAWAL") {
      blockers.add("PENDING_WITHDRAWAL"); holds.push(person.id);
    } else if (pending?.kind === "CORRECTION" && pending.declaration &&
        (pending.declaration.clubId !== person.clubId || pending.declaration.blockId !== person.blockId ||
         (pending.declaration.preferredGroupId !== null && pending.declaration.preferredGroupId !== person.groupId))) {
      blockers.add("PENDING_MATERIAL_CORRECTION");
    }
  }
  const groupCounts = groups.map(g => ({
    groupId: g.id, count: active.filter(p => p.groupId === g.id).length,
  }));
  const sessionCounts = sessions.map(s => ({
    sessionId: s.id, count: edges.filter(e => e.sessionId === s.id).length,
  }));
  const countReplacements = groups.map(g => ({
    groupId: g.id, previous: g.expectedHeadcount,
    proposed: groupCounts.find(x => x.groupId === g.id)!.count,
  }));
  if (intent === "CURRENT" && countReplacements.some(x => x.previous !== x.proposed))
    reject("DRIFT_DETECTED", "$program.groups.expectedHeadcount");
  const equipmentRequirements = sessions.flatMap(session => {
    if (session.practiceType !== "jo" && session.practiceType !== "bokken") return [];
    const rule = snapshot.program.equipmentRules.find(r => r.practiceType === session.practiceType);
    if (!rule) reject("UNREPRESENTABLE", "$program.equipmentRules");
    // Personal equipment is information, never shared supply or demand credit.
    const requiredUnits = sessionCounts.find(x => x.sessionId === session.id)!.count * rule.unitsPerParticipant;
    return [{ sessionId: session.id, equipmentType: rule.equipmentType, requiredUnits }];
  });
  return {
    intent, basis: { ...snapshot.source }, groupCounts, sessionCounts, edges,
    equipmentRequirements, countReplacements, publicationBlockers: [...blockers].sort(),
    personalScheduleHoldPersonIds: holds.sort(), nativeValidation: "NOT_EVALUATED",
    actualAttendance: "NOT_EVALUATED", inventoryOrReservationEffects: "NONE",
  };
}
export function deriveAttendance(input: unknown, policy: PortalPolicy): DomainResult<AttendanceProjection> {
  return evaluate(() => {
    const p = readPolicy(policy), s = readSnapshot(input, p);
    return projectAdmitted(s, s, "CURRENT");
  });
}

