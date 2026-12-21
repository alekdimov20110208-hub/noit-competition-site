// SPDX-License-Identifier: GPL-3.0-only
import test from "node:test";
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import type { PoolClient } from "pg";
import { openDisposable } from "./helpers/participant-portal-disposable.ts";
import { inTransaction,TransactionOutcomeUnknownError } from "../src/db/transaction.ts";
import { readProductionContract } from "../src/db/production-contract.ts";
import { verifyProductionCatalog } from "../src/db/production-catalog.ts";
const id=(n: number)=>"00000000-0000-4000-8000-"+n.toString(16).padStart(12,"0");
const event1=id(1001),event2=id(1002),member1=id(1101),member2=id(1102),task1=id(1201);
const program={
 instructors:[1,2,3].map(n=>({id:id(1600+n),label:"Synthetic instructor "+n,practiceTypes:["tai-jutsu","jo"],groupIds:[id(1301),id(1302)],capabilityConfirmed:true,availability:[{startLocal:"2027-02-13T08:00",endLocal:"2027-02-13T18:00",state:"available"}]})),
 clubs:[1,2].map(n=>({id:id(1400+n),label:"Synthetic club "+n,confirmation:"confirmed"})),
 groups:[1,2].map(n=>({id:id(1300+n),label:"Synthetic group "+n,expectedHeadcount:8,clubId:id(1400+n),compositionConfirmed:true})),
 zones:[1,2].map(n=>({id:id(1700+n),label:"Synthetic zone "+n,configuredCapacity:8,availability:[{startLocal:"2027-02-13T08:00",endLocal:"2027-02-13T18:00",state:"available"}]})),
 equipmentPools:[{id:id(1801),label:"Synthetic jo",equipmentType:"jo",totalUnits:16,unavailableUnits:0}],
 sessions:Array.from({length:6},(_,i)=>({id:id(1900+i),title:"Synthetic session "+i,practiceType:i<2?"jo":"tai-jutsu",
 startLocal:"2027-02-13T"+["09:00","10:30","13:00"][Math.floor(i/2)],endLocal:"2027-02-13T"+["10:00","11:30","14:00"][Math.floor(i/2)],
 instructorId:id([1601,1602,1603,1601,1602,1603][i]!),groupIds:[id(i%2===0?1301:1302)],zoneId:id(i%2===0?1701:1702),
 equipment:i<2?[{poolId:id(1801),quantity:8}]:[],assignmentConfirmed:true})),
 taskEdges:[],policy:{setupMinutes:0,instructorBreakMinutes:15,groupBreakMinutes:15,zoneTurnaroundMinutes:15,equipmentTurnaroundMinutes:15}
};
async function seedExisting(client: PoolClient){
 await client.query("BEGIN");
 await client.query(`INSERT INTO public."user"(id,name,email,"emailVerified",active,"createdAt","updatedAt")
 VALUES('noit03b2b-fixture','Synthetic organizer','organizer@example.invalid',false,true,clock_timestamp(),clock_timestamp())`);
 for(const [event,member]of[[event1,member1],[event2,member2]]){
  await client.query("INSERT INTO public.event(id,name,start_date,end_date,timezone,owner_user_id) VALUES($1,'Synthetic seminar','2027-02-13','2027-02-13','Europe/Sofia','noit03b2b-fixture')",[event]);
  await client.query("INSERT INTO public.event_member(id,event_id,user_id,access_role,operational_role) VALUES($1,$2,'noit03b2b-fixture','ORGANIZER','Fixture only')",[member,event]);
  await client.query("INSERT INTO public.seminar_program(event_id,document) VALUES($1,$2::jsonb)",[event,JSON.stringify(program)]);
 }
 await client.query("INSERT INTO public.task(id,event_id,title,deadline,created_by,updated_by) VALUES($1,$2,'Synthetic retained task','2027-02-13',$3,$3)",[task1,event1,member1]);
 await client.query("COMMIT");
}
async function existingSnapshot(client: PoolClient){
 return(await client.query<{value: unknown}>(`SELECT jsonb_build_object(
 'users',(SELECT jsonb_agg(to_jsonb(x) ORDER BY id) FROM public."user" x),
 'events',(SELECT jsonb_agg(to_jsonb(x) ORDER BY id) FROM public.event x),
 'members',(SELECT jsonb_agg(to_jsonb(x) ORDER BY id) FROM public.event_member x),
 'tasks',(SELECT jsonb_agg(to_jsonb(x) ORDER BY id) FROM public.task x),
 'programs',(SELECT jsonb_agg(to_jsonb(x) ORDER BY event_id) FROM public.seminar_program x)) value`)).rows[0]!.value;
}

const tables=["portal_event_state","portal_registration","portal_registration_revision","portal_command"];
const declaration=(name="Synthetic participant")=>({displayName:name,clubId:id(1401),blockId:id(1501),
 adultAttestation:true,noticeVersion:1,preferredGroupId:null,contactEmail:"shared@example.invalid",experienceText:null,personalEquipment:[]});
async function configure(c: PoolClient,event: string){
 await c.query(`INSERT INTO public.portal_event_state(event_id,config_version,availability,attendance_mode,
 block_id,block_start_at,block_end_at,block_label,allowed_group_ids,field_policy,discipline_key,request_epoch,attendance_epoch)
 VALUES($1,1,'OPEN','MANUAL',$2,'2027-02-13T07:00:00Z','2027-02-13T12:00:00Z','Synthetic whole block',$3::uuid[],
 '{"contactEmail":true,"experienceText":true,"preferredGroupId":true,"personalEquipment":true}',NULL,1,1)`,
 [event,id(1501),[id(1301),id(1302)]]);
}
async function draft(c: PoolClient,root: string,event=event1){
 await c.query("INSERT INTO public.portal_registration(id,event_id,version,workflow,last_decision) VALUES($1,$2,1,'DRAFT','NONE')",[root,event]);
}
async function revision(c: PoolClient,root: string,n=1,event=event1,data: unknown=declaration()){
 await c.query(`INSERT INTO public.portal_registration_revision(event_id,request_id,revision,kind,declaration,
 base_participation_version,created_at,config_version_seen,notice_version)
 VALUES($1,$2,$3,'INITIAL',$4::jsonb,NULL,'2026-12-07T10:00:00Z',1,1)`,[event,root,n,JSON.stringify(data)]);
}
async function pending(c: PoolClient,root: string,n=1,event=event1){
 return c.query("UPDATE public.portal_registration SET workflow='PENDING',latest_revision=$3,pending_revision=$3,version=version+1 WHERE event_id=$1 AND id=$2",[event,root,n]);
}
async function receipt(c: PoolClient,root: string,key=id(5001),command=id(6001),member: string|null=null,event=event1){
 await c.query(`INSERT INTO public.portal_command(event_id,id,actor_kind,actor_request_id,actor_member_id,operation_kind,
 operation_key,fingerprint,effect_request_id,effect_revision) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,1)`,
 [event,command,member?"ORGANIZER":"REQUEST",member?null:root,member,member?"REJECT":"INITIAL",key,"a".repeat(64),root]);
}
async function append(c: PoolClient,root: string,key=id(5001),command=id(6001)){
 await revision(c,root);await pending(c,root);
 await c.query("UPDATE public.portal_event_state SET request_epoch=request_epoch+1 WHERE event_id=$1",[event1]);
 await receipt(c,root,key,command);
}
async function rejected(c: PoolClient,work:()=>Promise<unknown>,code: string){
 await c.query("SAVEPOINT b2b_negative");let actual: string|undefined;
 try{await work();await c.query("SET CONSTRAINTS ALL IMMEDIATE");}
 catch(error){actual=(error as {code?:string}).code;}
 finally{await c.query("ROLLBACK TO SAVEPOINT b2b_negative");await c.query("RELEASE SAVEPOINT b2b_negative");}
 assert.equal(actual,code,"Expected exact PostgreSQL rejection, no accepted invalid fixture");
}
test("isolated PG17 intake storage constraints, privileges and transaction acceptance",{timeout:120000},async t=>{
 const db=await openDisposable();
 async function transaction(work:(c:PoolClient)=>Promise<void>){
  const c=await db.migrator.connect();
  try{await c.query("BEGIN");await work(c);}
  finally{await c.query("ROLLBACK");c.release();}
 }
 try{
  const c=await db.migrator.connect();
  let before: unknown;
  try{
   assert.equal((await c.query("SELECT count(*)::int count FROM public.portal_event_state")).rows[0]!.count,0);
   await seedExisting(c);before=await existingSnapshot(c);
   await c.query("BEGIN");await configure(c,event1);await configure(c,event2);await c.query("COMMIT");
  }finally{c.release();}
  await t.test("only four RLS-enabled tables, owned functions and MANUAL/null opt-in; no membership/count effect",async()=>{
   await transaction(async c=>{
    const names=(await c.query<{relname:string;owner:string;rls:boolean}>(`SELECT relname,pg_get_userbyid(relowner) owner,relrowsecurity rls
      FROM pg_class WHERE relnamespace='public'::regnamespace AND relname LIKE 'portal_%' AND relkind='r' ORDER BY relname`)).rows;
    assert.deepEqual(names.map(x=>x.relname),[...tables].sort());
    assert.ok(names.every(x=>x.owner==="budograph_migrator"&&x.rls));
    const cfg=(await c.query("SELECT attendance_mode,discipline_key FROM public.portal_event_state WHERE event_id=$1",[event1])).rows[0]!;
    assert.equal(cfg.attendance_mode,"MANUAL");assert.equal(cfg.discipline_key,null);
    assert.deepEqual(await existingSnapshot(c),before);
    const fns=(await c.query<{prosecdef:boolean}>("SELECT prosecdef FROM pg_proc WHERE pronamespace='public'::regnamespace AND proname LIKE 'portal_%'")).rows;
    assert.equal(fns.length,3);assert.ok(fns.every(x=>!x.prosecdef));
   });
  });
  await t.test("initial append is atomic pending data; same email permits distinct roots; no accepted attendance",async()=>{
   await transaction(async c=>{
    await draft(c,id(3001));await append(c,id(3001));
    await draft(c,id(3002));await revision(c,id(3002),1,event1,declaration("Second synthetic person"));await pending(c,id(3002));
    await c.query("SET CONSTRAINTS ALL IMMEDIATE");
    assert.equal((await c.query("SELECT count(*)::int count FROM public.portal_registration WHERE event_id=$1",[event1])).rows[0]!.count,2);
    assert.equal((await c.query("SELECT count(*)::int count FROM public.portal_registration_revision WHERE declaration->>'contactEmail'='shared@example.invalid'")).rows[0]!.count,2);
    assert.deepEqual(await existingSnapshot(c),before);
   });
  });
  await t.test("closed D1 declarations reject forged fields, controls, bad notice, shape and bounds",async()=>{
   await transaction(async c=>{
    await draft(c,id(3001));
    const good=declaration();
    const bad:unknown[]=[{...good,approved:true},{...good,displayName:"bad\u0001"},{...good,displayName:"x".repeat(121)},
     {...good,clubId:"broken"},{...good,adultAttestation:false},{...good,noticeVersion:2},
     {...good,preferredGroupId:"broken"},{...good,experienceText:"x".repeat(65)},
     {...good,personalEquipment:Array.from({length:9},()=>({kind:"jo",quantity:1,otherLabel:null}))},
     {...good,personalEquipment:[{kind:"jo",quantity:100,otherLabel:null}]},
     {...good,personalEquipment:[{kind:"other",quantity:1,otherLabel:"x".repeat(33)}]}];
    for(const d of bad)await rejected(c,()=>revision(c,id(3001),1,event1,d),"23514");
    await revision(c,id(3001),1,event1,{...good,displayName:"😀".repeat(120),experienceText:"я".repeat(64),
     personalEquipment:Array.from({length:8},()=>({kind:"other",quantity:99,otherLabel:"я".repeat(32)}))});
    await pending(c,id(3001));await c.query("SET CONSTRAINTS ALL IMMEDIATE");
   });
  });
  await t.test("same-event roots, revision references and actor union cannot be forged",async()=>{
   await transaction(async c=>{
    await draft(c,id(3001));await append(c,id(3001));
    await draft(c,id(3002),event2);await revision(c,id(3002),1,event2);await pending(c,id(3002),1,event2);
    await c.query("SET CONSTRAINTS ALL IMMEDIATE");await c.query("SET CONSTRAINTS ALL DEFERRED");
    await rejected(c,()=>revision(c,id(3001),1,event2),"23503");
    await rejected(c,()=>receipt(c,id(3001),id(5101),id(6101),member2),"23503");
    await rejected(c,()=>c.query(`INSERT INTO public.portal_command(event_id,id,actor_kind,operation_kind,operation_key,fingerprint,effect_request_id,effect_revision)
      VALUES($1,$2,'REQUEST','INITIAL',$3,$4,$5,1)`,[event1,id(6102),id(5102),"a".repeat(64),id(3001)]),"23514");
    await rejected(c,()=>c.query("UPDATE public.portal_registration SET event_id=$2 WHERE id=$1",[id(3001),event2]),"23514");
   });
  });
  await t.test("revision32 exact,33 rejected; gaps, stale pointers and invalid versions are closed",async()=>{
   await transaction(async c=>{
    await draft(c,id(3001));for(let n=1;n<=32;n++)await revision(c,id(3001),n);
    await pending(c,id(3001),32);await c.query("SET CONSTRAINTS ALL IMMEDIATE");
    await rejected(c,()=>revision(c,id(3001),33),"23514");
    await rejected(c,()=>c.query("UPDATE public.portal_registration SET version=0 WHERE id=$1",[id(3001)]),"23514");
    await rejected(c,()=>c.query("UPDATE public.portal_registration SET version=2147483647 WHERE id=$1",[id(3001)]),"23514");
   });
   await transaction(async c=>{
    await draft(c,id(3001));
    await rejected(c,async()=>{await revision(c,id(3001),2);await pending(c,id(3001),2);},"23514");
    await revision(c,id(3001));await pending(c,id(3001));
    await c.query("SET CONSTRAINTS ALL IMMEDIATE");await c.query("SET CONSTRAINTS ALL DEFERRED");
    await rejected(c,()=>c.query("UPDATE public.portal_registration SET latest_revision=2,pending_revision=2 WHERE id=$1",[id(3001)]),"23503");
    for(const column of["config_version","request_epoch","attendance_epoch"]){
     for(const invalid of[0,2147483647])await rejected(c,()=>c.query("UPDATE public.portal_event_state SET "+column+"=$2 WHERE event_id=$1",[event1,invalid]),"23514");
    }
   });
  });
  await t.test("retained roots200 exact/201 rejected under Event serialization",async()=>{
   await transaction(async c=>{
    for(let n=0;n<200;n++)await draft(c,id(4000+n));
    assert.equal((await c.query("SELECT count(*)::int count FROM public.portal_registration WHERE event_id=$1",[event1])).rows[0]!.count,200);
    await rejected(c,()=>draft(c,id(4999)),"23514");
   });
  });
  await t.test("ordinary revisions/receipts are append-only and rejected initial can resubmit",async()=>{
   await transaction(async c=>{
    await draft(c,id(3001));await append(c,id(3001));
    const original=(await c.query("SELECT declaration FROM public.portal_registration_revision WHERE request_id=$1",[id(3001)])).rows[0]!.declaration;
    for(const table of ["portal_registration_revision","portal_command"]){
     await rejected(c,()=>c.query("DELETE FROM public."+table),"55000");
    }
    await c.query("SET CONSTRAINTS ALL IMMEDIATE");
    // Include all referencing tables so the authored history guard, rather than
    // PostgreSQL's pending-trigger/FK precondition, is the observed rejection.
    await rejected(c,()=>c.query("TRUNCATE public.portal_command, public.portal_registration_revision, public.portal_registration"),"55000");
    await rejected(c,()=>c.query("UPDATE public.portal_registration_revision SET declaration=declaration WHERE request_id=$1",[id(3001)]),"55000");
    await rejected(c,()=>c.query("UPDATE public.portal_command SET fingerprint=repeat('b',64)"),"55000");
    await c.query("SET CONSTRAINTS ALL DEFERRED");
    await c.query("UPDATE public.portal_registration SET workflow='CLOSED',pending_revision=NULL,last_decision='REJECTED',version=version+1 WHERE id=$1",[id(3001)]);
    await receipt(c,id(3001),id(5200),id(6200),member1);
    await revision(c,id(3001),2,event1,declaration("Resubmitted synthetic"));
    await pending(c,id(3001),2);await c.query("SET CONSTRAINTS ALL IMMEDIATE");
    assert.deepEqual((await c.query("SELECT declaration FROM public.portal_registration_revision WHERE request_id=$1 AND revision=1",[id(3001)])).rows[0]!.declaration,original);
   });
  });
  await t.test("receipt scope is unique across subjects; original fingerprint cannot be replaced",async()=>{
   await transaction(async c=>{
    for(const root of[id(3001),id(3002)]){await draft(c,root);await revision(c,root);await pending(c,root);}
    await receipt(c,id(3001),id(5300),id(6300),member1);
    await rejected(c,()=>receipt(c,id(3002),id(5300),id(6301),member1),"23505");
    await rejected(c,()=>c.query("UPDATE public.portal_command SET fingerprint=repeat('b',64) WHERE id=$1",[id(6300)]),"55000");
    const row=(await c.query("SELECT fingerprint,effect_request_id FROM public.portal_command WHERE id=$1",[id(6300)])).rows[0]!;
    assert.equal(row.fingerprint,"a".repeat(64));assert.equal(row.effect_request_id,id(3001));
   });
  });
  await t.test("runtime real LOGIN reads only; write/DDL/role/function capabilities denied",async()=>{
   const r=await db.runtime.connect();
   try{
    await r.query("BEGIN");
    for(const table of tables){
     await r.query("SELECT count(*) FROM public."+table);
     for(const sql of["DELETE FROM public."+table,"UPDATE public."+table+" SET event_id=event_id",
       "INSERT INTO public."+table+" DEFAULT VALUES","TRUNCATE public."+table])
      await rejected(r,()=>r.query(sql),"42501");
    }
    await rejected(r,()=>r.query("CREATE TABLE public.noit_unapproved(id int)"),"42501");
    await rejected(r,()=>r.query("SET ROLE budograph_migrator"),"42501");
    await rejected(r,()=>r.query("SELECT public.portal_initial_declaration_valid('{}'::jsonb)"),"42501");
   }finally{await r.query("ROLLBACK");r.release();}
   await transaction(async c=>{
    const rights=(await c.query<{bad:boolean}>(`SELECT bool_or(has_table_privilege('budograph_runtime',c.oid,'INSERT') OR
     has_table_privilege('budograph_runtime',c.oid,'UPDATE') OR has_table_privilege('budograph_runtime',c.oid,'DELETE')) bad
     FROM pg_class c WHERE relnamespace='public'::regnamespace AND relname=ANY($1::text[])`,[tables])).rows[0]!;
    assert.equal(rights.bad,false);
   });
  });
  await t.test("browser roles/PUBLIC have no new table access; catalog drift rejects and rolls back",async()=>{
   const c=await db.migrator.connect();
   try{
    await c.query("BEGIN");
    for(const role of["anon","authenticated","service_role"]){
     await c.query("SET ROLE "+role);
     for(const table of tables)await rejected(c,()=>c.query("SELECT * FROM public."+table),"42501");
     await c.query("SET ROLE budograph_migrator");
    }
    const acl=(await c.query<{count:number}>(`SELECT count(*)::int count FROM pg_class c,
     LATERAL aclexplode(coalesce(c.relacl,acldefault('r',c.relowner))) a
     WHERE c.relnamespace='public'::regnamespace AND c.relname=ANY($1::text[]) AND a.grantee=0`,[tables])).rows[0]!;
    assert.equal(acl.count,0);
    const contract=await readProductionContract("server/migrations");
    for(const sql of[
     "ALTER TABLE public.portal_event_state DISABLE ROW LEVEL SECURITY",
     "GRANT INSERT ON public.portal_event_state TO budograph_runtime",
     "ALTER TABLE public.portal_event_state DISABLE TRIGGER portal_event_lock",
     "DROP INDEX public.portal_command_effect",
     "ALTER TABLE public.portal_event_state OWNER TO postgres"
    ]){
     await c.query("SAVEPOINT catalog_drift");await c.query("RESET ROLE");await c.query(sql);
     await assert.rejects(verifyProductionCatalog(c,contract.catalogs.production),/catalog.*drift/);
     await c.query("ROLLBACK TO SAVEPOINT catalog_drift");await c.query("RELEASE SAVEPOINT catalog_drift");
     await c.query("SET ROLE budograph_migrator");await verifyProductionCatalog(c,contract.catalogs.production);
    }
   }finally{await c.query("ROLLBACK");c.release();}
  });
  await t.test("real two-session Event lock gives one exact-version append winner",async()=>{
   await inTransaction(db.migrator,async tx=>{
    await tx.query("INSERT INTO public.portal_registration(id,event_id,version,workflow,last_decision) VALUES($1,$2,1,'DRAFT','NONE')",[id(9001),event1]);
    await tx.query("UPDATE public.portal_event_state SET request_epoch=request_epoch+1 WHERE event_id=$1",[event1]);
   });
   const a=await db.migrator.connect(),b=await db.migrator.connect(),monitor=await db.migrator.connect();
   try{
    const pid=(await b.query<{pid:number}>("SELECT pg_backend_pid() pid")).rows[0]!.pid;
    await a.query("BEGIN");await a.query("SELECT id FROM public.event WHERE id=$1 FOR UPDATE",[event1]);
    await b.query("BEGIN");
    const waiting=b.query("SELECT id FROM public.event WHERE id=$1 FOR UPDATE",[event1]);
    await monitor.query("RESET ROLE");
    let observed=false;
    for(let n=0;n<100;n++){
     const state=(await monitor.query<{wait_event_type:string}>("SELECT wait_event_type FROM pg_stat_activity WHERE pid=$1",[pid])).rows[0];
     if(state?.wait_event_type==="Lock"){observed=true;break;}
     await delay(10);
    }
    assert.equal(observed,true,"Actual PostgreSQL lock wait must be observed");
    await append(a,id(9001),id(9501),id(9601));await a.query("COMMIT");
    await waiting;
    const stale=await b.query("UPDATE public.portal_registration SET version=version+1 WHERE event_id=$1 AND id=$2 AND version=1 RETURNING id",[event1,id(9001)]);
    assert.equal(stale.rowCount,0);await b.query("ROLLBACK");
    const count=(await monitor.query<{count:number}>("SELECT count(*)::int count FROM public.portal_registration_revision WHERE request_id=$1",[id(9001)])).rows[0]!.count;
    assert.equal(count,1);
    console.log(JSON.stringify({actualEventLockObserved:true,exactVersionWinners:1,staleLosers:1,revisions:count}));
   }finally{
    await a.query("ROLLBACK");await b.query("ROLLBACK");a.release();b.release();monitor.release();
   }
  });
  await t.test("failure before commit rolls back root/revision/epoch/receipt; lost committed reply is UNKNOWN",async()=>{
   const c=await db.migrator.connect();let beforeEpoch:unknown;
   try{beforeEpoch=(await c.query("SELECT request_epoch FROM public.portal_event_state WHERE event_id=$1",[event1])).rows[0]!.request_epoch;}finally{c.release();}
   await assert.rejects(inTransaction(db.migrator,async tx=>{
    const cc=tx as unknown as PoolClient;await draft(cc,id(9100));await append(cc,id(9100),id(9500),id(9600));
    throw new Error("Injected fixture work failure");
   }),/Injected fixture work failure/);
   let check=await db.migrator.connect();
   try{
    assert.equal((await check.query("SELECT count(*)::int count FROM public.portal_registration WHERE id=$1",[id(9100)])).rows[0]!.count,0);
    assert.equal((await check.query("SELECT request_epoch FROM public.portal_event_state WHERE event_id=$1",[event1])).rows[0]!.request_epoch,beforeEpoch);
   }finally{check.release();}
   let destroyed=false;
   const lostPool={connect:async()=>{
    const lease=await db.migrator.connect();
    return{query:async(text:string,values?:unknown[])=>{
     const result=await lease.query(text,values);if(text==="COMMIT")throw new Error("Injected lost commit acknowledgement");return result;
    },on:lease.on.bind(lease),removeListener:lease.removeListener.bind(lease),release:(destroy?:boolean)=>{destroyed=destroy===true;lease.release(destroy);}};
   }};
   await assert.rejects(inTransaction(lostPool,async tx=>{
    const cc=tx as unknown as PoolClient;await draft(cc,id(9101));await append(cc,id(9101),id(9502),id(9602));
   }),TransactionOutcomeUnknownError);
   assert.equal(destroyed,true);
   check=await db.migrator.connect();
   try{
    const found=(await check.query("SELECT fingerprint,effect_request_id,effect_revision FROM public.portal_command WHERE event_id=$1 AND actor_request_id=$2 AND operation_kind='INITIAL' AND operation_key=$3",[event1,id(9101),id(9502)])).rows;
    assert.equal(found.length,1);assert.equal(found[0]!.fingerprint,"a".repeat(64));
    assert.equal(found[0]!.effect_request_id,id(9101));assert.equal(found[0]!.effect_revision,1);
    assert.deepEqual(await existingSnapshot(check),before);
   }finally{check.release();}
   console.log(JSON.stringify({lostCommitAcknowledgement:"UNKNOWN",destroyedLease:destroyed,committedReceiptEffects:1,noNewKeyRetry:true}));
  });
 }finally{await db.close();}
});

