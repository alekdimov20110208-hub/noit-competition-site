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
import { planPortalTransition } from "../src/participant-portal/transitions.ts";
function draft(): Mutable<PortalSnapshot> {
  const s = structuredClone(snapshot(0)) as Mutable<PortalSnapshot>;
  s.requests.push({ id: id(101), eventId: id(1), version: 1, workflow: "DRAFT", revisions: [],
    pendingRevision: null, canonicalPersonId: null, lastDecision: "NONE", suspectedDuplicate: false, review: null });
  return s;
}
function pending(): Mutable<PortalSnapshot> {
  const s = draft(), root = s.requests[0]!;
  root.version = 2; root.workflow = "PENDING"; root.pendingRevision = 1;
  root.revisions = [{ revision: 1, kind: "INITIAL", declaration: structuredClone(declaration()),
    baseParticipationVersion: null, createdAt: "2027-02-01T09:00:00.000Z", configVersionSeen: 1 }];
  return s;
}
function correction(): Mutable<PortalSnapshot> {
  const s = structuredClone(snapshot(1)) as Mutable<PortalSnapshot>, root = s.requests[0]!;
  root.version = 3; root.workflow = "PENDING"; root.pendingRevision = 2;
  root.revisions.push({ revision: 2, kind: "CORRECTION",
    declaration: { ...declaration(), clubId: id(21), preferredGroupId: id(31) },
    baseParticipationVersion: 1, createdAt: "2027-02-02T09:00:00.000Z", configVersionSeen: 1 });
  return s;
}
function withdrawal(): Mutable<PortalSnapshot> {
  const s = correction(), root = s.requests[0]!;
  root.version = 4; root.pendingRevision = 3;
  root.revisions.push({ revision: 3, kind: "WITHDRAWAL", declaration: null,
    baseParticipationVersion: 1, createdAt: "2027-02-03T09:00:00.000Z", configVersionSeen: 1 });
  return s;
}
function command(s: PortalSnapshot, kind: string, extra: Record<string, unknown> = {}) {
  const root = s.requests[0]!;
  return { kind, operationKey: id(400), expectedSource: s.source, requestId: root.id,
    expectedRequestVersion: root.version,
    expectedPersonVersion: s.people.find(p => p.id === root.canonicalPersonId)?.version ?? null, ...extra };
}
function context(kind: "REQUEST" | "ORGANIZER" = "REQUEST", requestId = id(101)) {
  return { now: "2027-02-05T10:00:00.000Z", principal: { kind, id: kind === "REQUEST" ? requestId : id(300) },
    priorReceipt: null };
}
const selection = (personId = id(201), groupId = id(30)) =>
  ({ personId, groupId, resolution: "NEW", distinctPersonAcknowledged: false });
const plan = (s: PortalSnapshot, c: unknown, ctx: unknown = context()) =>
  planPortalTransition(s, c, ctx, policy);

test("C1 availability compatibility needs exact immutable admission evidence and preserves acknowledgment", () => {
  const s = pending(); s.config.attendanceMode = "MANUAL";
  const admittedConfig = structuredClone(s.config), before = JSON.stringify(s.requests[0]!.revisions);
  s.config.version = 3; s.source.configVersion = 3; s.config.availability = "CLOSED";
  const prepare = () => command(s, "PREPARE", { reviewedRevision: 1, selection: selection() });
  bad(plan(s, prepare(), context("ORGANIZER")), "STALE_REQUEST");
  s.admissionContracts = [{ requestId: s.requests[0]!.id, revision: 1, contractId: id(900), currentContractId: id(900), admittedConfig }];
  const p = ok(plan(s, prepare(), context("ORGANIZER")));
  assert.equal(p.proposedData.requests[0]!.workflow, "READY_FOR_CUTOVER");
  assert.equal(JSON.stringify(p.proposedData.requests[0]!.revisions), before);
  assert.equal(p.proposedData.people.length, 0); assert.equal(p.projection, null);
  s.admissionContracts[0]!.currentContractId = id(901);
  bad(plan(s, prepare(), context("ORGANIZER")), "RECONCILIATION_REQUIRED");
  s.admissionContracts[0]!.currentContractId = id(900); s.config.block.label = "Materially changed";
  bad(plan(s, prepare(), context("ORGANIZER")), "RECONCILIATION_REQUIRED");
});
function unchanged(s: PortalSnapshot, action: () => void): void {
  const before = JSON.stringify(s); action(); assert.equal(JSON.stringify(s), before);
}
test("T01 INITIAL appends pending revision1, no accepted person/count, detached immutable proposal", () => {
  const s = draft();
  unchanged(s, () => {
    const p = ok(plan(s, command(s, "INITIAL", { declaration: declaration() })));
    assert.equal(p.kind, "PROPOSED_TRANSITION");
    assert.equal(p.proposedData.requests[0]!.workflow, "PENDING");
    assert.equal(p.proposedData.requests[0]!.pendingRevision, 1);
    assert.equal(p.proposedData.people.length, 0);
    assert.deepEqual(p.projection!.groupCounts.map(x => x.count), [0, 0]);
    assert.ok(Object.isFrozen(p.proposedData.requests[0]!.revisions));
    assert.deepEqual(p.assurances, { authentication: "NOT_EVALUATED", authorization: "NOT_EVALUATED",
      persistence: "NOT_PERFORMED", nativeValidation: "NOT_EVALUATED" });
  });
});
test("T02 deterministic proposals; matching trusted receipt yields replay without second effect", () => {
  const s = draft(), c = command(s, "INITIAL", { declaration: declaration() }), ctx = context();
  const first = ok(plan(s, c, ctx));
  assert.deepEqual(ok(plan(s, c, ctx)), first);
  const hypothetical = structuredClone(s);
  Object.assign(hypothetical, structuredClone(first.proposedData));
  hypothetical.source.requestEpoch = 2; hypothetical.source.completeCollectionDigest = "b".repeat(64);
  const replay = ok(plan(hypothetical, c, { ...ctx, priorReceipt: first.receiptIntent }));
  assert.equal(replay.kind, "REPLAY_PLAN");
  assert.deepEqual(replay.proposedData, first.proposedData);
  assert.equal(replay.collectionRevisionIntents.requestEpoch, 2);
  assert.equal(replay.projection, null);
  bad(plan(s, { ...c, declaration: { ...declaration(), displayName: "Different" } },
    { ...ctx, priorReceipt: first.receiptIntent }), "IDEMPOTENCY_CONFLICT");
  bad(plan(s, c, { ...ctx, priorReceipt: { ...first.receiptIntent, principal: { kind: "REQUEST", id: id(102) } } }),
    "RECEIPT_SCOPE_MISMATCH");
});
test("T03 each source component stale, request/person conflicts and forged scope fail closed", () => {
  const s = structuredClone(snapshot(1)) as Mutable<PortalSnapshot>;
  for (const [field, value] of Object.entries({ eventId: id(2), eventVersion: 2, configVersion: 2,
    requestEpoch: 2, attendanceEpoch: 2, programRevision: 2, completeCollectionDigest: "b".repeat(64) })) {
    unchanged(s, () => bad(plan(s, command(s, "CORRECTION", { declaration: declaration(),
      expectedSource: { ...s.source, [field]: value } })), "STALE_SOURCE"));
  }
  bad(plan(s, command(s, "CORRECTION", { declaration: declaration(), expectedRequestVersion: 1 })), "STALE_REQUEST");
  bad(plan(s, command(s, "CORRECTION", { declaration: declaration(), expectedPersonVersion: 2 })), "STALE_PERSON");
  bad(plan(s, command(s, "CORRECTION", { declaration: declaration(), actor: "owner" })), "INVALID_INPUT");
  bad(plan(s, command(s, "CORRECTION", { declaration: declaration() }), context("REQUEST", id(102))), "SCOPE_MISMATCH");
});
test("current config notice and exact reviewed revision cannot be bypassed", () => {
  const s = correction();
  bad(plan(s, command(s, "CONFIRM", { reviewedRevision: 1,
    selection: { ...selection(id(201), id(31)), resolution: "EXISTING" } }), context("ORGANIZER")), "STALE_REVIEW");
  s.config.version = 2; s.source.configVersion = 2;
  bad(plan(s, command(s, "CONFIRM", { reviewedRevision: 2,
    selection: { ...selection(id(201), id(31)), resolution: "EXISTING" } }), context("ORGANIZER")), "STALE_REQUEST");
});
test("T04 correction is pending; accepted pointer, group and count remain, second correction conflicts", () => {
  const s = structuredClone(snapshot(1)) as Mutable<PortalSnapshot>;
  const p = ok(plan(s, command(s, "CORRECTION", { declaration: { ...declaration(), clubId: id(21), preferredGroupId: id(31) } })));
  assert.deepEqual(p.proposedData.people, s.people);
  assert.deepEqual(p.projection!.groupCounts.map(x => x.count), [1, 0]);
  assert.deepEqual(p.projection!.publicationBlockers, ["PENDING_MATERIAL_CORRECTION"]);
  assert.equal(p.proposedData.requests[0]!.revisions.length, 2);
  bad(plan(correction(), command(correction(), "CORRECTION", { declaration: declaration() })), "CHANGE_PENDING");
});
test("T05 withdrawal explicitly supersedes correction; retains accepted state/history and schedule hold", () => {
  const s = correction();
  unchanged(s, () => {
    const p = ok(plan(s, command(s, "WITHDRAWAL")));
    assert.equal(p.proposedData.requests[0]!.pendingRevision, 3);
    assert.deepEqual(p.proposedData.requests[0]!.revisions.slice(0, 2), s.requests[0]!.revisions);
    assert.deepEqual(p.proposedData.people, s.people);
    assert.deepEqual(p.projection!.personalScheduleHoldPersonIds, [id(201)]);
    assert.deepEqual(p.projection!.publicationBlockers, ["PENDING_WITHDRAWAL"]);
    assert.equal(p.projection!.edges.length, 3);
  });
  const w = withdrawal();
  bad(plan(w, command(w, "WITHDRAWAL")), "CHANGE_PENDING");
  bad(plan(w, command(w, "REJECT", { reviewedRevision: 3 }), context("ORGANIZER")), "WITHDRAWAL_REMOVAL_REQUIRED");
});
test("T06 operational removal proposes exclusion and access revocation only", () => {
  const s = withdrawal();
  unchanged(s, () => {
    const p = ok(plan(s, command(s, "REMOVE", { reviewedRevision: 3, reason: "WITHDRAWAL" }), context("ORGANIZER")));
    assert.equal(p.proposedData.people[0]!.status, "REMOVED");
    assert.equal(p.proposedData.people[0]!.version, 2);
    assert.equal(p.proposedData.people[0]!.accessEpoch, 2);
    assert.deepEqual(p.personalAccessRevocationRequired, [id(201)]);
    assert.deepEqual(p.projection!.groupCounts.map(x => x.count), [0, 0]);
    assert.equal(p.projection!.edges.length, 0);
    assert.equal(p.proposedData.requests[0]!.revisions.length, 3);
  });
});
test("accepted correction explicitly binds reviewed revision and organizer-selected compatible group", () => {
  const s = correction();
  const p = ok(plan(s, command(s, "CONFIRM", { reviewedRevision: 2,
    selection: { ...selection(id(201), id(31)), resolution: "EXISTING" } }), context("ORGANIZER")));
  assert.equal(p.proposedData.people[0]!.acceptedRevision, 2);
  assert.equal(p.proposedData.people[0]!.groupId, id(31));
  assert.deepEqual(p.projection!.groupCounts.map(x => x.count), [0, 1]);
  assert.equal(s.people[0]!.acceptedRevision, 1);
});
test("optional preference is not an assignment; explicit compatible organizer selection may differ", () => {
  const s = pending(); s.program.groups[1]!.clubId = id(20);
  s.requests[0]!.revisions[0]!.declaration!.preferredGroupId = id(30);
  const p = ok(plan(s, command(s, "CONFIRM", { reviewedRevision: 1, selection: selection(id(201), id(31)) }), context("ORGANIZER")));
  assert.equal(p.proposedData.people[0]!.groupId, id(31));
  assert.equal(p.proposedData.requests[0]!.revisions[0]!.declaration!.preferredGroupId, id(30));
  const noPreference = pending();
  ok(plan(noPreference, command(noPreference, "CONFIRM", { reviewedRevision: 1, selection: selection() }), context("ORGANIZER")));
  bad(plan(noPreference, command(noPreference, "CONFIRM", { reviewedRevision: 1, selection: selection(id(201), id(31)) }), context("ORGANIZER")), "INCOMPATIBLE_GROUP");
  bad(plan(noPreference, command(noPreference, "CONFIRM", { reviewedRevision: 1 }), context("ORGANIZER")), "INVALID_INPUT");
});
test("T07 same known canonical identity is not counted twice; shared email remains distinct", () => {
  const s = structuredClone(snapshot(1)) as Mutable<PortalSnapshot>;
  const extra = pending().requests[0]!; extra.id = id(102); s.requests.unshift(extra);
  bad(plan(s, command(s, "CONFIRM", { reviewedRevision: 1, selection: selection(id(201)) }), context("ORGANIZER")), "KNOWN_DUPLICATE");
  const distinct = ok(plan(s, command(s, "CONFIRM", { reviewedRevision: 1, selection: selection(id(202)) }), context("ORGANIZER")));
  assert.equal(distinct.proposedData.people.length, 2);
  assert.deepEqual(distinct.projection!.groupCounts.map(x => x.count), [2, 0]);
  const duplicate = ok(plan(s, command(s, "DUPLICATE", { reviewedRevision: 1, personId: id(201),
    expectedPersonVersion: 1 }), context("ORGANIZER")));
  assert.equal(duplicate.proposedData.people.length, 1);
  assert.equal(duplicate.proposedData.requests[0]!.lastDecision, "DUPLICATE");
  assert.equal(duplicate.duplicateLinkGrantsPersonalAccess, false);
  assert.equal(duplicate.projection!.edges.length, 3);
});
test("suspected duplicate requires explicit human DISTINCT review; removed identity never auto-rejoins", () => {
  const s = pending(); s.requests[0]!.suspectedDuplicate = true;
  bad(plan(s, command(s, "CONFIRM", { reviewedRevision: 1, selection: selection() }), context("ORGANIZER")), "DUPLICATE_REVIEW_REQUIRED");
  ok(plan(s, command(s, "CONFIRM", { reviewedRevision: 1, selection: { ...selection(),
    resolution: "DISTINCT", distinctPersonAcknowledged: true } }), context("ORGANIZER")));
  const removed = structuredClone(snapshot(1)) as Mutable<PortalSnapshot>;
  removed.people[0]!.status = "REMOVED"; removed.people[0]!.removedAt = "2027-02-02T10:00:00.000Z";
  removed.people[0]!.removalReason = "ORGANIZER_REMOVAL"; removed.requests[0]!.lastDecision = "REMOVED";
  removed.program.groups[0]!.expectedHeadcount = 0;
  bad(plan(removed, command(removed, "INITIAL", { declaration: declaration() })), "REJOIN_REVIEW_REQUIRED");
});
test("reject/resubmit retains immutable INITIAL history without auto-acceptance", () => {
  const s = pending();
  const rejected = ok(plan(s, command(s, "REJECT", { reviewedRevision: 1 }), context("ORGANIZER")));
  Object.assign(s, structuredClone(rejected.proposedData));
  const resubmit = ok(plan(s, command(s, "INITIAL", { operationKey: id(401), declaration: declaration() })));
  assert.equal(resubmit.proposedData.requests[0]!.revisions.length, 2);
  assert.deepEqual(resubmit.proposedData.requests[0]!.revisions[0], pending().requests[0]!.revisions[0]);
  assert.equal(resubmit.proposedData.people.length, 0);
});
test("MANUAL prepare is READY_FOR_CUTOVER, never ACTIVE confirmation", () => {
  const s = pending(); s.config.attendanceMode = "MANUAL"; s.program.groups[0]!.expectedHeadcount = 10;
  const p = ok(plan(s, command(s, "PREPARE", { reviewedRevision: 1, selection: selection() }), context("ORGANIZER")));
  assert.equal(p.proposedData.requests[0]!.workflow, "READY_FOR_CUTOVER");
  assert.equal(p.proposedData.people.length, 0);
  assert.equal(p.projection, null);
  assert.equal(s.program.groups[0]!.expectedHeadcount, 10);
  bad(plan(s, command(s, "CONFIRM", { reviewedRevision: 1, selection: selection() }), context("ORGANIZER")), "ATTENDANCE_MODE_REQUIRED");
});
test("T08 MANUAL10 to reviewed roster8 replaces8, never18; complete reviewed set and stale review checked", () => {
  const s = structuredClone(snapshot(8, "MANUAL")) as Mutable<PortalSnapshot>;
  s.people = []; s.program.groups[0]!.expectedHeadcount = 10;
  for (const [i, root] of s.requests.entries()) {
    root.canonicalPersonId = null; root.lastDecision = "NONE"; root.pendingRevision = 1;
    root.workflow = "READY_FOR_CUTOVER"; root.review = { ...selection(id(201 + i)),
      resolution: "NEW", requestRevision: 1, configVersion: 1, programRevision: 1 };
  }
  const c = { kind: "CUTOVER", operationKey: id(400), expectedSource: s.source,
    requestIds: s.requests.map(r => r.id), rosterCompleteAcknowledged: true, discrepanciesAcknowledged: true };
  unchanged(s, () => {
    const p = ok(plan(s, c, context("ORGANIZER")));
    assert.equal(p.proposedData.config.attendanceMode, "DERIVED");
    assert.equal(p.proposedData.config.version, 2);
    assert.deepEqual(p.projection!.countReplacements, [
      { groupId: id(30), previous: 10, proposed: 8 }, { groupId: id(31), previous: 0, proposed: 0 }]);
    assert.equal(p.projection!.edges.length, 24);
    assert.equal(p.projection!.nativeValidation, "NOT_EVALUATED");
  });
  bad(plan(s, { ...c, rosterCompleteAcknowledged: false }, context("ORGANIZER")), "RECONCILIATION_REQUIRED");
  bad(plan(s, { ...c, requestIds: c.requestIds.slice(1) }, context("ORGANIZER")), "RECONCILIATION_REQUIRED");
  s.requests[0]!.review!.programRevision = 2;
  bad(plan(s, c, context("ORGANIZER")), "STALE_REVIEW");
});
test("32 non-withdrawal revisions exact, next correction blocked but reserved withdrawal allowed", () => {
  const s = correction(), root = s.requests[0]!;
  while (root.revisions.length < 32) root.revisions.push({ ...structuredClone(root.revisions[1]!),
    revision: root.revisions.length + 1 });
  root.pendingRevision = 32;
  const w = ok(plan(s, command(s, "WITHDRAWAL")));
  assert.equal(w.proposedData.requests[0]!.revisions.length, 33);
  root.pendingRevision = null; root.workflow = "CLOSED";
  bad(plan(s, command(s, "CORRECTION", { declaration: declaration() })), "REVISION_LIMIT");
});
test("version/epoch exhaustion is explicit and atomic, not unsafe-integer rollover", () => {
  for (const field of ["request", "person", "requestEpoch", "attendanceEpoch"]) {
    const s = structuredClone(snapshot(1)) as Mutable<PortalSnapshot>;
    if (field === "request") s.requests[0]!.version = policy.maxRevision;
    if (field === "person") s.people[0]!.version = policy.maxRevision;
    if (field === "requestEpoch") s.source.requestEpoch = policy.maxRevision;
    if (field === "attendanceEpoch") s.source.attendanceEpoch = policy.maxRevision;
    unchanged(s, () => bad(plan(s, command(s, "REMOVE", { reviewedRevision: 1,
      reason: "ORGANIZER_REMOVAL" }), context("ORGANIZER")), "REVISION_EXHAUSTED"));
  }
});
test("retained roots200 exact/201 rejected and no clock or availability bypass", () => {
  const s = draft();
  while (s.requests.length < 200) s.requests.push({ ...structuredClone(s.requests[0]!), id: id(1000 + s.requests.length) });
  ok(plan(s, command(s, "INITIAL", { declaration: declaration() })));
  s.requests.push({ ...structuredClone(s.requests[0]!), id: id(2000) });
  bad(plan(s, command(s, "INITIAL", { declaration: declaration() })), "INPUT_LIMIT_EXCEEDED");
  const p = pending();
  bad(plan(p, command(p, "REJECT", { reviewedRevision: 1 }), { ...context("ORGANIZER"), now: "2027-01-01T00:00:00Z" }), "INVALID_TIME");
  const closed = draft(); closed.config.availability = "CLOSED";
  bad(plan(closed, command(closed, "INITIAL", { declaration: declaration() })), "INVALID_TRANSITION");
});

