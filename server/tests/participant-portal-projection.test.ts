// SPDX-License-Identifier: GPL-3.0-only
import test from "node:test";
import assert from "node:assert/strict";
import type { PortalPolicy, PortalSnapshot, RegistrationDeclaration, DomainResult } from "../src/participant-portal/model.ts";

const id = (n: number) => "00000000-0000-4000-8000-" + n.toString(16).padStart(12, "0");
const policy: PortalPolicy = {
  maxActiveParticipants: 60, maxRequestRoots: 200, maxGroups: 2, maxSessions: 6,
  maxNonWithdrawalRevisions: 32, maxNameCodePoints: 120, maxNameBytes: 480,
  maxEmailChars: 254, maxExperienceCodePoints: 64, maxEquipmentItems: 8,
  maxEquipmentQuantity: 99, maxOtherLabelCodePoints: 32, maxInputBytes: 8192,
  maxBlockLabelCodePoints: 120, maxDisciplineKeyChars: 64, maxRevision: 2147483646,
};
function ok<T>(r: DomainResult<T>): T {
  assert.equal(r.ok, true, JSON.stringify(r));
  if (!r.ok) throw new Error("expected valid result");
  return r.value;
}
function bad<T>(r: DomainResult<T>, code?: string): void {
  assert.equal(r.ok, false, JSON.stringify(r));
  if (!r.ok && code) assert.equal(r.error.code, code);
}
function declaration(n = 1): RegistrationDeclaration & { personalEquipment: { kind: "jo" | "bokken" | "other"; quantity: number; otherLabel: string | null }[] } {
  return { displayName: "Synthetic " + n, clubId: id(n <= 8 ? 20 : 21), blockId: id(10),
    adultAttestation: true, noticeVersion: 1, preferredGroupId: null,
    contactEmail: "shared@example.test", experienceText: null, personalEquipment: [] };
}
function snapshot(n = 16, mode: "MANUAL" | "DERIVED" = "DERIVED"): PortalSnapshot {
  const people = Array.from({ length: n }, (_, i) => {
    const k = i + 1;
    return { id: id(200 + k), eventId: id(1), version: 1, status: "ACTIVE" as const,
      primaryRequestId: id(100 + k), acceptedRequestId: id(100 + k), acceptedRevision: 1,
      groupId: id(k <= 8 ? 30 : 31), clubId: id(k <= 8 ? 20 : 21), blockId: id(10),
      accessEpoch: 1, confirmedByMemberId: id(300), confirmedAt: "2027-02-01T10:00:00.000Z",
      removedAt: null, removalReason: null };
  });
  return { source: { eventId: id(1), eventVersion: 1, configVersion: 1, requestEpoch: 1,
    attendanceEpoch: 1, programRevision: 1, completeCollectionDigest: "a".repeat(64) },
    completeness: "COMPLETE",
    config: { eventId: id(1), version: 1, availability: "OPEN", attendanceMode: mode,
      block: { id: id(10), startAt: "2027-02-13T07:00:00.000Z",
        endAt: "2027-02-13T12:00:00.000Z", label: "Whole seminar block" },
      allowedGroupIds: [id(30), id(31)], disciplineKey: null,
      fieldPolicy: { contactEmail: true, experienceText: true, preferredGroupId: true, personalEquipment: true } },
    program: { event: { id: id(1), version: 1, startDate: "2027-02-13", endDate: "2027-02-13",
      timeZone: "Europe/Sofia" }, revision: 1,
      groups: [{ id: id(30), label: "Synthetic A", expectedHeadcount: Math.min(8, n),
        clubId: id(20), compositionConfirmed: true },
      { id: id(31), label: "Synthetic B", expectedHeadcount: Math.max(0, n - 8),
        clubId: id(21), compositionConfirmed: true }],
      clubs: [{ id: id(20), label: "Synthetic club A", confirmation: "confirmed" },
        { id: id(21), label: "Synthetic club B", confirmation: "confirmed" }],
      sessions: Array.from({ length: 6 }, (_, i) => ({
        id: id(40 + i), groupIds: [id(i % 2 === 0 ? 30 : 31)],
        practiceType: i < 2 ? "jo" as const : "tai-jutsu" as const,
        startAt: ["07:00:00", "08:30:00", "11:00:00"][Math.floor(i / 2)]!.replace(/^/, "2027-02-13T") + ".000Z",
        endAt: ["08:00:00", "09:30:00", "12:00:00"][Math.floor(i / 2)]!.replace(/^/, "2027-02-13T") + ".000Z",
      })),
      equipmentRules: [{ practiceType: "jo", equipmentType: "jo", unitsPerParticipant: 1 },
        { practiceType: "bokken", equipmentType: "bokken", unitsPerParticipant: 1 }] },
    requests: people.map((p, i) => ({ id: p.primaryRequestId, eventId: id(1), version: 2,
      workflow: "CLOSED", revisions: [{ revision: 1, kind: "INITIAL", declaration: declaration(i + 1),
        baseParticipationVersion: null, createdAt: "2027-02-01T09:00:00.000Z", configVersionSeen: 1 }],
      pendingRevision: null, canonicalPersonId: p.id, lastDecision: "ACCEPTED",
      suspectedDuplicate: false, review: null })), people };
}
import type { Mutable } from "../src/participant-portal/model.ts";
import { deriveAttendance } from "../src/participant-portal/projection.ts";
const mutable = (n = 16) => structuredClone(snapshot(n)) as Mutable<PortalSnapshot>;

// Explicit independently authored P01 matrix: each pair is (person alias, session alias).
const expectedPairs = [
  [1,40],[1,42],[1,44],[2,40],[2,42],[2,44],[3,40],[3,42],[3,44],[4,40],[4,42],[4,44],
  [5,40],[5,42],[5,44],[6,40],[6,42],[6,44],[7,40],[7,42],[7,44],[8,40],[8,42],[8,44],
  [9,41],[9,43],[9,45],[10,41],[10,43],[10,45],[11,41],[11,43],[11,45],[12,41],[12,43],[12,45],
  [13,41],[13,43],[13,45],[14,41],[14,43],[14,45],[15,41],[15,43],[15,45],[16,41],[16,43],[16,45],
];
test("P01 exact 8/8 counts, six8 session counts and explicitly listed 48 unique edges", () => {
  const s = snapshot(), before = JSON.stringify(s), p = ok(deriveAttendance(s, policy));
  assert.deepEqual(p.groupCounts, [{ groupId: id(30), count: 8 }, { groupId: id(31), count: 8 }]);
  assert.deepEqual(p.sessionCounts, [40,41,42,43,44,45].map(n => ({ sessionId: id(n), count: 8 })));
  assert.deepEqual(p.edges, expectedPairs.map(([person, session]) => ({
    eventId: id(1), personId: id(200 + person!), sessionId: id(session!),
  })));
  assert.equal(new Set(p.edges.map(e => e.personId + "/" + e.sessionId)).size, 48);
  assert.equal(p.nativeValidation, "NOT_EVALUATED");
  assert.equal(p.actualAttendance, "NOT_EVALUATED");
  assert.equal(JSON.stringify(s), before);
  assert.ok(Object.isFrozen(p.edges[0]));
});
test("P02 removed P08 ->7/8 and45; pending/rejected/duplicate roots cannot add attendance", () => {
  const s = mutable(), person = s.people[7]!, root = s.requests[7]!;
  person.status = "REMOVED"; person.removedAt = "2027-02-02T10:00:00.000Z";
  person.removalReason = "ORGANIZER_REMOVAL"; root.lastDecision = "REMOVED";
  s.program.groups[0]!.expectedHeadcount = 7;
  const p = ok(deriveAttendance(s, policy));
  assert.deepEqual(p.groupCounts.map(x => x.count), [7, 8]);
  assert.deepEqual(p.edges, expectedPairs.filter(([n]) => n !== 8).map(([n, session]) => ({
    eventId: id(1), personId: id(200 + n!), sessionId: id(session!),
  })));
  const extra = structuredClone(s.requests[0]!);
  extra.id = id(190); extra.canonicalPersonId = null; extra.pendingRevision = 1;
  extra.workflow = "PENDING"; extra.lastDecision = "NONE";
  s.requests.push(extra);
  assert.equal(ok(deriveAttendance(s, policy)).edges.length, 45);
  extra.workflow = "CLOSED"; extra.pendingRevision = null; extra.lastDecision = "REJECTED";
  assert.equal(ok(deriveAttendance(s, policy)).edges.length, 45);
  extra.lastDecision = "DUPLICATE"; extra.canonicalPersonId = s.people[0]!.id;
  assert.equal(ok(deriveAttendance(s, policy)).edges.length, 45);
});
test("P03/P04 jo8+8=16 even with four personal jo declarations; no inventory effect", () => {
  const s = mutable();
  for (const root of s.requests.slice(0, 4))
    root.revisions[0]!.declaration!.personalEquipment = [{ kind: "jo", quantity: 1, otherLabel: null }];
  const p = ok(deriveAttendance(s, policy));
  assert.deepEqual(p.equipmentRequirements, [
    { sessionId: id(40), equipmentType: "jo", requiredUnits: 8 },
    { sessionId: id(41), equipmentType: "jo", requiredUnits: 8 },
  ]);
  assert.equal(p.equipmentRequirements.reduce((sum, r) => sum + r.requiredUnits, 0), 16);
  assert.equal(p.inventoryOrReservationEffects, "NONE");
});
test("P05 duplicate canonical row/missing accepted revision/wrong club fail closed", () => {
  const duplicate = mutable(); duplicate.people.push(structuredClone(duplicate.people[0]!));
  bad(deriveAttendance(duplicate, policy), "DUPLICATE_CANONICAL_PERSON");
  const missing = mutable(); missing.people[0]!.acceptedRevision = 2;
  bad(deriveAttendance(missing, policy), "INVALID_REFERENCE");
  const wrong = mutable(); wrong.people[0]!.groupId = id(31);
  bad(deriveAttendance(wrong, policy), "INCOMPATIBLE_GROUP");
  const mismatched = mutable(); mismatched.people[0]!.clubId = id(21);
  bad(deriveAttendance(mismatched, policy), "SOURCE_INCONSISTENT");
  const pendingAccepted = mutable(); pendingAccepted.requests[0]!.pendingRevision = 1;
  pendingAccepted.requests[0]!.workflow = "PENDING";
  bad(deriveAttendance(pendingAccepted, policy), "SOURCE_INCONSISTENT");
});
test("incomplete/cross-Event/unrepresentable block/unconfirmed composition fail closed", () => {
  const s = mutable(); s.completeness = "INCOMPLETE";
  bad(deriveAttendance(s, policy), "SOURCE_INCOMPLETE");
  s.completeness = "UNKNOWN"; bad(deriveAttendance(s, policy), "SOURCE_INCOMPLETE");
  const event = mutable(); event.people[0]!.eventId = id(2);
  bad(deriveAttendance(event, policy), "SCOPE_MISMATCH");
  const outside = mutable(); outside.program.sessions[0]!.endAt = "2027-02-13T12:00:00.001Z";
  bad(deriveAttendance(outside, policy), "UNREPRESENTABLE");
  const composition = mutable(); composition.program.groups[0]!.compositionConfirmed = false;
  bad(deriveAttendance(composition, policy), "RECONCILIATION_REQUIRED");
});
test("P06 input permutations preserve canonical projection and do not mutate inputs", () => {
  const s = mutable(), expected = ok(deriveAttendance(s, policy));
  s.people.reverse(); s.requests.reverse(); s.program.sessions.reverse(); s.program.groups.reverse();
  s.program.clubs.reverse(); s.program.equipmentRules.reverse(); s.config.allowedGroupIds.reverse();
  const before = JSON.stringify(s);
  assert.deepEqual(ok(deriveAttendance(s, policy)), expected);
  assert.equal(JSON.stringify(s), before);
});
test("P07 derived drift is explicit and MANUAL cannot be projected as accepted roster", () => {
  const s = mutable(); s.program.groups[0]!.expectedHeadcount = 10;
  bad(deriveAttendance(s, policy), "DRIFT_DETECTED");
  assert.equal(s.program.groups[0]!.expectedHeadcount, 10);
  bad(deriveAttendance(snapshot(16, "MANUAL"), policy), "ATTENDANCE_MODE_REQUIRED");
});
test("P08 display-only discipline changes no demand; unsupported native semantics rejected", () => {
  const s = mutable(), original = ok(deriveAttendance(s, policy));
  s.config.disciplineKey = "display-only";
  assert.deepEqual(ok(deriveAttendance(s, policy)), original);
  bad(deriveAttendance({ ...s, program: { ...s.program,
    sessions: [{ ...s.program.sessions[0], practiceType: "new-discipline" }, ...s.program.sessions.slice(1)] } }, policy));
  bad(deriveAttendance({ ...s, program: { ...s.program,
    equipmentRules: [{ practiceType: "jo", equipmentType: "other", unitsPerParticipant: 1 }, s.program.equipmentRules[1]] } }, policy));
});
test("pending correction/withdrawal preserves accepted values and exposes appropriate holds", () => {
  const s = mutable(), root = s.requests[0]!;
  root.revisions.push({ revision: 2, kind: "CORRECTION",
    declaration: { ...declaration(), clubId: id(21), preferredGroupId: id(31) },
    baseParticipationVersion: 1, createdAt: "2027-02-02T10:00:00.000Z", configVersionSeen: 1 });
  root.pendingRevision = 2; root.workflow = "PENDING";
  const correction = ok(deriveAttendance(s, policy));
  assert.equal(correction.edges.length, 48);
  assert.deepEqual(correction.publicationBlockers, ["PENDING_MATERIAL_CORRECTION"]);
  root.revisions.push({ revision: 3, kind: "WITHDRAWAL", declaration: null,
    baseParticipationVersion: 1, createdAt: "2027-02-03T10:00:00.000Z", configVersionSeen: 1 });
  root.pendingRevision = 3;
  const withdrawal = ok(deriveAttendance(s, policy));
  assert.equal(withdrawal.edges.length, 48);
  assert.deepEqual(withdrawal.publicationBlockers, ["PENDING_WITHDRAWAL"]);
  assert.deepEqual(withdrawal.personalScheduleHoldPersonIds, [id(201)]);
  assert.equal(root.revisions.length, 3);
});
test("structural active60 exact,61 rejected; no source rows silently truncated", () => {
  assert.equal(ok(deriveAttendance(snapshot(60), policy)).edges.length, 180);
  bad(deriveAttendance(snapshot(61), policy), "INPUT_LIMIT_EXCEEDED");
});

