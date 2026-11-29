import assert from "node:assert/strict";
import test from "node:test";
import { request as httpRequest } from "node:http";
import { createApp } from "../src/app.ts";
import { readDeploymentEnv } from "../src/config/deployment.ts";
import { EnvironmentError } from "../src/config/env.ts";
import { pauseEmailDispatch } from "../src/operations/maintenance.ts";
import { registerEmailWorker } from "../src/email/worker.ts";
import { registerReminderWorker } from "../src/notifications/worker.ts";
import { createShutdown } from "../src/shutdown.ts";

const turn = () => new Promise<void>((resolve) => setImmediate(resolve));

test("maintenance forces worker pauses; normal defaults and strict flags remain", () => {
  const normal = readDeploymentEnv({});
  assert.equal(normal.maintenanceMode, false);
  assert.equal(normal.emailDispatchPaused, false);
  assert.equal(normal.emailCleanupPaused, false);
  assert.equal(normal.reminderWorkerEnabled, true);
  const paused = readDeploymentEnv({ BUDOGRAPH_MAINTENANCE: "true", EMAIL_DISPATCH_PAUSED: "false", EMAIL_CLEANUP_PAUSED: "false", REMINDER_WORKER_ENABLED: "true" });
  assert.equal(paused.emailDispatchPaused, true);
  assert.equal(paused.emailCleanupPaused, true);
  assert.equal(paused.reminderWorkerEnabled, false);
  assert.equal(readDeploymentEnv({ EMAIL_DISPATCH_PAUSED: "true" }).emailCleanupPaused, false);
  assert.equal(readDeploymentEnv({ EMAIL_CLEANUP_PAUSED: "true" }).emailDispatchPaused, false);
  for (const name of ["BUDOGRAPH_MAINTENANCE", "EMAIL_DISPATCH_PAUSED", "EMAIL_CLEANUP_PAUSED"])
    for (const value of ["1", "TRUE", "yes", ""]) assert.throws(() => readDeploymentEnv({ [name]: value }), EnvironmentError);
});

test("maintenance blocks every public method/path before auth or handler effects", async () => {
  let effects = 0;
  const app = createApp({ maintenanceMode: true, checkDatabase: async () => {} });
  app.all("/api/auth/*", async () => { effects++; return { unsafe: true }; });
  app.all("/api/tasks/:id", async () => { effects++; return { unsafe: true }; });
  app.get("/", async () => { effects++; return "frontend"; });
  try {
    for (const method of ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"] as const)
      for (const url of ["/", "/api/auth/get-session", "/api/auth/sign-in/email", "/api/auth/verify-email?token=synthetic", "/api/tasks/example", "/api/health/ready/../auth", "/api/health/ready%2F..%2Fauth"])
        assert.equal((await app.inject({ method, url, headers: { authorization: "synthetic", cookie: "synthetic", "x-maintenance-bypass": "true" } })).statusCode, 503);
    assert.equal(effects, 0);
    assert.equal((await app.inject({ method: "POST", url: "/api/health/ready" })).statusCode, 503);
  } finally { await app.close(); }
});

test("paused readiness is200 only with DB ready; liveness is independent and clearly marked", async () => {
  let checks = 0;
  let broken = false;
  const app = createApp({ maintenanceMode: true, checkDatabase: async () => { checks++; if (broken) throw Error("synthetic dependency failure"); } });
  try {
    const live = await app.inject({ url: "/api/health/live" });
    assert.equal(live.statusCode, 200); assert.equal(checks, 0);
    for (const method of ["GET", "HEAD"] as const) {
      const ready = await app.inject({ method, url: "/api/health/ready" });
      assert.equal(ready.statusCode, 200); assert.equal(ready.headers["x-budograph-maintenance"], "active");
    }
    broken = true;
    assert.equal((await app.inject({ url: "/api/health/ready" })).statusCode, 503);
  } finally { await app.close(); }
});

test("removing the local maintenance control restores normal routing and authentication dispatch", async () => {
  let calls = 0;
  for (const maintenanceMode of [true, false]) {
    const app = createApp({ maintenanceMode, checkDatabase: async () => {} });
    app.get("/api/auth/get-session", async () => { calls++; return { normal: true }; });
    try { assert.equal((await app.inject({ url: "/api/auth/get-session" })).statusCode, maintenanceMode ? 503 : 200); }
    finally { await app.close(); }
  }
  assert.equal(calls, 1);
});

test("dispatch pause blocks request-triggered delivery while preserving durable enqueue", async () => {
  let delivered = 0, enqueued = 0;
  const service = { enabled: true, send: async () => { delivered++; }, dispatch: async () => { delivered++; return { accepted: 1, deferred: 0 }; }, enqueue: async () => { enqueued++; return "synthetic-job"; } };
  assert.equal(pauseEmailDispatch(service, false), service);
  const paused = pauseEmailDispatch(service, true);
  await assert.rejects(paused.send({ kind: "verification", to: "synthetic@example.invalid", url: "https://example.invalid/verify", locale: "en" }));
  assert.deepEqual(await paused.dispatch!(), { accepted: 0, deferred: 0 });
  assert.equal(await paused.enqueue!({} as never, {} as never), "synthetic-job");
  assert.equal(enqueued, 1); assert.equal(delivered, 0);
  await pauseEmailDispatch(service, false).dispatch!(); assert.equal(delivered, 1);
});

for (const [dispatchPaused, cleanupPaused] of [[true,true],[true,false],[false,true],[false,false]])
  test(`email worker independently respects dispatch=${dispatchPaused}, cleanup=${cleanupPaused}`, async () => {
    let dispatches = 0, cleanups = 0;
    const app = createApp({ checkDatabase: async () => {} });
    registerEmailWorker(app, { dispatch: async () => { dispatches++; }, cleanup: async () => { cleanups++; } }, 100000, { dispatchPaused, cleanupPaused });
    try { await app.ready(); await turn(); assert.equal(dispatches, dispatchPaused ? 0 : 1); assert.equal(cleanups, cleanupPaused ? 0 : 1); }
    finally { await app.close(); }
  });

test("full maintenance never registers or starts a configured reminder writer", async () => {
  let reminders = 0;
  const deployment = readDeploymentEnv({ BUDOGRAPH_MAINTENANCE: "true", REMINDER_WORKER_ENABLED: "true" });
  const app = createApp({ maintenanceMode: deployment.maintenanceMode, checkDatabase: async () => {} });
  if (deployment.reminderWorkerEnabled) registerReminderWorker(app, { run: async () => ++reminders });
  try { await app.ready(); await turn(); assert.equal(reminders, 0); }
  finally { await app.close(); }
});

test("shutdown drains in-flight dispatch before the pool and starts no cleanup after stop", async () => {
  const order: string[] = [];
  let release!: () => void;
  const pending = new Promise<void>((resolve) => { release = resolve; });
  const app = createApp({ checkDatabase: async () => {} });
  registerEmailWorker(app, { dispatch: async () => { order.push("dispatch-start"); await pending; order.push("dispatch-drained"); }, cleanup: async () => { order.push("unexpected-cleanup"); } }, 100000);
  await app.ready();
  const shutdown = createShutdown({ closeApp: () => app.close(), closeDatabase: async () => { order.push("pool-closed"); }, onFailure: () => assert.fail("shutdown failed") });
  const closing = shutdown(); await turn(); assert.deepEqual(order, ["dispatch-start"]);
  release(); assert.equal(await closing, true);
  assert.deepEqual(order, ["dispatch-start", "dispatch-drained", "pool-closed"]);
});

test("shutdown waits for an already accepted HTTP operation before closing database", async () => {
  let entered!: () => void, release!: () => void;
  const started = new Promise<void>((resolve) => { entered = resolve; });
  const pending = new Promise<void>((resolve) => { release = resolve; });
  const order: string[] = [];
  const app = createApp({ checkDatabase: async () => {} });
  app.post("/synthetic-operation", async () => { entered(); await pending; order.push("request-drained"); return { ok: true }; });
  const address = await app.listen({ host: "127.0.0.1", port: 0 });
  const response = new Promise<number | undefined>((resolve, reject) => {
    const request = httpRequest(address + "/synthetic-operation", { method: "POST", headers: { "content-length": "0", connection: "close" } }, (reply) => { reply.resume(); reply.on("end", () => resolve(reply.statusCode)); });
    request.on("error", reject); request.setTimeout(4000, () => request.destroy(Error("Local HTTP drain test timed out"))); request.end();
  });
  await Promise.race([started, response.then((status) => { throw Error("HTTP completed before handler: " + status); })]);
  const shutdown = createShutdown({ closeApp: () => app.close(), closeDatabase: async () => { order.push("pool-closed"); }, onFailure: () => assert.fail() });
  const closing = shutdown(); await turn(); assert.deepEqual(order, []);
  release(); assert.equal(await response, 200); assert.equal(await closing, true);
  assert.deepEqual(order, ["request-drained", "pool-closed"]);
});
