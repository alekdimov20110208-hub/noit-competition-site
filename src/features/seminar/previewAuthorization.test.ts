import test from "node:test";
import assert from "node:assert/strict";
import {
  PreviewAuthorization,
  type PreviewGrant,
} from "./previewAuthorization.ts";
const grant: PreviewGrant = {
  userId: "u",
  eventId: "e",
  membershipId: "m",
  scope: "synthetic-memory-only",
  version: 1,
};
function deferred() {
  let resolve!: (v: { ok: boolean; json: () => Promise<unknown> }) => void;
  const promise = new Promise<{ ok: boolean; json: () => Promise<unknown> }>(
    (r) => (resolve = r),
  );
  return {
    promise,
    respond: (preview: unknown, ok = true) =>
      resolve({ ok, json: async () => ({ preview }) }),
  };
}
for (const [older, newer, name] of [
  [grant, null, "older allow after newer deny"],
  [null, grant, "older deny after newer allow"],
] as const)
  test(name, async () => {
    const owner = new PreviewAuthorization("u", "e"),
      a = deferred(),
      b = deferred(),
      published: unknown[] = [];
    const old = owner.check(
      () => true,
      (g) => published.push(g),
      () => a.promise,
    );
    const rejected = assert.rejects(old, /PREVIEW_SUPERSEDED/);
    const next = owner.check(
      () => true,
      (g) => published.push(g),
      () => b.promise,
    );
    const handled = next.catch((e) => e);
    b.respond(newer);
    const result = await handled;
    if (newer) assert.deepEqual(result, grant);
    else assert.match(result.message, /PREVIEW_DENIED/);
    a.respond(older);
    await rejected;
    assert.deepEqual(published, [newer]);
  });
for (const context of [
  "event switch",
  "account switch",
  "sign-out",
  "role revoked",
  "membership changed",
  "request aborted",
  "pending operation invalidated",
])
  test(context, async () => {
    const owner = new PreviewAuthorization("u", "e"),
      pending = deferred(),
      published: unknown[] = [];
    let current = true;
    const operation = owner.check(
      () => current,
      (g) => published.push(g),
      () => pending.promise,
    );
    const rejected = assert.rejects(operation, /PREVIEW_SUPERSEDED/);
    if (
      context === "request aborted" ||
      context === "role revoked" ||
      context === "membership changed" ||
      context === "pending operation invalidated"
    )
      owner.invalidate();
    else current = false;
    pending.respond(grant);
    await rejected;
    assert.deepEqual(published, []);
  });
test("membership replacement is published only by latest request", async () => {
  const owner = new PreviewAuthorization("u", "e"),
    a = deferred(),
    b = deferred(),
    published: unknown[] = [];
  const old = owner.check(
    () => true,
    (g) => published.push(g),
    () => a.promise,
  );
  const rejected = assert.rejects(old, /PREVIEW_SUPERSEDED/);
  const next = owner.check(
    () => true,
    (g) => published.push(g),
    () => b.promise,
  );
  b.respond({ ...grant, membershipId: "m2" });
  assert.equal((await next).membershipId, "m2");
  a.respond(grant);
  await rejected;
  assert.deepEqual(published, [{ ...grant, membershipId: "m2" }]);
});
test("StrictMode reactivation cannot revive an earlier request", async () => {
  const owner = new PreviewAuthorization("u", "e"),
    a = deferred(),
    published: unknown[] = [];
  const old = owner.check(
    () => true,
    (g) => published.push(g),
    () => a.promise,
  );
  const rejected = assert.rejects(old, /PREVIEW_SUPERSEDED/);
  owner.invalidate();
  owner.activate();
  const next = owner.check(
    () => true,
    (g) => published.push(g),
    async () => ({ ok: true, json: async () => ({ preview: grant }) }),
  );
  assert.deepEqual(await next, grant);
  a.respond(grant);
  await rejected;
  assert.deepEqual(published, [grant]);
});
for (const preview of [
  null,
  { ...grant, userId: "other" },
  { ...grant, eventId: "foreign" },
  { ...grant, membershipId: "" },
  { ...grant, scope: "persistent" },
  { ...grant, version: 2 },
])
  test("invalid grant fails closed " + JSON.stringify(preview), async () => {
    const owner = new PreviewAuthorization("u", "e"),
      published: unknown[] = [];
    await assert.rejects(
      owner.check(
        () => true,
        (g) => published.push(g),
        async () => ({ ok: true, json: async () => ({ preview }) }),
      ),
      /PREVIEW_DENIED/,
    );
    assert.deepEqual(published, [null]);
  });
test("network failure publishes denial rather than an allow", async () => {
  const owner = new PreviewAuthorization("u", "e"),
    published: unknown[] = [];
  await assert.rejects(
    owner.check(
      () => true,
      (g) => published.push(g),
      async () => {
        throw Error("network");
      },
    ),
  );
  assert.deepEqual(published, [null]);
});
