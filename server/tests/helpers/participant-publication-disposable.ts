// SPDX-License-Identifier: GPL-3.0-only
// Local synthetic PG17 only. Reuse 03D's restricted clients, physical witnesses and sanitized failures.
import { readFile, realpath } from "node:fs/promises";
import { resolve, sep, dirname, basename } from "node:path";
import { createHash, X509Certificate, randomUUID, randomBytes } from "node:crypto";
import pg, { type PoolClient } from "pg";
import { seedParticipation } from "./participant-participation-disposable.ts";

const archiveIdentity = "6ae2465747d38647b156ad2465b16a3e463e88e4b22bd8e154333144c7b04ef4";
interface Profile { nonce:string;caseName:string;root:string;dataDirectory:string;port:number;database:string;host:string;systemIdentifier:string;databaseId:string;projectRef:string;caFile:string;ownerPassword:string;runtimePassword:string;stage:string;archiveSHA256:string }
const inside = (p: string, root: string) => p.startsWith(root + sep);
const samePath = (a: string, b: string) => resolve(a).toLowerCase() === resolve(b).toLowerCase();
type QueryInput = string | { text: string; query_timeout?: number };
function failure(error: unknown): Error & { code?: string } {
  const e = error as { code?: unknown; message?: unknown; detail?: unknown; constraint?: unknown } | null;
  const code = e?.code;
  const safe = code === "P0021" && typeof e?.message === "string" && /^[A-Z_]{1,64}$/.test(e.message) &&
    typeof e.detail === "string" && /^(400|401|403|404|409|503)$/.test(e.detail);
  if (code !== "P0021" && typeof code === "string" && /^[A-Z0-9]{5}$/.test(code))
    console.error("Synthetic database diagnostic",code,typeof e?.constraint === "string" && /^[a-z0-9_]{1,100}$/.test(e.constraint) ? e.constraint : "no-constraint");
  return Object.assign(new Error(safe ? e.message as string : "Isolated PostgreSQL operation failed; details omitted."), {
    code: typeof code === "string" && /^[A-Z0-9]{5}$/.test(code) ? code : undefined,
    ...(safe ? { detail: e.detail as string } : {}),
  });
}

export async function openPublicationDisposable() {
  const file = resolve(process.env.NOIT04B_LEASE ?? "");
  const base = resolve("C:/NOIT/budograph-noit-2027/NOIT-04B");
  const task = resolve(dirname(file),"../.."), name = basename(dirname(file));
  if (!samePath(dirname(task),base) || !/^b-[a-f0-9]{12}$/.test(basename(task)) ||
      !/^(capture|fresh-(production|staging)|prefix(1[6-9]|2[0-4])-(production|staging)|integration[0-3])$/.test(name) ||
      !samePath(file,resolve(task,"runtime",name,"lease.json")) || !samePath(await realpath(file),file))
    throw new Error("Missing isolated 04B lease.");
  const bytes = await readFile(file);
  if (createHash("sha256").update(bytes).digest("hex") !== process.env.NOIT04B_LEASE_SHA256)
    throw new Error("Lease mismatch.");
  const lease = JSON.parse(bytes.toString()) as Profile & { task:string;profilePath:string;profileSHA256:string };
  const path = resolve(lease.profilePath);
  if (lease.task!=="BUDOGRAPH-NOIT-04B" || !/^[0-9a-f-]{36}$/.test(lease.nonce) || lease.caseName!==name ||
      !samePath(lease.root,resolve(dirname(file),"pg17",lease.nonce,name)) ||
      !samePath(path,resolve(lease.root,"private/profile.json")) || !samePath(await realpath(path),path))
    throw new Error("Profile ownership required.");
  const profile = await readFile(path);
  if (createHash("sha256").update(profile).digest("hex")!==lease.profileSHA256) throw new Error("Profile changed.");
  const p = JSON.parse(profile.toString()) as Profile;
  if (p.archiveSHA256!==archiveIdentity||p.host!=="127.0.0.1"||p.database!=="postgres"||!Number.isInteger(p.port)||p.port<55000||p.port>=59000||
   p.port!==lease.port||p.nonce!==lease.nonce||p.caseName!==lease.caseName||p.systemIdentifier!==lease.systemIdentifier||!samePath(p.root,lease.root)||!samePath(p.dataDirectory,lease.dataDirectory)||
   p.projectRef!==lease.projectRef||p.databaseId!==lease.databaseId||!samePath(p.dataDirectory,resolve(p.root,"data"))||!inside(resolve(p.caFile),resolve(p.root))||
   !p.ownerPassword||!p.runtimePassword||!samePath(p.stage,"C:/NOIT/budograph-noit-2027/NOIT-03B2B-R1/evidence/tooling/pg17"))throw new Error("Physical case mismatch.");
  const preparation={priorR1:"C:/NOIT/budograph-noit-2027/NOIT-03B2B-R1/evidence",pgStage:p.stage};
  const staged = JSON.parse(await readFile(resolve(preparation.priorR1, "staged-toolchain.json"), "utf8")) as {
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
  const tls = resolve(p.root,"tls");
  if (!samePath(await realpath(tls),tls) || !samePath(p.caFile,resolve(tls,"ca.crt")) ||
      !samePath(await realpath(p.dataDirectory),p.dataDirectory)) throw new Error("TLS or data path changed.");
  for (const n of ["ca.crt","client.crt","client.key","server.crt"]) {
    if (!samePath(await realpath(resolve(tls,n)),resolve(tls,n))) throw new Error("Unexpected TLS link.");
  }
  const ca = await readFile(p.caFile,"utf8"), cert = await readFile(resolve(tls,"client.crt"),"utf8");
  const root = new X509Certificate(ca), server = new X509Certificate(await readFile(resolve(tls,"server.crt")));
  for (const certificate of [root, server, new X509Certificate(cert)]) {
    if (!certificate.verify(root.publicKey) || Date.parse(certificate.validFrom)>Date.now() ||
        Date.parse(certificate.validTo)<=Date.now()) throw new Error("Certificate invalid.");
  }
  if (!server.checkIP("127.0.0.1")) throw new Error("Unexpected server identity.");
  const key = await readFile(resolve(tls,"client.key"));
  const pid = (await readFile(resolve(p.dataDirectory,"postmaster.pid"),"utf8")).split(/\r?\n/);
  const witness = JSON.parse(await readFile(resolve(dirname(file),"os-before-first-sql.json"),"utf8"));
  if (!witness.owner || String(witness.pid)!==pid[0] || !samePath(pid[1]!,p.dataDirectory) ||
    Number(pid[3])!==p.port || witness.identifier!==p.systemIdentifier || witness.nonce!==p.nonce)
    throw new Error("Process identity changed.");
  const config = (user: string, password: string) => ({
    host: p.host, port: p.port, database: p.database, user, password,
    ssl: { ca, cert, key, rejectUnauthorized: true }, max: 3, connectionTimeoutMillis: 4000,
    statement_timeout: 10000, query_timeout: 12000, idle_in_transaction_session_timeout: 15000,
    application_name: "NOIT04B/" + p.caseName,
  });
  const ownerPool = new pg.Pool(config("postgres", p.ownerPassword));
  const runtimePool = new pg.Pool(config("budograph_runtime", p.runtimePassword));
  const witnessPool = new pg.Pool({ ...config("postgres", p.ownerPassword), max: 1 });
  for (const pool of [ownerPool,runtimePool,witnessPool]) pool.on("error", () => {});
  async function physical(client: PoolClient) {
    const row = (await client.query<Record<string, unknown>>(`SELECT current_database() db,
      host(inet_server_addr()) host,inet_server_port() port,session_user session,
      current_setting('data_directory') directory,current_setting('server_version_num') version,
      current_setting('noit.run_nonce') nonce,current_setting('log_min_messages') logs,system_identifier::text identifier,(SELECT ssl AND client_dn IS NOT NULL FROM pg_stat_ssl WHERE pid=pg_backend_pid()) AS tls FROM pg_control_system()`)).rows[0];
    if (!row || row.db !== "postgres" || row.host !== "127.0.0.1" || row.port !== p.port ||
        row.session !== "postgres" || typeof row.directory !== "string" || !samePath(row.directory, p.dataDirectory) ||
        row.version !== "170012" || row.nonce !== p.nonce || row.identifier !== p.systemIdentifier || row.logs !== "panic" || row.tls !== true)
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



export type PublicationDatabase = Awaited<ReturnType<typeof openPublicationDisposable>>;
export async function seedPublication(db:PublicationDatabase, options:Parameters<typeof seedParticipation>[1]={}) {
  const f = await seedParticipation(db,options);
  const u = { ...f.user, sessionId: randomUUID() };
  const c = await db.migrator.connect();
  try {
    await c.query('INSERT INTO public.session(id,"userId",token,"updatedAt","expiresAt") VALUES($1,$2,$3,clock_timestamp(),clock_timestamp()+interval \'1 hour\')',
      [u.sessionId,u.id,randomBytes(32).toString("hex")]);
  } finally { c.release(); }
  const preview = await f.service.participation.preview(u,f.event,{});
  await f.service.participation.cutover(u,f.event,{operationKey:randomUUID(),token:preview.token,
    rosterCompleteAcknowledged:true,discrepanciesAcknowledged:true});
  return { ...f,user:u };
}
