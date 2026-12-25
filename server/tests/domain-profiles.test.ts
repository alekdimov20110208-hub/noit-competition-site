// SPDX-License-Identifier: GPL-3.0-only
import test from "node:test";
import assert from "node:assert/strict";
import {
  domainProfiles,
  isProfileBinding,
  permitsSeminar,
  resolveProfile,
  validateProfileCatalog,
} from "../src/events/domain-profiles.ts";

test("DP01 A01–A04 • exact stable bilingual v1 identities, independent of order", () => {
  const identities = {
    aikido: ["Айкидо", "Aikido"],
    karate: ["Карате", "Karate"],
    boxing: ["Бокс", "Boxing"],
    bjj: ["Бразилско жиу-жицу (BJJ)", "Brazilian Jiu-Jitsu (BJJ)"],
  };
  assert.deepEqual(
    domainProfiles.map((p) => p.key).sort(),
    Object.keys(identities).sort(),
  );
  validateProfileCatalog([...domainProfiles].reverse());
  for (const p of domainProfiles) {
    assert.equal(p.version, 1);
    assert.deepEqual([p.name.bg, p.name.en], identities[p.key]);
    assert.equal(resolveProfile({ version: 1, key: p.key }), p);
    assert.ok(
      Object.isFrozen(p) &&
        Object.isFrozen(p.name) &&
        Object.isFrozen(p.capabilities),
    );
  }
  assert.ok(Object.isFrozen(domainProfiles));
});

test("DP01 A05 • malformed or duplicate definitions fail deterministically", () => {
  const a = domainProfiles.find((p) => p.key === "aikido")!;
  const k = domainProfiles.find((p) => p.key === "karate")!;
  for (const input of [
    null,
    [],
    [null],
    [a, a],
    [k, { ...k, version: 2 }],
    ...[
      { key: "Karate" },
      { key: "a--b" },
      { key: "x".repeat(65) },
      { version: 0 },
      { version: 1.5 },
      { version: "1" },
      { name: { bg: " ", en: "Name" } },
      { name: { en: "Name" } },
      { capabilities: { ...k.capabilities, seminarOperations: "planned" } },
      { configuration: null },
      { capability: true },
    ].map((patch) => [{ ...k, ...patch }]),
    [{ ...a, configuration: { maxSeminarDays: 101 } }],
    [{ ...a, configuration: { maxSeminarDays: 100, rank: 1 } }],
    [{ ...a, version: 2 }],
  ]) {
    assert.throws(() => validateProfileCatalog(input), /INVALID_PROFILE/);
  }
});

test("DP01 A06 C01–C04 • exact write pairs, historical reads and fail-closed capabilities", () => {
  for (const p of domainProfiles) {
    assert.equal(p.capabilities.classification, "available");
    assert.equal(
      permitsSeminar({ key: p.key, version: p.version }),
      true,
    );
    assert.equal(
      p.capabilities.seminarOperations,
      "available",
    );
  }
  assert.equal(permitsSeminar(null), true);
  for (const key of ["aikido", "boxing", "unknown"]) {
    const future = { key, version: 2 };
    assert.ok(isProfileBinding(future));
    assert.equal(resolveProfile(future), undefined);
    assert.equal(permitsSeminar(future), false);
  }
  for (const value of [
    null,
    [],
    "aikido",
    "Айкидо",
    { key: "aikido" },
    { version: 1 },
    { key: "aikido", version: 1, configuration: null },
    { key: ["aikido"], version: 1 },
    { key: "constructor", version: 1 },
    { key: "aikido", version: "1" },
    { key: "aikido", version: 2147483648 },
  ]) {
    assert.equal(resolveProfile(value), undefined);
  }
});
