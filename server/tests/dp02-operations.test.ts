// SPDX-License-Identifier: GPL-3.0-only
import test from "node:test";
import assert from "node:assert/strict";
import {
  fixtureId as id,
  programFixture,
} from "./helpers/participant-participation-disposable.ts";
import { buildSnapshot, type TaskRow } from "../src/seminar/snapshot.ts";
import { localInstant } from "../src/seminar/model.ts";
import { analyzeInstructorChange } from "../src/seminar/domain/impact.ts";
import { parseEntity } from "../src/seminar/model.ts";
import { requiredUnits, portalCompatible } from "../src/seminar/operational.ts";
import {
  contracts,
  operationsFor,
  presets,
  type Demand,
} from "../src/events/training-catalog.ts";
import { permitsAikido } from "../src/events/domain-profiles.ts";
import { validateSeminarSnapshot } from "../src/seminar/domain/validation.ts";
import type { EventRow } from "../src/events/model.ts";

const date = "2027-02-13";
const event: EventRow = {
  id: id(1),
  name: "Synthetic camp",
  version: 1,
  start_date: date,
  end_date: date,
  timezone: "Europe/Sofia",
  archived_at: null,
  created_at: "2026-12-17T10:00:00.000Z",
  updated_at: "2026-12-17T10:00:00.000Z",
};
const actor = id(2);

const profile = { key: "boxing", version: 1 };
const pad = { basis: "perN", units: 1, per: 2 } as const;
function training() {
  const p = programFixture({ supply: 6, reservation: 4 });
  p.sessions = p.sessions.slice(0, 2);
  for (const session of p.sessions) {
    session.practiceType = "pads";
    session.equipment[0]!.demand = pad;
    session.requiredSpace = "ring";
  }
  for (const i of p.instructors) i.practiceTypes = ["pads"];
  for (const z of p.zones) z.space = "ring";
  p.equipmentPools[0]!.equipmentType = "pad-station";
  for (const k of Object.keys(p.policy) as (keyof typeof p.policy)[])
    p.policy[k] = 0;
  return p;
}
type Plan = ReturnType<typeof training>;
const build = (p: Plan) =>
  buildSnapshot(p, { ...event, profile }, 1, actor, [], []);
const findings = (p: Plan) => build(p).validation.findings;
const codes = (p: Plan) => findings(p).map((f) => f.code);
test("DP02 exact v1 vocabularies, editable templates and legacy portal boundary", () => {
  const counts = [8, 7, 8, 8];
  for (const [key, contract] of Object.entries(contracts)) {
    assert.equal(operationsFor({ key, version: 1 }), contract);
    assert.throws(() => operationsFor({ key, version: 2 }));
    assert.equal(permitsAikido({ key, version: 1 }), key === "aikido");
    assert.equal(new Set(contract.kinds).size, counts.shift());
    assert.ok(contract.kinds.includes("custom"));
    assert.deepEqual(
      presets(contract).map((t) => t.kind),
      contract.kinds,
    );
    for (const t of presets(contract)) {
      if (t.space) assert.ok(contract.spaces.includes(t.space));
      if (t.equipment) assert.ok(contract.resources.includes(t.equipment));
      assert.ok(!("quantity" in t) && !("instructorId" in t));
    }
  }
  assert.throws(() => operationsFor({ key: "constructor", version: 1 }));
  assert.ok(portalCompatible(programFixture()));
  assert.ok(!portalCompatible(training()));
  const p = programFixture();
  p.groups[0]!.rank = "Local";
  assert.ok(!portalCompatible(p));
  assert.throws(() =>
    parseEntity(
      "groups",
      {
        label: "New",
        expectedHeadcount: 2,
        compositionConfirmed: false,
        clubId: null,
        rank: "R",
      },
      id(4),
      profile,
    ),
  );
});
test("DP02 independent integer oracle for fixed, group, participant and ceil ratios", () => {
  assert.equal(requiredUnits({ basis: "fixed", units: 3 }, 2, null), 3);
  assert.equal(requiredUnits({ basis: "participant", units: 2 }, 2, 17), 34);
  assert.equal(requiredUnits({ basis: "group", units: 4 }, 3, 0), 12);
  for (const [head, n] of [
    [0, 0],
    [1, 1],
    [15, 8],
    [16, 8],
    [17, 9],
    [null, null],
  ] as const)
    assert.equal(requiredUnits(pad, 2, head), n);
  assert.equal(requiredUnits({ basis: "perN", per: 3, units: 2 }, 2, 7), 6);
  assert.equal(
    requiredUnits({ basis: "participant", units: 100000 }, 50, 5000000),
    500000000000,
  );
});
test("DP02 fail closed on zero or invalid operands, unexpected execution input and profile spoof", () => {
  const p = training();
  for (const bad of [
    { ...pad, per: 0 },
    { ...pad, per: 2.5 },
    { ...pad, units: -1 },
    { ...pad, units: 0 },
    { ...pad, units: 100001 },
    { ...pad, basis: "fixed" },
    { formula: "input" },
    { ...pad, exec: "x" },
  ]) {
    p.sessions[0]!.equipment[0]!.demand = bad as Demand;
    assert.throws(() => build(p));
  }
  assert.throws(() => buildSnapshot(training(), event, 1, actor, [], []));
  const snapshot = structuredClone(build(training()).snapshot);
  assert.ok(!validateSeminarSnapshot({ ...snapshot, synthetic: true }).ok);
  assert.ok(
    !validateSeminarSnapshot({
      ...snapshot,
      event: { ...snapshot.event, discipline: "aikido" },
    }).ok,
  );
  assert.ok(
    !validateSeminarSnapshot({
      ...snapshot,
      event: { ...snapshot.event, discipline: "unknown" },
    }).ok,
  );
});
test("DP02 concurrent 4+4 require 8, supply 6, deficit 2. Explicit reservations stay unchanged", () => {
  const p = training();
  const before = structuredClone(p);
  const overload = findings(p).find((f) => f.code === "EQUIPMENT_OVERLOAD")!;
  assert.deepEqual(
    [
      overload.totalDemand,
      overload.availableSupply,
      overload.deficit,
      overload.sessionIds.length,
    ],
    [8, 6, 2, 2],
  );
  assert.deepEqual(p, before);
  p.sessions[0]!.equipment[0]!.quantity = 1;
  assert.ok(codes(p).includes("RESERVATION_SHORTFALL"));
  assert.equal(
    findings(p).find((f) => f.code === "EQUIPMENT_OVERLOAD")!.totalDemand,
    8,
  );
  p.sessions[0]!.equipment[0]!.quantity = 5;
  assert.equal(
    findings(p).find((f) => f.code === "EQUIPMENT_OVERLOAD")!.totalDemand,
    9,
  );
  p.equipmentPools[0]!.supplyUnknown = true;
  assert.deepEqual(codes(p), ["SUPPLY_UNKNOWN", "SUPPLY_UNKNOWN"]);
});
test("DP02 half-open ring, coach, group and resource conflicts, turnaround restores overlap", () => {
  const p = training();
  const s = p.sessions[1]!;
  Object.assign(s, {
    instructorId: id(30),
    zoneId: id(40),
    groupIds: [id(20)],
  });
  assert.deepEqual(codes(p), [
    "INSTRUCTOR_OVERLAP",
    "GROUP_OVERLAP",
    "ZONE_OCCUPANCY",
    "EQUIPMENT_OVERLOAD",
  ]);
  s.startLocal = date + "T10:00";
  s.endLocal = date + "T11:00";
  assert.deepEqual(codes(p), []);
  p.policy.equipmentTurnaroundMinutes = 1;
  assert.deepEqual(codes(p), ["EQUIPMENT_OVERLOAD"]);
});
test("DP02 physical aliases cannot add capacity, hide time restrictions or form a chain", () => {
  const p = training();
  p.equipmentPools[0]!.totalUnits = 8;
  p.zones[1]!.sharedWith = id(40);
  assert.deepEqual(codes(p), ["SHARED_SEGMENT_OCCUPANCY"]);
  p.zones[1]!.configuredCapacity = 9;
  assert.throws(() => build(p), /INVALID_SHARED_ZONE/);
  p.zones[1]!.configuredCapacity = 8;
  p.zones[0]!.sharedWith = id(41);
  assert.throws(() => build(p), /INVALID_SHARED_ZONE/);
  delete p.zones[0]!.sharedWith;
  p.zones[0]!.availability[0]!.state = "unavailable";
  assert.equal(codes(p).filter((x) => x === "SPACE_BLOCKED").length, 2);
});
test("DP02 personal equipment never offsets pooled demand, unknown experience never implies eligibility", () => {
  const p = training(),
    s = p.sessions[0]!;
  s.personalEquipment = "Own pads";
  s.experience = "Level 2";
  assert.ok(codes(p).includes("ELIGIBILITY_UNKNOWN"));
  p.groups[0]!.experience = "Level 1";
  assert.ok(codes(p).includes("ELIGIBILITY_MISMATCH"));
  p.groups[0]!.experience = "Level 2";
  const result = build(p);
  assert.equal(result.validation.warnings?.length, 1);
  assert.deepEqual(codes(p), ["EQUIPMENT_OVERLOAD"]);
  p.groups[0]!.compositionConfirmed = false;
  assert.ok(codes(p).includes("EQUIPMENT_DEMAND_UNKNOWN"));
  assert.equal(build(p).validation.demands?.[0]?.required, null);
});
test("DP02 sparring requires separate declared, confirmed competency and explicit policy", () => {
  const p = training();
  p.sessions.length = 1;
  const s = p.sessions[0]!;
  for (const practice of ["technical-sparring", "sparring"] as const) {
    s.practiceType = practice;
    delete s.supervision;
    delete s.policyConfirmed;
    assert.deepEqual(codes(p), [
      "CAPABILITY_UNKNOWN",
      "SUPERVISION_UNCONFIRMED",
    ]);
    s.policyConfirmed = true;
    assert.ok(codes(p).includes("SUPERVISION_UNCONFIRMED"));
    s.supervision = "Designated lead";
    p.instructors[0]!.practiceTypes = [practice];
    p.instructors[0]!.capabilityConfirmed = false;
    assert.deepEqual(codes(p), ["CAPABILITY_UNKNOWN"]);
    p.instructors[0]!.capabilityConfirmed = true;
    assert.deepEqual(codes(p), []);
  }
});
test("DP02 BFS follows explicit causal edges. Pools and ring stay terminal. People not computed", () => {
  const p = training();
  p.taskEdges = [{ prerequisiteTaskId: id(70), dependentTaskId: id(71) }];
  const tasks: TaskRow[] = [70, 71].map((n) => ({
    id: id(n),
    title: "Work",
    assigned_member_id: null,
    deadline: date,
    deadline_time: null,
    status: "not-started",
    version: 1,
  }));
  const { snapshot } = buildSnapshot(
    p,
    { ...event, profile },
    1,
    actor,
    tasks,
    [{ session_id: id(60), task_id: id(70) }],
  );
  const stamp = (h: string) =>
    localInstant(date + "T" + h + ":00", event.timezone);
  const impact = analyzeInstructorChange(snapshot, {
    id: id(90),
    eventId: event.id,
    kind: "instructor_unavailable",
    instructorId: id(30),
    interval: { startAt: stamp("09"), endAt: stamp("10") },
    recordedRevision: "1",
  });
  assert.ok(impact.ok);
  assert.deepEqual(impact.directSessionIds, [id(60)]);
  assert.deepEqual(impact.affectedGroupIds, [id(20)]);
  assert.deepEqual(impact.reviewTaskIds, [id(70), id(71)]);
  assert.deepEqual(impact.contextOnly.zoneIds, [id(40)]);
  assert.deepEqual(impact.contextOnly.equipmentPoolIds, [id(50)]);
  assert.equal(impact.counts.participantCount, "not_computed");
});
