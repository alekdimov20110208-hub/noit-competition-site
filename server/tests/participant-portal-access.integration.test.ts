// SPDX-License-Identifier: GPL-3.0-only
import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes,randomUUID,createHash } from "node:crypto";
import { openDisposable,seedPortalFixture,type AccessDisposable } from "./helpers/participant-portal-access-disposable.ts";
import { createParticipantPortalService } from "../src/participant-portal/service.ts";
import { credentialDigest } from "../src/participant-portal/access.ts";
import { createPortalControls } from "../src/participant-portal/rate-controls.ts";
import { createPortalRepository } from "../src/participant-portal/repository.ts";
import type { PoolClient } from "pg";
import {readFile} from "node:fs/promises";
import {resolve} from "node:path";
import {readProductionContract} from "../src/db/production-contract.ts";
import {verifyProductionCatalog} from "../src/db/production-catalog.ts";
import type {TransactionPool} from "../src/db/transaction.ts";

const options=()=>({publicAppUrl:"https://127.0.0.1:55602",hmacKey:randomBytes(32).toString("base64"),trustedNetwork:true});
async function setup(db:AccessDisposable,dates?:{day:string;end:string}){
 const fixture=await seedPortalFixture(db,dates),serviceOptions=options(),service=createParticipantPortalService(db.runtime,serviceOptions);
 const saved=await service.configure(fixture.user,fixture.event,fixture.configuration);
 const opened=await service.setAvailability(fixture.user,fixture.event,{expectedConfigVersion:saved.configVersion,availability:"OPEN",operationKey:randomUUID()});
 return {...fixture,service,serviceOptions,opened};
}
async function owner<T>(db:AccessDisposable,fn:(c:PoolClient)=>Promise<T>){const c=await db.migrator.connect();try{return await fn(c);}finally{c.release();}}

test("scope, explicit stable refresh, idle logout and current Organizer revocation are independent",async()=>{
 const db=await openDisposable();try{
  const f=await setup(db),g=await setup(db),s=await f.service.start(f.event,{expectedConfigVersion:f.opened.configVersion},"192.0.2.31");
  await assert.rejects(f.service.self(g.event,s.sessionSecret),{code:"ACCESS_UNAVAILABLE"});
  await assert.rejects(f.service.exchange(g.event,{code:s.body.privateCode},"192.0.2.32"),{code:"ACCESS_UNAVAILABLE"});
  await assert.rejects(f.service.self(f.event,s.body.privateCode),{code:"ACCESS_UNAVAILABLE"});
  const hash=credentialDigest("SESSION",f.event,s.sessionSecret);
  const before=await owner(db,async c=>(await c.query("SELECT last_refreshed_at,absolute_expires_at,version FROM public.portal_access WHERE token_hash=$1",[hash])).rows[0]);
  await f.service.self(f.event,s.sessionSecret);await f.service.operation(f.event,s.sessionSecret,null,"INITIAL",randomUUID());
  assert.deepEqual(await owner(db,async c=>(await c.query("SELECT last_refreshed_at,absolute_expires_at,version FROM public.portal_access WHERE token_hash=$1",[hash])).rows[0]),before);
  const intent={action:"REFRESH",expectedSessionVersion:1,operationKey:randomUUID()};
  const renewed=await f.service.refresh(f.event,s.sessionSecret,intent),replay=await f.service.refresh(f.event,s.sessionSecret,intent);
  assert.equal(renewed.sessionVersion,2);assert.equal(replay.replayed,true);assert.equal(replay.expiresAt,renewed.expiresAt);assert.equal(new Date(renewed.absoluteExpiresAt).getTime(),new Date(s.body.absoluteExpiresAt).getTime());
  await assert.rejects(f.service.refresh(f.event,s.sessionSecret,{...intent,expectedSessionVersion:2}),{code:"IDEMPOTENCY_CONFLICT"});
  const second=await f.service.exchange(f.event,{code:s.body.privateCode},"192.0.2.33");
  await f.service.logout(f.event,s.sessionSecret,{operationKey:randomUUID()});
  await assert.rejects(f.service.self(f.event,s.sessionSecret),{code:"ACCESS_UNAVAILABLE"});
  assert.equal((await f.service.self(f.event,second.sessionSecret)).requestId,s.body.requestId);
  await owner(db,c=>c.query("UPDATE public.event_member SET active=false,deactivated_at=clock_timestamp() WHERE id=$1",[f.member]));
  await assert.rejects(f.service.revoke(f.user,f.event,s.body.requestId,{expectedCodeVersion:1,operationKey:randomUUID()}),{code:"ORGANIZER_REQUIRED"});
  await owner(db,c=>c.query("UPDATE public.event_member SET active=true,deactivated_at=NULL WHERE id=$1",[f.member]));
  const revoke={expectedCodeVersion:1,operationKey:randomUUID()};
  await f.service.revoke(f.user,f.event,s.body.requestId,revoke);assert.equal((await f.service.revoke(f.user,f.event,s.body.requestId,revoke)).replayed,true);
  await assert.rejects(f.service.self(f.event,second.sessionSecret),{code:"ACCESS_UNAVAILABLE"});
  await assert.rejects(f.service.exchange(f.event,{code:s.body.privateCode},"192.0.2.34"),{code:"ACCESS_UNAVAILABLE"});
 }finally{await db.close();}
});

test("six concurrent exchanges serialize to at most five sessions and cross-root parents fail",async()=>{
 const db=await openDisposable();try{
  const f=await setup(db),s=await f.service.start(f.event,{expectedConfigVersion:f.opened.configVersion},"192.0.2.40");
  await f.service.logout(f.event,s.sessionSecret,{operationKey:randomUUID()});
  const results=await Promise.allSettled(Array.from({length:6},(_,i)=>f.service.exchange(f.event,{code:s.body.privateCode},"192.0.2."+(41+i))));
  assert.equal(results.filter(x=>x.status==="fulfilled").length,5);
  const rejected=results.find(x=>x.status==="rejected");assert.equal(rejected?.status==="rejected"&&rejected.reason.code,"SESSION_LIMIT_REACHED");
  const other=await f.service.start(f.event,{expectedConfigVersion:f.opened.configVersion},"192.0.2.50");
  await owner(db,async c=>{
   const code=(await c.query("SELECT id FROM public.portal_access WHERE event_id=$1 AND request_id=$2 AND kind='CODE'",[f.event,s.body.requestId])).rows[0]!.id;
   await assert.rejects(c.query("UPDATE public.portal_access SET parent_code_id=$1 WHERE event_id=$2 AND request_id=$3 AND kind='SESSION'",[code,f.event,other.body.requestId]),{code:"23503"});
   await assert.rejects(c.query("UPDATE public.portal_control_command SET effect='{}' WHERE false"));
  });
 }finally{await db.close();}
});

test("CODE, draft privacy, idle and absolute expiry fail closed; Event shortening never resurrects access",async()=>{
 const db=await openDisposable();try{
  for(const kind of ["CODE","ROOT","IDLE","ABSOLUTE"]){
   const f=await setup(db),s=await f.service.start(f.event,{expectedConfigVersion:f.opened.configVersion},"192.0.2.60");
   await owner(db,async c=>{
    if(kind==="ROOT")await c.query("UPDATE public.portal_registration SET privacy_expires_at=clock_timestamp() WHERE event_id=$1",[f.event]);
    else if(kind==="CODE")await c.query("UPDATE public.portal_access SET expires_at=clock_timestamp() WHERE event_id=$1 AND kind='CODE'",[f.event]);
    else if(kind==="IDLE")await c.query("WITH t AS(SELECT clock_timestamp() n) UPDATE public.portal_access SET created_at=t.n-interval '31 minutes',last_refreshed_at=t.n-interval '30 minutes',absolute_expires_at=t.n+interval '7 hours',expires_at=t.n+interval '7 hours' FROM t WHERE event_id=$1 AND kind='SESSION'",[f.event]);
    else await c.query("WITH t AS(SELECT clock_timestamp() n) UPDATE public.portal_access SET created_at=t.n-interval '8 hours',last_refreshed_at=t.n-interval '1 minute',absolute_expires_at=t.n,expires_at=t.n-interval '1 second' FROM t WHERE event_id=$1 AND kind='SESSION'",[f.event]);
   });
   await assert.rejects(f.service.self(f.event,s.sessionSecret),{code:"ACCESS_UNAVAILABLE"});
  }
  const day=new Date(Date.now()-10*86400000).toISOString().slice(0,10),end=new Date(Date.now()+10*86400000).toISOString().slice(0,10),f=await setup(db,{day,end});
  const s=await f.service.start(f.event,{expectedConfigVersion:f.opened.configVersion},"192.0.2.61");
  await owner(db,c=>c.query("UPDATE public.event SET end_date=$2,version=version+1 WHERE id=$1",[f.event,day]));
  await assert.rejects(f.service.self(f.event,s.sessionSecret),{code:"ACCESS_UNAVAILABLE"});
  await owner(db,c=>c.query("UPDATE public.event SET end_date=$2,version=version+1 WHERE id=$1",[f.event,end]));
  await assert.rejects(f.service.self(f.event,s.sessionSecret),{code:"ACCESS_UNAVAILABLE"});
  await assert.rejects(f.service.exchange(f.event,{code:s.body.privateCode},"192.0.2.62"),{code:"ACCESS_UNAVAILABLE"});
 }finally{await db.close();}
});

test("atomic trailing controls enforce independent quotas, NAT normalization and business rollback admission",async()=>{
 const db=await openDisposable();try{
  const repo=createPortalRepository(db.runtime),o=options(),controls=createPortalControls(repo,o.hmacKey,true),event=randomUUID();
  for(let i=0;i<5;i++)await controls.start(event,i%2?"::ffff:192.0.2.70":"192.0.2.70");
  await assert.rejects(controls.start(event,"192.0.2.70"),{code:"RATE_LIMITED",statusCode:429});
  await assert.rejects(createPortalControls(repo,o.hmacKey,false).start(event,"192.0.2.71"),{code:"CONTROLS_UNAVAILABLE"});
  const readEvent=randomUUID(),session=randomUUID();for(let i=0;i<60;i++)await controls.read(readEvent,session);
  await assert.rejects(controls.read(readEvent,session),{code:"RATE_LIMITED"});
  const code=randomUUID();for(let i=0;i<10;i++)await controls.mutation(readEvent,code);
  await assert.rejects(controls.mutation(readEvent,code),{code:"RATE_LIMITED"});
  const key=(label:string)=>createHash("sha256").update(label+randomUUID()).digest("hex");
  const a=key("a"),b=key("b"),runtime=await db.runtime.connect();
  const consume=(rules:unknown)=>runtime.query("SELECT budograph_private.consume_portal_limits($1::jsonb) result",[JSON.stringify(rules)]);
  try{
   await owner(db,c=>c.query("INSERT INTO budograph_private.portal_rate_window VALUES($1,'START24',array_fill(clock_timestamp(),ARRAY[20]),clock_timestamp()+interval '24 hours')",[b]));
   assert.equal((await consume([{key:a,scope:"START15"},{key:b,scope:"START24"}])).rows[0]!.result.allowed,false);
   assert.equal(await owner(db,async c=>(await c.query("SELECT count(*)::int n FROM budograph_private.portal_rate_window WHERE key_hash=$1",[a])).rows[0]!.n),0);
   await owner(db,c=>c.query("UPDATE budograph_private.portal_rate_window SET samples=array_fill(clock_timestamp()-interval '24 hours',ARRAY[20]) WHERE key_hash=$1",[b]));
   assert.equal((await consume([{key:b,scope:"START24"}])).rows[0]!.result.allowed,true);
   const e=key("event");await owner(db,c=>c.query("INSERT INTO budograph_private.portal_rate_window VALUES($1,'READ_EVENT',array_fill(clock_timestamp(),ARRAY[3000]),clock_timestamp()+interval '60 seconds')",[e]));
   assert.equal((await consume([{key:e,scope:"READ_EVENT"}])).rows[0]!.result.allowed,false);
   await assert.rejects(consume([{key:e,scope:"MUTATION"}]));
  }finally{runtime.release();}
  const f=await setup(db);for(let i=0;i<5;i++)await assert.rejects(f.service.start(f.event,{expectedConfigVersion:999},"192.0.2.72"),{code:"STALE_CONFIG"});
  await assert.rejects(f.service.start(f.event,{expectedConfigVersion:f.opened.configVersion},"192.0.2.72"),{code:"RATE_LIMITED"});
 }finally{await db.close();}
});

test("unprivileged roles cannot invoke entry points or internal helpers and temp shadows cannot redirect authority",async()=>{
 const db=await openDisposable();try{
  await owner(db,async c=>{
   for(const role of ["anon","authenticated","service_role"]){
    await c.query("SET ROLE "+role);await assert.rejects(c.query("SELECT budograph_private.portal_self($1,$2)",[randomUUID(),"0".repeat(64)]),{code:"42501"});await c.query("RESET ROLE");await c.query("SET ROLE budograph_migrator");
   }
  });
  const runtime=await db.runtime.connect();try{
   await assert.rejects(runtime.query("SELECT budograph_private.portal_event_deadline($1)",[randomUUID()]),{code:"42501"});
   await runtime.query("CREATE TEMP TABLE portal_access(id uuid)");
   await runtime.query("CREATE TEMP TABLE event(id uuid)");
   await assert.rejects(runtime.query("SELECT budograph_private.portal_self($1,$2)",[randomUUID(),"0".repeat(64)]),{code:"P0021"});
  }finally{runtime.release();}
 }finally{await db.close();}
});

test("R1 exact native rate limits and trailing expiry for every scope; paired keys remain atomic",async()=>{
 const db=await openDisposable();try{
  const controls=createPortalControls(createPortalRepository(db.runtime),randomBytes(32).toString("base64"),true),event=randomUUID();
  const simultaneous=await Promise.allSettled(Array.from({length:6},(_,i)=>controls.start(event,i%2?"::ffff:192.0.2.159":"192.0.2.159")));
  assert.equal(simultaneous.filter(x=>x.status==="fulfilled").length,5);
  const denied=simultaneous.filter(x=>x.status==="rejected");assert.equal(denied.length,1);
  assert.equal(denied[0]!.status==="rejected"&&denied[0]!.reason.code,"RATE_LIMITED");
  const c=await db.runtime.connect();try{
   const consume=async(rules:unknown)=>(await c.query("SELECT budograph_private.consume_portal_limits($1::jsonb) result",[JSON.stringify(rules)])).rows[0]!.result;
   for(const [scope,limit,seconds] of [["START15",5,900],["START24",20,86400],["MUTATION",10,900],["READ_SESSION",60,60],["READ_EVENT",3000,60]] as const){
    const key=createHash("sha256").update(randomUUID()).digest("hex"),rules=[{key,scope}];
    await owner(db,x=>x.query("INSERT INTO budograph_private.portal_rate_window VALUES($1,$2,array_fill(clock_timestamp(),ARRAY[$3::int]),clock_timestamp()+make_interval(secs=>$4))",[key,scope,limit-1,seconds]));
    assert.equal((await consume(rules)).allowed,true);assert.equal((await consume(rules)).allowed,false);
    const before=await owner(db,async x=>(await x.query("SELECT samples FROM budograph_private.portal_rate_window WHERE key_hash=$1",[key])).rows[0]);
    assert.equal((await consume(rules)).allowed,false);assert.deepEqual(await owner(db,async x=>(await x.query("SELECT samples FROM budograph_private.portal_rate_window WHERE key_hash=$1",[key])).rows[0]),before);
    await owner(db,x=>x.query("UPDATE budograph_private.portal_rate_window SET samples=array_fill(clock_timestamp()-make_interval(secs=>$2),ARRAY[$3::int]) WHERE key_hash=$1",[key,seconds,limit]));
    assert.equal((await consume(rules)).allowed,true);assert.equal(await owner(db,async x=>(await x.query("SELECT cardinality(samples) n FROM budograph_private.portal_rate_window WHERE key_hash=$1",[key])).rows[0]!.n),1);
   }
   const a=createHash("sha256").update(randomUUID()).digest("hex"),b=createHash("sha256").update(randomUUID()).digest("hex");
   await owner(db,x=>x.query("INSERT INTO budograph_private.portal_rate_window VALUES($1,'START15',ARRAY[clock_timestamp()],clock_timestamp()+interval '15 minutes'),($2,'START24',array_fill(clock_timestamp(),ARRAY[20]),clock_timestamp()+interval '24 hours')",[a,b]));
   const before=await owner(db,async x=>(await x.query("SELECT key_hash,samples FROM budograph_private.portal_rate_window WHERE key_hash=ANY($1) ORDER BY key_hash",[[a,b]])).rows);
   assert.equal((await consume([{key:a,scope:"START15"},{key:b,scope:"START24"}])).allowed,false);
   assert.deepEqual(await owner(db,async x=>(await x.query("SELECT key_hash,samples FROM budograph_private.portal_rate_window WHERE key_hash=ANY($1) ORDER BY key_hash",[[a,b]])).rows),before);
  }finally{c.release();}
 }finally{await db.close();}
});

test("R1 native issuance uses exact 90day code,24hour empty root,8hour absolute and30minute idle ceilings",async()=>{
 const db=await openDisposable();try{
  const f=await setup(db),s=await f.service.start(f.event,{expectedConfigVersion:f.opened.configVersion},"192.0.2.160");
  const rows=await owner(db,async c=>(await c.query("SELECT a.kind,extract(epoch FROM a.expires_at-a.created_at)::int seconds,extract(epoch FROM a.absolute_expires_at-a.created_at)::int absolute,extract(epoch FROM r.privacy_expires_at-a.created_at)::int privacy FROM public.portal_access a JOIN public.portal_registration r ON r.event_id=a.event_id AND r.id=a.request_id WHERE a.event_id=$1 ORDER BY a.kind",[f.event])).rows);
  assert.deepEqual(rows,[{kind:"CODE",seconds:7776000,absolute:null,privacy:86400},{kind:"SESSION",seconds:28800,absolute:28800,privacy:86400}]);
  const a=await owner(db,async c=>(await c.query("SELECT extract(epoch FROM ($2::timestamptz-a.last_refreshed_at))::int idle FROM public.portal_access a WHERE a.event_id=$1 AND a.kind='SESSION'",[f.event,s.body.expiresAt])).rows[0]);assert.equal(a.idle,1800);
 }finally{await db.close();}
});

test("R1 retained root cap is exactly200 including expired drafts; bootstrap contains no declaration",async()=>{
 const db=await openDisposable();try{
  const f=await setup(db);
  await owner(db,c=>c.query("INSERT INTO public.portal_registration(id,event_id,version,workflow,last_decision,created_at,privacy_expires_at) SELECT gen_random_uuid(),$1,1,'DRAFT','NONE',clock_timestamp(),clock_timestamp()+interval '24 hours' FROM generate_series(1,199)",[f.event]));
  const s=await f.service.start(f.event,{expectedConfigVersion:f.opened.configVersion},"192.0.2.101");
  assert.equal(s.body.workflow,"DRAFT");
  await assert.rejects(f.service.start(f.event,{expectedConfigVersion:f.opened.configVersion},"192.0.2.102"),{code:"REQUEST_LIMIT_REACHED"});
  await owner(db,async c=>{
   assert.equal((await c.query("SELECT count(*)::int n FROM public.portal_registration WHERE event_id=$1",[f.event])).rows[0]!.n,200);
   assert.equal((await c.query("SELECT count(*)::int n FROM public.portal_access WHERE event_id=$1",[f.event])).rows[0]!.n,2);
   assert.equal((await c.query("SELECT count(*)::int n FROM public.portal_registration_revision WHERE event_id=$1",[f.event])).rows[0]!.n,0);
   await c.query("UPDATE public.portal_registration SET privacy_expires_at=clock_timestamp()-interval '1 second' WHERE event_id=$1",[f.event]);
  });
  await assert.rejects(f.service.start(f.event,{expectedConfigVersion:f.opened.configVersion},"192.0.2.103"),{code:"REQUEST_LIMIT_REACHED"});
 }finally{await db.close();}
});

test("R1 rate capacity10000 fails closed and one admission cleans no more than32 expired keys",async()=>{
 const db=await openDisposable();const prefix="R1-capacity-"+randomUUID();try{
  const original=await owner(db,async c=>(await c.query("SELECT count(*)::int n FROM budograph_private.portal_rate_window")).rows[0]!.n as number);
  const needed=10000-original;
  await owner(db,c=>c.query("INSERT INTO budograph_private.portal_rate_window(key_hash,scope,samples,expires_at) SELECT encode(sha256(convert_to($1||i::text,'UTF8')),'hex'),'START15',ARRAY[clock_timestamp()],clock_timestamp()+interval '15 minutes' FROM generate_series(1,$2::integer) i",[prefix,needed]));
  const c=await db.runtime.connect();const a=createHash("sha256").update(prefix+"new-a").digest("hex"),b=createHash("sha256").update(prefix+"new-b").digest("hex");
  try{
   await assert.rejects(c.query("SELECT budograph_private.consume_portal_limits($1::jsonb)",[JSON.stringify([{key:a,scope:"START15"},{key:b,scope:"START24"}])]),{code:"P0021",message:"CONTROLS_UNAVAILABLE"});
   assert.equal(await owner(db,async o=>(await o.query("SELECT count(*)::int n FROM budograph_private.portal_rate_window")).rows[0]!.n),10000);
   await owner(db,o=>o.query("UPDATE budograph_private.portal_rate_window SET samples=ARRAY[clock_timestamp()-interval '1 hour'],expires_at=clock_timestamp()-interval '45 minutes' WHERE key_hash IN(SELECT encode(sha256(convert_to($1||i::text,'UTF8')),'hex') FROM generate_series(1,65) i)",[prefix]));
   const admitted=await c.query("SELECT budograph_private.consume_portal_limits($1::jsonb) result",[JSON.stringify([{key:a,scope:"START15"},{key:b,scope:"START24"}])]);assert.equal(admitted.rows[0]!.result.allowed,true);
   assert.equal(await owner(db,async o=>(await o.query("SELECT count(*)::int n FROM budograph_private.portal_rate_window")).rows[0]!.n),9970);
   assert.equal(await owner(db,async o=>(await o.query("SELECT count(*)::int n FROM budograph_private.portal_rate_window WHERE expires_at<=clock_timestamp()")).rows[0]!.n),33);
  }finally{c.release();await owner(db,o=>o.query("DELETE FROM budograph_private.portal_rate_window WHERE key_hash IN(SELECT encode(sha256(convert_to($1||i::text,'UTF8')),'hex') FROM generate_series(1,$2::integer) i) OR key_hash IN($3,$4)",[prefix,needed,a,b]));}
 }finally{await db.close();}
});

test("R1 every entry and helper ACL, fixed signature, definer context, catalog corruption and source anchors",async()=>{
 const db=await openDisposable();try{
  const oracle=JSON.parse(await readFile(resolve("C:/NOIT/budograph-noit-2027/NOIT-03B2C1-R1/evidence/oracles.json"),"utf8")) as {stage1:{entrySignatures:Record<string,string>}};
  const expected=oracle.stage1.entrySignatures,contract=await readProductionContract(resolve("server/migrations"));
  await owner(db,async c=>{
   const entries=(await c.query("SELECT p.oid,p.proname,oidvectortypes(p.proargtypes) arguments,p.prosecdef,p.proconfig,pg_get_userbyid(p.proowner) owner FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='budograph_private' AND (p.proname LIKE 'portal_%' OR p.proname='consume_portal_limits')")).rows;
   for(const [name,args] of Object.entries(expected)){
    const fn=entries.filter(x=>x.proname===name);assert.equal(fn.length,1);assert.equal(String(fn[0]!.arguments).replaceAll(" ",""),args);assert.equal(fn[0]!.owner,"budograph_migrator");assert.equal(fn[0]!.prosecdef,true);assert.deepEqual(fn[0]!.proconfig,["search_path=pg_catalog, pg_temp"]);
   }
   for(const fn of entries){
    for(const role of ["budograph_runtime","anon","authenticated","service_role"]){
     const allowed=(await c.query("SELECT has_function_privilege($1,$2::oid,'EXECUTE') allowed",[role,fn.oid])).rows[0]!.allowed;
     assert.equal(allowed,role==="budograph_runtime"&&Object.hasOwn(expected,fn.proname));
    }
    assert.equal((await c.query("SELECT EXISTS(SELECT 1 FROM pg_proc p,LATERAL aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a WHERE p.oid=$1 AND a.grantee=0 AND a.privilege_type='EXECUTE') allowed",[fn.oid])).rows[0]!.allowed,false);
   }
   for(const role of ["anon","authenticated","service_role"]){
    await c.query("SET ROLE "+role);
    for(const [name,args] of Object.entries(expected))await assert.rejects(c.query("SELECT budograph_private."+name+"("+args.split(",").map(t=>"NULL::"+t).join(",")+")"),{code:"42501"});
    await c.query("RESET ROLE");await c.query("SET ROLE budograph_migrator");
   }
   for(const role of ["budograph_runtime","anon","authenticated","service_role"])for(const table of ["public.portal_access","public.portal_control_command","budograph_private.portal_rate_window"])
    assert.equal((await c.query("SELECT has_table_privilege($1,$2,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE') allowed",[role,table])).rows[0]!.allowed,false);
   const variants=["ALTER TABLE public.portal_access DISABLE ROW LEVEL SECURITY","ALTER TABLE public.portal_access ADD COLUMN r1_unapproved text","DROP INDEX public.portal_access_parent","ALTER FUNCTION budograph_private.portal_self(uuid,text) SET search_path=public,pg_temp","GRANT SELECT ON public.portal_access TO budograph_runtime","GRANT EXECUTE ON FUNCTION budograph_private.portal_event_deadline(uuid) TO budograph_runtime","REVOKE EXECUTE ON FUNCTION budograph_private.portal_self(uuid,text) FROM budograph_runtime","ALTER TABLE public.portal_access DROP CONSTRAINT portal_access_event_id_parent_code_id_request_id_parent_ki_fkey"];
   for(const sql of variants){await c.query("BEGIN");try{await c.query(sql);await assert.rejects(verifyProductionCatalog(c,contract.catalogs.production));}finally{await c.query("ROLLBACK");}await verifyProductionCatalog(c,contract.catalogs.production);}
  });
 }finally{await db.close();}
});

function controlledPool(db:AccessDisposable,intercept:(sql:string,execute:()=>Promise<{rows:unknown[]}>,client:PoolClient)=>Promise<{rows:unknown[]}>):TransactionPool{
 return {async connect(){const c=await db.runtime.connect();return {query:(sql:string,values?:unknown[])=>intercept(sql,()=>c.query(sql,values),c),on:c.on.bind(c),removeListener:c.removeListener.bind(c),release:c.release.bind(c)};}};
}
const declarationIntent=(f:Awaited<ReturnType<typeof setup>>,version=1)=>({expectedRequestVersion:version,expectedConfigVersion:f.opened.configVersion,privateCodeSaved:true,declaration:f.declaration(f.opened.configVersion),operationKey:randomUUID()});

test("R1 before-commit failure rolls back intake; committed-but-lost reply resolves original root/key after exchange and closure",async()=>{
 const db=await openDisposable();try{
  for(const phase of ["BEFORE","AFTER"]){
   const f=await setup(db),s=await f.service.start(f.event,{expectedConfigVersion:f.opened.configVersion},"192.0.2.110"),intent=declarationIntent(f);let injected=false;
   const pool=controlledPool(db,async(sql,execute)=>{const value=await execute();if(!injected&&(phase==="BEFORE"&&sql.startsWith("SELECT budograph_private.portal_submit_initial")||phase==="AFTER"&&sql==="COMMIT")){injected=true;throw Error("Synthetic isolated transaction fault");}return value;});
   const faulty=createParticipantPortalService(pool,f.serviceOptions);
   await assert.rejects(faulty.submit(f.event,s.sessionSecret,intent),{code:phase==="AFTER"?"OUTCOME_UNKNOWN":"CONTROLS_UNAVAILABLE"});assert.equal(injected,true);
   const row=await owner(db,async c=>(await c.query("SELECT workflow,(SELECT count(*)::int FROM public.portal_registration_revision WHERE event_id=$1) revisions,(SELECT count(*)::int FROM public.portal_command WHERE event_id=$1) receipts FROM public.portal_registration WHERE event_id=$1",[f.event])).rows[0]!);
   assert.equal(row.workflow,phase==="AFTER"?"PENDING":"DRAFT");assert.equal(row.revisions,phase==="AFTER"?1:0);assert.equal(row.receipts,phase==="AFTER"?1:0);
   if(phase==="AFTER"){
    await f.service.setAvailability(f.user,f.event,{expectedConfigVersion:f.opened.configVersion,availability:"CLOSED",operationKey:randomUUID()});
    const fresh=await f.service.exchange(f.event,{code:s.body.privateCode},"192.0.2.111");assert.equal((await f.service.operation(f.event,fresh.sessionSecret,null,"INITIAL",intent.operationKey)).outcome,"COMMITTED");assert.equal((await f.service.submit(f.event,fresh.sessionSecret,intent)).replayed,true);
   }else{assert.equal((await f.service.operation(f.event,s.sessionSecret,null,"INITIAL",intent.operationKey)).outcome,"UNKNOWN");assert.equal((await f.service.submit(f.event,s.sessionSecret,intent)).replayed,false);}
  }
 }finally{await db.close();}
});

test("R1 an in-flight uncommitted INITIAL receipt is UNKNOWN, then resolves the same original key",async()=>{
 const db=await openDisposable();try{
  const f=await setup(db),s=await f.service.start(f.event,{expectedConfigVersion:f.opened.configVersion},"192.0.2.112"),intent=declarationIntent(f);
  let release!:()=>void,ready!:()=>void;const gate=new Promise<void>(r=>{release=r;}),entered=new Promise<void>(r=>{ready=r;});
  const service=createParticipantPortalService(controlledPool(db,async(sql,execute)=>{const result=await execute();if(sql.startsWith("SELECT budograph_private.portal_submit_initial")){ready();await gate;}return result;}),f.serviceOptions);
  const writing=service.submit(f.event,s.sessionSecret,intent);try{await entered;assert.equal((await f.service.operation(f.event,s.sessionSecret,null,"INITIAL",intent.operationKey)).outcome,"UNKNOWN");}finally{release();}
  assert.equal((await writing).replayed,false);assert.equal((await f.service.operation(f.event,s.sessionSecret,null,"INITIAL",intent.operationKey)).outcome,"COMMITTED");
 }finally{await db.close();}
});

async function waitBlocked(c:PoolClient,pid:()=>number|null){
 const until=Date.now()+2000;while(Date.now()<until){if(pid()&&(await c.query("SELECT cardinality(pg_blocking_pids($1))>0 blocked",[pid()])).rows[0]!.blocked)return;await new Promise(r=>setTimeout(r,5));}throw Error("Synthetic writer did not reach witnessed Event lock");
}
test("R1 closure/submit and revoke/exchange races follow actual Event lock order without surviving authority",async()=>{
 const db=await openDisposable();try{
  for(const first of ["CLOSE","SUBMIT","REVOKE","EXCHANGE"]){
   const f=await setup(db),s=await f.service.start(f.event,{expectedConfigVersion:f.opened.configVersion},"192.0.2.120"),intent=declarationIntent(f);let onePid:number|null=null,twoPid:number|null=null;
   // The CLOSE-first writer intentionally carries the next configuration
   // version, so this case tests closure itself rather than stale precedence.
   if(first==="CLOSE"){intent.expectedConfigVersion++;intent.declaration.noticeVersion++;}
   const watch=(set:(n:number)=>void)=>createParticipantPortalService(controlledPool(db,async(sql,execute,c)=>{if(/^SELECT budograph_private.portal_(set_availability|submit_initial|revoke_request_access|exchange)\(/.test(sql)){set((await c.query("SELECT pg_backend_pid() pid")).rows[0]!.pid);}return execute();}),f.serviceOptions);
   const one=watch(n=>{onePid=n;}),two=watch(n=>{twoPid=n;}),lock=await db.migrator.connect();let a:Promise<unknown>|undefined,b:Promise<unknown>|undefined;
   const close=(service:ReturnType<typeof createParticipantPortalService>)=>service.setAvailability(f.user,f.event,{expectedConfigVersion:f.opened.configVersion,availability:"CLOSED",operationKey:randomUUID()});
   const submit=(service:ReturnType<typeof createParticipantPortalService>)=>service.submit(f.event,s.sessionSecret,intent);
   const revoke=(service:ReturnType<typeof createParticipantPortalService>)=>service.revoke(f.user,f.event,s.body.requestId,{expectedCodeVersion:1,operationKey:randomUUID()});
   const exchange=(service:ReturnType<typeof createParticipantPortalService>)=>service.exchange(f.event,{code:s.body.privateCode},"192.0.2.121");
   try{
    await lock.query("BEGIN");await lock.query("SELECT id FROM public.event WHERE id=$1 FOR UPDATE",[f.event]);
    a=first==="CLOSE"?close(one):first==="SUBMIT"?submit(one):first==="REVOKE"?revoke(one):exchange(one);void a.catch(()=>{});await waitBlocked(lock,()=>onePid);
    b=first==="CLOSE"?submit(two):first==="SUBMIT"?close(two):first==="REVOKE"?exchange(two):revoke(two);void b.catch(()=>{});await waitBlocked(lock,()=>twoPid);
    await lock.query("COMMIT");
   }finally{await lock.query("ROLLBACK");lock.release();}
   const results=await Promise.allSettled([a!,b!]);assert.equal(results[0]!.status,"fulfilled");
   if(first==="CLOSE"||first==="REVOKE"){assert.equal(results[1]!.status,"rejected");assert.equal(results[1]!.status==="rejected"&&results[1]!.reason.code,first==="CLOSE"?"REGISTRATION_CLOSED":"ACCESS_UNAVAILABLE");}
   else assert.equal(results[1]!.status,"fulfilled");
   if(first==="REVOKE"||first==="EXCHANGE"){
    await assert.rejects(f.service.self(f.event,s.sessionSecret),{code:"ACCESS_UNAVAILABLE"});
    if(first==="EXCHANGE"&&results[0]!.status==="fulfilled")await assert.rejects(f.service.self(f.event,(results[0]!.value as {sessionSecret:string}).sessionSecret),{code:"ACCESS_UNAVAILABLE"});
   }else{
    assert.equal(await owner(db,async c=>(await c.query("SELECT count(*)::int n FROM public.portal_registration_revision WHERE event_id=$1",[f.event])).rows[0]!.n),first==="SUBMIT"?1:0);
    if(first==="CLOSE")await assert.rejects(f.service.submit(f.event,s.sessionSecret,declarationIntent(f)),{code:"STALE_CONFIG"});
   }
  }
 }finally{await db.close();}
});
