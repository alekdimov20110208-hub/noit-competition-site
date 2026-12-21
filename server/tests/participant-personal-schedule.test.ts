// SPDX-License-Identifier: GPL-3.0-only
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { fixtureId as id, lifecycleSourceFixture } from "./helpers/participant-lifecycle-disposable.ts";
import { immutable, type Mutable } from "../src/participant-portal/model.ts";
import type { LifecycleSource } from "../src/participant-portal/native-validation.ts";
import { fitsPublicationLimit, preparePublication, publicationLimits, type PublicationHead } from "../src/participant-portal/publication.ts";
import { projectPersonalSchedule, ownViewDigest, type PersonalScheduleInput, type ApprovedPublication,
  type UnavailableReason, type OwnSchedule } from "../src/participant-portal/personal-schedule.ts";

type Source = Omit<LifecycleSource, "portal"> & { portal: Mutable<LifecycleSource["portal"]> };
type Case = Omit<PersonalScheduleInput, "source"> & { source: Source };
const at = "2027-02-13T07:15:00.000Z";
const deadline = "2027-02-15T12:00:00.000Z";
const none: PublicationHead = { state: "NONE", eventId: id(1), revision: 0, epoch: 0 };
function hash(v: unknown) {
  const sorted = JSON.stringify(v,(_,x: unknown) => x && typeof x === "object" && !Array.isArray(x)
    ? Object.fromEntries(Object.entries(x).sort(([a],[b]) => a < b ? -1 : a > b ? 1 : 0)) : x);
  return createHash("sha256").update(sorted).digest("hex");
}
function fixture(group = 0): Case {
  const source = structuredClone(lifecycleSourceFixture()) as Source;
  source.now = at;
  for (const meta of source.rootMeta) meta.privacyExpiresAt = deadline;
  source.program.sessions.forEach((s,i) => { s.title = ["A1","B1","A2","B2","A3","B3"][i]!; });
  source.portal.requests[1]!.revisions[0]!.declaration!.displayName = "PRIVATE PERSON";
  return { source, head: none, approval: null,
    basis: { eventId: id(1), contractId: id(4), evaluationId: id(5),
      currentSqlBasisDigest: "c".repeat(64), engineDigest: "d".repeat(64) },
    participant: { access: "VERIFIED", eventId: id(1), personId: id(300+60*group), requestId: id(100+60*group),
      acceptedRevision: 1, accessEpoch: 1, expiresAt: deadline } };
}
// Synthetic trusted record as input only. No issuance, identity checks or persistence here.
function withApproval(x: Case, publishedAt = "2027-02-13T06:00:00.000Z") {
  const priorHead = x.head, revision = priorHead.revision + 1;
  const result = preparePublication({ ...x.source, now: publishedAt }, { basis: x.basis, head: priorHead,
    organizer: { role: "ORGANIZER", memberId: id(2), ownershipDigest: "e".repeat(64) } });
  if (!result.ok) assert.fail(result.reason);
  const { readSet, content } = structuredClone(result.candidate);
  const approval: ApprovedPublication = { kind: "APPROVED", priorHead, versionId: id(900+revision), revision,
    previewOrganizer: result.candidate.organizer, approvedByMemberId: id(2), nativeValidation: "VALID", validatedAt: publishedAt, publishedAt, readSet, content };
  x.approval = approval;
  x.head = { state: "ACTIVE", eventId: id(1), revision, epoch: priorHead.epoch + 1,
    lastSuspendedRevision: priorHead.state === "NONE" ? 0 : priorHead.lastSuspendedRevision,
    versionId: approval.versionId, changedAt: publishedAt, approvalDigest: hash(approval) };
  return x;
}
function visible(x: Case, state: OwnSchedule["state"] = "ACTIVE") {
  const view = projectPersonalSchedule(x);
  assert.equal(view.state,state);
  if (!("sessions" in view)) assert.fail("Expected own schedule");
  return view;
}
function hidden(x: Case, state: UnavailableReason) {
  const view = projectPersonalSchedule(x);
  assert.equal(view.state,state);
  assert.deepEqual(Object.keys(view).sort(),["action","state"]);
  return view;
}
function suspend(x: Case) {
  if (x.head.state !== "ACTIVE") assert.fail();
  x.head = { ...x.head, state:"SUSPENDED", changedAt:"2027-02-13T06:59:00Z", epoch:x.head.epoch+1, lastSuspendedRevision:x.head.revision };
}
function advanceRoster(x: Case) {
  const s = x.source;
  s.portal.source.requestEpoch++; s.portal.source.attendanceEpoch++; s.portal.source.programRevision++;
  s.portal.program.revision++; s.programRevision++; s.nativeGate.program_revision++; s.nativeGate.attendance_epoch++;
  s.nativeEvaluation.program_revision++; s.nativeEvaluation.attendance_epoch++; s.nativeGate.version++;
  s.portal.source.completeCollectionDigest = s.digest = "f".repeat(64);
  s.nativeEvaluation.sql_basis_digest = x.basis.currentSqlBasisDigest = "0".repeat(64);
  s.nativeGate.evaluation_id = x.basis.evaluationId = id(8);
}

test("S01 no current publication or preview-only evidence never serves sessions", () => {
  const x = fixture(); hidden(x,"NO_PUBLICATION");
  withApproval(x); x.approval = null; hidden(x,"STALE");
  const y = withApproval(fixture());
  Object.assign(y.approval!,{ kind:"CANDIDATE" });
  Object.assign(y.head,{ approvalDigest:hash(y.approval) });
  hidden(y,"STALE");
});

for (const g of [0,1]) test("S02." + g + " exact own sessions only, no shared instructor crossover or metadata", () => {
  const x = withApproval(fixture(g)), before = structuredClone(x);
  const view = visible(immutable(x));
  assert.deepEqual(x,before);
  assert.deepEqual(Object.keys(view).sort(),["change","checkedAt","currentId","nextId","publishedAt","revision","sessions","state","timeZone"]);
  assert.deepEqual(view.sessions.map(s => s.title),g ? ["B1","B2","B3"] : ["A1","A2","A3"]);
  assert.deepEqual(view.sessions.map(s => s.id),[60,62,64].map(n => id(n+g)));
  assert.deepEqual(view.sessions.map(s => s.room),Array(3).fill("Synthetic zone "+g));
  assert.deepEqual(view.sessions.map(s => s.instructor),(g ? [1,0,2] : [0,2,1]).map(n => "Synthetic instructor "+n));
  for (const s of view.sessions) assert.deepEqual(Object.keys(s).sort(),["endAt","id","instructor","practiceType","room","startAt","title"]);
  assert.equal(view.timeZone,"Europe/Sofia"); assert.equal(view.checkedAt,at);
  assert.equal(view.revision,1); assert.equal(view.publishedAt,"2027-02-13T06:00:00.000Z");
  assert.equal(view.change,"FIRST_PUBLICATION"); assert.equal(view.currentId,id(60+g)); assert.equal(view.nextId,id(62+g));
  assert.doesNotMatch(JSON.stringify(view),/PRIVATE|digest|person|request|group|epoch|declaration|email|code|token|approval|roster/i);
});

test("S03 Sofia UTC instants, half-open endpoints, gaps and end of day", () => {
  const x = withApproval(fixture());
  assert.deepEqual(visible(x).sessions.map(s => [s.startAt,s.endAt]),[
    ["2027-02-13T07:00:00.000Z","2027-02-13T08:00:00.000Z"],
    ["2027-02-13T08:30:00.000Z","2027-02-13T09:30:00.000Z"],
    ["2027-02-13T11:00:00.000Z","2027-02-13T12:00:00.000Z"]]);
  for (const [time,current,next] of [
    ["06:59:59",null,60],["07:00:00",60,62],["07:15:00",60,62],["08:00:00",null,62],
    ["08:30:00",62,64],["11:00:00",64,null],["12:00:00",null,null],
  ] as const) {
    x.source.now = "2027-02-13T"+time+"Z";
    const view = visible(x);
    assert.deepEqual([view.currentId,view.nextId],[current && id(current),next && id(next)]);
  }
  x.source.now = "2027-02-13T09:15:00"; hidden(x,"STALE");
});

const cases: [string,(x: Case) => void,UnavailableReason][] = [
  ["wrong Event", x => { x.participant.eventId = id(99); }, "IDENTITY_MISMATCH"],
  ["different person", x => { x.participant.personId = id(360); }, "IDENTITY_MISMATCH"],
  ["different request", x => { x.participant.requestId = id(160); }, "IDENTITY_MISMATCH"],
  ["changed grant", x => { x.participant.accessEpoch++; }, "IDENTITY_MISMATCH"],
  ["changed revision", x => { x.participant.acceptedRevision++; }, "IDENTITY_MISMATCH"],
  ["removed", x => { x.source.portal.people[0]!.status = "REMOVED"; }, "REMOVED"],
  ["revoked", x => { x.participant.access = "REVOKED"; }, "REVOKED"],
  ["expired", x => { x.participant.expiresAt = at; }, "EXPIRED"],
  ["root expired", x => { x.source.rootMeta[0]!.accessExpired = true; }, "EXPIRED"],
  ["retention boundary", x => { x.source.rootMeta[0]!.privacyExpiresAt = at; }, "EXPIRED"],
  ["no deadline", x => { x.source.rootMeta[0]!.privacyExpiresAt = null; }, "EXPIRED"],
  ["unknown source", x => { x.source.portal.completeness = "UNKNOWN"; }, "STALE"],
  ["stale validation", x => { x.source.nativeGate.state = "STALE"; }, "STALE"],
  ["missing current proof", x => { x.basis.currentSqlBasisDigest = ""; }, "STALE"],
  ["changed engine", x => { x.basis.engineDigest = "e".repeat(64); }, "STALE"],
  ["changed room", x => { x.source.program.zones[0]!.label = "Changed"; }, "STALE"],
  ["changed resource", x => { x.source.program.equipmentPools[0]!.totalUnits++; }, "STALE"],
  ["changed instructor", x => { x.source.program.instructors[0]!.label = "Changed"; }, "STALE"],
  ["changed time", x => { x.source.program.sessions[0]!.startLocal = "2027-02-13T09:05"; }, "STALE"],
  ["wrong pointer", x => { Object.assign(x.head,{versionId:id(1000)}); }, "STALE"],
  ["tampered record", x => { x.approval!.content.sessions[0]!.room = "Other"; }, "STALE"],
  ["expired preview at approval", x => { x.approval!.validatedAt = "2027-02-13T05:55:00Z";
    Object.assign(x.head,{approvalDigest:hash(x.approval)}); }, "STALE"],
];
for (const [i,[label,change,state]] of cases.entries()) test("S04."+(i+1)+" hide "+label, () => {
  const x = withApproval(fixture()); change(x); hidden(x,state);
});

test("S05 withdrawal hides immediately while person remains ACTIVE", () => {
  const x = withApproval(fixture()), root = x.source.portal.requests[0]!;
  root.workflow = "PENDING"; root.pendingRevision = 2; root.version++;
  root.revisions.push({ revision:2, kind:"WITHDRAWAL", baseParticipationVersion:1, createdAt:at,
    configVersionSeen:3, declaration:null });
  hidden(x,"WITHDRAWAL_PENDING"); assert.equal(x.source.portal.people[0]!.status,"ACTIVE");
  x.participant = fixture(1).participant; visible(x,"UNAFFECTED");
});

test("S06 new ACTIVE waits for v2, old recipient needs positive unaffected proof", () => {
  const x = fixture(), s = x.source;
  s.portal.people = s.portal.people.filter(p => p.id !== id(360));
  s.portal.requests = s.portal.requests.filter(r => r.id !== id(160));
  s.rootMeta = s.rootMeta.filter(r => r.id !== id(160));
  s.portal.admissionContracts = s.portal.admissionContracts!.filter(a => a.requestId !== id(160));
  s.program.groups[1]!.expectedHeadcount = s.portal.program.groups[1]!.expectedHeadcount = 7;
  withApproval(x);
  x.source = fixture().source; advanceRoster(x);
  const old = visible(x,"UNAFFECTED"); assert.equal(old.revision,1);
  const prior = structuredClone(x.approval);
  x.participant = fixture(1).participant; hidden(x,"AWAITING_PUBLICATION");
  withApproval(x,"2027-02-13T07:00:00Z");
  assert.deepEqual(visible(x).sessions.map(s => s.title),["B1","B2","B3"]);
  x.approval = prior; hidden(x,"STALE");
});

test("S07 confirmed swap hides the old group until replacement, own change summary only", () => {
  const x = withApproval(fixture()), old = visible(x);
  x.previousOwnView = { eventId:id(1), personId:id(300), revision:1, digest:ownViewDigest(old) };
  const portal = x.source.portal;
  for (const g of [0,1]) {
    const p = portal.people.find(p => p.id === id(300+60*g))!;
    const root = portal.requests.find(r => r.id === p.primaryRequestId)!;
    p.groupId = id(21-g); p.clubId = id(11-g); p.version++; p.acceptedRevision++;
    root.version++; p.confirmedAt = "2027-02-13T06:30:00.000Z";
    root.revisions.push({ revision:2, kind:"CORRECTION", baseParticipationVersion:1, createdAt:p.confirmedAt,
      configVersionSeen:3, declaration:{ ...root.revisions[0]!.declaration!, noticeVersion:3, clubId:p.clubId,
        preferredGroupId:p.groupId } });
    portal.admissionContracts!.push({ requestId:root.id, revision:2, contractId:id(4),
      currentContractId:id(4), admittedConfig:portal.config });
  }
  advanceRoster(x); x.participant.acceptedRevision = 2;
  hidden(x,"STALE");
  withApproval(x,"2027-02-13T07:00:00Z");
  const fresh = visible(x); assert.equal(fresh.change,"CHANGED");
  assert.deepEqual(fresh.sessions.map(s => s.title),["B1","B2","B3"]);
  x.previousOwnView.personId = id(360); assert.equal(visible(x).change,"UNKNOWN");
});

test("S08 verified scope cannot acquire extra B1 via a malformed approved map", () => {
  const x = withApproval(fixture()), a = x.approval!;
  a.content.assignments[0]!.sessionIds.push(id(61));
  a.readSet.contentDigest = hash(a.content); Object.assign(x.head,{ approvalDigest:hash(a) });
  hidden(x,"STALE");
});

test("S09 suspension blocks both groups, relabel cannot recover, new validated approval required", () => {
  const x = withApproval(fixture()), prior = visible(x);
  x.previousOwnView = { eventId:id(1), personId:id(300), revision:1, digest:hash({ timeZone:prior.timeZone, sessions:prior.sessions }) };
  suspend(x);
  assert.equal(hidden(x,"SUSPENDED").action,"CONTACT_ORGANIZER");
  const y = structuredClone(x); y.participant = fixture(1).participant; hidden(y,"SUSPENDED");
  Object.assign(y.head,{ state:"ACTIVE" }); hidden(y,"STALE");
  const z = structuredClone(x); Object.assign(z.head,{ state:"ACTIVE",lastSuspendedRevision:0 }); hidden(z,"STALE");
  withApproval(x,"2027-02-13T07:00:00Z");
  assert.equal(visible(x).revision,2); assert.equal(visible(x).change,"UNCHANGED");
  x.source.nativeGate.state = "CONFLICTED"; hidden(x,"STALE");
});

test("S09.1 recovery rejects pre-suspension validation even within the five-minute window", () => {
  const x = withApproval(fixture()); suspend(x);
  withApproval(x,"2027-02-13T07:00:00Z");
  x.approval!.validatedAt = "2027-02-13T06:58:00Z";
  Object.assign(x.head,{ approvalDigest:hash(x.approval) });
  hidden(x,"STALE");
});

test("S09.2 incomplete historical proof or different approving organizer is unavailable", () => {
  for (const change of [
    (a: ApprovedPublication) => { a.approvedByMemberId = id(999); },
    (a: ApprovedPublication) => { Reflect.deleteProperty(a.readSet,"gateVersion"); },
    (a: ApprovedPublication) => { a.readSet.basis.engineDigest = ""; },
    (a: ApprovedPublication) => { Object.assign(a.readSet.stamp,{ requestEpoch:999 }); },
  ]) {
    const x = withApproval(fixture()); change(x.approval!);
    Object.assign(x.head,{ approvalDigest:hash(x.approval) });
    hidden(x,"STALE");
  }
});

test("S10 canonical personal limiter at 16383 / 16384 / 16385 UTF-8 bytes", () => {
  assert.equal(publicationLimits.personalBytes,16384);
  const view = structuredClone(visible(withApproval(fixture())));
  for (const size of [16383,16384,16385]) {
    const row = view.sessions[0]!; row.title = "Ю";
    row.title += "a".repeat(size - Buffer.byteLength(JSON.stringify(view)));
    assert.equal(Buffer.byteLength(JSON.stringify(view)),size);
    assert.equal(fitsPublicationLimit("personalBytes",view),size <= 16384);
    assert.equal(Buffer.byteLength(JSON.stringify(view)),size);
  }
});
