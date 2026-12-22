// Fresh, empty, separately bound staging only. No upgrade, reset, seeding or retry path.
import { createHash, createHmac, pbkdf2Sync, randomBytes } from "node:crypto";
import type { PoolClient } from "pg";
import { readProductionContract } from "../db/production-contract.ts";
import {
  createMetadataTable,
  validateAppliedMigrations,
} from "../db/migrations.ts";
import { verifyProductionCatalog } from "../db/production-catalog.ts";
import { verifyProductionDatabaseIdentity } from "../db/identity.ts";
import {
  migrationsDirectory,
  stagingFile,
  pinnedMigrations,
} from "./activation.ts";
import { digest, initialSnapshot, serverWitness } from "./catalog.ts";
import { verifiedStagingMode } from "./client-tls.ts";
import { STAGING } from "./target.ts";

type DB = PoolClient;
const hash = (s: string) => createHash("sha256").update(s).digest("hex");
function requireFact(condition: unknown): asserts condition {
  if (!condition) throw new Error("FRESH_STAGING_REFUSED");
}
export function operation() {
  return {
    phase: "preflight",
    pid: 0,
    samePid: false,
    server: false,
    tls: false,
    providerTls: false,
    readOnly: false,
    clean: false,
    fingerprint: "",
    lock: false,
    history: 0,
    overlay: false,
    emptyTables: 0,
    runtimeSafe: false,
    expiry: "",
    steps: [] as { version: string; checksum: string; catalog?: string }[],
    commit: "not_attempted",
    rollback: "not_attempted",
    close: false,
  };
}
type Report = ReturnType<typeof operation>;
async function facts(
  db: DB,
  report: Report,
  readOnly: boolean,
  role = "postgres",
) {
  requireFact(verifiedStagingMode(db) === "session_pooler");
  const v = (
    await db.query(`SELECT pg_catalog.pg_backend_pid() pid, current_user r,
    session_user s, current_database() db, current_setting('server_version_num') v,
    current_setting('transaction_read_only') ro,
    current_setting('password_encryption') enc, pg_is_in_recovery() standby`)
  ).rows[0];
  requireFact(
    Number.isSafeInteger(v.pid) &&
      v.pid > 0 &&
      (!report.pid || v.pid === report.pid),
  );
  report.pid = v.pid;
  requireFact(
    v.r === role &&
      v.s === "postgres" &&
      v.db === "postgres" &&
      /^17\d{4}$/.test(v.v) &&
      v.ro === (readOnly ? "on" : "off") &&
      v.enc === "scram-sha-256" &&
      v.standby === false,
  );
  report.samePid = true;
}
async function witness(db: DB, report: Report, readOnly: boolean) {
  await facts(db, report, readOnly);
  const w = await serverWitness(db);
  requireFact(hash(w.system_id) === STAGING.systemHash);
  const a = (
    await db.query(`SELECT rolcreaterole AND NOT rolsuper AND
     has_database_privilege(current_user,current_database(),'CREATE WITH GRANT OPTION')
     AND has_schema_privilege(current_user,'public','CREATE WITH GRANT OPTION')
     AND NOT EXISTS(SELECT FROM pg_catalog.pg_namespace WHERE nspname='budograph_private')
     AND to_regclass('public.schema_migrations') IS NULL
     AND NOT EXISTS(SELECT FROM pg_catalog.pg_prepared_xacts WHERE database=current_database()) AS ok
     FROM pg_catalog.pg_roles WHERE rolname=current_user`)
  ).rows[0];
  requireFact(a?.ok === true);
  report.server = true;
  report.providerTls = w.ssl === true;
  return {
    system: STAGING.systemHash,
    ref: STAGING.projectRef,
    uuid: STAGING.databaseId,
    version: w.version,
    host: STAGING.host,
    ca: STAGING.caSha256,
    providerTls: report.providerTls,
  };
}
async function inspectEmpty(db: DB, report: Report, readOnly: boolean) {
  const who = await witness(db, report, readOnly);
  // Only return a digest. No provider catalog, definitions or rows in receipts.
  // Do not change the pinned catalog reader or expose provider definitions.
  // Limit projection to the two exact reviewed SQL strings and fail on drift.
  const projected = new Set<string>();
  const snapshot = await initialSnapshot({
    query: (async (input: string, values?: unknown[]) => {
      let sql = input;
      if (/\bprosrc\b|\bproconfig\b/.test(input)) {
        requireFact(
          hash(input) ===
            "b0245a67299817dbb264fe8a08dd5afce6f83f1da28c27836fa003269f204d69",
        );
        sql = input
          .replace(
            "p.prosrc,",
            "pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(p.prosrc,'UTF8')),'hex') AS prosrc,",
          )
          .replace(
            "p.proconfig,",
            "pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(p.proconfig::text,'UTF8')),'hex') AS proconfig,",
          );
        projected.add("function");
      }
      if (/\brolconfig\b/.test(input)) {
        requireFact(
          hash(input) ===
            "8d9f6c6fd2963f0628e03aadbcc6adb3660999295963d79641256466b3e72187",
        );
        sql = input.replace(
          "rolconnlimit,rolconfig FROM",
          "rolconnlimit,pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(rolconfig::text,'UTF8')),'hex') AS rolconfig FROM",
        );
        projected.add("role");
      }
      return db.query(sql, values);
    }) as DB["query"],
  });
  requireFact(projected.size === 2);
  const triggerPolicy = (
    await db.query(`SELECT evtname,evtevent,evtenabled,evttags,evtfoid::regprocedure::text AS identity,
    pg_get_userbyid(evtowner) owner FROM pg_catalog.pg_event_trigger ORDER BY evtname`)
  ).rows;
  requireFact(
    triggerPolicy.every((t) =>
      ["supabase_admin", "postgres"].includes(t.owner),
    ),
  );
  report.clean = true;
  return digest({ who, snapshot, triggerPolicy });
}
async function checkHistory(
  db: DB,
  contract: Awaited<ReturnType<typeof readProductionContract>>,
  n: number,
) {
  const h = (
    await db.query(
      "SELECT version,name,checksum FROM public.schema_migrations ORDER BY version",
    )
  ).rows;
  requireFact(
    h.length === n &&
      validateAppliedMigrations(contract.files, h).length === 25 - n &&
      h.every((r, i) => contract.files[i]?.version === r.version),
  );
}
async function verifyEmpty(
  db: DB,
  report: Report,
  contract: Awaited<ReturnType<typeof readProductionContract>>,
) {
  await checkHistory(db, contract, 25);
  await verifyProductionCatalog(db, contract.catalogs.staging);
  const tables = contract.catalogs.staging.tables! as {
    nspname: string;
    relname: string;
    relkind: string;
  }[];
  for (const t of tables) {
    if (
      t.relkind !== "r" ||
      ["schema_migrations", "environment_identity"].includes(t.relname)
    )
      continue;
    requireFact(
      ["public", "budograph_private"].includes(t.nspname) &&
        /^[a-z_]+$/.test(t.relname),
    );
    requireFact(
      (
        await db.query(
          `SELECT NOT EXISTS(SELECT FROM "${t.nspname}"."${t.relname}") AS empty`,
        )
      ).rows[0]?.empty === true,
    );
    report.emptyTables++;
  }
  requireFact(
    report.emptyTables === tables.filter((t) => t.relkind === "r").length - 2 &&
      report.emptyTables === 41,
  );
  const denied = (
    await db.query(`SELECT NOT EXISTS (
    SELECT FROM pg_catalog.pg_roles r CROSS JOIN pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname IN ('public','budograph_private') AND c.relkind IN ('r','p','v','m','f')
    AND pg_catalog.pg_get_userbyid(c.relowner)='budograph_migrator'
    AND r.rolname IN ('anon','authenticated','service_role','authenticator')
    AND (has_table_privilege(r.oid,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN')
         OR has_any_column_privilege(r.oid,c.oid,'SELECT,UPDATE,INSERT,REFERENCES'))
    ) AND NOT EXISTS (
    SELECT FROM pg_catalog.pg_roles r CROSS JOIN pg_catalog.pg_proc p
    WHERE pg_catalog.pg_get_userbyid(p.proowner)='budograph_migrator'
    AND r.rolname IN ('anon','authenticated','service_role','authenticator')
    AND has_function_privilege(r.oid,p.oid,'EXECUTE')
    ) AND NOT EXISTS (
      SELECT FROM pg_catalog.pg_auth_members m JOIN pg_catalog.pg_roles g ON g.oid=m.roleid
       WHERE g.rolname IN ('budograph_runtime','budograph_migrator') AND pg_get_userbyid(m.member)<>'postgres'
    ) AND (SELECT count(*)=1 FROM budograph_private.environment_identity)
    AND (SELECT count(*)=2 FROM pg_catalog.pg_roles WHERE
    NOT (rolsuper OR rolbypassrls OR rolreplication OR rolcreatedb OR rolcreaterole OR rolinherit)
    AND ((rolname='budograph_runtime' AND rolconnlimit=4 AND rolcanlogin)
    OR (rolname='budograph_migrator' AND NOT rolcanlogin))) ok`)
  ).rows[0];
  requireFact(denied?.ok === true);
  await db.query("SET LOCAL ROLE budograph_runtime");
  await verifyProductionDatabaseIdentity(db, STAGING_ID);
  report.runtimeSafe = true;
  await db.query("RESET ROLE");
}
const STAGING_ID = {
  environment: "staging" as const,
  projectRef: STAGING.projectRef,
  databaseId: STAGING.databaseId,
};
// PostgreSQL SCRAM-SHA-256 verifier for a random 256-bit lowercase hex secret.
// No plaintext runtime password in utility SQL or SQL parameters.
function verifier(password: string) {
  const salt = randomBytes(16),
    iterations = 4096;
  const salted = pbkdf2Sync(password, salt, iterations, 32, "sha256");
  try {
    const key = (label: string) =>
      createHmac("sha256", salted).update(label).digest();
    const stored = createHash("sha256")
      .update(key("Client Key"))
      .digest("base64");
    return (
      "SCRAM-SHA-256$" +
      iterations +
      ":" +
      salt.toString("base64") +
      "$" +
      stored +
      ":" +
      key("Server Key").toString("base64")
    );
  } finally {
    salted.fill(0);
  }
}

export type Action =
  | { mode: "inspect" | "verify" }
  | { mode: "apply"; snapshot: string; password: string; expiry: string };
export async function freshStaging(db: DB, action: Action, report: Report) {
  report.phase = "inputs";
  const contract = await readProductionContract(migrationsDirectory);
  requireFact(
    contract.manifest.contractVersion === 8 &&
      contract.files.length === 25 &&
      contract.profile.targetVersion === "0025",
  );
  const old = await pinnedMigrations();
  requireFact(old.every((t, i) => t.checksum === contract.files[i]?.checksum));
  const setup = await stagingFile("bootstrap.sql"),
    overlay = await stagingFile("identity-overlay.sql");
  await stagingFile("catalog-reference.json");
  await stagingFile("historical-manifest-16.json");
  await stagingFile("fresh-ca.pem");
  if (action.mode === "apply") {
    const expires = Date.parse(action.expiry);
    requireFact(
      /^[a-f0-9]{64}$/.test(action.snapshot) &&
        /^[a-f0-9]{64}$/.test(action.password) &&
        new Set(action.password).size >= 12 &&
        Number.isFinite(expires) &&
        new Date(expires).toISOString() === action.expiry &&
        expires > Date.now() + 86400000 &&
        expires <= Date.now() + 90 * 86400000,
    );
  }
  let transaction = false;
  async function rollback() {
    report.rollback = "unknown";
    requireFact((await db.query("ROLLBACK")).command === "ROLLBACK");
    report.rollback = "confirmed";
    transaction = false;
  }
  try {
    report.phase = "read-only";
    requireFact(
      (await db.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY"))
        .command === "BEGIN",
    );
    transaction = true;
    await facts(db, report, true);
    report.readOnly = true;
    if (action.mode === "verify") {
      report.phase = "verify-installed";
      await witnessInstalled(db, report);
      await db.query("SET LOCAL ROLE budograph_migrator");
      await verifyEmpty(db, report, contract);
      await facts(db, report, true);
      report.history = 25;
      await rollback();
      return;
    }
    report.phase = "inspect-empty";
    report.fingerprint = await inspectEmpty(db, report, true);
    await rollback();
    if (action.mode !== "apply") return;
    report.phase = "approved-snapshot";
    requireFact(action.snapshot === report.fingerprint);
    report.phase = "lock";
    requireFact(
      (await db.query("BEGIN ISOLATION LEVEL SERIALIZABLE READ WRITE"))
        .command === "BEGIN",
    );
    transaction = true;
    report.rollback = "not_attempted";
    await db.query(
      "SET LOCAL lock_timeout='3s'; SET LOCAL statement_timeout='10s'; SET LOCAL transaction_timeout='120s'",
    );
    requireFact(
      (
        await db.query(
          "SELECT pg_catalog.pg_try_advisory_xact_lock($1,$2) locked",
          [0x4255444f, 0x47524150],
        )
      ).rows[0]?.locked === true,
    );
    report.lock = true;
    report.phase = "locked-inspect";
    requireFact((await inspectEmpty(db, report, false)) === action.snapshot);
    report.phase = "bootstrap";
    await db.query(
      "SELECT set_config('budograph.verified_project_ref',$1,true),set_config('budograph.staging_database_id',$2,true)",
      [STAGING.projectRef, STAGING.databaseId],
    );
    await db.query(setup);
    await db.query("SET LOCAL ROLE budograph_migrator");
    await facts(db, report, false, "budograph_migrator");
    await db.query(createMetadataTable);
    for (const [i, t] of contract.files.entries()) {
      report.phase = t.version;
      await db.query("SET LOCAL search_path=public,pg_temp");
      await db.query(t.sql);
      requireFact(
        (
          await db.query(
            "INSERT INTO public.schema_migrations (version,name,checksum) VALUES ($1,$2,$3)",
            [t.version, t.name, t.checksum],
          )
        ).rowCount === 1,
      );
      await checkHistory(db, contract, i + 1);
      report.history = i + 1;
      if (t.version === "0016") {
        report.phase = "overlay";
        await verifyProductionCatalog(
          db,
          contract.migrationCatalogs["0016"]!.production,
        );
        await db.query(overlay);
        report.overlay = true;
      }
      const expected =
        t.version === "0025"
          ? contract.catalogs.staging
          : contract.migrationCatalogs[t.version]?.staging;
      if (i >= 15) requireFact(expected);
      const catalog = expected
        ? (await verifyProductionCatalog(db, expected)).catalogSha256
        : undefined;
      report.steps.push({
        version: t.version,
        checksum: t.checksum,
        ...(catalog ? { catalog } : {}),
      });
    }
    report.phase = "security";
    await verifyEmpty(db, report, contract);
    await facts(db, report, false);
    report.phase = "activate";
    const scram = verifier(action.password);
    await db.query(
      `ALTER ROLE budograph_runtime PASSWORD '${scram}' VALID UNTIL '${action.expiry}'`,
    );
    report.expiry = await expiry(db);
    requireFact(report.expiry === action.expiry);
    await facts(db, report, false);
    report.phase = "commit";
    report.commit = "unknown";
    requireFact((await db.query("COMMIT")).command === "COMMIT");
    transaction = false;
    report.commit = "confirmed";
  } finally {
    if (transaction && report.commit === "not_attempted") await rollback();
  }
}
async function expiry(db: DB) {
  const r = (
    await db.query(
      "SELECT rolvaliduntil AS expires FROM pg_catalog.pg_roles WHERE rolname='budograph_runtime' AND rolvaliduntil > now() AND rolvaliduntil <= now()+interval '90 days'",
    )
  ).rows[0];
  requireFact(r?.expires instanceof Date);
  return r.expires.toISOString();
}
async function witnessInstalled(db: DB, report: Report) {
  const w = await serverWitness(db);
  requireFact(hash(w.system_id) === STAGING.systemHash);
  report.server = true;
  report.providerTls = w.ssl === true;
  report.expiry = await expiry(db);
}
