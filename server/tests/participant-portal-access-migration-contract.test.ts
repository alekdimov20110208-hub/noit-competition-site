// SPDX-License-Identifier: GPL-3.0-only
import test from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { createHash } from "node:crypto";
import { openDisposable } from "./helpers/participant-portal-access-disposable.ts";
import { readProductionContract, type Catalog } from "../src/db/production-contract.ts";
import { runProductionMigrations } from "../src/db/production-migrations.ts";
import { productionCatalog, verifyProductionCatalog } from "../src/db/production-catalog.ts";
import { verifyProductionSchema } from "../src/db/production-schema.ts";
import { runMigrationFiles } from "../src/db/migrations.ts";
import { verifyProductionDatabaseIdentity } from "../src/db/identity.ts";
import type { Pool, PoolClient } from "pg";

const root = resolve("C:/NOIT/budograph-noit-2027/NOIT-03B2C1-R1/evidence");
const current = resolve("server/migrations");
const sha = (v: string | Buffer) => createHash("sha256").update(v).digest("hex");
const newTables = ["portal_access", "portal_control_command", "portal_rate_window"];
interface TableRow { relname: string; relowner?: string; owner: string; relrowsecurity: boolean }
interface FunctionRow { proname: string; owner: string; definition: string; arguments: string }
interface Oracle { stage1: { entrySignatures: Record<string, string>; columnsAdded: Record<string,string[]> } }

async function independentCatalogChecks(before: Catalog, after: Catalog) {
  const oracle = JSON.parse(await readFile(resolve(root, "oracles.json"), "utf8")) as Oracle;
  for (const [section, oldRows] of Object.entries(before))
    for (const row of oldRows) assert.equal(after[section]!.some(x => JSON.stringify(x) === JSON.stringify(row)), true, "Preserved old catalog section: " + section);
  const tables = (after.tables as TableRow[]).filter(t => newTables.includes(t.relname));
  assert.deepEqual(tables.map(t => t.relname).sort(), [...newTables].sort());
  for (const t of tables) { assert.equal(t.owner, "budograph_migrator");assert.equal(t.relrowsecurity, true); }
  const functions = after.functions as FunctionRow[];
  for (const name of Object.keys(oracle.stage1.entrySignatures)) {
    const f = functions.find(f => f.proname === name);
    assert.ok(f, "Required narrow function: " + name);
    assert.equal(f.owner, "budograph_migrator");
    assert.equal(f.definition.includes("SECURITY DEFINER"), true);
    assert.match(f.definition, /search_path TO 'pg_catalog', 'pg_temp'/);
  }
  for (const [table, columns] of Object.entries(oracle.stage1.columnsAdded)) {
    for (const name of columns) assert.equal(after.columns!.some(v => {
      const c = v as { relname: string; attname: string };return c.relname === table && c.attname === name;
    }), true, "Required column: " + table + "." + name);
  }
}

test("native contract case is explicit; generation is separate from fresh/upgrade acceptance", async () => {
  const preparation = JSON.parse(await readFile(resolve(root, "preflight.json"), "utf8")) as { runtimeRoot: string };
  const db = await openDisposable();
  const kind = process.env.NOIT03B2C1_MIGRATION_CASE ?? db.profile.caseName;
  assert.ok(["generation", "fresh", "prefix16", "prefix17", "prefix18", "prefix19", "upgrade20"].includes(kind));
  const result: Record<string,unknown> = { kind, profile: db.profile, startedAt: new Date().toISOString() };
  try {
    if (kind === "generation") {
      const old = resolve(preparation.runtimeRoot, "canonical-v3");
      const oldContract = await readProductionContract(old);
      assert.equal(oldContract.files.length, 20);
      assert.deepEqual(await runProductionMigrations(db.migrator, old, "fresh"), { applied: 20, alreadyApplied: 0 });
      const client = await db.migrator.connect();
      try {
        const before = await productionCatalog(client);
        await verifyProductionCatalog(client, oldContract.catalogs.production);
        const bytes = await readFile(resolve(current, "0021_participant_portal_access.sql"));
        result.reviewedMigrationSHA256 = sha(bytes);
        // The source hash and explicit independent schema oracle precede DDL.
        await writeFile(resolve(preparation.runtimeRoot, "logs", "generation-input.json"), JSON.stringify({
          migration: result.reviewedMigrationSHA256, oracleSHA256: sha(await readFile(resolve(root, "oracles.json"))),
          expectedTables: newTables,
        }, null, 2) + "\n");
        await client.query("BEGIN");
        try {
          await client.query(bytes.toString("utf8"));
          await client.query("INSERT INTO public.schema_migrations(version,name,checksum) VALUES('0021','0021_participant_portal_access.sql',$1)", [sha(bytes)]);
          await client.query("COMMIT");
        } catch (error) { await client.query("ROLLBACK");throw error; }
        const production = await productionCatalog(client);
        await independentCatalogChecks(before, production);
        for (const role of ["budograph_runtime", "anon", "authenticated", "service_role"]) {
          for (const table of ["public.portal_access", "public.portal_control_command", "budograph_private.portal_rate_window"]) {
            const rights = (await client.query("SELECT has_table_privilege($1,$2,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE') allowed", [role, table])).rows[0];
            assert.equal(rights?.allowed, false);
          }
        }
        let staging: Catalog;
        await client.query("BEGIN");
        try {
          await client.query("ALTER TABLE budograph_private.environment_identity DROP CONSTRAINT environment_identity_environment_check");
          await client.query("ALTER TABLE budograph_private.environment_identity ADD CONSTRAINT environment_identity_environment_check CHECK(environment='staging')");
          staging = await productionCatalog(client);
        } finally { await client.query("ROLLBACK"); }
        for (const key of Object.keys(production).filter(k => k !== "constraints")) assert.deepEqual(staging[key], production[key]);
        assert.deepEqual(await productionCatalog(client), production);
        await writeFile(resolve(current, "catalog-0021-production.json"), JSON.stringify(production, null, 2) + "\n");
        await writeFile(resolve(current, "catalog-0021-staging.json"), JSON.stringify(staging, null, 2) + "\n");
        result.catalogs = { production: sha(JSON.stringify(production, null, 2) + "\n"), staging: sha(JSON.stringify(staging, null, 2) + "\n") };
        result.independentCatalogAndPrivilegeChecks = "PASS";
      } finally { client.release(); }
    } else {
      const emitted=process.env.NOIT03B2C1_EMITTED==="1";
      const load=(name:string)=>import(new URL("../dist/src/db/"+name+".js",import.meta.url).href);
      const runner:typeof runProductionMigrations=emitted?(await load("production-migrations")).runProductionMigrations:runProductionMigrations;
      const schemaVerifier:typeof verifyProductionSchema=emitted?(await load("production-schema")).verifyProductionSchema:verifyProductionSchema;
      const distribution=emitted?resolve("server/dist/migrations"):current;result.execution=emitted?"emitted":"source";
      const contract = await readProductionContract(distribution);
      assert.equal(contract.manifest.contractVersion, 4);assert.equal(contract.files.length, 21);
      const session = (client: PoolClient) => ({ query: client.query.bind(client), on: client.on.bind(client), removeListener: client.removeListener.bind(client), release: () => {} });
      if (kind === "fresh") {
        assert.deepEqual(await runner(db.migrator, distribution, "fresh"), { applied: 21, alreadyApplied: 0 });
      } else {
        const n = kind === "upgrade20" ? 20 : Number(kind.slice(6));
        assert.ok([16,17,18,19,20].includes(n));
        assert.deepEqual(await runMigrationFiles(db.migrator, contract.files.slice(0,n)), { applied: n, alreadyApplied: 0 });
        let client=await db.migrator.connect();
        try { await verifyProductionCatalog(client, contract.migrationCatalogs[String(n).padStart(4,"0")]!.production); }
        finally { client.release(); }
        result.verifiedPrefix=n;
        if (n === 20) {
          await assert.rejects(schemaVerifier(db.runtime,distribution), /incomplete/);
          const variants = [
            ["checksum","UPDATE public.schema_migrations SET checksum=repeat('0',64) WHERE version='0001'"],
            ["gap","DELETE FROM public.schema_migrations WHERE version='0017'"],
            ["unknown","INSERT INTO public.schema_migrations(version,name,checksum) VALUES('0022','0022_unknown.sql',repeat('0',64))"],
            ["unsupported15","DELETE FROM public.schema_migrations WHERE version>'0015'"],
            ["empty","DELETE FROM public.schema_migrations"],
            ["nineteenHistoryTwentyCatalog","DELETE FROM public.schema_migrations WHERE version='0020'"],
            ["catalogDrift","ALTER TABLE public.event ADD COLUMN noit_unapproved INTEGER"],
          ];
          const negatives=[];
          for (const [label,sql] of variants) {
            client=await db.migrator.connect();let pending=0;let historyInserts=0;
            try {
              await client.query("BEGIN");await client.query(sql!);
              const pinned={connect:async()=>({...session(client),query:async(text:string,values?:unknown[])=>{
                if(contract.files.some(f=>f.sql===text))pending++;
                if(/INSERT INTO public.schema_migrations/i.test(text))historyInserts++;
                return client.query(text,values);
              }})} as unknown as Pick<Pool,"connect">;
              await assert.rejects(runner(pinned,distribution,"upgrade"));
              assert.equal(pending,0);assert.equal(historyInserts,0);
              await client.query("ROLLBACK");
              await verifyProductionCatalog(client,contract.migrationCatalogs["0020"]!.production);
              assert.equal((await client.query("SELECT count(*)::int n FROM public.schema_migrations")).rows[0]?.n,20);
              negatives.push({label,pendingMigrationSQL:pending,historyInserts,restored:true});
            } finally { client.release(); }
          }
          result.nativeRefusals=negatives;
          let injected=false;
          const fault={connect:async()=>{
            const c=await db.migrator.connect();return {...session(c),release:c.release.bind(c),query:async(text:string,values?:unknown[])=>{
              const value=await c.query(text,values);
              if (!injected && text===contract.files[20]!.sql) { injected=true;throw new Error("Synthetic post-DDL/pre-history failure"); }
              return value;
            }};
          }} as unknown as Pick<Pool,"connect">;
          await assert.rejects(runner(fault,distribution,"upgrade"));assert.equal(injected,true);
          client=await db.migrator.connect();
          try {
            await verifyProductionCatalog(client,contract.migrationCatalogs["0020"]!.production);
            assert.equal((await client.query("SELECT count(*)::int n FROM public.schema_migrations")).rows[0]?.n,20);
            assert.equal((await client.query("SELECT to_regclass('public.portal_access') value")).rows[0]?.value,null);
          } finally { client.release(); }
          result.realDDLFailureRolledBack=true;
        }
        assert.deepEqual(await runner(db.migrator,distribution,"upgrade"), {applied:21-n,alreadyApplied:n});
      }
      assert.deepEqual(await runner(db.migrator, distribution, "upgrade"), { applied: 0, alreadyApplied: 21 });
      const schema = await schemaVerifier(db.runtime, distribution);
      assert.deepEqual(schema, { recognized: 21, applied: 21 });
      result.nativeFreshAndStartup = schema;
      const owner=await db.migrator.connect();
      try {
        await owner.query("INSERT INTO budograph_private.environment_identity(singleton,database_id,environment,project_ref) VALUES(true,$1,'production',$2)",[db.identity.databaseId,db.identity.projectRef]);
      } finally { owner.release(); }
      const runtime=await db.runtime.connect();
      try { await verifyProductionDatabaseIdentity(runtime,db.identity); }
      finally { runtime.release(); }
      await assert.rejects(schemaVerifier(db.runtime,resolve(preparation.runtimeRoot,"canonical-v3")), /0021 is missing/);
      result.restrictedIdentityAndHistoricalV3Refusal=true;
    }
    result.verdict = "PASS";
  } finally {
    await db.close();
    // This file records only observed case-specific results, not future gates.
    await writeFile(resolve(preparation.runtimeRoot, "logs", "migration-" + (process.env.NOIT03B2C1_EMITTED==="1"?"emitted-":"") + kind + ".json"), JSON.stringify(result, null, 2) + "\n");
  }
});
