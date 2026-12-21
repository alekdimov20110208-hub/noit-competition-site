// SPDX-License-Identifier: GPL-3.0-only
import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {readFile,writeFile} from "node:fs/promises";
import {dirname,join} from "node:path";
import {openLifecycleDisposable,seedLifecycle,seedParticipation,readLifecycleSource,noteSensitive,type LifecycleDisposable} from "./helpers/participant-lifecycle-disposable.ts";
import {nativeHash,type LifecycleSource,type LifecycleSelection} from "../src/participant-portal/native-validation.ts";
import {buildSnapshot} from "../src/seminar/snapshot.ts";
import {createSeminarService} from "../src/seminar/service.ts";
import {createApp} from "../src/app.ts";
import {PortalError} from "../src/participant-portal/contracts.ts";
import {sessionCookie} from "../src/participant-portal/access.ts";
import type {TransactionPool,TransactionClient} from "../src/db/transaction.ts";
type Fixture=Omit<Awaited<ReturnType<typeof seedLifecycle>>,"cutover"|"entries">;
async function source(db:LifecycleDisposable,f:Fixture){return readLifecycleSource(db,f.event,f.user.id);}
async function selected(db:LifecycleDisposable,f:Fixture,id:string,action:LifecycleSelection["action"],extra:Record<string,unknown>={}){
 const s=await source(db,f),r=s.portal.requests.find(x=>x.id===id)!;
 return {action,requestId:id,requestVersion:r.version,reviewedRevision:r.pendingRevision??s.portal.people.find(x=>x.id===r.canonicalPersonId)!.acceptedRevision,...extra};
}
async function perform(f:Fixture,input:unknown,conflict=false){const p=await f.service.lifecycle.preview(f.user,f.event,input);await noteSensitive(p.token);assert.equal(p.acceptable,true);const key=randomUUID();await noteSensitive(key);const command={operationKey:key,token:p.token,approved:true,conflictedRemovalApproved:conflict};const result=await f.service.lifecycle.commit(f.user,f.event,command);assert.equal(result.outcome,"COMMITTED");return {result,command};}
async function change(db:LifecycleDisposable,f:Awaited<ReturnType<typeof seedLifecycle>>,index:number,kind:"CORRECTION"|"WITHDRAWAL",group=0){
 const s=await source(db,f),r=s.portal.requests.find(x=>x.id===f.entries[index]!.id)!,person=s.portal.people.find(x=>x.id===r.canonicalPersonId)!;
 const declaration={...r.revisions.find(x=>x.revision===person.acceptedRevision)!.declaration!,noticeVersion:s.portal.config.version,clubId:s.program.groups[group]!.clubId,preferredGroupId:s.program.groups[group]!.id};
 const key=randomUUID();await noteSensitive(key);return f.service.change(f.event,f.entries[index]!.secret,{kind,expectedRequestVersion:r.version,expectedConfigVersion:s.portal.config.version,expectedParticipationVersion:person.version,...(kind==="CORRECTION"?{declaration}:{}),operationKey:key});
}
async function newRoot(db:LifecycleDisposable,f:Fixture,group=0){const s=await source(db,f),g=s.program.groups[group]!;const start=await f.service.start(f.event,{expectedConfigVersion:s.portal.config.version},"198.51.100."+(10+group));await noteSensitive(start.sessionSecret,start.body.privateCode);await f.service.submit(f.event,start.sessionSecret,{expectedRequestVersion:start.body.requestVersion,expectedConfigVersion:s.portal.config.version,declaration:{displayName:"Private lifecycle "+randomUUID(),clubId:g.clubId,blockId:f.block,adultAttestation:true,noticeVersion:s.portal.config.version,preferredGroupId:g.id,contactEmail:null,experienceText:null,personalEquipment:[]},privateCodeSaved:true,operationKey:randomUUID()});return start;}
/** Fresh negative snapshot only. No submitted roots, access credentials or CUTOVER receipt. */
async function conflictedFixture(db:LifecycleDisposable){
 const c=await db.migrator.connect();
 async function guard(){
  const rows=(await c.query(`SELECT t.oid,t.xmin::text generation,t.tgenabled,current_setting('session_replication_role') AS mode
   FROM pg_trigger t WHERE t.tgrelid='public.seminar_program'::regclass AND t.tgname='portal_derived_writer_v6'
   AND t.tgfoid='budograph_private.portal_derived_writer_guard()'::regprocedure`)).rows;
  assert.equal(rows.length,1);assert.equal(rows[0]!.tgenabled,"O");assert.equal(rows[0]!.mode,"origin");
  return rows[0]!;
 }
 let committed=false;
 try{
  await c.query("BEGIN");
  // Exclude trigger DDL while permitting the ordinary fixture inserts on a second connection.
  await c.query("LOCK TABLE public.seminar_program IN SHARE UPDATE EXCLUSIVE MODE");
  const before=await guard();
  const f=await seedParticipation(db,{people:0,prepare:false,supply:10});
  await noteSensitive(f.event,f.member,f.user.id,f.user.email);
  const x=(await c.query(`SELECT to_jsonb(e) AS event,p.document AS program,p.revision AS "programRevision",
   (SELECT jsonb_agg(to_jsonb(t) ORDER BY t.id) FROM public.task t WHERE t.event_id=e.id AND t.deleted_at IS NULL) tasks
   FROM public.event e JOIN public.seminar_program p ON p.event_id=e.id
   JOIN public.event_member m ON m.event_id=e.id AND m.user_id=e.owner_user_id
   WHERE e.id=$1 AND e.owner_user_id=$2 AND m.id=$3 AND m.access_role='ORGANIZER' AND e.archived_at IS NULL
   AND NOT EXISTS(SELECT 1 FROM public.seminar_task_link WHERE event_id=e.id) FOR UPDATE OF e`,
   [f.event,f.user.id,f.member])).rows[0] as Pick<LifecycleSource,"event"|"program"|"programRevision"|"tasks">;
  assert.ok(x);assert.equal(x.tasks.length,1);assert.deepEqual(x.program,f.program);
  const actual=buildSnapshot(structuredClone(x.program),structuredClone(x.event),x.programRevision,f.member,structuredClone(x.tasks),[]);
  assert.equal(actual.incomplete.length,0);assert.equal(actual.validation.outcome,"conflict");
  const fields=["rule","code","status","sessionIds","entityIds","poolId","interval","deficit","actual","required","totalDemand","availableSupply"];const blockers=actual.validation.findings.map(x=>Object.fromEntries(Object.entries(x).filter(([k])=>fields.includes(k))));assert.equal(blockers.some(x=>x.rule==="R08"&&x.deficit===6),true);
  assert.ok(blockers.every(v=>v.rule==="R08"&&v.status==="conflict"&&v.deficit===6));
  const state=(await c.query(`UPDATE public.portal_event_state s SET attendance_mode='DERIVED',
   attendance_epoch=attendance_epoch+1,request_epoch=request_epoch+1
   WHERE s.event_id=$1 AND s.attendance_mode='MANUAL' AND s.source_program_revision=$2 AND s.source_event_version=$3
   AND NOT EXISTS(SELECT 1 FROM public.portal_registration WHERE event_id=$1)
   AND NOT EXISTS(SELECT 1 FROM public.portal_person WHERE event_id=$1)
   AND NOT EXISTS(SELECT 1 FROM public.portal_native_gate WHERE event_id=$1)
   RETURNING s.registration_contract_id,s.attendance_epoch,s.config_version`,[f.event,x.programRevision,x.event.version])).rows[0];
  assert.ok(state?.registration_contract_id);
  const during=await guard();assert.deepEqual(during,before);
  const entries:{id:string;secret?:never;code?:never}[]=[];
  for(const g of x.program.groups)for(let i=0;i<8;i++){
   const id=randomUUID(),person=randomUUID();
   const declaration={displayName:"Sample "+(entries.length+1),clubId:g.clubId,blockId:f.block,adultAttestation:true,noticeVersion:state.config_version,preferredGroupId:g.id,contactEmail:null,experienceText:null,personalEquipment:[]};
   await c.query(`INSERT INTO public.portal_registration(id,event_id,version,workflow,latest_revision,last_decision,canonical_person_id,privacy_expires_at)
    VALUES($1,$2,3,'CLOSED',1,'ACCEPTED',$3,clock_timestamp()+interval '1 day')`,[id,f.event,person]);
   await c.query(`INSERT INTO public.portal_registration_revision(event_id,request_id,revision,kind,declaration,config_version_seen,notice_version)
    VALUES($1,$2,1,'INITIAL',$3::jsonb,$4,$4)`,[f.event,id,JSON.stringify(declaration),state.config_version]);
   await c.query(`INSERT INTO public.portal_person(event_id,id,version,status,primary_request_id,accepted_request_id,accepted_revision,group_id,club_id,block_id,access_epoch,confirmed_by_member_id,confirmed_at)
    VALUES($1,$2,1,'ACTIVE',$3,$3,1,$4,$5,$6,1,$7,clock_timestamp())`,[f.event,person,id,g.id,g.clubId,f.block,f.member]);
   entries.push({id});
  }
  const digest=(await c.query("SELECT budograph_private.portal_native_basis_digest($1) basis",[f.event])).rows[0]!.basis;
  const proof={sourceDigest:digest,programRevision:x.programRevision,attendanceEpoch:state.attendance_epoch,eventVersion:x.event.version,contractId:state.registration_contract_id,nativeDigest:nativeHash(actual.snapshot),outcome:"CONFLICTED",blockers};
  await c.query("SELECT budograph_private.portal_lifecycle_record_native($1,$2,$3,$4::jsonb)",[f.event,f.member,digest,JSON.stringify(proof)]);
  await c.query("SET CONSTRAINTS ALL IMMEDIATE");
  assert.deepEqual(await guard(),before);
  await c.query("COMMIT");committed=true;
  const after=await guard();assert.deepEqual(after,before);
  const s=await readLifecycleSource(db,f.event,f.user.id);
  assert.equal(s.nativeGate.state,"CONFLICTED");assert.equal(s.portal.config.attendanceMode,"DERIVED");
  assert.deepEqual(s.program,x.program);assert.equal(s.programRevision,x.programRevision);
  const active=s.portal.people.filter(p=>p.status==="ACTIVE");
  const counts=s.program.groups.map(g=>active.filter(p=>p.groupId===g.id).length);
  const edges=new Set(active.flatMap(p=>s.program.sessions.filter(v=>v.groupIds.includes(p.groupId)).map(v=>p.id+"/"+v.id)));
  const reservations=s.program.sessions.flatMap(v=>v.equipment.map(e=>e.quantity));
  assert.equal(active.length,16);assert.deepEqual(counts,[8,8]);assert.equal(s.program.sessions.length,6);assert.equal(edges.size,48);
  assert.deepEqual(reservations,[8,8]);assert.equal(s.program.equipmentPools[0]!.totalUnits,10);
  assert.deepEqual(s.nativeEvaluation.blockers,blockers);
  console.log("R08 fixture",JSON.stringify({before,during,after,active:active.length,counts,edges:edges.size,reservations,deficit:blockers[0]!.deficit,state:s.nativeGate.state}));
  return {...f,entries,seminar:createSeminarService(db.runtime)};
 }catch(e){if(!committed)await c.query("ROLLBACK");throw e;}finally{c.release();}
}

async function gate(t:TestContext,title:string,work:()=>Promise<void>){let passed=false;await t.test(title,async()=>{await work();passed=true;});assert.equal(passed,true,"STOP after failed mandatory gate; no subsequent product checks");}
async function denied(p:Promise<unknown>){await assert.rejects(p,(e:unknown)=>e instanceof PortalError&&[400,401,403,404,409].includes(e.statusCode));}
async function marked(db:LifecycleDisposable,options:Parameters<typeof seedLifecycle>[1]={}){const f=await seedLifecycle(db,options);await noteSensitive(f.event,f.member,f.user.id,f.user.email,...f.entries.flatMap(x=>[x.id,x.secret,x.code]));await source(db,f);return f;}
async function totals(db:LifecycleDisposable,f:Fixture){const c=await db.migrator.connect();try{return (await c.query("SELECT (SELECT count(*)::int FROM public.seminar_decision WHERE event_id=$1) decisions,(SELECT count(*)::int FROM public.portal_control_command WHERE event_id=$1 AND operation_kind='LIFECYCLE') receipts,(SELECT count(*)::int FROM budograph_private.portal_lifecycle_write WHERE event_id=$1) contexts",[f.event])).rows[0]!;}finally{c.release();}}
const equipment=(p:{label:string;equipmentType:string;totalUnits:number;unavailableUnits:number})=>({label:p.label,equipmentType:p.equipmentType,totalUnits:p.totalUnits,unavailableUnits:p.unavailableUnits});
function faultPool(db:LifecycleDisposable,mode:"lost"|"abort"):TransactionPool{let once=true;return {async connect(){const c=await db.runtime.connect();return {async query(sql:string,values?:unknown[]){if(once&&sql==="COMMIT"&&mode==="abort"){once=false;await c.query("ROLLBACK");throw Object.assign(new Error("synthetic precommit abort"),{code:"40001"});}const result=await c.query(sql,values);if(once&&sql==="COMMIT"&&mode==="lost"){once=false;throw Object.assign(new Error("synthetic lost commit reply"),{code:"08006"});}return result;},on:c.on.bind(c),removeListener:c.removeListener.bind(c),release:c.release.bind(c)} as TransactionClient;}};}
test("L02 L13 L15 L16 R06-R08 independent remaining writer/security/bounds acceptance",async t=>{
 const db=await openLifecycleDisposable();try{
 await gate(t,"runtime private contexts, internal EXECUTE and role boundaries deny without grants",async()=>{
  const c=await db.migrator.connect();try{
   const roles=["budograph_runtime","anon","authenticated","service_role"];
   const internal=(await c.query("SELECT p.oid,p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='budograph_private' AND p.proname IN ('portal_lifecycle_record_native','portal_native_basis_digest','portal_seed_guarded_cutover_gate','portal_cutover_v6_core') ORDER BY 2")).rows;assert.equal(internal.length,4);
   for(const role of roles){for(const p of internal)assert.equal((await c.query("SELECT has_function_privilege($1,$2::oid,'EXECUTE') permitted",[role,p.oid])).rows[0]!.permitted,false);
    await c.query("BEGIN");try{await c.query("SET ROLE "+role);await assert.rejects(c.query("SELECT * FROM budograph_private.portal_lifecycle_write"),{code:"42501"});}finally{await c.query("ROLLBACK");}
    await c.query("BEGIN");try{await c.query("SET ROLE "+role);await assert.rejects(c.query("SELECT budograph_private.portal_native_basis_digest($1)",[randomUUID()]),{code:"42501"});}finally{await c.query("ROLLBACK");}
   }
  }finally{c.release();}
 });
 await gate(t,"forged trust settings and runtime direct Event/Program/task writers fail without effect",async()=>{
  const f=await marked(db),before=await source(db,f),baseline=await totals(db,f);
  for(const sql of ["UPDATE public.seminar_program SET revision=revision+1 WHERE event_id=$1","UPDATE public.event SET name=name||' forbidden' WHERE id=$1","UPDATE public.task SET title=title||' forbidden' WHERE event_id=$1"]){
   const c=await db.runtime.connect();try{await c.query("BEGIN");await c.query("SELECT set_config('budograph.portal_lifecycle_write','trusted',true),set_config('budograph.portal_derived_writer','true',true)");await assert.rejects(c.query(sql,[f.event]),{code:"P0021",message:"DERIVED_WRITER_BLOCKED"});}finally{await c.query("ROLLBACK");c.release();}
  }
  const after=await source(db,f);assert.equal(nativeHash(after.program),nativeHash(before.program));assert.equal(nativeHash(after.portal.people),nativeHash(before.portal.people));assert.deepEqual(await totals(db,f),baseline);
 });
 await gate(t,"wrong Event/root/actor, revoked and truly expired private access deny without leaks",async()=>{
  const a=await marked(db),b=await marked(db);await denied(a.service.self(b.event,a.entries[0]!.secret));
  await denied(a.service.lifecycle.preview(a.user,b.event,await selected(db,b,b.entries[0]!.id,"REMOVE",{reason:"ORGANIZER_REMOVAL"})));
  await denied(a.service.lifecycle.preview(a.user,a.event,{action:"REMOVE",requestId:b.entries[0]!.id,requestVersion:1,reviewedRevision:1,reason:"ORGANIZER_REMOVAL"}));
  const self=await a.service.self(a.event,a.entries[0]!.secret);await a.service.revoke(a.user,a.event,a.entries[0]!.id,{expectedCodeVersion:self.codeVersion,operationKey:randomUUID()});await denied(a.service.self(a.event,a.entries[0]!.secret));
  const c=await db.migrator.connect();try{await c.query("UPDATE public.portal_access SET expires_at=clock_timestamp()-interval '1 second' WHERE event_id=$1 AND request_id=$2 AND kind='SESSION'",[a.event,a.entries[1]!.id]);}finally{c.release();}await denied(a.service.self(a.event,a.entries[1]!.secret));
  assert.equal((await source(db,a)).portal.people.filter(x=>x.status==="ACTIVE").length,16);
 });
 await gate(t,"current Organizer membership is rechecked for old preview and receipt",async()=>{
  const f=await marked(db),other={id:"synthetic-"+randomUUID(),name:"Synthetic alternate",email:randomUUID()+"@example.invalid"},member=randomUUID();await noteSensitive(other.id,other.email,member);
  const c=await db.migrator.connect();try{await c.query('INSERT INTO public."user"(id,name,email,"emailVerified",active,"createdAt","updatedAt") VALUES($1,$2,$3,true,true,clock_timestamp(),clock_timestamp())',[other.id,other.name,other.email]);await c.query("INSERT INTO public.event_member(id,event_id,user_id,access_role,operational_role) VALUES($1,$2,$3,'ORGANIZER','Synthetic')",[member,f.event,other.id]);}finally{c.release();}
  const p=await f.service.lifecycle.preview(other,f.event,await selected(db,f,f.entries[0]!.id,"REMOVE",{reason:"ORGANIZER_REMOVAL"}));await noteSensitive(p.token);const key=randomUUID();
  const changeRole=await db.migrator.connect();try{await changeRole.query("UPDATE public.event_member SET access_role='MEMBER' WHERE event_id=$1 AND id=$2",[f.event,member]);}finally{changeRole.release();}
  await denied(f.service.lifecycle.commit(other,f.event,{operationKey:key,token:p.token,approved:true,conflictedRemovalApproved:false}));await denied(f.service.lifecycle.receipt(other,f.event,key));assert.equal((await totals(db,f)).receipts,0);
 });
 await gate(t,"actual Fastify routes require Origin/CSRF and Organizer authentication; private replies no-store",async()=>{
  const f=await marked(db),origin=f.optionsForService.publicAppUrl;
  const app=createApp({logger:false,checkDatabase:async()=>{},participantPortal:{service:f.service,origin},seminar:f.seminar,authentication:{baseURL:origin,publicAppUrl:origin,auth:{api:{getSession:async({headers})=>headers.get("authorization")==="Bearer synthetic-owner"?{user:{...f.user,active:true,emailVerified:true}}:null},handler:async()=>new Response(null,{status:404})}}});
  try{
   const url="/api/events/"+f.event+"/participant-portal/admin/lifecycle-state",cookie=sessionCookie(f.entries[0]!.secret,60).split(";")[0]!;
   const participant=await app.inject({method:"GET",url,headers:{cookie}});assert.equal(participant.statusCode,401);assert.equal(participant.headers["cache-control"],"no-store");
   const good=await app.inject({method:"GET",url,headers:{authorization:"Bearer synthetic-owner"}});assert.equal(good.statusCode,200);assert.equal(good.headers["cache-control"],"no-store");assert.equal(good.headers["referrer-policy"],"no-referrer");
   for(const headers of [{origin:"https://foreign.invalid","x-budograph-portal":"1","content-type":"application/json"},{origin,"content-type":"application/json"},{origin,"x-budograph-portal":"1","content-type":"application/json","sec-fetch-site":"cross-site"}]){
    const r=await app.inject({method:"POST",url:url.replace("lifecycle-state","lifecycle-previews"),headers:{authorization:"Bearer synthetic-owner",...headers},payload:{}});assert.ok(r.statusCode===400||r.statusCode===403);assert.equal(r.body.includes(f.entries[0]!.secret),false);assert.equal(r.body.includes(f.user.email),false);
   }
  }finally{await app.close();}
 });
 await gate(t,"exact 32 ordinary revisions retain the first withdrawal33; no immediate ACTIVE effect",async()=>{
  const f=await marked(db),s=await source(db,f),r=s.portal.requests.find(x=>x.id===f.entries[0]!.id)!,person=s.portal.people.find(x=>x.primaryRequestId===r.id)!,declaration=r.revisions.find(x=>x.revision===person.acceptedRevision)!.declaration!;
  const c=await db.migrator.connect();try{await c.query("BEGIN");for(let n=2;n<=32;n++)await c.query("INSERT INTO public.portal_registration_revision(event_id,request_id,revision,kind,declaration,base_participation_version,config_version_seen,notice_version) VALUES($1,$2,$3,'CORRECTION',$4::jsonb,1,$5,$5)",[f.event,r.id,n,JSON.stringify({...declaration,noticeVersion:s.portal.config.version}),s.portal.config.version]);await c.query("UPDATE public.portal_registration SET latest_revision=32,version=32 WHERE event_id=$1 AND id=$2",[f.event,r.id]);await c.query("UPDATE public.portal_event_state SET request_epoch=request_epoch+31 WHERE event_id=$1",[f.event]);await c.query("COMMIT");}catch(e){await c.query("ROLLBACK");throw e;}finally{c.release();}
  const input={expectedRequestVersion:32,expectedConfigVersion:s.portal.config.version,expectedParticipationVersion:1,operationKey:randomUUID()};await denied(f.service.change(f.event,f.entries[0]!.secret,{...input,kind:"CORRECTION",declaration:{...declaration,noticeVersion:s.portal.config.version}}));
  const result=await f.service.change(f.event,f.entries[0]!.secret,{...input,kind:"WITHDRAWAL",operationKey:randomUUID()});assert.equal(result.revision,33);
  await denied(f.service.change(f.event,f.entries[0]!.secret,{...input,kind:"WITHDRAWAL",expectedRequestVersion:result.requestVersion,operationKey:randomUUID()}));
  const after=await source(db,f);assert.equal(after.portal.people.filter(x=>x.status==="ACTIVE").length,16);assert.equal(after.programRevision,s.programRevision);assert.equal(nativeHash(after.program),nativeHash(s.program));
 });
 await gate(t,"60 ACTIVE and200 retained roots are hard limits, not automatic selection",async()=>{
  const f=await marked(db,{people:30,manual:30,capacity:31,reservation:31,supply:62}),s=await source(db,f);assert.equal(s.portal.people.filter(x=>x.status==="ACTIVE").length,60);assert.equal(s.portal.people.filter(x=>x.status==="ACTIVE").reduce((n,p)=>n+s.program.sessions.filter(session=>session.groupIds.includes(p.groupId)).length,0),180);
  const next=await newRoot(db,f);await denied(f.service.lifecycle.preview(f.user,f.event,await selected(db,f,next.body.requestId,"CONFIRM",{groupId:f.program.groups[0]!.id})));assert.equal((await source(db,f)).portal.people.filter(x=>x.status==="ACTIVE").length,60);
  const b=await marked(db),c=await db.migrator.connect();try{await c.query("INSERT INTO public.portal_registration(id,event_id,version,workflow,last_decision,privacy_expires_at) SELECT gen_random_uuid(),$1,1,'DRAFT','NONE',clock_timestamp()+interval '1 hour' FROM generate_series(1,184)",[b.event]);await c.query("UPDATE public.portal_event_state SET request_epoch=request_epoch+184 WHERE event_id=$1",[b.event]);assert.equal((await c.query("SELECT count(*)::int n FROM public.portal_registration WHERE event_id=$1",[b.event])).rows[0]!.n,200);}finally{c.release();}
  const bs=await source(db,b);await denied(b.service.start(b.event,{expectedConfigVersion:bs.portal.config.version},"198.51.100.220"));assert.equal((await source(db,b)).portal.requests.length,200);
 });
 await gate(t,"same-root correction versus final REMOVE serializes without orphan or partial participation",async()=>{
  const f=await marked(db),p=await f.service.lifecycle.preview(f.user,f.event,await selected(db,f,f.entries[0]!.id,"REMOVE",{reason:"ORGANIZER_REMOVAL"}));await noteSensitive(p.token);
  const results=await Promise.allSettled([change(db,f,0,"CORRECTION"),f.service.lifecycle.commit(f.user,f.event,{operationKey:randomUUID(),token:p.token,approved:true,conflictedRemovalApproved:false})]);assert.equal(results.filter(x=>x.status==="fulfilled").length,1);const s=await source(db,f);const active=s.portal.people.filter(x=>x.status==="ACTIVE").length;assert.ok(active===15||active===16);assert.equal(s.program.groups.reduce((n,g)=>n+g.expectedHeadcount,0),active);assert.equal((await totals(db,f)).contexts,0);
 });
 await gate(t,"Event/Program/task competing writers cannot steal another backend context; config changes stale previews",async()=>{
  for(const sql of ["UPDATE public.event SET name=name||' bypass' WHERE id=$1","UPDATE public.seminar_program SET revision=revision+1 WHERE event_id=$1","UPDATE public.task SET title=title||' bypass' WHERE event_id=$1"]){
   const f=await marked(db),p=await f.service.lifecycle.preview(f.user,f.event,await selected(db,f,f.entries[0]!.id,"REMOVE",{reason:"ORGANIZER_REMOVAL"}));await noteSensitive(p.token);
   const attacker=async()=>{const c=await db.runtime.connect();try{await c.query("BEGIN");try{await c.query(sql,[f.event]);}finally{await c.query("ROLLBACK");}}finally{c.release();}};
   const result=await Promise.allSettled([f.service.lifecycle.commit(f.user,f.event,{operationKey:randomUUID(),token:p.token,approved:true,conflictedRemovalApproved:false}),attacker()]);assert.equal(result[0]!.status,"fulfilled");assert.equal(result[1]!.status,"rejected");if(result[1]!.status==="rejected")assert.equal((result[1]!.reason as {code:string}).code,"P0021");assert.equal((await source(db,f)).portal.people.filter(x=>x.status==="ACTIVE").length,15);
  }
  const f=await marked(db),s=await source(db,f),p=await f.service.lifecycle.preview(f.user,f.event,await selected(db,f,f.entries[0]!.id,"REMOVE",{reason:"ORGANIZER_REMOVAL"}));await noteSensitive(p.token);await f.service.setAvailability(f.user,f.event,{expectedConfigVersion:s.portal.config.version,availability:"PAUSED",operationKey:randomUUID()});await assert.rejects(f.service.lifecycle.commit(f.user,f.event,{operationKey:randomUUID(),token:p.token,approved:true,conflictedRemovalApproved:false}),{code:"STALE_SOURCE"});
 });
 await gate(t,"resource lost-COMMIT recovery is exact; aborted edit has no Program/audit/receipt effect",async()=>{
  const f=await conflictedFixture(db);await noteSensitive(f.event,f.member,f.user.id,...f.entries.flatMap(x=>[x.id,x.secret,x.code]));await perform(f,await selected(db,f,f.entries[0]!.id,"REMOVE",{reason:"ORGANIZER_REMOVAL"}),true);const before=await source(db,f),pool=before.program.equipmentPools[0]!,key=randomUUID(),input={expectedRevision:before.programRevision,entity:{...equipment(pool),totalUnits:16},restoration:{action:"RESOURCE_EDIT" as const,operationKey:key}};
  await assert.rejects(createSeminarService(faultPool(db,"lost")).entity(f.user,f.event,"equipmentPools",pool.id,"PUT",input),{code:"OUTCOME_UNKNOWN"});const receipt=await f.service.lifecycle.receipt(f.user,f.event,key);assert.equal(receipt.outcome,"COMMITTED");assert.deepEqual(await f.seminar.entity(f.user,f.event,"equipmentPools",pool.id,"PUT",input),receipt);await assert.rejects(f.seminar.entity(f.user,f.event,"equipmentPools",pool.id,"PUT",{...input,entity:{...input.entity,totalUnits:18}}),{code:"IDEMPOTENCY_CONFLICT"});
  const s=await source(db,f),meta=await totals(db,f),absent=randomUUID(),attempt={expectedRevision:s.programRevision,entity:{...equipment(s.program.equipmentPools[0]!),totalUnits:18},restoration:{action:"RESOURCE_EDIT" as const,operationKey:absent}};
  await assert.rejects(createSeminarService(faultPool(db,"abort")).entity(f.user,f.event,"equipmentPools",pool.id,"PUT",attempt));assert.equal((await f.service.lifecycle.receipt(f.user,f.event,absent)).outcome,"UNKNOWN");assert.equal(nativeHash((await source(db,f)).program),nativeHash(s.program));assert.deepEqual(await totals(db,f),meta);
 });
 await gate(t,"resource concurrent edits/stale recheck preserve durable STALE blocking and exact future-publication contract",async()=>{
  const f=await conflictedFixture(db);await noteSensitive(f.event,f.member,f.user.id,...f.entries.flatMap(x=>[x.id,x.secret,x.code]));await perform(f,await selected(db,f,f.entries[0]!.id,"REMOVE",{reason:"ORGANIZER_REMOVAL"}),true);const before=await source(db,f),pool=before.program.equipmentPools[0]!;
  const publication=async(s:LifecycleSource)=>{const c=await db.runtime.connect();try{return await c.query("SELECT budograph_private.portal_assert_publication_ready($1,$2,$3,$4) result",[f.event,f.user.id,s.programRevision,s.portal.source.attendanceEpoch]);}finally{c.release();}};
  await assert.rejects(publication(before),{code:"P0021",message:"PUBLICATION_BLOCKED"});
  const results=await Promise.allSettled([16,18].map(totalUnits=>f.seminar.entity(f.user,f.event,"equipmentPools",pool.id,"PUT",{expectedRevision:before.programRevision,entity:{...equipment(pool),totalUnits},restoration:{action:"RESOURCE_EDIT",operationKey:randomUUID()}})));assert.equal(results.filter(x=>x.status==="fulfilled").length,1);assert.equal(results.filter(x=>x.status==="rejected").length,1);
  const stale=await source(db,f);assert.equal(stale.nativeGate.state,"STALE");assert.equal(stale.programRevision,before.programRevision+1);await assert.rejects(publication(stale),{code:"P0021",message:"PUBLICATION_BLOCKED"});
  await assert.rejects(f.seminar.entity(f.user,f.event,"equipmentPools",pool.id,"PUT",{expectedRevision:before.programRevision,entity:equipment(stale.program.equipmentPools[0]!),restoration:{action:"RESOURCE_RECHECK",operationKey:randomUUID()}}),{code:"STALE_SOURCE"});
  const interleaved=await Promise.allSettled([f.seminar.entity(f.user,f.event,"equipmentPools",pool.id,"PUT",{expectedRevision:stale.programRevision,entity:{...equipment(stale.program.equipmentPools[0]!),totalUnits:20},restoration:{action:"RESOURCE_EDIT",operationKey:randomUUID()}}),f.seminar.entity(f.user,f.event,"equipmentPools",pool.id,"PUT",{expectedRevision:stale.programRevision,entity:equipment(stale.program.equipmentPools[0]!),restoration:{action:"RESOURCE_RECHECK",operationKey:randomUUID()}})]);assert.equal(interleaved.filter(x=>x.status==="fulfilled").length,1);assert.equal(interleaved.filter(x=>x.status==="rejected").length,1);
  const current=await source(db,f);assert.ok(current.programRevision===stale.programRevision||current.programRevision===stale.programRevision+1);if(current.nativeGate.state==="STALE")await assert.rejects(publication(current),{code:"P0021",message:"PUBLICATION_BLOCKED"});
  const check={expectedRevision:current.programRevision,entity:equipment(current.program.equipmentPools[0]!),restoration:{action:"RESOURCE_RECHECK" as const,operationKey:randomUUID()}};if(current.nativeGate.state!=="VALID"){const final=await f.seminar.entity(f.user,f.event,"equipmentPools",pool.id,"PUT",check);assert.equal(final.outcome==="COMMITTED"&&final.effect.nativeState,"VALID");}else assert.equal(current.programRevision,stale.programRevision);const ready=(await publication(await source(db,f))).rows[0]!.result;assert.equal(ready.publicationPerformed,false);assert.equal(ready.ready,true);assert.equal((await totals(db,f)).contexts,0);
 });
 await gate(t,"real retained PG Program facts exercise every R03-R09 native rejection without accepting participants",async()=>{
  for(const rule of ["R03","R04","R05","R06","R07","R08","R09"]){
   const f=await seedParticipation(db),p=structuredClone(f.program);await noteSensitive(f.event,f.user.id,...f.entries.flatMap(x=>[x.id,x.secret,x.code]));
   if(rule==="R03")p.instructors[0]!.practiceTypes=["tai-jutsu"];
   if(rule==="R04")p.instructors[0]!.availability=[];
   if(rule==="R05")p.sessions[1]!.groupIds=[p.groups[0]!.id];
   if(rule==="R06")p.sessions[1]!.zoneId=p.zones[0]!.id;
   if(rule==="R07")p.zones[0]!.configuredCapacity=7;
   if(rule==="R08")p.equipmentPools[0]!.totalUnits=10;
   if(rule==="R09")p.sessions[0]!.equipment[0]!.quantity=5;
   const c=await db.migrator.connect();try{await c.query("UPDATE public.seminar_program SET document=$2::jsonb,revision=revision+1 WHERE event_id=$1",[f.event,JSON.stringify(p)]);const e=(await c.query("SELECT id,name,to_char(start_date,'YYYY-MM-DD') AS start_date,to_char(end_date,'YYYY-MM-DD') AS end_date,timezone,archived_at,version,created_at,updated_at FROM public.event WHERE id=$1",[f.event])).rows[0]!;const tasks=(await c.query("SELECT id,title,to_char(deadline,'YYYY-MM-DD') AS deadline,deadline_time,assigned_member_id,status,version FROM public.task WHERE event_id=$1",[f.event])).rows;const facts=buildSnapshot(structuredClone(p),e as unknown as Parameters<typeof buildSnapshot>[1],2,f.member,tasks as Parameters<typeof buildSnapshot>[4],[]);assert.ok(facts.validation.findings.some(x=>x.rule===rule));}finally{c.release();}
   let refused=false;try{const preview=await f.service.participation.preview(f.user,f.event,{});await noteSensitive(preview.token);refused=!preview.acceptable;}catch(e){assert.ok(e instanceof PortalError&&e.statusCode===409);refused=true;}assert.equal(refused,true);
   const observer=await db.migrator.connect();try{assert.equal((await observer.query("SELECT count(*)::int n FROM public.portal_person WHERE event_id=$1 AND status='ACTIVE'",[f.event])).rows[0]!.n,0);}finally{observer.release();}
  }
 });
 const control=JSON.parse(await readFile(process.env.NOIT03B2C1_CONTROL!,"utf8")) as {runtimeRoot:string};assert.ok(control.runtimeRoot);
 await writeFile(join(dirname(process.env.NOIT03B2C1_CONTROL!),"writer-acceptance.json"),JSON.stringify({verdict:"PASS",sourceImplementationModified:false,originalOraclesUnchanged:true,scope:"Actual owned synthetic SQL/service/HTTP negatives and races; no publication performed"},null,2)+"\n",{flag:"wx"});
 }finally{await db.close();}
});
