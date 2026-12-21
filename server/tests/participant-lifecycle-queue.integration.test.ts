// SPDX-License-Identifier: GPL-3.0-only
import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { openLifecycleDisposable, readLifecycleSource, seedLifecycle, noteSensitive } from "./helpers/participant-lifecycle-disposable.ts";

test("Organizer queue retains a private withdrawal until exact REMOVE, without dropping ACTIVE", async () => {
  const db = await openLifecycleDisposable();
  try {
    const f = await seedLifecycle(db);
    const s = await readLifecycleSource(db, f.event, f.user.id);
    const entry = f.entries[0]!;
    const root = s.portal.requests.find(r => r.id === entry.id)!;
    const person = s.portal.people.find(p => p.primaryRequestId === root.id)!;
    await noteSensitive(f.event, f.user.id, f.user.email, entry.id);
    const intent = await f.service.change(f.event, entry.secret, {
      kind: "WITHDRAWAL", operationKey: randomUUID(), expectedRequestVersion: root.version,
      expectedConfigVersion: s.portal.config.version, expectedParticipationVersion: person.version,
    });
    const read = () => f.service.management.queue(f.user, f.event, { workflow: "ALL" });
    const result = await read();
    const row = result.rows.find(r => r.id === entry.id);
    assert.ok(row, "Pending withdrawal is absent from organizer review");
    assert.equal(row.version, intent.requestVersion);
    assert.equal(row.revision, intent.revision);
    assert.equal(row.workflow, "PENDING");
    assert.equal(result.overview.pending, 1);
    assert.equal(result.overview.declined, 0);
    assert.equal(result.rows.length, 16);
    assert.equal(Reflect.get(row, "pendingKind"), "WITHDRAWAL");
    assert.equal(Reflect.get(row, "acceptedRevision"), person.acceptedRevision);
    assert.equal(Reflect.get(row, "participationStatus"), "ACTIVE");
    assert.equal(result.rows.filter(x => Reflect.get(x, "participationStatus") === "ACTIVE").length, 16);
    assert.equal(row.name === root.revisions.find(x => x.revision === person.acceptedRevision)!.declaration!.displayName, true);
    for (const key of ["contactEmail", "declaration", "canonicalPersonId", "secret", "code", "token"])
      assert.equal(Object.hasOwn(row, key), false);
    await assert.rejects(f.service.management.queue({...f.user, id: randomUUID()}, f.event, {}), {code: "ORGANIZER_REQUIRED"});
    const after = await readLifecycleSource(db, f.event, f.user.id);
    assert.equal(after.portal.people.filter(p => p.status === "ACTIVE").length, 16);
    assert.equal(after.programRevision, s.programRevision);
    const c = await db.migrator.connect();
    try {
      await c.query("UPDATE public.portal_registration SET privacy_expires_at = clock_timestamp() - interval '1 second' WHERE event_id=$1 AND id=$2", [f.event, entry.id]);
    } finally { c.release(); }
    assert.equal((await read()).rows.some(r => r.id === entry.id), false);
  } finally { await db.close(); }
});
