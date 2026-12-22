import { fileURLToPath } from "node:url";
import { EnvironmentError, readDatabaseEnv } from "../src/config/env.ts";
import { MigrationError } from "../src/db/migrations.ts";
import { readProductionContract } from "../src/db/production-contract.ts";
import { runProductionMigrations } from "../src/db/production-migrations.ts";
import { readProductionDatabaseIdentity } from "../src/db/identity.ts";
import { stagingOwnerTarget } from "../src/staging/target.ts";
import { createDatabasePool } from "../src/db/pool.ts";
const directory = fileURLToPath(new URL(import.meta.url.endsWith('.ts')?'../migrations/':'../migrations/',import.meta.url));
let pool: ReturnType<typeof createDatabasePool> | undefined;
try {
  if (process.env.BUDOGRAPH_DEPLOYMENT_ENV === "staging" || process.env.RENDER_SERVICE_ID === "srv-dbj45tg473hc73b4ecog")
    throw new EnvironmentError("Staging uses the single-purpose fresh installer only.");
  const mode=process.argv[2];
  if (!['--fresh','--upgrade'].includes(mode??'') || process.argv.length!==3)
    throw new EnvironmentError('Choose exactly --fresh or --upgrade. Fresh refuses existing application state.');
  await readProductionContract(directory); // Verify every distributed byte before I/O.
  const config=readDatabaseEnv();
  if (!["127.0.0.1","[::1]","localhost"].includes(new URL(config.databaseUrl).hostname))
    throw new EnvironmentError("Generic migrations in this staging distribution are loopback-only.");
  const identity=config.nodeEnv==='production'?readProductionDatabaseIdentity():undefined;
  if(identity?.environment==='staging')stagingOwnerTarget(config.databaseUrl,identity.databaseHost!);
  pool=createDatabasePool(config,()=>{});
  const result=await runProductionMigrations(pool,directory,mode==='--fresh'?'fresh':'upgrade',identity);
  console.info(`Migrations complete: ${result.applied} applied, ${result.alreadyApplied} already applied.`);
} catch(error) {
  console.error(error instanceof EnvironmentError || error instanceof MigrationError ? error.message : 'Migration command failed; details omitted.');process.exitCode=1;
} finally {try{await pool?.end();}catch{console.error('Migration connection cleanup failed.');process.exitCode=1;}}
