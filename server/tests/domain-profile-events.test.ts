// SPDX-License-Identifier: GPL-3.0-only
import test from "node:test";
import assert from "node:assert/strict";
import { domainProfiles } from "../src/events/domain-profiles.ts";
import { parseEventCommand, EventCommandError } from "../src/events/model.ts";

const basic = {
  name: "Winter seminar",
  startDate: "2027-01-01",
  endDate: "2027-01-01",
  timezone: "Europe/Sofia",
};
const legacy = { ...basic, eventType: "seminar" };
const rejected = (error: unknown) =>
  error instanceof EventCommandError &&
  error.statusCode === 400 &&
  error.code === "INVALID_EVENT_COMMAND";

test("DP01 B01–B05 B08 • profile is optional for general and legacy seminar clients", () => {
  for (const payload of [basic, { ...basic, eventType: "general" }, legacy])
    assert.deepEqual(parseEventCommand(payload), payload);
  for (const { key, version } of domainProfiles) {
    const command = { ...legacy, profile: { key, version } };
    assert.deepEqual(parseEventCommand(command), command);
  }
});

test("DP01 C01–C04 B09 B10 • explicit profile allowed on seminar creation only", () => {
  const valid = { key: "aikido", version: 1 };
  for (const profile of [
    null,
    undefined,
    [valid],
    {},
    false,
    1,
    "aikido",
    { ...valid, key: "unknown" },
    { ...valid, key: "Айкидо" },
    { ...valid, version: "1" },
    { ...valid, version: 2 },
    { ...valid, version: 1.2 },
    { ...valid, key: ["aikido"] },
    { ...valid, capabilities: { seminarOperations: "available" } },
  ]) {
    assert.throws(() => parseEventCommand({ ...legacy, profile }), rejected);
  }
  for (const extra of [
    { eventType: ["seminar"] },
    { profile: valid },
    { profile: valid, eventType: "general" },
    { disciplineKey: "bjj" },
    { profileVersion: 1 },
    { seminarEnabled: true },
    { eventType: "boxing" },
  ])
    assert.throws(() => parseEventCommand({ ...basic, ...extra }), rejected);
  for (const mode of [true, "duplicate"] as const) {
    const input = { ...basic, expectedVersion: 1 };
    assert.deepEqual(parseEventCommand(input, mode), input);
    for (const override of [
      { profile: valid },
      { eventType: "seminar" },
      { profile: null },
      { profile: valid, eventType: "seminar" },
    ])
      assert.throws(
        () => parseEventCommand({ ...input, ...override }, mode),
        rejected,
      );
  }
});

test("DP01 D01 E08 • the 100-day inclusive limit applies only when initializing a real program", () => {
  for (const command of [
    legacy,
    ...["boxing", "karate", "bjj"].map((key) => ({
      ...legacy,
      profile: { key, version: 1 },
    })),
    { ...legacy, profile: { key: "aikido", version: 1 } },
  ]) {
    assert.equal(
      parseEventCommand({ ...command, endDate: "2027-04-10" }).endDate,
      "2027-04-10",
    );
    assert.throws(
      () => parseEventCommand({ ...command, endDate: "2027-04-11" }),
      (e: unknown) =>
        rejected(e) &&
        e instanceof EventCommandError &&
        e.fields?.endDate === "SEMINAR_DATE_LIMIT",
    );
  }
  for (const command of [basic])
    assert.equal(
      parseEventCommand({ ...command, endDate: "2027-04-11" }).endDate,
      "2027-04-11",
    );
});
