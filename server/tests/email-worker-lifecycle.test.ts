import assert from "node:assert/strict";
import test from "node:test";
import { registerEmailWorker } from "../src/email/worker.ts";

type Hook = () => Promise<void>;
function deferred() {
  let resolve!: () => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<void>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
async function settle() {
  for (let i = 0; i < 16; i++) await Promise.resolve();
}
async function fixture(
  operations: Parameters<typeof registerEmailWorker>[1],
  pauses: Parameters<typeof registerEmailWorker>[3],
  body: (f: {
    ready(): Promise<void>;
    stop(): Promise<void>;
    close(): Promise<void>;
    fire(): void;
    pending(): number;
    scheduled(): number;
    errors: string[];
  }) => Promise<void>,
) {
  const originalSet = globalThis.setTimeout;
  const originalClear = globalThis.clearTimeout;
  const hooks = new Map<string, Hook>();
  const timers = new Map<object, () => void>();
  const errors: string[] = [];
  let scheduled = 0;
  globalThis.setTimeout = ((callback: () => void) => {
    const handle = { unref() {} };
    timers.set(handle, callback);
    scheduled++;
    return handle;
  }) as unknown as typeof setTimeout;
  globalThis.clearTimeout = ((handle: object) => {
    timers.delete(handle);
  }) as unknown as typeof clearTimeout;
  try {
    const app = {
      addHook(name: string, hook: Hook) {
        assert.equal(hooks.has(name), false);
        hooks.set(name, hook);
      },
      log: { error(message: string) { errors.push(message); } },
    };
    registerEmailWorker(
      app as unknown as Parameters<typeof registerEmailWorker>[0],
      operations,
      1,
      pauses,
    );
    await body({
      ready: () => hooks.get("onReady")!(),
      stop: () => hooks.get("preClose")!(),
      close: () => hooks.get("onClose")!(),
      fire() {
        assert.equal(timers.size, 1, "exactly one next tick");
        const [handle, callback] = timers.entries().next().value!;
        timers.delete(handle);
        callback();
      },
      pending: () => timers.size,
      scheduled: () => scheduled,
      errors,
    });
  } finally {
    try {
      await hooks.get("preClose")?.();
      await settle();
      await hooks.get("onClose")?.();
      assert.equal(timers.size, 0, "teardown cancels pending fake ticks");
    } finally {
      globalThis.setTimeout = originalSet;
      globalThis.clearTimeout = originalClear;
    }
  }
}

test("worker lifecycle: normal readiness dispatches then cleans before stop", { concurrency: false }, async () => {
  const trace: string[] = [];
  let active = 0, peak = 0;
  await fixture({
    dispatch: async () => { peak = Math.max(peak, ++active); trace.push("dispatch"); active--; },
    cleanup: async () => { trace.push("cleanup"); },
  }, {}, async (f) => {
    assert.deepEqual(trace, [], "no work before readiness");
    await f.ready(); await settle();
    assert.deepEqual(trace, ["dispatch", "cleanup"]);
    assert.equal(active, 0); assert.equal(peak, 1); assert.equal(f.pending(), 1);
    await f.stop(); await f.close(); await settle();
    assert.equal(f.pending(), 0);
    assert.deepEqual(trace, ["dispatch", "cleanup"]);
  });
});

test("worker lifecycle: stop during dispatch waits and forbids cleanup or reschedule", { concurrency: false }, async () => {
  const work = deferred();
  let active = 0, peak = 0, dispatches = 0, cleanups = 0;
  await fixture({
    dispatch: async () => {
      dispatches++; peak = Math.max(peak, ++active);
      try { await work.promise; } finally { active--; }
    },
    cleanup: async () => { cleanups++; },
  }, {}, async (f) => {
    try {
      await f.ready(); await settle();
      assert.equal(active, 1); assert.equal(f.pending(), 0);
      await f.stop();
      let closed = false;
      const closing = f.close().then(() => { closed = true; });
      await settle();
      assert.equal(closed, false, "close waits for already-started dispatch");
      assert.equal(dispatches, 1); assert.equal(peak, 1);
      work.resolve(); await closing; await settle();
      assert.equal(active, 0); assert.equal(cleanups, 0, "stop forbids new cleanup");
      assert.equal(dispatches, 1); assert.equal(f.scheduled(), 0);
      assert.equal(f.pending(), 0);
    } finally { work.resolve(); }
  });
});

test("worker lifecycle: close drains cleanup already started before stop", { concurrency: false }, async () => {
  const cleanup = deferred();
  const trace: string[] = [];
  await fixture({
    dispatch: async () => { trace.push("dispatch"); },
    cleanup: async () => { trace.push("cleanup-start"); await cleanup.promise; trace.push("cleanup-end"); },
  }, {}, async (f) => {
    try {
      await f.ready(); await settle();
      assert.deepEqual(trace, ["dispatch", "cleanup-start"]);
      await f.stop();
      let closed = false;
      const closing = f.close().then(() => { closed = true; });
      await settle(); assert.equal(closed, false);
      cleanup.resolve(); await closing; await settle();
      assert.deepEqual(trace, ["dispatch", "cleanup-start", "cleanup-end"]);
      assert.equal(f.scheduled(), 0); assert.equal(f.pending(), 0);
    } finally { cleanup.resolve(); }
  });
});

test("worker lifecycle: serial fake ticks preserve cadence and stop cancels next tick", { concurrency: false }, async () => {
  const first = deferred();
  let active = 0, peak = 0, dispatches = 0, cleanups = 0;
  await fixture({
    dispatch: async () => {
      dispatches++; peak = Math.max(peak, ++active);
      try { if (dispatches === 1) await first.promise; } finally { active--; }
    },
    cleanup: async () => { cleanups++; },
  }, {}, async (f) => {
    try {
      await f.ready(); await settle();
      assert.equal(dispatches, 1); assert.equal(f.pending(), 0, "no timer during pending work");
      first.resolve(); await settle();
      assert.equal(cleanups, 1); assert.equal(f.pending(), 1);
      for (let pass = 2; pass <= 13; pass++) {
        f.fire(); await settle();
        assert.equal(dispatches, pass);
        assert.equal(cleanups, pass < 13 ? 1 : 2);
        assert.equal(f.pending(), 1);
      }
      assert.equal(peak, 1); assert.equal(active, 0);
      assert.equal(f.scheduled(), 13);
      await f.stop(); await f.close(); await settle();
      assert.equal(f.pending(), 0); assert.equal(dispatches, 13);
      assert.equal(cleanups, 2); assert.equal(f.scheduled(), 13);
    } finally { first.resolve(); }
  });
});

for (const [dispatchPaused, cleanupPaused, expectedDispatch, expectedCleanup] of [
  [true, true, 0, 0], [true, false, 0, 1], [false, true, 1, 0], [false, false, 1, 1],
] as const) {
  test(`worker lifecycle: pause matrix dispatch=${dispatchPaused} cleanup=${cleanupPaused}`, { concurrency: false }, async () => {
    let dispatches = 0, cleanups = 0;
    await fixture({
      dispatch: async () => { dispatches++; },
      cleanup: async () => { cleanups++; },
    }, { dispatchPaused, cleanupPaused }, async (f) => {
      await f.ready(); await settle();
      assert.equal(dispatches, expectedDispatch); assert.equal(cleanups, expectedCleanup);
      assert.equal(f.pending(), dispatchPaused && cleanupPaused ? 0 : 1);
      await f.stop(); await f.close(); await settle();
      assert.equal(f.pending(), 0);
      assert.equal(dispatches, expectedDispatch); assert.equal(cleanups, expectedCleanup);
    });
  });
}

for (const failure of ["dispatch", "cleanup"] as const) {
  test(`worker lifecycle: ${failure} rejection settles and stop prevents another pass`, { concurrency: false }, async () => {
    const pending = deferred();
    let dispatches = 0, cleanups = 0;
    await fixture({
      dispatch: async () => { dispatches++; if (failure === "dispatch") await pending.promise; },
      cleanup: async () => { cleanups++; if (failure === "cleanup") await pending.promise; },
    }, {}, async (f) => {
      try {
        await f.ready(); await settle(); await f.stop();
        const closing = f.close();
        pending.reject(Error("synthetic private operation detail"));
        await closing; await settle();
        assert.equal(dispatches, 1); assert.equal(cleanups, failure === "dispatch" ? 0 : 1);
        assert.deepEqual(f.errors, ["Email worker pass failed"]);
        assert.equal(f.pending(), 0); assert.equal(f.scheduled(), 0);
      } finally { pending.resolve(); }
    });
  });
}

test("worker lifecycle: fixture restores global timers when the body fails", { concurrency: false }, async () => {
  const originalSet = globalThis.setTimeout, originalClear = globalThis.clearTimeout;
  await assert.rejects(fixture({
    dispatch: async () => {}, cleanup: async () => {},
  }, {}, async () => { throw Error("synthetic fixture failure"); }), /synthetic fixture failure/);
  assert.equal(globalThis.setTimeout, originalSet);
  assert.equal(globalThis.clearTimeout, originalClear);
});
