import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, cp, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { verifyProductionSchema } from "../src/db/production-schema.ts";
import { validateRuntimeConnection } from "../src/db/identity.ts";
import { registerEmailWorker } from "../src/email/worker.ts";
import { createApp } from "../src/app.ts";

const directory = resolve("server/migrations");
test("BudoGraph v11 pins 28 canonical migrations; incomplete history and changed bytes fail closed before catalog or connection", async (t) => {
  const { readProductionContract } = await import("../src/db/production-contract.ts");
  const { manifest, files } = await readProductionContract(directory);
  assert.equal(files.length, 28);
  assert.equal(manifest.pins[22]?.version, "0023");
  assert.equal(manifest.pins[24]?.version, "0025");
  assert.equal(manifest.pins[25]?.name, "0026_event_domain_profiles.sql");
  let connections = 0;
  const client = {
    query: async (input: string | {text: string}) => ({ rows: (typeof input === "string" ? input : input.text).startsWith("SELECT version") ? manifest.pins.slice(0,24) : [] }),
    release: () => {},
  } as unknown as import("pg").PoolClient;
  const database = { connect: async () => { connections++; return client; } };
  await assert.rejects(verifyProductionSchema(database, directory), /incomplete/);
  const root = await mkdtemp(join(tmpdir(), "budograph-pub011-migrations-"));
  t.after(() => rm(root, {recursive:true,force:true}));
  await cp(directory, root, {recursive:true});
  const path = join(root, manifest.pins[18]!.name);
  await writeFile(path, Buffer.concat([await readFile(path),Buffer.from("\n")]));
  connections=0;
  await assert.rejects(verifyProductionSchema(database,root),/checksum mismatch/);
  assert.equal(connections,0,"file pins checked before network I/O");
});

test("D2 rejects owner/migrator/missing-password/transaction-pool runtime URLs before connecting", () => {
  const expected = {
    databaseId: "00000000-0000-4000-8000-000000000001",
    projectRef: "local-test",
  };
  validateRuntimeConnection(
    "postgresql://budograph_runtime:synthetic@127.0.0.1:5432/postgres",
    expected,
  );
  validateRuntimeConnection(
    "postgresql://budograph_runtime.local-test:synthetic@pool.invalid:5432/postgres",
    expected,
  );
  for (const url of [
    "postgresql://postgres:synthetic@db.invalid/postgres",
    "postgresql://budograph_migrator:synthetic@db.invalid/postgres",
    "postgresql://budograph_runtime@db.invalid/postgres",
    "postgresql://budograph_runtime:synthetic@db.invalid:6543/postgres",
  ])
    assert.throws(
      () => validateRuntimeConnection(url, expected),
      /runtime credentials/,
    );
});

test("email worker starts at readiness, prevents overlap and drains an in-flight dispatch before close", async () => {
  let release!: () => void, started!: () => void;
  const blocked = new Promise<void>((r) => {
      release = r;
    }),
    entered = new Promise<void>((r) => {
      started = r;
    });
  let active = 0,
    peak = 0,
    passes = 0,
    cleaned = 0;
  const app = createApp({ checkDatabase: async () => {} });
  registerEmailWorker(
    app,
    {
      dispatch: async () => {
        passes++;
        peak = Math.max(peak, ++active);
        started();
        await blocked;
        active--;
      },
      cleanup: async () => {
        cleaned++;
      },
    },
    1,
  );
  try {
    await app.ready();
    await entered;
    let closed = false;
    const closing = app.close().then(() => {
      closed = true;
    });
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(closed, false);
    assert.equal(passes, 1);
    assert.equal(peak, 1);
    assert.equal(cleaned, 0, "cleanup has not started before stop drains dispatch");
    release();
    await closing;
    assert.equal(active, 0);
    assert.equal(cleaned, 0, "no new cleanup after stop");
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(passes, 1, "no dispatch is rescheduled after close");
    assert.equal(peak, 1);
    assert.equal(cleaned, 0);
  } finally {
    release();
    await app.close();
  }
});
