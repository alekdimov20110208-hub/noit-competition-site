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
import { parsePortalConfig, parseRegistrationDeclaration } from "../src/participant-portal/validation.ts";

test("V01 optional preference absent or null; no input mutation or implicit assignment", () => {
  const s = snapshot(0), d = declaration();
  const before = JSON.stringify({ s, d });
  for (const value of [d, Object.fromEntries(Object.entries(d).filter(([k]) => k !== "preferredGroupId"))]) {
    const result = ok(parseRegistrationDeclaration(value, s.config, policy, s.program));
    assert.equal(result.preferredGroupId, null);
    assert.ok(Object.isFrozen(result));
  }
  assert.equal(JSON.stringify({ s, d }), before);
});
test("V02 compatible preference and normalization are declarations only", () => {
  const s = snapshot(0);
  const d = { ...declaration(), displayName: "  Cafe\u0301  ", preferredGroupId: id(30) };
  const result = ok(parseRegistrationDeclaration(d, s.config, policy, s.program));
  assert.equal(result.displayName, "Café");
  assert.equal(result.preferredGroupId, id(30));
  assert.equal(Object.hasOwn(result, "groupId"), false);
  assert.equal(d.displayName, "  Cafe\u0301  ");
});
test("V03 preference must reference an allowed compatible group; club/block/notice are exact", () => {
  const s = snapshot(0);
  for (const delta of [{ preferredGroupId: id(99) }, { preferredGroupId: id(31) },
    { clubId: id(99) }, { blockId: id(99) }, { noticeVersion: 2 }]) {
    bad(parseRegistrationDeclaration({ ...declaration(), ...delta }, s.config, policy, s.program));
  }
});
test("V04 closed declarations reject forged authority and additional personal data", () => {
  const s = snapshot(0);
  for (const key of ["actor", "role", "state", "count", "approved", "age", "phone", "notes", "__proto__"]) {
    const d = Object.fromEntries([...Object.entries(declaration()), [key, "forged"]]);
    bad(parseRegistrationDeclaration(d, s.config, policy, s.program), "INVALID_INPUT");
  }
  for (const delta of [{ adultAttestation: false }, { clubId: "broken" }, { noticeVersion: 0 },
    { contactEmail: "no-address" }, { displayName: "" }, { displayName: "   " }])
    bad(parseRegistrationDeclaration({ ...declaration(), ...delta }, s.config, policy, s.program));
});
test("Unicode controls, lone surrogates, getters, inherited and sparse inputs fail closed", () => {
  const s = snapshot(0);
  for (const displayName of ["x\u0000", "x\n", "x\u007f", "x\u0085", "\ud800", "\udc00"])
    bad(parseRegistrationDeclaration({ ...declaration(), displayName }, s.config, policy, s.program));
  let called = false;
  const getter = { ...declaration() };
  Object.defineProperty(getter, "displayName", { enumerable: true, get() { called = true; return "unsafe"; } });
  bad(parseRegistrationDeclaration(getter, s.config, policy, s.program));
  assert.equal(called, false);
  bad(parseRegistrationDeclaration(Object.create(declaration()) as unknown, s.config, policy, s.program));
  bad(parseRegistrationDeclaration({ ...declaration(), personalEquipment: Array(1) }, s.config, policy, s.program));
});
test("approved name/experience/email boundaries exact and one over", () => {
  const s = snapshot(0);
  for (const [field, at, over] of [
    ["displayName", "😀".repeat(120), "😀".repeat(121)],
    ["experienceText", "я".repeat(64), "я".repeat(65)],
    ["contactEmail", "a".repeat(242) + "@example.com", "a".repeat(243) + "@example.com"],
  ]) {
    ok(parseRegistrationDeclaration({ ...declaration(), [field!]: at }, s.config, policy, s.program));
    bad(parseRegistrationDeclaration({ ...declaration(), [field!]: over }, s.config, policy, s.program));
  }
});
test("equipment 8 items / quantity99 / otherLabel32; one over rejected", () => {
  const s = snapshot(0), item = { kind: "other", quantity: 99, otherLabel: "я".repeat(32) };
  const equipment = Array.from({ length: 8 }, () => ({ ...item }));
  ok(parseRegistrationDeclaration({ ...declaration(), personalEquipment: equipment }, s.config, policy, s.program));
  for (const items of [[...equipment, item], [{ ...item, quantity: 100 }], [{ ...item, quantity: -1 }],
    [{ ...item, quantity: 1.5 }], [{ ...item, otherLabel: "я".repeat(33) }], [{ ...item, kind: "new-resource" }]])
    bad(parseRegistrationDeclaration({ ...declaration(), personalEquipment: items }, s.config, policy, s.program));
});
test("explicit input byte budget exact / one over; no policy defaults", () => {
  const s = snapshot(0), d = declaration(), size = new TextEncoder().encode(JSON.stringify(d)).length;
  ok(parseRegistrationDeclaration(d, s.config, { ...policy, maxInputBytes: 8192 }, s.program));
  // Config also uses the explicit budget; test declaration bound above a complete config's size.
  const large = { ...d, experienceText: "я".repeat(64), personalEquipment: Array.from({ length: 8 },
    () => ({ kind: "other", quantity: 99, otherLabel: "я".repeat(32) })) };
  const bytes = new TextEncoder().encode(JSON.stringify(large)).length;
  assert.ok(bytes > size);
  ok(parseRegistrationDeclaration(large, s.config, { ...policy, maxInputBytes: bytes }, s.program));
  bad(parseRegistrationDeclaration(large, s.config, { ...policy, maxInputBytes: bytes - 1 }, s.program), "INPUT_LIMIT_EXCEEDED");
  bad(parsePortalConfig(s.config, { ...policy, maxGroups: 3 }, s.program), "INVALID_POLICY");
  const missing = Object.fromEntries(Object.entries(policy).filter(([k]) => k !== "maxRevision"));
  bad(parsePortalConfig(s.config, missing as unknown as PortalPolicy, s.program));
});
test("config closed fields, disabled optional fields and display-only discipline boundary", () => {
  const s = snapshot(0);
  ok(parsePortalConfig(s.config, policy, s.program));
  ok(parsePortalConfig({ ...s.config, disciplineKey: "a".repeat(64) }, policy, s.program));
  bad(parsePortalConfig({ ...s.config, disciplineKey: "a".repeat(65) }, policy, s.program));
  bad(parsePortalConfig({ ...s.config, authApproved: true }, policy, s.program));
  bad(parseRegistrationDeclaration(declaration(), { ...s.config,
    fieldPolicy: { ...s.config.fieldPolicy, contactEmail: false } }, policy, s.program));
  bad(parsePortalConfig({ ...s.config, allowedGroupIds: [id(30), id(30)] }, policy, s.program));
});
test("one block, max2 groups/max6 sessions, UTC/event interval and confirmed club restrictions", () => {
  const s = snapshot(0);
  const clone = () => structuredClone(s);
  for (const mutate of [
    (x: PortalSnapshot) => { (x.program.sessions[0] as { startAt: string }).startAt = "2027-02-13T06:59:59.000Z"; },
    (x: PortalSnapshot) => { (x.config.block as { endAt: string }).endAt = "2027-02-13T07:00:00.000Z"; },
    (x: PortalSnapshot) => { (x.program.groups[0] as { clubId: null }).clubId = null; },
    (x: PortalSnapshot) => { (x.program.clubs[0] as { confirmation: string }).confirmation = "pending"; },
  ]) {
    const x = clone(); mutate(x); bad(parsePortalConfig(x.config, policy, x.program));
  }
  bad(parsePortalConfig(s.config, policy, { ...s.program, groups: [...s.program.groups, { ...s.program.groups[0], id: id(32) }] }));
  bad(parsePortalConfig(s.config, policy, { ...s.program, sessions: [...s.program.sessions, { ...s.program.sessions[0], id: id(46) }] }));
  bad(parsePortalConfig({ ...s.config, block: { ...s.config.block, startAt: "2027-02-30T07:00:00Z" } }, policy, s.program));
});

