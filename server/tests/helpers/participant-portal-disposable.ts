// SPDX-License-Identifier: GPL-3.0-only
// Opt-in synthetic acceptance only; never imported by application runtime.
import { readFile, realpath } from "node:fs/promises";
import { resolve, sep } from "node:path";
import { createHash } from "node:crypto";
import pg, { type PoolClient } from "pg";

const evidenceRoot = resolve("C:/NOIT/budograph-noit-2027/NOIT-03B2B/evidence");
const archiveIdentity = "6ae2465747d38647b156ad2465b16a3e463e88e4b22bd8e154333144c7b04ef4";
interface Profile {
  nonce: string; caseName: string; root: string; dataDirectory: string; port: number;
  database: string; host: string; systemIdentifier: string; databaseId: string; projectRef: string;
  caFile: string; ownerPassword: string; runtimePassword: string; stage: string; archiveSHA256: string;
}
const inside = (p: string, root: string) => p.startsWith(root + sep);
const samePath = (a: string, b: string) => resolve(a).toLowerCase() === resolve(b).toLowerCase();
type QueryInput = string | { text: string; query_timeout?: number };
function failure(error: unknown): Error & { code?: string } {
  const code = (error as { code?: unknown } | null)?.code;
  return Object.assign(new Error("Isolated PostgreSQL operation failed; details omitted."), {
    code: typeof code === "string" && /^[A-Z0-9]{5}$/.test(code) ? code : undefined,
  });
}
export async function openDisposable() {
  const path = resolve(process.env.NOIT03B2B_PROFILE ?? "");
  if (!inside(path, resolve(evidenceRoot, "pg17")) || !path.endsWith(sep + "private" + sep + "profile.json") ||
      !samePath(await realpath(path), path)) throw new Error("Explicit owned disposable profile required.");
  const p = JSON.parse(await readFile(path, "utf8")) as Profile;
  if (p.archiveSHA256 !== archiveIdentity || p.host !== "127.0.0.1" || p.database !== "postgres" ||
      !Number.isInteger(p.port) || p.port < 55000 || p.port >= 59000 ||
      !/^[a-f0-9-]{36}$/.test(p.nonce) || !/^[a-z][a-z0-9-]{0,40}$/.test(p.caseName) ||
      !samePath(p.root, resolve(evidenceRoot, "pg17", p.nonce, p.caseName)) ||
      !samePath(p.dataDirectory, resolve(p.root, "data")) || !inside(resolve(p.caFile), resolve(p.root)) ||
      !samePath(p.stage, resolve(evidenceRoot, "tooling/pg17")) ||
      !/^[0-9]+$/.test(p.systemIdentifier) || !/^[a-f0-9-]{36}$/.test(p.databaseId) ||
      p.projectRef !== "noit03b2b-" + p.caseName || !p.ownerPassword || !p.runtimePassword)
    throw new Error("Disposable profile identity mismatch.");
  const staged = JSON.parse(await readFile(resolve(evidenceRoot, "staged-toolchain.json"), "utf8")) as {
    archiveSHA256: string; allFilesVerified: number; inventory: { path: string; sha256: string }[];
  };
  if (staged.archiveSHA256 !== archiveIdentity || staged.allFilesVerified !== 20657) throw new Error("Staged archive mismatch.");
  const needed = ["postgres.exe","initdb.exe","pg_ctl.exe","pg_controldata.exe","psql.exe",
    "libpq.dll","libssl-3-x64.dll","libcrypto-3-x64.dll","libintl-9.dll","libiconv-2.dll",
    "icuuc67.dll","icuin67.dll","icudt67.dll","liblz4.dll","libzstd.dll","libxml2.dll","zlib1.dll"];
  for (const name of needed) {
    const rel = "pgsql/bin/" + name, expected = staged.inventory.find(x => x.path === rel);
    const file = resolve(p.stage, rel);
    if (!expected || !samePath(await realpath(file), file) ||
        createHash("sha256").update(await readFile(file)).digest("hex") !== expected.sha256)
      throw new Error("Disposable executable/support identity mismatch.");
  }
  const ca = await readFile(p.caFile, "utf8");
  const config = (user: string, password: string) => ({
    host: p.host, port: p.port, database: p.database, user, password,
    ssl: { ca, rejectUnauthorized: true }, max: 3, connectionTimeoutMillis: 4000,
    statement_timeout: 10000, query_timeout: 12000, idle_in_transaction_session_timeout: 15000,
    application_name: "NOIT03B2B/" + p.caseName,
  });
  const ownerPool = new pg.Pool(config("postgres", p.ownerPassword));
  const runtimePool = new pg.Pool(config("budograph_runtime", p.runtimePassword));
  const witnessPool = new pg.Pool({ ...config("postgres", p.ownerPassword), max: 1 });
  for (const pool of [ownerPool,runtimePool,witnessPool]) pool.on("error", () => {});
  async function physical(client: PoolClient) {
    const row = (await client.query<Record<string, unknown>>(`SELECT current_database() db,
      host(inet_server_addr()) host,inet_server_port() port,session_user session,
      current_setting('data_directory') directory,current_setting('server_version_num') version,
      current_setting('noit.run_nonce') nonce,system_identifier::text identifier FROM pg_control_system()`)).rows[0];
    if (!row || row.db !== "postgres" || row.host !== "127.0.0.1" || row.port !== p.port ||
        row.session !== "postgres" || typeof row.directory !== "string" || !samePath(row.directory, p.dataDirectory) ||
        row.version !== "170012" || row.nonce !== p.nonce || row.identifier !== p.systemIdentifier)
      throw new Error("Actual pinned cluster witness mismatch.");
  }
  async function connect(runtime: boolean): Promise<PoolClient> {
    const client = await (runtime ? runtimePool : ownerPool).connect();
    try {
      if (!runtime) {
        await client.query("RESET ROLE"); await physical(client);
        await client.query("SET ROLE budograph_migrator");
      }
      async function witness() {
        if (runtime) {
          const row = (await client.query<Record<string, unknown>>(`SELECT pg_backend_pid() pid,
            current_database() db,host(inet_server_addr()) host,inet_server_port() port,
            current_user role,session_user session,current_setting('noit.run_nonce') nonce`)).rows[0];
          if (!row || row.db !== "postgres" || row.host !== p.host || row.port !== p.port ||
              row.role !== "budograph_runtime" || row.session !== "budograph_runtime" || row.nonce !== p.nonce)
            throw new Error("Restricted runtime lease witness mismatch.");
          const sidecar = await witnessPool.connect();
          try {
            await physical(sidecar);
            const activity = (await sidecar.query<Record<string, unknown>>(
              "SELECT datname,usename,host(client_addr) host FROM pg_stat_activity WHERE pid=$1", [row.pid])).rows[0];
            if (!activity || activity.datname !== "postgres" || activity.usename !== "budograph_runtime" || activity.host !== p.host)
              throw new Error("Runtime lease not found in the witnessed physical cluster.");
          } finally { sidecar.release(); }
        } else {
          const role = (await client.query<{ role: string }>("SELECT current_user role")).rows[0]!.role;
          if (!["postgres","budograph_migrator","budograph_runtime","anon","authenticated","service_role"].includes(role))
            throw new Error("Unexpected test lease role.");
          await client.query("RESET ROLE"); await physical(client);
          await client.query("SET ROLE " + role); // Fixed internal role allowlist above.
        }
      }
      await witness();
      const wrapped = {
        async query(input: QueryInput, values?: unknown[]) {
          const text = typeof input === "string" ? input : input.text;
          try {
            // An aborted transaction can only roll back this already witnessed lease.
            if (!/^\s*ROLLBACK\b/i.test(text)) await witness();
            return typeof input === "string" ? await client.query<Record<string, unknown>>(input, values) :
              await client.query<Record<string, unknown>>(input);
          } catch (error) { throw failure(error); }
        },
        on: client.on.bind(client), removeListener: client.removeListener.bind(client),
        release: client.release.bind(client),
      };
      return wrapped as unknown as PoolClient;
    } catch (error) { client.release(true); throw failure(error); }
  }
  return {
    migrator: { connect: () => connect(false) } as unknown as Pick<pg.Pool, "connect">,
    runtime: { connect: () => connect(true) } as unknown as Pick<pg.Pool, "connect">,
    profile: { nonce: p.nonce, caseName: p.caseName, port: p.port, root: p.root,
      dataDirectory: p.dataDirectory, systemIdentifier: p.systemIdentifier },
    identity: { databaseId: p.databaseId, projectRef: p.projectRef, environment: "production" as const },
    async close() { await Promise.all([ownerPool.end(),runtimePool.end(),witnessPool.end()]); },
  };
}

