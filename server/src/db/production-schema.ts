import type { Pool, PoolClient } from "pg";
import { readProductionContract, type CatalogEnvironment } from "./production-contract.ts";
import { validateAppliedMigrations } from "./migrations.ts";
import { verifyProductionCatalog } from "./production-catalog.ts";
import { EnvironmentError } from "../config/env.ts";

// Startup pins a guarded runtime session and a consistent READ ONLY snapshot.
// It cannot run migrations or silently accept a partial history.
export async function verifyProductionSchema(
  database: Pick<Pool, "connect">,
  directory: string,
  environment: CatalogEnvironment = "production",
) {
  const contract = await readProductionContract(directory);
  const client: PoolClient = await database.connect();
  try { return await verifySchemaOnClient(client, contract, environment); }
  finally { client.release(); }
}

// The first-account command borrows a checked lease and owns its release.
export async function verifySchemaOnClient(
  client: PoolClient, contract: Awaited<ReturnType<typeof readProductionContract>>,
  environment: CatalogEnvironment,
) {
  let open = false;
  try {
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    open = true;
    const historyQuery = {
      text: "SELECT version, name, checksum FROM public.schema_migrations ORDER BY version",
      query_timeout: 5000,
    };
    const history = await client.query(historyQuery);
    if (validateAppliedMigrations(contract.files, history.rows).length)
      throw new EnvironmentError("Production schema is incomplete; startup never applies migrations.");
    await verifyProductionCatalog(client, contract.catalogs[environment]);
    await client.query("COMMIT"); open = false;
    return { recognized: contract.files.length, applied: history.rows.length };
  } finally {
    if (open) await client.query("ROLLBACK");
  }
}
