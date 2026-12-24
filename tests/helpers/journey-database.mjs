// SPDX-License-Identifier: GPL-3.0-only
// Only the Windows runner may provision the disposable loopback PG17 fixture.
// No externally supplied connection URL, application URL, session or participant.
import { boundDatabaseQueue } from "../../server/src/db/lease.ts";
import assert from "node:assert/strict";
import { readFileSync, realpathSync } from "node:fs";
import { resolve, join } from "node:path";
import { createHash, X509Certificate } from "node:crypto";
import { checkServerIdentity } from "node:tls";
import pg from "pg";
import { guardProductionDatabasePool } from "../../server/src/db/identity.ts";
import { verifyProductionSchema } from "../../server/src/db/production-schema.ts";
import { runProductionMigrations } from "../../server/src/db/production-migrations.ts";

import { provisionStaging, testIdentity } from "./journey-staging.mjs";
export const host = "127.0.0.1";
const dir = resolve("server/migrations");
export const files = resolve("..", "tools");
export const read = (file) => {
  assert.equal(realpathSync(file), file);
  return readFileSync(file, "utf8");
};
export const hash = (b) => createHash("sha256").update(b).digest("hex");
export const digest = (f) => hash(readFileSync(f));
const credential = /^[a-zA-Z0-9+/]{43}=$/;
export function caseDir() {
  const name = process.env.PH01_CASE;
  assert.match(name ?? "", /^journey-[a-f0-9]{12}$/);
  assert.equal(realpathSync("."), resolve("..", "app"));
  const folder = resolve("../clusters", name);
  assert.equal(realpathSync(folder), folder);
  return folder;
}
export function localTarget() {
  for (const n of Object.keys(process.env))
    assert(
      !/^(?:PG|DATABASE_|RENDER|SUPABASE|VITE_|BUDOGRAPH_|NODE_OPTIONS|NODE_TLS|NODE_EXTRA_CA|RESEND|BETTER_AUTH)/i.test(
        n,
      ),
    );
  const base = caseDir();
  const file = join(base, "os-before-first-sql.json");
  assert.equal(digest(file), process.env.PH01_OS_SHA);
  const os = JSON.parse(read(file));
  assert.match(os.nonce, /^[a-f0-9-]{36}$/);
  const name = process.env.PH01_CASE;
  const root = join(base, "pg17", os.nonce, name);
  const profile = join(root, "private", "profile.json");
  assert.equal(digest(profile), process.env.PH01_PROFILE_SHA);
  const p = JSON.parse(read(profile));
  const stage = resolve(
    "C:/NOIT/budograph-noit-2027/NOIT-03B2B-R1/evidence/tooling/pg17",
  );
  assert(
    p.root === root &&
      p.nonce === os.nonce &&
      p.caseName === name &&
      p.stage === stage &&
      p.database === "postgres",
  );
  assert(
    p.host === host &&
      p.port >= 55000 &&
      p.port < 59000 &&
      Number.isInteger(p.port) &&
      p.projectRef === "local-" + name,
  );
  assert(
    os.owner &&
      os.exe === join(stage, "pgsql", "bin", "postgres.exe") &&
      os.identifier === p.systemIdentifier &&
      os.host === host &&
      os.port === p.port &&
      p.dataDirectory === join(root, "data") &&
      os.data === p.dataDirectory,
  );
  assert.match(p.databaseId, /^[a-f0-9-]{36}$/);
  assert(
    credential.test(p.runtimePassword) &&
      credential.test(p.ownerPassword) &&
      p.runtimePassword !== p.ownerPassword,
  );
  const pid = read(join(p.dataDirectory, "postmaster.pid")).split(/\r?\n/);
  assert.equal(pid[0], String(os.pid));
  assert.equal(resolve(pid[1]), p.dataDirectory);
  assert.equal(Number(pid[3]), p.port);
  const pem = (n) => read(join(root, "tls", n));
  const ca = pem("ca.crt"),
    cert = pem("client.crt"),
    rootCert = new X509Certificate(ca);
  const server = new X509Certificate(pem("server.crt"));
  for (const c of [rootCert, server, new X509Certificate(cert)])
    assert(
      c.verify(rootCert.publicKey) &&
        Date.parse(c.validFrom) <= Date.now() &&
        Date.now() < Date.parse(c.validTo),
    );
  assert.equal(server.checkIP(host), host);
  const web = new X509Certificate(pem("web.crt"));
  assert(
    web.checkIP(host) === host &&
      web.verify(web.publicKey) &&
      Date.parse(web.validFrom) <= Date.now() &&
      Date.now() < Date.parse(web.validTo),
  );
  const pin = createHash("sha256")
    .update(web.publicKey.export({ format: "der", type: "spki" }))
    .digest("base64");
  const target = {
    host,
    port: p.port,
    nonce: p.nonce,
    certificate: server.fingerprint256,
    identity: {
      databaseId: p.databaseId,
      projectRef: p.projectRef,
      environment: "production",
    },
    caFile: join(root, "tls", "ca.crt"),
    ca,
    cert,
    key: pem("client.key"),
    runtimePassword: p.runtimePassword,
  };
  return {
    target,
    web: { cert: pem("web.crt"), key: pem("web.key") },
    pin,
    profile: p,
  };
}

// Check the physical connection inside the actual pg Pool. The local canonical
// fresh schema uses the 'production' catalogue profile (0015), never a hosted DB.
function poolFor(t, owner = null) {
  assert(
    t.host === host &&
      Number.isInteger(t.port) &&
      t.port >= 55000 &&
      t.port < 59000,
  );
  assert.equal(t.identity.projectRef, "local-" + process.env.PH01_CASE);
  const user = owner ? "postgres" : "budograph_runtime";
  const db = new pg.Pool({
    host,
    port: t.port,
    database: "postgres",
    user,
    password: owner?.ownerPassword ?? t.runtimePassword,
    ssl: {
      ca: t.ca,
      cert: t.cert,
      key: t.key,
      rejectUnauthorized: true,
      checkServerIdentity: (_, peer) => {
        if (peer.fingerprint256 !== t.certificate)
          return Error("PG peer identity mismatch");
        return checkServerIdentity(host, peer);
      },
    },
    max: owner ? 1 : 3,
    connectionTimeoutMillis: 5000,
    ...(owner
      ? { statement_timeout: 12000 }
      : {
          idleTimeoutMillis: 30000,
          statement_timeout: 10000,
          query_timeout: 12000,
        }),
    idle_in_transaction_session_timeout: 15000,
    application_name: "BudoGraph-PORTAL-HOSTED-04",
    async onConnect(client) {
      const result =
        await client.query(`SELECT current_database() db, current_user role, session_user actor,
       host(inet_server_addr()) ip, inet_server_port() port, current_setting('noit.run_nonce') nonce,
       current_setting('server_version_num') version,
       (SELECT ssl AND client_dn IS NOT NULL FROM pg_stat_ssl WHERE pid=pg_backend_pid()) ssl`);
      assert.deepEqual(result.rows, [
        {
          db: "postgres",
          role: user,
          actor: user,
          ip: host,
          port: t.port,
          nonce: t.nonce,
          version: "170012",
          ssl: true,
        },
      ]);
      if (owner) {
        const witness = (
          await client.query(`SELECT current_setting('data_directory') folder, current_setting('log_min_messages') logs,
          system_identifier::text identifier FROM pg_control_system()`)
        ).rows[0];
        assert(
          resolve(witness.folder) === owner.dataDirectory &&
            witness.logs === "panic" &&
            witness.identifier === owner.systemIdentifier,
        );
        await client.query("SET ROLE budograph_migrator");
      }
    },
  });
  if (!owner) boundDatabaseQueue(db, 64);
  if (!owner)
    guardProductionDatabasePool(
      db,
      t.stagingCatalog ? testIdentity : t.identity,
    );
  return db;
}
export async function runtime(target) {
  const pool = poolFor(target);
  try {
    assert.deepEqual(
      await verifyProductionSchema(
        pool,
        dir,
        target.stagingCatalog ? "staging" : target.identity.environment,
      ),
      { recognized: 25, applied: 25 },
    );
    return pool;
  } catch (e) {
    await pool.end();
    throw e;
  }
}
export async function provision(local, check) {
  const { profile, target } = local;
  const pool = poolFor(target, profile);
  try {
    if (target.stagingCatalog) await provisionStaging(pool, dir, target, check);
    else {
      const result = await runProductionMigrations(pool, dir, "fresh");
      check(
        "DB.fresh-25",
        result.applied === 25 && result.alreadyApplied === 0,
      );
      // The unseeded singleton is required for the unmodified runtime lease guard.
      await pool.query(
        "insert into budograph_private.environment_identity(database_id,environment,project_ref) values ($1,$2,$3)",
        [
          target.identity.databaseId,
          target.identity.environment,
          target.identity.projectRef,
        ],
      );
    }
    const history = (
      await pool.query(
        "select version,name,checksum from public.schema_migrations order by version",
      )
    ).rows;
    const pins = JSON.parse(read(join(files, "pins.json")));
    check(
      "DB.history",
      history.length === 25 &&
        history.every(
          ({ version, name, checksum }, i) =>
            version === String(i + 1).padStart(4, "0") &&
            name.startsWith(version + "_") &&
            pins.some(
              (x) =>
                x.path === "server/migrations/" + name && x.sha256 === checksum,
            ) &&
            digest(join(dir, name)) === checksum,
        ),
    );
    const guards = async () =>
      (
        await pool.query(`select oid::text id,xmin::text generation,tgenabled,current_setting('session_replication_role') mode
      from pg_trigger where not tgisinternal and tgrelid in(select c.oid from pg_class c join pg_namespace n on c.relnamespace=n.oid where n.nspname in ('public','budograph_private')) order by oid`)
      ).rows;
    const first = await guards();
    check(
      "DB.guard-before",
      first.length >= 2 &&
        first.every((g) => g.tgenabled === "O" && g.mode === "origin"),
    );
    // From here the independent witness is read-only. Domain changes all go through HTTP.
    await pool.query("SET default_transaction_read_only=on");
    const rows = async (text, values = []) => {
      assert(/^\s*SELECT\b/i.test(text));
      const c = await pool.connect();
      try {
        await c.query("BEGIN READ ONLY");
        const result = await c.query(text, values);
        return result.rows;
      } finally {
        try {
          await c.query("ROLLBACK");
        } finally {
          c.release();
        }
      }
    };
    return {
      rows,
      one: async (...a) => {
        const r = await rows(...a);
        assert.equal(r.length, 1);
        return r[0];
      },
      async verify() {
        check(
          "DB.guard-after",
          JSON.stringify(first) === JSON.stringify(await guards()),
          { guardCount: first.length },
        );
        const db = await runtime(target);
        await db.end();
        check("DB.final-identity-catalog-25", true);
      },
      close: () => pool.end(),
    };
  } catch (e) {
    await pool.end();
    throw e;
  }
}
