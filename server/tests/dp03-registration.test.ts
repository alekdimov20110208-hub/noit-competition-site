// SPDX-License-Identifier: GPL-3.0-only
import test from "node:test";
import assert from "node:assert/strict";
import {
  defaultPolicy,
  modeMatches,
  registrationKey,
  validAnswers,
  visibleFields,
} from "../src/events/registration-fields.ts";
import {
  readSport,
  readAnswers,
} from "../src/participant-portal/validation.ts";

test("DP03 exact registration binding, no implicit default or future profile", () => {
  for (const key of ["aikido", "karate", "boxing", "bjj"]) {
    assert.equal(registrationKey({ key, version: 1 }), key);
    assert.equal(registrationKey({ key, version: 2 }), undefined);
  }
  for (const key of ["general", "constructor", "toString", "__proto__"])
    assert.equal(registrationKey({ key, version: 1 }), undefined);
  assert.equal(registrationKey(null), undefined);
});

test("DP03 only offered practices, de-duplicated, stable options, declaration requiredness", () => {
  const policy = defaultPolicy("karate", ["kihon", "kata", "kihon"], false);
  assert.deepEqual(policy.options, ["kata", "kihon"]);
  assert.deepEqual(readSport(policy), policy);
  assert.equal(validAnswers(policy, {}), true);
  assert.equal(validAnswers(policy, { rank: "K1" }), false);
  policy.rank = "optional";
  policy.experience = "required";
  assert.equal(validAnswers(policy, {}), false);
  assert.equal(
    validAnswers(policy, {
      experience: "regular",
      rank: "Local 1",
      interests: ["kata"],
    }),
    true,
  );
  for (const wrong of [["jo"], ["kumite"]]) {
    assert.equal(
      validAnswers(
        policy,
        readAnswers({ experience: "regular", interests: wrong }),
      ),
      false,
    );
  }
  assert.equal(validAnswers(undefined, undefined), true);
  assert.equal(validAnswers(undefined, {}), false);
});
test("DP03 closed wire format", () => {
  const policy = defaultPolicy("boxing", ["sparring"], false);
  for (const override of [
    { version: 2 },
    { profileVersion: 3 },
    { code: 1 },
    { rank: true },
    { experience: "admin" },
    { options: ["jo", "jo"] },
  ])
    assert.throws(() => readSport({ ...policy, ...override }));
  for (const invalid of [
    { mode: "both" },
    { rank: "z".repeat(33) },
    { interests: [] },
    { weight: 88 },
    { cleared: true },
    { profile: "aikido" },
    { experience: null },
    { interests: ["sparring", "sparring"] },
  ])
    assert.throws(() => readAnswers(invalid));
  assert.deepEqual(visibleFields("boxing", true), ["experience", "interests"]);
});
test("DP03 single assignment and explicit modes", () => {
  assert.ok(!visibleFields("bjj", false).includes("mode"));
  assert.ok(visibleFields("bjj", true).includes("mode"));
  for (const mode of ["gi", "no-gi"] as const) {
    assert.equal(modeMatches("either", mode), true);
    assert.equal(modeMatches(mode, mode), true);
    assert.equal(modeMatches(mode, undefined), false);
  }
  assert.equal(modeMatches("gi", "no-gi"), false);
  assert.equal(modeMatches("no-gi", "gi"), false);
});
