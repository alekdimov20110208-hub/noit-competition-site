// SPDX-License-Identifier: GPL-3.0-only
// Owned synthetic PG17 only. Never imported by application runtime.
import { readFile, realpath } from "node:fs/promises";
import { resolve, sep,basename } from "node:path";
import { createHash,randomUUID,randomBytes } from "node:crypto";
import pg, { type PoolClient } from "pg";
import { emptyProgram,type Program } from "../../src/seminar/model.ts";
import { createParticipantPortalService } from "../../src/participant-portal/service.ts";
const evidenceRoot=resolve("C:/NOIT/budograph-noit-2027/NOIT-03D-1A/evidence");
const archiveIdentity="6ae2465747d38647b156ad2465b16a3e463e88e4b22bd8e154333144c7b04ef4";
interface Profile { nonce:string;caseName:string;root:string;dataDirectory:string;port:number;database:string;host:string;systemIdentifier:string;databaseId:string;projectRef:string;caFile:string;ownerPassword:string;runtimePassword:string;stage:string;archiveSHA256:string }
export type ParticipationDisposable=Awaited<ReturnType<typeof openDisposable>>;
export const fixtureId=(n:number)=>"00000000-0000-4000-8000-"+n.toString(16).padStart(12,"0");
export function programFixture(options:{single?:boolean;manual?:number;supply?:number;reservation?:number;capacity?:number}={}):Program {
 const groups=options.single?[fixtureId(20)]:[fixtureId(20),fixtureId(21)];
 const availability=[{startLocal:"2027-02-13T08:00",endLocal:"2027-02-13T18:00",state:"available" as const}];
 const p:Program={...emptyProgram(),
  clubs:groups.map((_,i)=>({id:fixtureId(10+i),label:"Synthetic club "+i,confirmation:"confirmed"})),
  groups:groups.map((id,i)=>({id,label:"Synthetic group "+i,expectedHeadcount:options.manual??8,clubId:fixtureId(10+i),compositionConfirmed:true})),
  instructors:[0,1,2].map(i=>({id:fixtureId(30+i),label:"Synthetic instructor "+i,practiceTypes:["tai-jutsu","jo","bokken"],groupIds:groups,capabilityConfirmed:true,availability:structuredClone(availability)})),
  zones:groups.map((_,i)=>({id:fixtureId(40+i),label:"Synthetic zone "+i,configuredCapacity:options.capacity??8,availability:structuredClone(availability)})),
  equipmentPools:[{id:fixtureId(50),label:"Synthetic shared stock",equipmentType:"jo",totalUnits:options.supply??16,unavailableUnits:0}],
  policy:{setupMinutes:0,instructorBreakMinutes:15,groupBreakMinutes:15,zoneTurnaroundMinutes:15,equipmentTurnaroundMinutes:15},
  sessions:[]};
 const times=[["09:00","10:00"],["10:30","11:30"],["13:00","14:00"]];
 const teachers=[[0,1],[2,0],[1,2]];
 for(let slot=0;slot<3;slot++)for(let g=0;g<groups.length;g++)p.sessions.push({
  id:fixtureId(60+slot*2+g),title:"Synthetic session",practiceType:slot===0?"jo":"tai-jutsu",
  startLocal:"2027-02-13T"+times[slot]![0],endLocal:"2027-02-13T"+times[slot]![1],
  instructorId:fixtureId(30+teachers[slot]![g]!),groupIds:[groups[g]!],zoneId:fixtureId(40+g),
  equipment:slot===0?[{poolId:fixtureId(50),quantity:options.reservation??8}]:[],assignmentConfirmed:true});
 return p;
}
export async function seedParticipation(db:ParticipationDisposable,options:Parameters<typeof programFixture>[0]&{people?:number;prepare?:boolean;oldNotice?:boolean;closedForConflict?:boolean}={}){
 const event=randomUUID(),member=randomUUID(),block=randomUUID(),userId="synthetic-"+randomUUID();
 const user={id:userId,name:"Synthetic organizer",email:userId+"@example.invalid"};
 const program=programFixture(options),task=randomUUID();
 const c=await db.migrator.connect();
 try{
  await c.query("BEGIN");
  await c.query('INSERT INTO public."user"(id,name,email,"emailVerified",active,"createdAt","updatedAt") VALUES($1,$2,$3,true,true,clock_timestamp(),clock_timestamp())',[user.id,user.name,user.email]);
  await c.query("INSERT INTO public.event(id,name,start_date,end_date,timezone,owner_user_id) VALUES($1,'Synthetic seminar','2027-02-13','2027-02-13','Europe/Sofia',$2)",[event,user.id]);
  await c.query("INSERT INTO public.event_member(id,event_id,user_id,access_role,operational_role) VALUES($1,$2,$3,'ORGANIZER','Synthetic fixture')",[member,event,user.id]);
  await c.query("INSERT INTO public.seminar_program(event_id,document) VALUES($1,$2::jsonb)",[event,JSON.stringify(program)]);
  await c.query("INSERT INTO public.task(id,event_id,title,deadline,created_by,updated_by) VALUES($1,$2,'Synthetic retained task','2027-02-13',$3,$3)",[task,event,member]);
  await c.query("COMMIT");
 }catch(e){await c.query("ROLLBACK");throw e;}finally{c.release();}
 const optionsForService={publicAppUrl:"https://127.0.0.1:55602",hmacKey:randomBytes(32).toString("base64"),trustedNetwork:true};
 const service=createParticipantPortalService(db.runtime,optionsForService);
 const configured=await service.configure(user,event,{expectedConfigVersion:null,expectedEventVersion:1,expectedProgramRevision:1,
  config:{block:{id:block,startAt:"2027-02-13T06:00:00.000Z",endAt:"2027-02-13T16:00:00.000Z",label:"Synthetic full block"},
   allowedGroupIds:program.groups.map(g=>g.id),disciplineKey:"aikido",fieldPolicy:{contactEmail:true,experienceText:true,preferredGroupId:true,personalEquipment:true}},
  groupDisplay:program.groups.map(g=>({groupId:g.id,publicName:g.label,description:null,eligibilityText:null})),
  publicInfo:{place:"Synthetic hall",disciplineLabel:"Aikido",noticeText:"Synthetic local development only."},operationKey:randomUUID()});
 // A negative legacy snapshot can be built from a saved CLOSED config.
 // No portal request or prepared decision may be seeded in that mode.
 if(options.closedForConflict && (options.people!==0 || options.prepare!==false || options.oldNotice || configured.availability!=="CLOSED"))
   throw new Error("Conflict fixture requires an empty, closed configuration");
 let opened=options.closedForConflict?configured:await service.setAvailability(user,event,{expectedConfigVersion:1,availability:"OPEN",operationKey:randomUUID()});
 const entries:{id:string;secret:string;code:string;groupId:string;clubId:string;revision:number;version:number}[]=[];
 for(let g=0;g<program.groups.length;g++)for(let n=0;n<(options.people??8);n++){
  const start=await service.start(event,{expectedConfigVersion:opened.configVersion},"192.0.2."+(10+g*60+n));
  const group=program.groups[g]!;
  await service.submit(event,start.sessionSecret,{expectedRequestVersion:start.body.requestVersion,expectedConfigVersion:opened.configVersion,
   declaration:{displayName:"Private synthetic "+randomUUID(),clubId:group.clubId,blockId:block,adultAttestation:true,noticeVersion:opened.configVersion,
    preferredGroupId:group.id,contactEmail:null,experienceText:null,personalEquipment:[]},privateCodeSaved:true,operationKey:randomUUID()});
  const self=await service.self(event,start.sessionSecret);
  entries.push({id:start.body.requestId,secret:start.sessionSecret,code:start.body.privateCode,groupId:group.id,clubId:group.clubId!,revision:1,version:self.requestVersion});
 }
 if(options.oldNotice){
  const paused=await service.setAvailability(user,event,{expectedConfigVersion:opened.configVersion,availability:"PAUSED",operationKey:randomUUID()});
  opened=await service.setAvailability(user,event,{expectedConfigVersion:paused.configVersion,availability:"OPEN",operationKey:randomUUID()});
 }
 async function prepare(entriesToPrepare=entries){
  const preview=await service.management.preview(user,event,{action:"PREPARE",selection:{mode:"EXPLICIT",items:entriesToPrepare.map(x=>({id:x.id,version:x.version,revision:x.revision})),filter:null,matchingIds:null},assignments:entriesToPrepare.map(x=>({id:x.id,groupId:x.groupId,distinctPersonAcknowledged:false}))});
  const receipt=await service.management.review(user,event,{operationKey:randomUUID(),token:preview.token,approvedIds:entriesToPrepare.map(x=>x.id)});
  return receipt;
 }
 if(options.prepare!==false)await prepare();
 return {event,member,user,block,task,program,service,entries,opened,optionsForService,prepare};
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
export async function openDisposable() {
  const preparation = JSON.parse(await readFile(resolve(evidenceRoot, "preflight.json"), "utf8")) as {
    runtimeRoot: string; pgStage: string; runNonce: string; priorR1: string;
  };
  const controlPath=resolve(process.env.NOIT03B2C1_CONTROL??"");
  if(!inside(controlPath,resolve(evidenceRoot,"runtime"))||!samePath(await realpath(controlPath),controlPath))throw new Error("Owned R1 control required.");
  const control=JSON.parse(await readFile(controlPath,"utf8")) as {runtimeRoot:string;purpose?:string};
  const runtimeRoot=resolve(control.runtimeRoot),runNonce=basename(runtimeRoot);
  if(!samePath(runtimeRoot,resolve(preparation.runtimeRoot))&&control.purpose!=="OWNER_SYNTHETIC_DEMO")throw new Error("Explicit owner demo scope required.");
  if (!/^[a-f0-9-]{36}$/.test(runNonce) || !samePath(runtimeRoot, resolve(evidenceRoot, "runtime", runNonce)) ||
      !/^[a-f0-9-]{36}$/.test(preparation.runNonce) || !samePath(resolve(preparation.runtimeRoot), resolve(evidenceRoot, "runtime", preparation.runNonce)) ||
      !samePath(preparation.priorR1, "C:/NOIT/budograph-noit-2027/NOIT-03B2B-R1/evidence") ||
      !samePath(preparation.pgStage, resolve(preparation.priorR1, "tooling/pg17")))
    throw new Error("Frozen preflight identity required.");
  const path = resolve(process.env.NOIT03B2C1_PROFILE ?? "");
  if (!inside(path, resolve(runtimeRoot, "pg17")) || !path.endsWith(sep + "private" + sep + "profile.json") ||
      !samePath(await realpath(path), path)) throw new Error("Explicit owned disposable profile required.");
  const p = JSON.parse(await readFile(path, "utf8")) as Profile;
  if (p.archiveSHA256 !== archiveIdentity || p.host !== "127.0.0.1" || p.database !== "postgres" ||
      !Number.isInteger(p.port) || p.port < 55000 || p.port >= 59000 ||
      p.nonce !== runNonce || !/^[a-z][a-z0-9-]{0,40}$/.test(p.caseName) ||
      !samePath(p.root, resolve(runtimeRoot, "pg17", p.nonce, p.caseName)) ||
      !samePath(p.dataDirectory, resolve(p.root, "data")) || !inside(resolve(p.caFile), resolve(p.root)) ||
      !samePath(p.stage, preparation.pgStage) ||
      !/^[0-9]+$/.test(p.systemIdentifier) || !/^[a-f0-9-]{36}$/.test(p.databaseId) ||
      p.projectRef !== "noit03d1a-" + p.caseName || !p.ownerPassword || !p.runtimePassword)
    throw new Error("Disposable profile identity mismatch.");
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

