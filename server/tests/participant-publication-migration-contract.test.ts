// SPDX-License-Identifier: GPL-3.0-only
import test from "node:test";
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { createHash } from "node:crypto";
import { readProductionContract } from "../src/db/production-contract.ts";
import { runProductionMigrations } from "../src/db/production-migrations.ts";
import { verifyProductionCatalog } from "../src/db/production-catalog.ts";
import { verifyProductionSchema } from "../src/db/production-schema.ts";
import { runMigrationFiles, type MigrationPool } from "../src/db/migrations.ts";
import { STAGING } from "../src/staging/target.ts";
import { openPublicationDisposable } from "./helpers/participant-publication-disposable.ts";

const directory = resolve("server/migrations");
test("P01-P04 isolated publication migration through v11/28 and runtime contract", async t => {
  const db = await openPublicationDisposable();
  try {
    const match = /^(fresh|prefix(1[6-9]|2[0-4]))-(production|staging)$/.exec(db.profile.caseName);
    assert.ok(match);
    const prefix = Number(match[2] ?? 0), env = match[3] as "production" | "staging";
    const identity = env === "staging" ? { databaseId: STAGING.databaseId, projectRef: STAGING.projectRef,
      environment: "staging" as const } : db.identity;
    const contract = await readProductionContract(directory);
    assert.equal(contract.manifest.contractVersion,11);
    assert.equal(contract.files.length,28);
    assert.deepEqual(contract.profile.upgradePrefixes,[16,17,18,19,20,21,22,23,24,25,26,27,28]);
    assert.equal(Object.keys(contract.migrationCatalogs).length,12);
    assert.equal(contract.files[23]!.checksum,"a0c9c9718f9c821b7ea444006f8bab9d1ebc3fbc120cb82df5e281619eecf118");
    assert.equal(contract.files[24]!.name,"0025_participant_publication.sql");
    assert.ok(contract.migrationCatalogs["0025"]);
    assert.equal(contract.files[25]!.name,"0026_event_domain_profiles.sql");
    assert.notDeepEqual(contract.catalogs.production,contract.catalogs.staging);
    if (!prefix) assert.deepEqual(await runProductionMigrations(db.migrator,directory,"fresh"),{applied:28,alreadyApplied:0});
    else assert.deepEqual(await runMigrationFiles(db.migrator,contract.files.slice(0,prefix)),{applied:prefix,alreadyApplied:0});
    const before = prefix ? contract.migrationCatalogs[String(prefix).padStart(4,"0")]![env] : contract.catalogs[env];
    const c = await db.migrator.connect();
    try {
      if (env === "staging") await c.query("ALTER TABLE budograph_private.environment_identity DROP CONSTRAINT environment_identity_environment_check, ADD CONSTRAINT environment_identity_environment_check CHECK(environment='staging')");
      await c.query("INSERT INTO budograph_private.environment_identity(singleton,database_id,environment,project_ref) VALUES(true,$1,$2,$3)",
        [identity.databaseId,env,identity.projectRef]);
      await verifyProductionCatalog(c,before);
    } finally { c.release(); }
    t.diagnostic("Verified exact starting catalog " + db.profile.caseName);
    if (prefix === 24) {
      const file = contract.files[24]!, sql = file.sql + "\nSELECT 1/0;\n";
      const injected = { ...file, sql, checksum: createHash("sha256").update(sql).digest("hex") };
      let failure: string | undefined, rollbacks = 0;
      const observed = { async connect() {
        const client = await db.migrator.connect();
        return { async query(text:string,values?:unknown[]) {
          try {
            const result = await client.query(text,values);
            if (text === "ROLLBACK") rollbacks++;
            return result;
          } catch (e) { if (text === sql) failure = (e as {code?:string}).code; throw e; }
        }, on:client.on.bind(client), removeListener:client.removeListener.bind(client), release:client.release.bind(client) };
      } } satisfies MigrationPool;
      await assert.rejects(runMigrationFiles(observed,[...contract.files.slice(0,24),injected]));
      assert.equal(failure,"22012"); assert.equal(rollbacks,1);
      const old = await db.migrator.connect();
      try {
        await verifyProductionCatalog(old,before);
        assert.deepEqual((await old.query("SELECT count(*)::int AS n,to_regclass('public.portal_publication') AS relation FROM public.schema_migrations")).rows,
          [{ n:24, relation:null }]);
      } finally { old.release(); }
      t.diagnostic("P03 expected 22012 after DDL, one rollback, exact 24 restored");
    }
    if (prefix) assert.deepEqual(await runProductionMigrations(db.migrator,directory,"upgrade",identity),
      {applied:28-prefix,alreadyApplied:prefix});
    assert.deepEqual(await runProductionMigrations(db.migrator,directory,"upgrade",identity),{applied:0,alreadyApplied:28});
    assert.deepEqual(await verifyProductionSchema(db.runtime,directory,env),{recognized:28,applied:28});
    const runtime = await db.runtime.connect();
    try {
      const rows = (await runtime.query(`SELECT relrowsecurity AS rls,pg_get_userbyid(relowner) AS owner,
        has_table_privilege(current_user,oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,TRIGGER') AS broad
        FROM pg_class WHERE oid IN ('public.portal_publication'::regclass,'public.portal_publication_head'::regclass)`)).rows;
      assert.deepEqual(rows,Array(2).fill({rls:true,owner:"budograph_migrator",broad:false}));
      const executable = (await runtime.query(`SELECT p.proname FROM pg_proc p JOIN pg_namespace n ON p.pronamespace=n.oid
        WHERE n.nspname='budograph_private' AND starts_with(p.proname,'portal_publication_')
        AND has_function_privilege(current_user,p.oid,'EXECUTE') ORDER BY 1`)).rows.map(x => x.proname);
      assert.deepEqual(executable,["portal_publication_commit","portal_publication_context","portal_publication_receipt","portal_publication_self"]);
      for (const sql of ["DELETE FROM public.portal_publication","UPDATE public.portal_publication_head SET state='ACTIVE'",
        "INSERT INTO public.portal_publication DEFAULT VALUES","ALTER TABLE public.portal_publication ADD COLUMN forbidden int",
        "SELECT budograph_private.portal_publication_head_locked(gen_random_uuid())"])
        await assert.rejects(runtime.query(sql),{code:"42501"});
      t.diagnostic("P04 five expected 42501 denials, two protected RLS tables, four narrow entry points");
    } finally { runtime.release(); }
    assert.deepEqual(await verifyProductionSchema(db.runtime,directory,env),{recognized:28,applied:28});
  } finally { await db.close(); }
});
