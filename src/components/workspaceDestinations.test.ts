import test from "node:test";
import assert from "node:assert/strict";
import { workspaceDestinations } from "./workspaceDestinations.ts";
import { eventHref } from "../routes.ts";
test("primary activities are ordered, secondary destinations are grouped", () => {
  const n = workspaceDestinations(true);
  assert.deepEqual(
    n.primary.map((x) => x.path),
    ["/", "/tasks", "/calendar", "/seminar-operations"],
  );
  assert.deepEqual(
    n.management.map((x) => x.path),
    ["/team", "/changes", "/templates"],
  );
  assert.equal(
    new Set([...n.primary, ...n.management].map((x) => x.path)).size,
    7,
  );
});
test("unauthorized preview is absent in all navigation projections", () => {
  const n = workspaceDestinations(false);
  assert.equal(n.primary.length, 3);
  assert(
    ![...n.primary, ...n.management].some(
      (x) => x.path === "/seminar-operations",
    ),
  );
});
test("grouping preserves direct event destinations", () => {
  for (const r of [
    ...workspaceDestinations(true).primary,
    ...workspaceDestinations(true).management,
  ])
    assert(
      eventHref("00000000-0000-4000-8000-000000000001", r.path).startsWith(
        "/events/00000000-0000-4000-8000-000000000001/",
      ),
    );
});

test("trusted participant availability adds one Event destination without changing other groups", () => {
  assert.deepEqual(workspaceDestinations(true,true).primary.map(x=>x.path),["/","/tasks","/calendar","/seminar-operations","/participant-management"]);
  assert.deepEqual(workspaceDestinations(false,true).primary.map(x=>x.path),["/","/tasks","/calendar","/participant-management"]);
  assert.deepEqual(workspaceDestinations(true,true).management,workspaceDestinations(true,false).management);
  assert.equal(workspaceDestinations(true,false).primary.some(x=>x.path==="/participant-management"),false);
});
