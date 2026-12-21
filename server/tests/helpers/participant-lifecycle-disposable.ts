// SPDX-License-Identifier: GPL-3.0-only
// Positively identified task-owned local PG17 only; never application runtime.
import { readFile,realpath,appendFile } from "node:fs/promises";
import { resolve,sep } from "node:path";
import { createHash,randomUUID } from "node:crypto";
import pg,{type PoolClient} from "pg";
import { seedParticipation,programFixture,fixtureId } from "./participant-participation-disposable.ts";
import { prepareParticipation,type ParticipationSource,type LifecycleSource } from "../../src/participant-portal/native-validation.ts";
import { programFacts } from "../../src/participant-portal/public-config.ts";
import { createLifecycleRepository } from "../../src/participant-portal/lifecycle-repository.ts";
import { createSeminarService } from "../../src/seminar/service.ts";
import type { PortalConfig,RegistrationState } from "../../src/participant-portal/model.ts";
export {seedParticipation,programFixture,fixtureId};
const evidenceRoot=resolve("C:/NOIT/budograph-noit-2027/NOIT-03D-1B/owner-approved-27-path-resume-v3");
const archiveIdentity="6ae2465747d38647b156ad2465b16a3e463e88e4b22bd8e154333144c7b04ef4";
interface Profile {nonce:string;caseName:string;root:string;dataDirectory:string;port:number;database:string;host:string;systemIdentifier:string;databaseId:string;projectRef:string;caFile:string;ownerPassword:string;runtimePassword:string;stage:string;archiveSHA256:string}
export async function noteSensitive(...values:(string|null|undefined)[]){
 const controlPath=resolve(process.env.NOIT03B2C1_CONTROL??"");
 if(!inside(controlPath,resolve(evidenceRoot,"runtime")))throw new Error("Owned privacy control required.");
 const c=JSON.parse(await readFile(controlPath,"utf8")) as {runtimeRoot:string;privacyLedger:string};
 const path=resolve(c.privacyLedger??"");if(!inside(path,resolve(c.runtimeRoot,"private")))throw new Error("Owned private ledger required.");
 await appendFile(path,values.filter((v):v is string=>typeof v==="string"&&v.length>0).map(value=>JSON.stringify(value)+"\n").join(""));
}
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
export async function openLifecycleDisposable() {
  const controlPath=resolve(process.env.NOIT03B2C1_CONTROL??"");
  if(!inside(controlPath,resolve(evidenceRoot,"runtime"))||!samePath(await realpath(controlPath),controlPath))throw new Error("Owned lifecycle control required.");
  const control=JSON.parse(await readFile(controlPath,"utf8")) as {runtimeRoot:string;leaseFile:string;privacyLedger?:string};
  const runtimeRoot=resolve(control.runtimeRoot),leasePath=resolve(control.leaseFile??"");
  if(!inside(runtimeRoot,resolve(evidenceRoot,"runtime"))||!inside(leasePath,runtimeRoot)||!samePath(await realpath(leasePath),leasePath))throw new Error("Owned lifecycle lease required.");
  const lease=JSON.parse(await readFile(leasePath,"utf8")) as {task:string;profilePath:string;profileSHA256:string;root:string;dataDirectory:string;nonce:string;caseName:string;systemIdentifier:string;port:number;projectRef:string;databaseId:string};
  if(lease.task!=="BUDOGRAPH-NOIT-03D-1B")throw new Error("Wrong task lease.");
  const path=resolve(process.env.NOIT03B2C1_PROFILE??"");
  if(!samePath(path,lease.profilePath)||!samePath(await realpath(path),path)||createHash("sha256").update(await readFile(path)).digest("hex")!==lease.profileSHA256)throw new Error("Profile preimage mismatch.");
  const retained=resolve("C:/NOIT/budograph-noit-2027/NOIT-03D-1B/owner-approved-resume-v1/runtime/2d7aed53-ab2e-4cac-815c-97d9e9902276/pg17/77492021-0efe-4339-af26-c0d449739848/preflight/private/profile.json");
  if(!samePath(path,retained)&&(!inside(path,resolve(runtimeRoot,"pg17"))||!path.endsWith(sep+"private"+sep+"profile.json")))throw new Error("Profile outside exact owned cases.");
  const p=JSON.parse(await readFile(path,"utf8")) as Profile;
  if(p.archiveSHA256!==archiveIdentity||p.host!=="127.0.0.1"||p.database!=="postgres"||!Number.isInteger(p.port)||p.port<55000||p.port>=59000||
   p.port!==lease.port||p.nonce!==lease.nonce||p.caseName!==lease.caseName||p.systemIdentifier!==lease.systemIdentifier||!samePath(p.root,lease.root)||!samePath(p.dataDirectory,lease.dataDirectory)||
   p.projectRef!==lease.projectRef||p.databaseId!==lease.databaseId||!samePath(p.dataDirectory,resolve(p.root,"data"))||!inside(resolve(p.caFile),resolve(p.root))||
   !p.ownerPassword||!p.runtimePassword||!samePath(p.stage,"C:/NOIT/budograph-noit-2027/NOIT-03B2B-R1/evidence/tooling/pg17"))throw new Error("Physical case mismatch.");
  if(samePath(path,retained)&&(p.nonce!=="77492021-0efe-4339-af26-c0d449739848"||p.systemIdentifier!=="7720402742863000088"||p.port!==56156))throw new Error("Retained case identity mismatch.");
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
  const ca = await readFile(p.caFile, "utf8");
  const config = (user: string, password: string) => ({
    host: p.host, port: p.port, database: p.database, user, password,
    ssl: { ca, rejectUnauthorized: true }, max: 3, connectionTimeoutMillis: 4000,
    statement_timeout: 10000, query_timeout: 12000, idle_in_transaction_session_timeout: 15000,
    application_name: "NOIT03D1A/" + p.caseName,
  });
  const ownerPool = new pg.Pool(config("postgres", p.ownerPassword));
  const runtimePool = new pg.Pool(config("budograph_runtime", p.runtimePassword));
  const witnessPool = new pg.Pool({ ...config("postgres", p.ownerPassword), max: 1 });
  for (const pool of [ownerPool,runtimePool,witnessPool]) pool.on("error", () => {});
  async function physical(client: PoolClient) {
    const row = (await client.query<Record<string, unknown>>(`SELECT current_database() db,
      host(inet_server_addr()) host,inet_server_port() port,session_user session,
      current_setting('data_directory') directory,current_setting('server_version_num') version,
      current_setting('noit.run_nonce') nonce,current_setting('log_min_messages') logs,system_identifier::text identifier FROM pg_control_system()`)).rows[0];
    if (!row || row.db !== "postgres" || row.host !== "127.0.0.1" || row.port !== p.port ||
        row.session !== "postgres" || typeof row.directory !== "string" || !samePath(row.directory, p.dataDirectory) ||
        row.version !== "170012" || row.nonce !== p.nonce || row.identifier !== p.systemIdentifier || row.logs !== "panic")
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


export function manualSourceFixture(options:Parameters<typeof programFixture>[0]={}):ParticipationSource {
 const program=programFixture(options),event={id:fixtureId(1),name:"Synthetic seminar",version:1,start_date:"2027-02-13",end_date:"2027-02-13",timezone:"Europe/Sofia",archived_at:null,created_at:"2026-12-17T10:00:00.000Z",updated_at:"2026-12-17T10:00:00.000Z"};
 const config:PortalConfig={eventId:event.id,version:2,availability:"OPEN",attendanceMode:"MANUAL",block:{id:fixtureId(3),startAt:"2027-02-13T06:00:00.000Z",endAt:"2027-02-13T16:00:00.000Z",label:"Synthetic full block"},allowedGroupIds:program.groups.map(g=>g.id),disciplineKey:"aikido",fieldPolicy:{contactEmail:true,experienceText:true,preferredGroupId:true,personalEquipment:true}};
 const requests:RegistrationState[]=program.groups.flatMap((g,gi)=>Array.from({length:8},(_,n)=>({
  id:fixtureId(100+gi*60+n),eventId:event.id,version:3,workflow:"READY_FOR_CUTOVER" as const,
  pendingRevision:1,canonicalPersonId:null,lastDecision:"NONE" as const,suspectedDuplicate:false,
  review:{personId:fixtureId(300+gi*60+n),groupId:g.id,resolution:"NEW" as const,distinctPersonAcknowledged:false,requestRevision:1,configVersion:2,programRevision:1},
  revisions:[{revision:1,kind:"INITIAL" as const,baseParticipationVersion:null,createdAt:"2026-12-17T10:00:00.000Z",configVersionSeen:2,
   declaration:{displayName:"P"+String(gi*8+n+1).padStart(2,"0"),clubId:g.clubId!,blockId:config.block.id,adultAttestation:true as const,noticeVersion:2,preferredGroupId:g.id,contactEmail:null,experienceText:null,personalEquipment:[]}}]})));
 const facts=programFacts({id:event.id,name:event.name,startDate:event.start_date,endDate:event.end_date,timeZone:event.timezone,version:1,archived:false,registrationAvailable:true,programRevision:1,program});
 return {digest:"a".repeat(64),memberId:fixtureId(2),now:"2026-12-17T11:00:00.000Z",event,program,programRevision:1,tasks:[],links:[],
  portal:{source:{eventId:event.id,eventVersion:1,configVersion:2,requestEpoch:17,attendanceEpoch:1,programRevision:1,completeCollectionDigest:"a".repeat(64)},completeness:"COMPLETE",program:facts,config,requests,people:[],
   admissionContracts:requests.map(r=>({requestId:r.id,revision:1,contractId:fixtureId(4),currentContractId:fixtureId(4),admittedConfig:config}))}};
}


export function lifecycleSourceFixture(options:Parameters<typeof programFixture>[0]={}):LifecycleSource {
 const source=manualSourceFixture(options),candidate=prepareParticipation(source),programRevision=2;
 const program=candidate.program,facts=programFacts({id:source.event.id,name:source.event.name,startDate:source.event.start_date,endDate:source.event.end_date,timeZone:source.event.timezone,version:source.event.version,archived:false,registrationAvailable:true,programRevision,program});
 return {...source,program,programRevision,portal:{...source.portal,...candidate.data,program:facts,source:{...source.portal.source,configVersion:candidate.data.config.version,programRevision,requestEpoch:source.portal.source.requestEpoch+1,attendanceEpoch:source.portal.source.attendanceEpoch+1}},
  nativeGate:{state:"VALID",version:1,program_revision:2,attendance_epoch:source.portal.source.attendanceEpoch+1,event_version:1,contract_id:fixtureId(4),evaluation_id:fixtureId(5),last_conflict_id:null},
  nativeEvaluation:{outcome:"VALID",program_revision:2,attendance_epoch:2,source_digest:source.digest,native_digest:"b".repeat(64),sql_basis_digest:"c".repeat(64),blockers:[]},lastConflict:null,
  rootMeta:source.portal.requests.map(r=>({id:r.id,accessExpired:false,privacyExpiresAt:"2026-12-30T00:00:00.000Z"}))};
}
export type LifecycleDisposable=Awaited<ReturnType<typeof openLifecycleDisposable>>;
export async function readLifecycleSource(db:LifecycleDisposable,event:string,user:string){
 const source=await createLifecycleRepository(db.runtime).transaction(event,user,ctx=>ctx.source());
 for(const root of source.portal.requests)for(const rev of root.revisions)if(rev.declaration)await noteSensitive(rev.declaration.displayName,rev.declaration.contactEmail);
 return source;
}
export async function seedLifecycle(db:LifecycleDisposable,options:Parameters<typeof seedParticipation>[1]={}){
 const fixture=await seedParticipation(db,{...options,prepare:false});
 for(const e of fixture.entries)await noteSensitive(e.secret,e.code);
 const selections=fixture.entries.map(e=>({id:e.id,version:e.version,revision:e.revision}));
 const prepared=await fixture.service.management.preview(fixture.user,fixture.event,{action:"PREPARE",selection:{mode:"EXPLICIT",items:selections,filter:null,matchingIds:null},assignments:fixture.entries.map(e=>({id:e.id,groupId:e.groupId,distinctPersonAcknowledged:false}))});
 await noteSensitive(prepared.token);await fixture.service.management.review(fixture.user,fixture.event,{operationKey:randomUUID(),token:prepared.token,approvedIds:fixture.entries.map(e=>e.id)});
 const preview=await fixture.service.participation.preview(fixture.user,fixture.event,{});await noteSensitive(preview.token);
 const cutover=await fixture.service.participation.cutover(fixture.user,fixture.event,{operationKey:randomUUID(),token:preview.token,rosterCompleteAcknowledged:true,discrepanciesAcknowledged:true});
 return {...fixture,cutover,seminar:createSeminarService(db.runtime)};
}
