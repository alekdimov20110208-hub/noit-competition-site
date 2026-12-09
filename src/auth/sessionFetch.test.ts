import assert from "node:assert/strict";
import test from "node:test";
import { AuthController, AuthFailure } from "./state.ts";
import { sessionFetch } from "./sessionFetch.ts";
const user = { id: "synthetic-one", name: "Synthetic", email: "one@example.invalid" };
const origin = "https://local.invalid";

function fixture() {
  let current: typeof user | null = user, unavailable = false;
  const auth = new AuthController({currentUser: async () => {
    if (unavailable) throw new AuthFailure("unavailable"); return current;
  },signIn: async () => {},signOut: async () => { current = null; }});
  return { auth, fail: () => { unavailable = true; }, switch: () => { current = {...user,id:"synthetic-two"}; } };
}
test("uncertainty blocks protected reads and writes before transport; public identity recovery remains available", async () => {
  const f = fixture(); await f.auth.refresh(); let requests = 0;
  const request = sessionFetch(f.auth, async () => { requests++; return Response.json({ok:true}); }, origin);
  await request("/api/events"); f.fail(); await f.auth.refresh();
  for (const method of ["GET","POST","PUT","DELETE"])
    await assert.rejects(request("/api/events", {method}), /verification unavailable/);
  assert.equal(requests, 1);
  await request("/api/me"); assert.equal(requests, 2);
});
test("protected 401 is authoritative; late responses cannot resurrect identity or expose a former account body", async () => {
  const f = fixture(); await f.auth.refresh();
  const unauthorized = sessionFetch(f.auth, async () => Response.json({status:"error"},{status:401}), origin);
  assert.equal((await unauthorized("/api/events")).status, 401);
  assert.equal(f.auth.getSnapshot().status, "unauthenticated");
  await f.auth.refresh(); let release!: (r: Response) => void;
  const request = sessionFetch(f.auth, () => new Promise(r => { release = r; }), origin);
  const pending = request("/api/events");
  f.switch(); await f.auth.refresh(); release(Response.json({private:"former-account"}));
  await assert.rejects(pending, /verification changed/);
  assert.equal(f.auth.getSnapshot().user?.id, "synthetic-two");
});
test("logout during a protected response body discards that body", async () => {
  const f = fixture(); await f.auth.refresh(); let send!: () => void;
  const body = new ReadableStream({start(controller) {send = () => {controller.enqueue(new TextEncoder().encode('{"private":true}'));controller.close();};}});
  const request = sessionFetch(f.auth, async () => new Response(body), origin);
  const pending = request("/api/events"); await Promise.resolve();
  await f.auth.signOut(); send();
  await assert.rejects(pending, /verification changed/);
});
