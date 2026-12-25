// SPDX-License-Identifier: GPL-3.0-only
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  cp,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { readProductionContract } from "../src/db/production-contract.ts";
import { runProductionMigrations } from "../src/db/production-migrations.ts";

test("DP01 F05 • independent SQL and catalog anchors reject consistent repins before any connection", async () => {
  const parent = await realpath(tmpdir());
  const fixture = await mkdtemp(join(parent, "dp01-contract-"));
  const source = resolve("server/migrations");
  try {
    await cp(source, fixture, { recursive: true });
    const contract = await readProductionContract(fixture);
    assert.equal(contract.manifest.contractVersion, 11);
    assert.equal(contract.profile.targetVersion, "0028");
    assert.equal(contract.files.length, 28);
    assert.deepEqual(
      contract.profile.upgradePrefixes,
      [16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28],
    );
    assert.deepEqual(
      Object.keys(contract.migrationCatalogs).sort(),
      contract.profile.historicalPrefixes,
    );
    let connected = 0;
    const pool = {
      async connect(): Promise<never> {
        connected++;
        throw new Error("Unreachable database in file-only check");
      },
    };
    for (const index of [24, 25, 26, 27]) {
      for (const target of ["sql", "production", "staging"] as const) {
        const manifest = structuredClone(contract.manifest);
        const pin = manifest.pins[index]!;
        const pair =
          index === 27
            ? manifest.catalogs
            : manifest.migrationCatalogs[pin.version]!;
        const file = target === "sql" ? pin.name : pair[target].file;
        const path = join(fixture, file);
        const original = await readFile(path);
        const modified = Buffer.concat([original, Buffer.from("\n")]);
        await writeFile(path, modified);
        const forged = createHash("sha256").update(modified).digest("hex");
        if (target === "sql") pin.checksum = forged;
        else pair[target].sha256 = forged;
        await writeFile(
          join(fixture, "production-manifest.json"),
          JSON.stringify(manifest),
        );
        await assert.rejects(
          runProductionMigrations(pool, fixture, "fresh"),
          index === 27 ? /exact v11\/28 target pin changed/ : index === 26
            ? /exact v10\/27 target pin changed/
            : index === 25
              ? /exact v9\/26 target pin changed/
              : /exact v8\/25 target pin changed/,
        );
        assert.equal(connected, 0);
        await writeFile(path, original);
      }
    }
  } finally {
    const owned = await realpath(fixture);
    assert.equal(dirname(owned), parent);
    assert.match(basename(owned), /^dp01-contract-[A-Za-z0-9]+$/);
    await rm(owned, { recursive: true });
  }
});
