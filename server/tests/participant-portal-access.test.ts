// SPDX-License-Identifier: GPL-3.0-only
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { credentialDigest, participantCookie, sessionCookie, clearSessionCookie, newPrivateSecret } from "../src/participant-portal/access.ts";
import { operationFingerprint, record, revision } from "../src/participant-portal/contracts.ts";
import { configuredPreview, normalizeDeclaration, type EventSource } from "../src/participant-portal/public-config.ts";
import { emptyProgram } from "../src/seminar/model.ts";
import { createPortalControls } from "../src/participant-portal/rate-controls.ts";

const e1 = "10000000-0000-0000-0000-000000000001", e2 = "10000000-0000-0000-0000-000000000002";
const secret = Buffer.alloc(32, 7).toString("base64url");

test("credential encoding is canonical and Event/kind domains are independent", () => {
  const parts = [Buffer.from("portal-code-v1"), Buffer.from(e1), Buffer.alloc(32, 7)];
  const independent = Buffer.concat(parts.flatMap(p => { const size = Buffer.alloc(4); size.writeUInt32BE(p.length); return [size, p]; }));
  assert.equal(credentialDigest("CODE", e1, secret), createHash("sha256").update(independent).digest("hex"));
  assert.notEqual(credentialDigest("CODE", e1, secret), credentialDigest("SESSION", e1, secret));
  assert.notEqual(credentialDigest("CODE", e1, secret), credentialDigest("CODE", e2, secret));
  for (const value of ["", secret + "=", secret.slice(1), "!".repeat(43), "_".repeat(43), null])
    assert.throws(() => credentialDigest("CODE", e1, value), { code: "ACCESS_UNAVAILABLE" });
});

test("independent generated secrets have 32-byte canonical encoding", () => {
  const first = newPrivateSecret(), second = newPrivateSecret();
  assert.equal(Buffer.from(first, "base64url").length, 32);
  assert.match(first, /^[A-Za-z0-9_-]{43}$/);
  assert.notEqual(first === second, true); // Do not dump raw random credentials on failure.
});

test("participant cookie is distinct, duplicate-resistant and always secure host-only", () => {
  assert.equal(participantCookie("better-auth=x; __Host-bg_portal=" + secret), secret);
  assert.equal(participantCookie("__Host-bg_portal=a; __Host-bg_portal=b"), null);
  assert.equal(participantCookie("other=value"), null);
  const cookie = sessionCookie(secret, 1800.9);
  for (const attribute of ["Path=/", "Secure", "HttpOnly", "SameSite=Strict", "Max-Age=1800"])
    assert.equal(cookie.includes(attribute), true);
  assert.equal(cookie.includes("Domain="), false);
  assert.match(clearSessionCookie(), /Max-Age=0$/);
});

test("receipts bind original normalized intent to stable root and operation scope", () => {
  const intent = { expectedConfigVersion: 4, declaration: { displayName: "Synthetic", clubId: e2 } };
  assert.equal(operationFingerprint(e1, "root1", "INITIAL", intent), operationFingerprint(e1, "root1", "INITIAL", {
    declaration: { clubId: e2, displayName: "Synthetic" }, expectedConfigVersion: 4,
  }));
  assert.notEqual(operationFingerprint(e1, "root1", "INITIAL", intent), operationFingerprint(e1, "root2", "INITIAL", intent));
  assert.notEqual(operationFingerprint(e1, "root1", "INITIAL", intent), operationFingerprint(e1, "root1", "INITIAL", { ...intent, expectedConfigVersion: 5 }));
});

test("closed envelopes and versions reject forged authority and wraparound", () => {
  assert.throws(() => record({ code: "synthetic", actor: "organizer" }, ["code"]), { code: "INVALID_INPUT" });
  for (const value of [0, -0, -1, 2147483647, "1", null]) assert.throws(() => revision(value), { code: "INVALID_INPUT" });
  assert.equal(revision(2147483646), 2147483646);
});

test("D1 normalization preserves null preference and original retry identity independently of current configuration", () => {
  const declaration = normalizeDeclaration({ displayName: "  Synthetic Participant  ", clubId: e1.toUpperCase(), blockId: e2,
    adultAttestation: true, noticeVersion: 4, contactEmail: "TEST@EXAMPLE.INVALID" });
  assert.equal(declaration.displayName, "Synthetic Participant");
  assert.equal(declaration.contactEmail, "test@example.invalid");
  assert.equal(declaration.preferredGroupId, null);
  assert.deepEqual(declaration.personalEquipment, []);
  assert.throws(() => normalizeDeclaration({ ...declaration, confirmed: true }), { code: "INVALID_INPUT" });
  assert.throws(() => normalizeDeclaration({ ...declaration, adultAttestation: false }), { code: "INVALID_INPUT" });
});

test("public preview uses approved fields and meaningful display overlays without counts or draft sessions", () => {
  const group = "10000000-0000-0000-0000-000000000003";
  const source: EventSource = { id: e1, name: "Synthetic Seminar", startDate: "2030-02-13", endDate: "2030-02-13",
    timeZone: "Europe/Sofia", version: 1, archived: false, registrationAvailable: true, programRevision: 1,
    program: { ...emptyProgram(), clubs: [{ id: e2, label: "Synthetic Club", confirmation: "confirmed" }],
      groups: [{ id: group, label: "Internal A", clubId: e2, compositionConfirmed: true, expectedHeadcount: 19 }] } };
  const config = { block: { id: "10000000-0000-0000-0000-000000000004", startAt: "2030-02-13T07:00:00.000Z", endAt: "2030-02-13T15:00:00.000Z", label: "Full seminar" },
    allowedGroupIds: [group], disciplineKey: null, fieldPolicy: { contactEmail: false, preferredGroupId: true, experienceText: false, personalEquipment: false } };
  const display = [{ groupId: group, publicName: "Beginning practice", description: "Introductory practice with the club", eligibilityText: null }];
  const preview = configuredPreview(source, config, display, { place: "Synthetic Hall", disciplineLabel: "Aikido", noticeText: "Synthetic development notice" }, 1);
  assert.equal(preview.groupDisplay[0]?.publicName, "Beginning practice");
  assert.equal(preview.publicInfo.eventName, "Synthetic Seminar");
  assert.deepEqual(preview.publicInfo.clubs, [{ id: e2, label: "Synthetic Club" }]);
  assert.equal(JSON.stringify({ info: preview.publicInfo, groups: preview.groupDisplay }).includes("expectedHeadcount"), false);
  assert.throws(() => configuredPreview(source, { ...config, allowedGroupIds: [e2] }, display, { place: null, disciplineLabel: null, noticeText: "Notice" }, 1));
});

test("portal limits use distinct Event/network domains and fail closed on missing controls", async () => {
  const calls: string[] = [];
  const database = { async query(_sql: string, values: unknown[]) {
    calls.push(String(values[0]));return { rows: [{ result: { allowed: true, retryAfter: 0 } }] };
  } };
  const key = Buffer.alloc(32, 9).toString("base64");
  const controls = createPortalControls(database, key, true);
  await controls.start(e1, "::ffff:192.0.2.1");
  await controls.start(e1, "192.0.2.1");
  assert.equal(calls[0], calls[1]);
  await controls.start(e2, "192.0.2.1");
  assert.notEqual(calls[0], calls[2]);
  assert.equal(calls.some(v => v.includes("192.0.2.1")), false);
  assert.deepEqual(JSON.parse(calls[0]!).map((r: { scope: string }) => r.scope), ["START15", "START24"]);
  await controls.organizerPreview(e1,"organizer-one");await controls.organizerReviewWrite(e1,"organizer-one");
  assert.deepEqual(JSON.parse(calls[3]!).map((r:{scope:string})=>r.scope),["REVIEW_PREVIEW"]);
  assert.deepEqual(JSON.parse(calls[4]!).map((r:{scope:string})=>r.scope),["REVIEW_WRITE"]);
  assert.notEqual(calls[3],calls[4]);
  await assert.rejects(createPortalControls(database, key, false).start(e1, "192.0.2.1"), { code: "CONTROLS_UNAVAILABLE" });
  await assert.rejects(createPortalControls({ async query() { throw Error("Synthetic dependency failure"); } }, key).start(e1, "192.0.2.1"), { code: "CONTROLS_UNAVAILABLE" });
  await assert.rejects(createPortalControls({ async query() { return { rows: [{ result: { allowed: false, retryAfter: 120 } }] }; } }, key).start(e1, "192.0.2.1"), { code: "RATE_LIMITED", retryAfter: 120 });
});
