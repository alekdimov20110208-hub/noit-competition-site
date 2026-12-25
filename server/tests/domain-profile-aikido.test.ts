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
import { createResponseSession } from "../src/seminar/domain/response-session.ts";
import type { EventRow } from "../src/events/model.ts";

const date = "2027-02-13";
const event: EventRow = {
  id: id(1),
  name: "Synthetic Aikido day",
  version: 1,
  start_date: date,
  end_date: date,
  timezone: "Europe/Sofia",
  archived_at: null,
  created_at: "2026-12-17T10:00:00.000Z",
  updated_at: "2026-12-17T10:00:00.000Z",
};
const actor = id(2);
const profile = { key: "aikido", version: 1 };
const at = (time: string) => localInstant(date + "T" + time, event.timezone);
const change = {
  id: id(90),
  eventId: event.id,
  kind: "instructor_unavailable",
  instructorId: id(30),
  interval: { startAt: at("09:00"), endAt: at("10:00") },
  recordedRevision: "1",
};

test("DP01 D01 D02 • profile metadata does not change Aikido snapshots or the BFS frontier", () => {
  const program = programFixture();
  const tasks: TaskRow[] = [70, 71, 72, 73].map((n) => ({
    id: id(n),
    title: "Synthetic task " + n,
    deadline: date,
    deadline_time: null,
    assigned_member_id: null,
    status: "not-started",
    version: 1,
  }));
  program.taskEdges = [70, 71].map((n) => ({
    prerequisiteTaskId: id(n),
    dependentTaskId: id(n + 1),
  }));
  const links = [
    { task_id: id(70), session_id: id(60) },
    { task_id: id(73), session_id: id(61) },
  ];
  const baseline = buildSnapshot(program, event, 1, actor, tasks, links);
  const current = buildSnapshot(
    program,
    { ...event, profile },
    1,
    actor,
    tasks,
    links,
  );
  assert.deepEqual(current, baseline);
  assert.equal(current.validation.outcome, "constraints_satisfied");
  const impact = analyzeInstructorChange(current.snapshot, change);
  assert.ok(impact.ok);
  const nonCanonical = analyzeInstructorChange(current.snapshot, {
    ...change,
    interval: {
      startAt: "2027-02-13T07:00:00.000Z",
      endAt: "2027-02-13T08:00:00.000Z",
    },
  });
  assert.equal(nonCanonical.outcome, "invalid_input");
  assert.deepEqual(impact.directSessionIds, [id(60)]);
  assert.deepEqual(impact.affectedGroupIds, [id(20)]);
  assert.deepEqual(impact.directReviewTaskIds, [id(70)]);
  assert.deepEqual(impact.transitiveReviewTaskIds, [id(71), id(72)]);
  assert.deepEqual(impact.reviewTaskIds, [id(70), id(71), id(72)]);
  const adjacent = analyzeInstructorChange(current.snapshot, {
    ...change,
    interval: {
      startAt: at("10:00"),
      endAt: at("10:30"),
    },
  });
  assert.ok(adjacent.ok);
  assert.equal(adjacent.outcome, "no_causal_disruption");
  assert.deepEqual(adjacent.reviewTaskIds, []);
});

test("DP01 D03 • Sweep Line reports the exact shared jo deficit and clears at the supply boundary", () => {
  for (const supply of [10, 16]) {
    const program = programFixture({ supply });
    const { validation } = buildSnapshot(
      program,
      { ...event, profile },
      1,
      actor,
      [],
      [],
    );
    const conflicts = validation.findings.filter(
      (f) => f.rule === "R08" && f.code === "EQUIPMENT_OVERLOAD",
    );
    if (supply === 16) {
      assert.deepEqual(conflicts, []);
      assert.equal(validation.outcome, "constraints_satisfied");
    } else {
      assert.equal(validation.outcome, "conflict");
      assert.equal(conflicts.length, 1);
      const conflict = conflicts[0]!;
      assert.equal(conflict.code, "EQUIPMENT_OVERLOAD");
      assert.deepEqual(
        [
          conflict.poolId,
          conflict.totalDemand,
          conflict.availableSupply,
          conflict.deficit,
        ],
        [id(50), 16, 10, 6],
      );
    }
  }
});

test("DP01 D04 • replacement remains a reproducible draft requiring consent and approval", () => {
  const program = programFixture();
  program.instructors[0]!.availability = [
    {
      startLocal: date + "T08:00",
      endLocal: date + "T09:00",
      state: "available",
    },
    {
      startLocal: date + "T09:00",
      endLocal: date + "T10:00",
      state: "unavailable",
    },
    {
      startLocal: date + "T10:00",
      endLocal: date + "T18:00",
      state: "available",
    },
  ];
  const evidence = structuredClone(program);
  function propose(row: EventRow) {
    const { snapshot } = buildSnapshot(program, row, 1, actor, [], []);
    const result = createResponseSession(snapshot, change, {
      id: "SYN-LOCAL-REVIEW",
      version: "1",
      ttlMs: 86400000,
    });
    assert.ok(result.ok);
    const draft = result.value.createDraft(
      { eventId: event.id, actorId: actor },
      Date.parse("2027-02-13T05:00:00Z"),
    );
    assert.ok(draft.ok);
    return draft.value;
  }
  const draft = propose({ ...event, profile });
  assert.deepEqual(draft, propose(event));
  assert.deepEqual(draft.plan.operations, [
    {
      kind: "replace_lead_instructor",
      sessionId: id(60),
      instructorId: id(32),
    },
  ]);
  assert.equal(draft.workflowStatus, "draft");
  assert.equal(draft.representation.humanApprovalRequired, true);
  assert.equal(draft.currentApprovalId, null);
  assert.equal(draft.approvalEligibility.eligible, false);
  assert.ok(draft.requiredConsent.length > 0);
  assert.deepEqual(draft.recordedConsent, []);
  assert.deepEqual(program, evidence);
});
