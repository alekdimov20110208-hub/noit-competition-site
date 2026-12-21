// SPDX-License-Identifier: GPL-3.0-only
import test from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { resolve, dirname, sep } from "node:path";
import { createHash } from "node:crypto";
import type { openDisposable as OpenDisposable } from "./helpers/participant-portal-access-disposable.ts";
import { readProductionContract } from "../src/db/production-contract.ts";
import { runProductionMigrations } from "../src/db/production-migrations.ts";
import { productionCatalog, verifyProductionCatalog } from "../src/db/production-catalog.ts";
import { verifyProductionSchema } from "../src/db/production-schema.ts";
import { runMigrationFiles } from "../src/db/migrations.ts";

const root = "C:/NOIT/budograph-noit-2027/NOIT-03C1-R5/evidence";
const { openDisposable } = await import(new URL("file:///C:/NOIT/budograph-noit-2027/NOIT-03C1-R5/evidence/disposable.ts").href) as { openDisposable: typeof OpenDisposable };
const sha = (v: string | Uint8Array) => createHash("sha256").update(v).digest("hex");
const newTables = ["portal_registration_contract", "portal_revision_admission"];

type Row = Record<string, unknown>;
interface CatalogOracle {
  shapes: Record<string, { identity: string[]; fields: Record<string, string> }>;
  allowedBefore: Record<string, string[]>; allowedAfter: Record<string, string[]>;
  columnSpecs: Record<string, Row>; indexDefinitions: Record<string, string>;
  functionSpecs: Record<string, { owner: string; acl: string; securityDefiner: boolean }>;
  triggerDefinitions: Record<string, string>;
}
const oracleBytes = await readFile(resolve(root, "catalog-oracle.json"));
assert.equal(sha(oracleBytes), "b5544a13fe6652105d099dbfc39fe10f7228c9cfda86ef36f3d282659d47b4d9");
const oracle = JSON.parse(oracleBytes.toString("utf8")) as CatalogOracle;
const historicalBytes = await readFile("server/migrations/catalog-0021-production.json");
const historicalPins = JSON.parse(await readFile(resolve(root, "historical-migrations.json"), "utf8")) as Record<string, { sha256: string }>;
assert.equal(sha(historicalBytes), historicalPins["catalog-0021-production.json"]!.sha256);
const historical = JSON.parse(historicalBytes.toString("utf8")) as Record<string, Row[]>;
const ownerTableAcl = historical.tables!.find(r => r.nspname === "public" && r.relname === "portal_control_command")!.acl;

/** Each collection has its own identity contract. Unlisted objects are preserved,
 * never authorized by a name prefix. Malformed/ambiguous shapes fail closed. */
function classify(kind: string, value: unknown): { id: string; authorized: boolean } {
  const shape = oracle.shapes[kind]; assert.ok(shape, "Unknown catalog collection " + kind);
  assert.ok(value && typeof value === "object" && !Array.isArray(value), "Catalog record object required");
  const r = value as Row;
  assert.deepEqual(Object.keys(r).sort(), Object.keys(shape.fields).sort(), "Exact " + kind + " row fields");
  for (const [field, type] of Object.entries(shape.fields)) {
    const v = r[field];
    if (type === "bool") assert.equal(typeof v, "boolean", kind + "." + field);
    else if (type === "nullable") assert.ok(v === null || typeof v === "string", kind + "." + field);
    else assert.ok(typeof v === "string" && (type === "text0" || v.length > 0), kind + "." + field);
  }
  const id = JSON.stringify(shape.identity.map(f => r[f]));
  const authorized = [...oracle.allowedBefore[kind]!, ...oracle.allowedAfter[kind]!].includes(id);
  if (!authorized) return { id, authorized: false };
  if (kind === "tables") {
    assert.equal(r.owner, "budograph_migrator"); assert.equal(r.relkind, "r");
    assert.equal(r.relrowsecurity, true); assert.equal(r.relforcerowsecurity, false); assert.equal(r.acl, ownerTableAcl);
  } else if (kind === "columns") {
    for (const [field, expected] of Object.entries(oracle.columnSpecs[id]!)) assert.deepEqual(r[field], expected, id + "." + field);
  } else if (kind === "indexes") assert.equal(r.indexdef, oracle.indexDefinitions[id], "Exact approved index definition");
  else if (kind === "constraints") assert.equal(r.convalidated, true);
  else if (kind === "functions") {
    const spec = oracle.functionSpecs[id]!;
    assert.equal(r.owner, spec.owner); assert.equal(r.acl, spec.acl, "Exact function grants " + id);
    assert.equal((r.definition as string).includes("SECURITY DEFINER"), spec.securityDefiner);
    assert.ok((r.definition as string).includes("SET search_path TO 'pg_catalog', 'pg_temp'"), "Fixed function search path");
  } else if (kind === "triggers") assert.equal(r.definition, oracle.triggerDefinitions[id]);
  else if (kind === "triggerModes") assert.equal(r.tgenabled, "O");
  else if (kind === "indexStates") for (const field of ["indisvalid", "indisready", "indislive"]) assert.equal(r[field], true);
  return { id, authorized: true };
}
function compareCollection(kind: string, before: unknown[], after: unknown[], requireInventory: boolean) {
  const inspect = (rows: unknown[]) => {
    const entries = rows.map(r => ({ row: r, ...classify(kind, r) }));
    assert.equal(new Set(entries.map(r => r.id)).size, entries.length, "Duplicate/ambiguous " + kind + " identity");
    return entries;
  };
  const a = inspect(before), b = inspect(after);
  assert.deepEqual(b.filter(r => !r.authorized).map(r => r.row), a.filter(r => !r.authorized).map(r => r.row), "Exact preserved catalog " + kind);
  if (requireInventory) {
    assert.deepEqual(a.filter(r => r.authorized).map(r => r.id).sort(), oracle.allowedBefore[kind], "Exact prior authorized inventory " + kind);
    assert.deepEqual(b.filter(r => r.authorized).map(r => r.id).sort(), oracle.allowedAfter[kind], "Exact new authorized inventory " + kind);
  }
}
function compareCatalog(before: Record<string, unknown[]>, after: Record<string, unknown[]>) {
  assert.deepEqual(Object.keys(before).sort(), Object.keys(oracle.shapes).sort());
  assert.deepEqual(Object.keys(after).sort(), Object.keys(oracle.shapes).sort());
  for (const kind of Object.keys(oracle.shapes)) compareCollection(kind, before[kind]!, after[kind]!, true);
  // Renamed v4 capability retains its exact historical body, but loses runtime execution.
  const old = before.functions!.find(x => (x as Row).proname === "portal_configure") as Row;
  const renamed = after.functions!.find(x => (x as Row).proname === "portal_configure_v4") as Row;
  assert.equal(renamed.definition, (old.definition as string).replace("FUNCTION budograph_private.portal_configure(", "FUNCTION budograph_private.portal_configure_v4("));
}

/** R5 may change one existing function definition, never its grants or any
 * other row in any of the ten actual native catalog collections. */
async function compareProjectionDelta(profile: "production" | "staging", actual: Record<string, unknown[]>) {
  const expected = JSON.parse(await readFile(resolve(root,"projection-oracle.json"),"utf8")) as {
    catalogCollections: string[]; baselineCatalogs: Record<string,string>;
  };
  const bytes = await readFile(resolve(root,`catalog-baseline-0022-${profile}.json`));
  assert.equal(sha(bytes),expected.baselineCatalogs[profile]);
  const baseline = JSON.parse(bytes.toString("utf8")) as Record<string,Row[]>;
  assert.deepEqual(Object.keys(actual).sort(),[...expected.catalogCollections].sort());
  const changed: string[] = [];
  for (const kind of expected.catalogCollections) {
    if (kind !== "functions") { assert.deepEqual(actual[kind],baseline[kind],"R5 exact preserved "+profile+" "+kind); continue; }
    assert.equal(actual[kind]!.length,baseline[kind]!.length);
    for (let i=0;i<baseline[kind]!.length;i++) {
      const old:Row=baseline[kind]![i]!,next:Row=actual[kind]![i] as Row;
      if (old.nspname === "budograph_private" && old.proname === "portal_management_detail") {
        const {definition:beforeDefinition,...beforeMetadata}=old;
        const {definition:afterDefinition,...afterMetadata}=next;
        assert.deepEqual(afterMetadata,beforeMetadata,"R5 function identity/owner/ACL unchanged");
        assert.notEqual(afterDefinition,beforeDefinition);
        assert.ok(String(afterDefinition).includes("a.event_id=v.event_id AND a.request_id=v.request_id AND a.revision=v.revision"));
        assert.ok(String(afterDefinition).includes("c.event_id=a.event_id AND c.id=a.contract_id"));
        assert.ok(String(afterDefinition).includes("a.admitted_notice_version=v.notice_version"));
        changed.push("budograph_private.portal_management_detail.definition");
      } else assert.deepEqual(next,old,"R5 exact preserved function "+String(old.proname));
    }
  }
  assert.deepEqual(changed,["budograph_private.portal_management_detail.definition"]);
  return {profile,changed,unchangedCollections:expected.catalogCollections.filter(k=>k!=="functions"),functionMetadataUnchanged:true};
}

test("classifier independent frozen row-shape, identity, schema, owner and grant fixtures", async () => {
  const bytes = await readFile(resolve(root, "classifier-fixtures.json"));
  assert.equal(sha(bytes), "cac76d758514958b121cbb4dc112212091d1c96e047be227c0d8cd2c4f4334e7");
  const fixtures = (JSON.parse(bytes.toString("utf8")) as { fixtures: { collection: string; record: unknown; expected: string; label: string }[] }).fixtures;
  for (const f of fixtures) {
    if (f.expected === "ERROR") assert.throws(() => classify(f.collection, f.record), f.label);
    else assert.equal(classify(f.collection, f.record).authorized, f.expected === "AUTHORIZED", f.label);
  }
  assert.equal(fixtures.length, 117);
});
test("classifier preserves every historical collection and detects unauthorized indexes/policies", () => {
  for (const kind of Object.keys(oracle.shapes)) {
    compareCollection(kind, historical[kind]!, historical[kind]!, false);
    const row = historical[kind]![0]!;
    for (const identityField of oracle.shapes[kind]!.identity) {
      const missing = { ...row }; delete missing[identityField];
      assert.throws(() => classify(kind, missing));
    }
    assert.throws(() => classify(kind, { ...row, unapprovedIdentityField: "ambiguous" }));
    const duplicate = [...historical[kind]!, row];
    assert.throws(() => compareCollection(kind, historical[kind]!, duplicate, false));
  }
  for (const kind of ["indexes", "policies"]) {
    const r: Row = { ...historical[kind]![0]!, schemaname: "public", tablename: "portal_command" };
    r[kind === "indexes" ? "indexname" : "policyname"] = "portal_unapproved_object";
    assert.equal(classify(kind, r).authorized, false);
    assert.throws(() => compareCollection(kind, historical[kind]!, [...historical[kind]!, r], false));
    const changed = structuredClone(historical[kind]!);
    changed[0]![kind === "indexes" ? "indexdef" : "qual"] = "UNAUTHORIZED CHANGE";
    assert.throws(() => compareCollection(kind, historical[kind]!, changed, false));
  }
});

test("accepted v2/v3/v4 contract distributions remain readable without repinning history", async () => {
  const p = JSON.parse(await readFile(resolve(root, "preflight.json"), "utf8")) as { runtimeRoot: string };
  for (const [version, count] of [[2,19],[3,20],[4,21]] as const) {
    const c = await readProductionContract(resolve(p.runtimeRoot, "canonical-v" + version));
    assert.equal(c.manifest.contractVersion, version); assert.equal(c.files.length, count);
    assert.equal(c.profile.targetCount, count); assert.equal(c.profile.targetVersion, String(count).padStart(4,"0"));
  }
});

test("C1 native migration generation or explicit fresh/continuation gate", async () => {
  const p = JSON.parse(await readFile(resolve(root, "preflight.json"), "utf8")) as { runtimeRoot: string };
  const db = await openDisposable(), kind = db.profile.caseName;
  const capture = resolve(dirname(process.env.NOIT03B2C1_CONTROL ?? ""));
  assert.ok(capture.startsWith(resolve(p.runtimeRoot) + sep));
  const result: Record<string, unknown> = { kind, startedAt: new Date().toISOString(), profile: db.profile };
  try {
    if (kind === "generation") {
      const old = resolve(p.runtimeRoot, "canonical-v4"), contract = await readProductionContract(old);
      assert.equal(contract.manifest.contractVersion, 4); assert.equal(contract.files.length, 21);
      assert.deepEqual(await runProductionMigrations(db.migrator, old, "fresh"), { applied: 21, alreadyApplied: 0 });
      const client = await db.migrator.connect();
      try {
        await verifyProductionCatalog(client, contract.catalogs.production);
        const before = await productionCatalog(client), bytes = await readFile("server/migrations/0022_participant_management.sql");
        await client.query("BEGIN");
        try {
          await client.query(bytes.toString("utf8"));
          await client.query("INSERT INTO public.schema_migrations(version,name,checksum) VALUES('0022','0022_participant_management.sql',$1)", [sha(bytes)]);
          await client.query("COMMIT");
        } catch (error) { await client.query("ROLLBACK"); throw error; }
        const production = await productionCatalog(client);
        for (const table of newTables) {
          assert.ok(production.tables!.some(x => (x as { relname: string }).relname === table));
          for (const role of ["budograph_runtime", "anon", "authenticated", "service_role"]) {
            assert.equal((await client.query("SELECT has_table_privilege($1,$2,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE') allowed", [role, "public." + table])).rows[0]!.allowed, false);
          }
        }
        // Retain full actual catalogs even when a subsequent mandatory assertion fails.
        await writeFile(resolve(capture, "catalog-before.json"), JSON.stringify(before, null, 2) + "\n");
        await writeFile(resolve(capture, "catalog-after.json"), JSON.stringify(production, null, 2) + "\n");
        compareCatalog(before, production);
        result.R5ProductionDelta=await compareProjectionDelta("production",production);
        for (const id of oracle.allowedAfter.functions!) {
          const [schema, name, args] = JSON.parse(id) as string[];
          for (const role of ["budograph_runtime", "anon", "authenticated", "service_role"]) {
            const row = (await client.query(`SELECT has_function_privilege($1,p.oid,'EXECUTE') allowed
              FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
              WHERE n.nspname=$2 AND p.proname=$3 AND pg_get_function_identity_arguments(p.oid)=$4`, [role, schema, name, args])).rows;
            assert.equal(row.length, 1);
            assert.equal(row[0]!.allowed, role === "budograph_runtime" && oracle.functionSpecs[id]!.acl.includes("budograph_runtime=X/"));
          }
        }
        for (const id of oracle.allowedAfter.indexes!) {
          const [schema, , name] = JSON.parse(id) as string[];
          const row = (await client.query("SELECT pg_get_userbyid(c.relowner) owner,c.relkind FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname=$1 AND c.relname=$2", [schema,name])).rows;
          assert.equal(row.length, 1); assert.equal(row[0]!.owner, "budograph_migrator"); assert.equal(row[0]!.relkind, "i");
        }
        await client.query("BEGIN");
        let staging;
        try {
          await client.query("ALTER TABLE budograph_private.environment_identity DROP CONSTRAINT environment_identity_environment_check");
          await client.query("ALTER TABLE budograph_private.environment_identity ADD CONSTRAINT environment_identity_environment_check CHECK(environment='staging')");
          staging = await productionCatalog(client);
        } finally { await client.query("ROLLBACK"); }
        for (const key of Object.keys(production).filter(k => k !== "constraints")) assert.deepEqual(staging[key], production[key]);
        // The only staging difference is the already accepted environment CHECK.
        const environmentCheck = (v: unknown) => {
          const r = v as Row;
          return r.nspname === "budograph_private" && r.relname === "environment_identity" && r.conname === "environment_identity_environment_check";
        };
        const stagingBytes = await readFile("server/migrations/catalog-0021-staging.json");
        assert.equal(sha(stagingBytes), historicalPins["catalog-0021-staging.json"]!.sha256);
        const oldStaging = JSON.parse(stagingBytes.toString("utf8")) as Record<string, unknown[]>;
        assert.deepEqual(production.constraints!.filter(environmentCheck), historical.constraints!.filter(environmentCheck));
        assert.deepEqual(staging.constraints!.filter(environmentCheck), oldStaging.constraints!.filter(environmentCheck));
        assert.deepEqual(staging.constraints!.filter(r => !environmentCheck(r)), production.constraints!.filter(r => !environmentCheck(r)));
        assert.deepEqual(await productionCatalog(client), production, "Staging probe rollback restored exact full catalog");
        result.R5StagingDelta=await compareProjectionDelta("staging",staging);
        for (const [environment, catalog] of [["production", production], ["staging", staging]] as const)
          await writeFile(resolve(capture, `catalog-0022-${environment}.json`), JSON.stringify(catalog, null, 2) + "\n");
        result.migrationSHA256 = sha(bytes); result.independentCatalogAndPrivilegeChecks = "PASS";
        result.exactCatalogCollections = Object.keys(oracle.shapes);
        result.catalogOracleSHA256 = sha(oracleBytes);
        result.newTablePrivilegeAssertions = 8; result.functionPrivilegeAssertions = 48; result.newIndexOwnershipAssertions = 6;
      } finally { client.release(); }
    } else {
      const directory = resolve("server/migrations"), contract = await readProductionContract(directory);
      assert.equal(contract.manifest.contractVersion, 5); assert.equal(contract.files.length, 22);
      if (kind === "fresh") {
        assert.deepEqual(await runProductionMigrations(db.migrator, directory, "fresh"), { applied: 22, alreadyApplied: 0 });
      } else {
        assert.ok(["prefix16", "prefix17", "prefix18", "prefix19", "upgrade20", "upgrade21"].includes(kind));
        const n = kind.startsWith("upgrade") ? Number(kind.slice(7)) : Number(kind.slice(6));
        assert.deepEqual(await runMigrationFiles(db.migrator, contract.files.slice(0, n)), { applied: n, alreadyApplied: 0 });
        const client = await db.migrator.connect();
        try { await verifyProductionCatalog(client, contract.migrationCatalogs[String(n).padStart(4, "0")]!.production); }
        finally { client.release(); }
        await assert.rejects(verifyProductionSchema(db.runtime, directory), /incomplete/);
        if (n === 21) {
          const negatives = [
            ["checksum", "UPDATE public.schema_migrations SET checksum=repeat('0',64) WHERE version='0001'"],
            ["gap", "DELETE FROM public.schema_migrations WHERE version='0017'"],
            ["unknown", "INSERT INTO public.schema_migrations(version,name,checksum) VALUES('0023','0023_unknown.sql',repeat('0',64))"],
            ["unsupported15", "DELETE FROM public.schema_migrations WHERE version>'0015'"],
            ["empty", "DELETE FROM public.schema_migrations"],
            ["history20catalog21", "DELETE FROM public.schema_migrations WHERE version='0021'"],
            ["catalogDrift", "ALTER TABLE public.event ADD COLUMN noit_unapproved INTEGER"],
          ];
          const refusals = [];
          for (const [label, sql] of negatives) {
            const c = await db.migrator.connect(); let pending = 0, historyWrites = 0;
            try {
              await c.query("BEGIN"); await c.query(sql!);
              const pinned = { connect: async () => ({ query: async (text: string, values?: unknown[]) => {
                if (contract.files.some(f => f.sql === text)) pending++;
                if (/INSERT INTO public.schema_migrations/i.test(text)) historyWrites++;
                return c.query(text, values);
              }, on: c.on.bind(c), removeListener: c.removeListener.bind(c), release: () => {} }) } as unknown as typeof db.migrator;
              await assert.rejects(runProductionMigrations(pinned, directory, "upgrade"));
              assert.equal(pending, 0); assert.equal(historyWrites, 0);
              await c.query("ROLLBACK");
              await verifyProductionCatalog(c, contract.migrationCatalogs["0021"]!.production);
              assert.equal((await c.query("SELECT count(*)::int n FROM public.schema_migrations")).rows[0]!.n,21);
              refusals.push({ label, pendingDDL: 0, historyWrites: 0, restored: true });
            } finally { await c.query("ROLLBACK"); c.release(); }
          }
          result.refusals = refusals;
          const rollback = [];
          for (const phase of ["AFTER_DDL", "AFTER_HISTORY"] as const) {
            let injected = false;
            const fault = { connect: async () => {
              const c = await db.migrator.connect();
              return { query: async (text: string, values?: unknown[]) => {
                const value = await c.query(text, values);
                if (!injected && (phase === "AFTER_DDL" ? text === contract.files[21]!.sql : /INSERT INTO public.schema_migrations/i.test(text) && values?.[0] === "0022")) {
                  injected = true; throw new Error("Synthetic migration rollback boundary");
                }
                return value;
              }, on: c.on.bind(c), removeListener: c.removeListener.bind(c), release: c.release.bind(c) };
            }} as unknown as typeof db.migrator;
            await assert.rejects(runProductionMigrations(fault, directory, "upgrade")); assert.equal(injected, true);
            const c = await db.migrator.connect();
            try {
              await verifyProductionCatalog(c, contract.migrationCatalogs["0021"]!.production);
              assert.equal((await c.query("SELECT count(*)::int n FROM public.schema_migrations")).rows[0]!.n,21);
            } finally { c.release(); }
            rollback.push({ phase, exactPrefix21Restored: true, history22Absent: true });
          }
          result.migrationRollback = rollback;
        }
        assert.deepEqual(await runProductionMigrations(db.migrator, directory, "upgrade"), { applied: 22 - n, alreadyApplied: n });
        result.verifiedPrefix = n;
      }
      assert.deepEqual(await verifyProductionSchema(db.runtime, directory), { recognized: 22, applied: 22 });
      await assert.rejects(runProductionMigrations(db.migrator, directory, "fresh"));
      assert.deepEqual(await runProductionMigrations(db.migrator, directory, "upgrade"), { applied: 0, alreadyApplied: 22 });
      result.target22 = "PASS";
    }
    result.verdict = "PASS";
    await writeFile(resolve(capture, `migration-${kind}.json`), JSON.stringify(result, null, 2) + "\n");
  } finally { await db.close(); }
});
