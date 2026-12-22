import { STAGING } from "../src/staging/target.ts";
import { fileURLToPath } from "node:url";
import { readDatabaseEnv, EnvironmentError } from "../src/config/env.ts";
import { createDatabasePool } from "../src/db/pool.ts";
import { readProductionDatabaseIdentity, validateRuntimeConnection, guardProductionDatabasePool } from "../src/db/identity.ts";
import { verifyProductionSchema } from "../src/db/production-schema.ts";
let pool: ReturnType<typeof createDatabasePool> | undefined;
try {
  const config = readDatabaseEnv();
  if (config.nodeEnv !== "production") throw new EnvironmentError("Production verification requires NODE_ENV=production.");
  const identity = readProductionDatabaseIdentity(); validateRuntimeConnection(config.databaseUrl,identity);
  pool = createDatabasePool(config,()=>{},undefined,identity.environment === "staging" ? STAGING.caSha256 : undefined); guardProductionDatabasePool(pool,identity);
  const directory = fileURLToPath(new URL(import.meta.url.endsWith('.ts')?'../migrations/':'../migrations/',import.meta.url));
  console.info(JSON.stringify(await verifyProductionSchema(pool,directory,identity.environment)));
} catch (error) {
  console.error(error instanceof EnvironmentError ? error.message : "Production verification failed; details omitted."); process.exitCode=1;
} finally { await pool?.end(); }
