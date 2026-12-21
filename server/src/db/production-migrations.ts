import type { Pool } from "pg";
import { readProductionContract, type CatalogEnvironment } from "./production-contract.ts";
import { runMigrations, validateAppliedMigrations } from "./migrations.ts";
import { verifyProductionCatalog } from "./production-catalog.ts";
import { verifyProductionDatabaseIdentity, type ProductionDatabaseIdentity } from "./identity.ts";
import { EnvironmentError } from "../config/env.ts";

// Upgrade/continuation and fresh creation are explicit different contracts.
// The same advisory lock covers preflight and the unchanged per-file runner.
export async function runProductionMigrations(
  pool: Pick<Pool, "connect">,
  directory: string,
  mode: "fresh" | "upgrade",
  identity?: ProductionDatabaseIdentity,
) {
  const contract = await readProductionContract(directory);
  const db = await pool.connect();
  let locked = false;
  try {
    await db.query("SELECT pg_catalog.pg_advisory_lock($1,$2)", [0x4255444f,0x47524150]); locked = true;
    const role = (await db.query("SELECT current_user role, session_user session, current_database() database")).rows[0];
    if (role.role !== "budograph_migrator" || role.session !== "postgres" || role.database !== "postgres")
      throw new EnvironmentError("The independently provisioned postgres-session/migrator-role contract is required.");
    const exists = (await db.query("SELECT to_regclass('public.schema_migrations') history")).rows[0].history;
    const environment: CatalogEnvironment = identity?.environment ?? "production";
    if (mode === "fresh") {
      if (exists || (await db.query("SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname IN ('public','budograph_private') AND c.relkind IN ('r','p','v','m','S','f') LIMIT 1")).rows.length)
        throw new EnvironmentError("Fresh migration requires an empty application catalog; never bootstrap existing data.");
    } else {
      if (!exists) throw new EnvironmentError("Upgrade requires existing canonical migration history.");
      const history = (await db.query("SELECT version,name,checksum FROM public.schema_migrations ORDER BY version")).rows;
      validateAppliedMigrations(contract.files, history);
      const length = history.length;
      if (!contract.profile.upgradePrefixes.includes(length) || history.some((row,i)=>row.version!==contract.files[i]?.version))
        throw new EnvironmentError("Upgrade requires an exact supported canonical prefix; unknown/partial historical state refused.");
      const expected = length===contract.profile.targetCount ? contract.catalogs[environment] : contract.migrationCatalogs[String(length).padStart(4,"0")]![environment];
      await verifyProductionCatalog(db, expected);
      if (identity) {
        await db.query("SET ROLE budograph_runtime");
        try { await verifyProductionDatabaseIdentity(db, identity); }
        finally { await db.query("SET ROLE budograph_migrator"); }
      }
    }
    const session = {
      query: (text: string, values?: unknown[]) => db.query(text,values),
      on: db.on.bind(db), removeListener: db.removeListener.bind(db),
      // The outer owner releases the pinned session after the nested lock.
      release: () => {},
    };
    const result = await runMigrations({connect: async()=>session},directory);
    await verifyProductionCatalog(db, contract.catalogs[mode==='fresh'?'production':environment]);
    return result;
  } finally {
    try { if (locked) await db.query("SELECT pg_catalog.pg_advisory_unlock($1,$2)",[0x4255444f,0x47524150]); }
    finally { db.release(); }
  }
}
