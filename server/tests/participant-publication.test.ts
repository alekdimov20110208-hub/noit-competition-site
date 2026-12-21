// SPDX-License-Identifier: GPL-3.0-only
import test from "node:test";
import assert from "node:assert/strict";
import { fixtureId as id, lifecycleSourceFixture } from "./helpers/participant-lifecycle-disposable.ts";
import { immutable, type Mutable } from "../src/participant-portal/model.ts";
import { preparePublication, previewMatches, fitsPublicationLimit, publicationLimits,
  type PreviewContext, type PublicationFailure } from "../src/participant-portal/publication.ts";

type Fixture = ReturnType<typeof lifecycleSourceFixture>;
type Source = Omit<Fixture,"portal"> & { portal: Mutable<Fixture["portal"]> };
function fixture(options: Parameters<typeof lifecycleSourceFixture>[0] = {}) {
  const s = structuredClone(lifecycleSourceFixture(options)) as Source;
  s.program.sessions.forEach((v,i) => { v.title = ["A1","B1","A2","B2","A3","B3"][i]!; });
  return s;
}
function context(): PreviewContext {
  return { basis: { eventId: id(1), contractId: id(4), evaluationId: id(5),
    currentSqlBasisDigest: "c".repeat(64), engineDigest: "d".repeat(64) },
    organizer: { role: "ORGANIZER", memberId: id(2), ownershipDigest: "e".repeat(64) },
    head: { state: "NONE", eventId: id(1), revision: 0, epoch: 0 } };
}
function candidate(s: Source, c = context()) {
  const result = preparePublication(s,c);
  if (!result.ok) assert.fail(result.reason);
  return result.candidate;
}
function denied(s: Source, reason?: PublicationFailure, c = context()) {
  const result = preparePublication(s,c);
  assert.equal(result.ok, false);
  assert.deepEqual(Object.keys(result).sort(), ["findings","ok","reason"]);
  if (reason) assert.equal(result.reason, reason);
  return result.findings;
}
function pending(s: Source, mode: "WITHDRAWAL" | "MATERIAL" | "CONTACT") {
  const root = s.portal.requests[0]!;
  root.pendingRevision = 2; root.workflow = "PENDING"; root.version++;
  const declaration = structuredClone(root.revisions[0]!.declaration!);
  declaration.noticeVersion = 3; declaration.contactEmail = "synthetic@example.invalid";
  if (mode === "MATERIAL") { declaration.clubId = id(11); declaration.preferredGroupId = id(21); }
  root.revisions.push({ revision: 2, kind: mode === "WITHDRAWAL" ? mode : "CORRECTION",
    baseParticipationVersion: 1, createdAt: s.now, configVersionSeen: 3,
    declaration: mode === "WITHDRAWAL" ? null : declaration });
  if (mode !== "WITHDRAWAL") s.portal.admissionContracts!.push({ requestId: root.id, revision: 2,
    contractId: id(4), currentContractId: id(4), admittedConfig: s.portal.config });
  s.portal.source.requestEpoch++;
}
function tasks(s: Source) {
  for (const n of [700,701]) {
    s.tasks.push({ id: id(n), title: "PRIVATE TASK", deadline: "2027-02-13", deadline_time: null,
      assigned_member_id: null, status: "not-started", version: 1 });
    s.links.push({ task_id: id(n), session_id: id(60) });
  }
}

test("P01 exact 16 ACTIVE assignments / 48 edges, valid native is neither approval nor attendance", () => {
  const s = fixture(), c = context(), before = structuredClone({ s,c });
  const a = candidate(immutable(s),immutable(c));
  assert.deepEqual({ s,c },before);
  assert.equal(a.kind,"CANDIDATE"); assert.equal(a.nativeValidation,"VALID");
  assert.equal(a.actualAttendance,"NOT_EVALUATED"); assert.equal(a.head.state,"NONE");
  assert.ok(Object.isFrozen(a.content.assignments[0]!.sessionIds));
  assert.equal(a.content.assignments.length,16);
  assert.deepEqual(a.content.sessions.map(v => v.title),["A1","B1","A2","B2","A3","B3"]);
  const edges = a.content.assignments.flatMap(a => a.sessionIds.map(k => a.personId + "/" + k));
  const expected = [0,1].flatMap(g => Array.from({length:8},(_,n) =>
    [60,62,64].map(k => id(300 + 60*g + n) + "/" + id(k+g))).flat());
  assert.equal(new Set(edges).size,48); assert.deepEqual(edges.sort(),expected.sort());
  assert.notEqual(a.readSet.nativeDigest,"b".repeat(64));
  assert.notEqual(a.readSet.nativeDigest,"c".repeat(64));
});

test("P02 reordered program, tasks, links, contracts, people and revisions preserve every digest", () => {
  const s = fixture(); pending(s,"CONTACT"); tasks(s);
  const a = candidate(s);
  const p = s.program, portal = s.portal;
  p.instructors.reverse(); p.zones.reverse(); p.sessions.reverse();
  for (const i of p.instructors) { i.practiceTypes.reverse(); i.groupIds.reverse(); }
  // ProgramFacts shares group and club arrays with the native fixture.
  p.groups.reverse(); p.clubs.reverse(); portal.program.sessions.reverse(); portal.program.equipmentRules.reverse();
  portal.requests[0]!.revisions.reverse(); portal.requests.reverse(); portal.people.reverse();
  portal.admissionContracts!.reverse(); portal.config.allowedGroupIds.reverse();
  s.rootMeta.reverse(); s.tasks.reverse(); s.links.reverse();
  const before = structuredClone(s);
  assert.deepEqual(candidate(s),a); assert.deepEqual(s,before);
  assert.doesNotMatch(JSON.stringify(a),/PRIVATE TASK|synthetic@|displayName|contactEmail|declaration|secret|token|personalEquipment/i);
});

test("P03 exact five-minute validity, actor, ownership, head and full read set", () => {
  const s = fixture(), a = candidate(s);
  assert.equal(a.expiresAt,"2026-12-17T11:05:00.000Z");
  for (const [at,ok] of [["10:59:59.999",false],["11:00:00.000",true],["11:04:59.999",true],["11:05:00.000",false]] as const) {
    assert.equal(previewMatches(a,{ ...s, now: "2026-12-17T" + at + "Z" },context()),ok);
  }
  const c = context(); c.organizer.memberId = id(9);
  denied(s,"INVALID_ORGANIZER",c);
  assert.equal(previewMatches(a,{ ...s, memberId: id(9) },c),false);
  c.organizer.memberId = id(2); c.organizer.ownershipDigest = "0".repeat(64);
  assert.equal(previewMatches(a,s,c),false);
  const next = context();
  next.head = { state: "ACTIVE", eventId: id(1), revision: 1, epoch: 1, lastSuspendedRevision: 0,
    versionId: id(44), changedAt: "2026-12-17T10:00:00Z", approvalDigest: "9".repeat(64) };
  assert.equal(previewMatches(a,s,next),false);
  next.head.changedAt = "2026-12-17T11:00:01Z"; denied(s,"INVALID_HEAD",next);
  for (const change of [
    (x: Source) => { x.portal.source.requestEpoch++; },
    (x: Source) => { x.portal.requests[0]!.revisions[0]!.declaration!.displayName = "Other"; },
    (x: Source) => { x.rootMeta[0]!.accessExpired = true; },
    (x: Source) => { x.nativeGate.version++; }, tasks,
    (x: Source) => { x.program.equipmentPools[0]!.totalUnits++; },
  ]) {
    const x = structuredClone(s); change(x);
    assert.notEqual(candidate(x).readSet.sourceDigest,a.readSet.sourceDigest);
    assert.equal(previewMatches(a,x,context()),false);
  }
  assert.equal(previewMatches({ ...a, expiresAt: "2026-12-17T11:06:00.000Z" },s,context()),false);
});

const invalid: [string, (s: Source) => void, PublicationFailure?][] = [
  ["missing zone", s => { s.program.sessions[0]!.zoneId = null; }, "MISSING_SESSION_LINK"],
  ["missing group", s => { s.program.sessions[0]!.groupIds = []; }, "MISSING_SESSION_LINK"],
  ["missing instructor", s => { s.program.sessions[0]!.instructorId = null; }, "MISSING_SESSION_LINK"],
  ["empty program", s => { s.program.sessions = []; }, "EMPTY_PROGRAM"],
  ["R01 duplicate identity", s => { s.program.zones[1]!.id = id(40); }],
  ["R01 dangling task", s => { s.links.push({ task_id: id(99), session_id: id(60) }); }],
  ["R02 invalid zone", s => { s.event.timezone = "Bad/Zone"; }],
  ["R02 invalid time", s => { s.program.sessions[0]!.startLocal = "2027-02-13T25:00"; }, "INVALID_TIME"],
  ["R02 Sofia DST gap", s => { s.program.sessions[0]!.startLocal = "2027-03-28T03:30"; }, "INVALID_TIME"],
  ["R02 Sofia DST fold", s => { s.program.sessions[0]!.startLocal = "2027-10-31T03:30"; }, "INVALID_TIME"],
  ["R03 unconfirmed", s => { s.program.sessions[0]!.assignmentConfirmed = false; }, "NATIVE_UNKNOWN"],
  ["R03 capability", s => { s.program.instructors[0]!.capabilityConfirmed = false; }, "NATIVE_UNKNOWN"],
  ["R04 unknown", s => { s.program.instructors[0]!.availability[0]!.state = "unknown"; }, "NATIVE_UNKNOWN"],
  ["R05 composition", s => { s.program.groups[0]!.compositionConfirmed = false; }, "RECONCILIATION_REQUIRED"],
  ["R06 coverage", s => { s.program.zones[0]!.availability = []; }, "NATIVE_UNKNOWN"],
  ["R06 contradictory zone", s => { const a = s.program.zones[0]!.availability; a.push({ ...a[0]!, state:"unavailable" }); }],
  ["R07 negative capacity", s => { s.program.zones[0]!.configuredCapacity = -1; }],
  ["DERIVED drift", s => { s.program.groups[0]!.expectedHeadcount--; }, "DRIFT_DETECTED"],
  ["manual", s => { s.portal.config.attendanceMode = "MANUAL"; }, "RECONCILIATION_REQUIRED"],
  ["incomplete", s => { s.portal.completeness = "INCOMPLETE"; }, "SOURCE_INCOMPLETE"],
  ["missing root proof", s => { s.rootMeta.pop(); }, "SOURCE_INCOMPLETE"],
  ["missing contract", s => { s.portal.admissionContracts!.pop(); }, "CONTRACT_UNPROVEN"],
  ["gate stale", s => { s.nativeGate.state = "STALE"; }, "NATIVE_STALE"],
  ["gate conflict", s => { s.nativeGate.state = "CONFLICTED"; }, "NATIVE_STALE"],
  ["native blockers", s => { s.nativeEvaluation.blockers.push({}); }, "NATIVE_STALE"],
  ["native basis changed", s => { s.nativeEvaluation.sql_basis_digest = "d".repeat(64); }, "NATIVE_STALE"],
  ["native attendance mismatch", s => { s.nativeEvaluation.attendance_epoch++; }, "NATIVE_STALE"],
  ["source digest mismatch", s => { s.digest = "d".repeat(64); }, "SOURCE_INCONSISTENT"],
  ["source revision mismatch", s => { s.nativeGate.program_revision++; }, "SOURCE_INCONSISTENT"],
  ["archived", s => { s.event.archived_at = new Date("2026-12-17T10:00:00Z"); }, "STALE_SOURCE"],
  ["too many sessions", s => { s.program.sessions.push(s.program.sessions[0]!); }, "INPUT_LIMIT_EXCEEDED"],
];
for (const [i,[name,change,reason]] of invalid.entries()) test("P04." + (i+1) + " reject " + name, () => {
  const s = fixture(); change(s); denied(s,reason);
});

test("P05 R07 nine people against capacity eight", () => {
  const s = fixture();
  const person = s.portal.people.find(p => p.id === id(360))!;
  person.clubId = id(10); person.groupId = id(20);
  const declaration = s.portal.requests.find(r => r.id === id(160))!.revisions[0]!.declaration!;
  declaration.clubId = id(10); declaration.preferredGroupId = id(20);
  for (const g of [...s.program.groups,...s.portal.program.groups]) g.expectedHeadcount = g.id === id(20) ? 9 : 7;
  const findings = denied(s,"NATIVE_CONFLICT").filter(f => f.rule === "R07");
  assert.equal(findings.length,3);
  assert.deepEqual(findings.map(f => [f.actual,f.required]),[[9,8],[9,8],[9,8]]);
});

for (const removed of [false,true]) test("P06." + Number(removed) + " R08 8+8 vs 10, removed=" + removed, () => {
  const s = fixture({ supply:10 });
  if (removed) {
    const p = s.portal.people[0]!;
    p.status = "REMOVED"; p.removedAt = s.now; p.removalReason = "ORGANIZER_REMOVAL"; p.version++; p.accessEpoch++;
    s.portal.requests[0]!.lastDecision = "REMOVED";
    s.program.groups[0]!.expectedHeadcount = 7; s.portal.program.groups[0]!.expectedHeadcount = 7;
  }
  const findings = denied(s,"NATIVE_CONFLICT");
  assert.deepEqual(findings.map(f => [f.rule,f.totalDemand,f.availableSupply,f.deficit]),[["R08",16,10,6]]);
});

test("P07 R09 5+5 reserved, two separate deficits of 3, no R08", () => {
  const findings = denied(fixture({ supply:10, reservation:5 }),"NATIVE_CONFLICT");
  assert.deepEqual(findings.map(f => [f.rule,f.actual,f.required,Number(f.required)-Number(f.actual)]),
    [["R09",5,8,3],["R09",5,8,3]]);
});

test("P08 withdrawal and material correction block preview, contact correction cannot alter grants", () => {
  const s = fixture(), old = candidate(s);
  for (const kind of ["WITHDRAWAL","MATERIAL"] as const) {
    const x = fixture(); pending(x,kind);
    denied(x,kind === "WITHDRAWAL" ? "PENDING_WITHDRAWAL" : "PENDING_MATERIAL_CORRECTION");
  }
  pending(s,"CONTACT"); const fresh = candidate(s);
  assert.deepEqual(fresh.content,old.content);
  assert.notEqual(fresh.readSet.sourceDigest,old.readSet.sourceDigest);
  assert.equal(previewMatches(old,s,context()),false);
});

test("P09 pending initial cannot create attendance or a schedule grant", () => {
  const s = fixture(), before = candidate(s);
  const root = structuredClone(s.portal.requests[0]!);
  root.id = id(800); root.canonicalPersonId = null; root.lastDecision = "NONE";
  root.workflow = "PENDING"; root.pendingRevision = 1;
  s.portal.requests.push(root); s.rootMeta.push({ ...s.rootMeta[0]!, id: root.id });
  s.portal.admissionContracts!.push({ ...s.portal.admissionContracts![0]!, requestId: root.id });
  assert.deepEqual(candidate(s).content,before.content);
  assert.equal(previewMatches(before,s,context()),false);
  s.portal.people = []; s.portal.requests = [root]; s.rootMeta = [s.rootMeta.at(-1)!];
  s.portal.admissionContracts = [s.portal.admissionContracts!.at(-1)!];
  for (const g of [...s.program.groups,...s.portal.program.groups]) g.expectedHeadcount = 0;
  denied(s,"EMPTY_ROSTER");
});

test("P10 canonical candidate limiter at 262143 / 262144 / 262145 UTF-8 bytes", () => {
  assert.equal(publicationLimits.candidateBytes,262144);
  const a = structuredClone(candidate(fixture()));
  // Exercise the same byte gate independently of the stricter domain text caps.
  for (const size of [262143,262144,262145]) {
    const row = a.content.sessions[0]!; row.title = "Ю";
    row.title += "a".repeat(size - Buffer.byteLength(JSON.stringify(a)));
    assert.equal(Buffer.byteLength(JSON.stringify(a)),size);
    assert.equal(fitsPublicationLimit("candidateBytes",a),size <= 262144);
    assert.equal(Buffer.byteLength(JSON.stringify(a)),size);
  }
});
