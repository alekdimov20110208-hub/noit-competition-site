// SPDX-License-Identifier: GPL-3.0-only
import test from "node:test";
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {openLifecycleDisposable,seedLifecycle,seedParticipation,readLifecycleSource,noteSensitive,type LifecycleDisposable} from "./helpers/participant-lifecycle-disposable.ts";
import {nativeHash,type LifecycleSource,type LifecycleSelection} from "../src/participant-portal/native-validation.ts";
import {buildSnapshot} from "../src/seminar/snapshot.ts";
import {createParticipantPortalService} from "../src/participant-portal/service.ts";
import {createSeminarService} from "../src/seminar/service.ts";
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
test("1B real owned PG17 lifecycle and restoration",async t=>{
 const db=await openLifecycleDisposable();try{
 await t.test("L01/L05 immutable correction then REJECT preserves accepted person and Program",async()=>{
  const f=await seedLifecycle(db),before=await source(db,f);await change(db,f,0,"CORRECTION");const pending=await source(db,f);assert.equal(pending.portal.requests.find(r=>r.id===f.entries[0]!.id)!.pendingRevision,2);assert.equal(nativeHash(pending.portal.people),nativeHash(before.portal.people));assert.equal(nativeHash(pending.program),nativeHash(before.program));
  await perform(f,await selected(db,f,f.entries[0]!.id,"REJECT"));const after=await source(db,f);assert.equal(nativeHash(after.portal.people),nativeHash(before.portal.people));assert.equal(after.programRevision,before.programRevision);assert.equal((await f.service.self(f.event,f.entries[0]!.secret)).acceptedRevision,1);
 });
 await t.test("L02 WITHDRAWAL supersedes correction under CLOSED without count change; cannot REJECT",async()=>{
  const f=await seedLifecycle(db);await change(db,f,0,"CORRECTION");const pre=await source(db,f);await f.service.setAvailability(f.user,f.event,{expectedConfigVersion:pre.portal.config.version,availability:"CLOSED",operationKey:randomUUID()});await change(db,f,0,"WITHDRAWAL");const s=await source(db,f),r=s.portal.requests.find(x=>x.id===f.entries[0]!.id)!;assert.equal(r.pendingRevision,3);assert.equal(r.revisions[2]!.kind,"WITHDRAWAL");assert.equal(s.portal.people.filter(x=>x.status==="ACTIVE").length,16);assert.equal(s.programRevision,2);
  await assert.rejects(f.service.lifecycle.preview(f.user,f.event,await selected(db,f,r.id,"REJECT")),{code:"WITHDRAWAL_REMOVAL_REQUIRED"});
  const {result}=await perform(f,await selected(db,f,r.id,"REMOVE",{reason:"WITHDRAWAL"}));assert.equal(result.outcome==="COMMITTED"&&result.effect.active,15);
 });
 await t.test("L03 exact new CONFIRM; L04 material correction A7/B9; admission notice unchanged",async()=>{
  const f=await seedLifecycle(db,{capacity:9,supply:18,reservation:9});const before=await source(db,f);await change(db,f,0,"CORRECTION",1);const {result}=await perform(f,await selected(db,f,f.entries[0]!.id,"CONFIRM",{groupId:f.program.groups[1]!.id}));assert.equal(result.outcome==="COMMITTED"&&result.effect.active,16);const s=await source(db,f);assert.deepEqual(s.program.groups.map(x=>x.expectedHeadcount),[7,9]);assert.equal(s.portal.requests[0]!.revisions[0]!.declaration!.noticeVersion,before.portal.requests[0]!.revisions[0]!.declaration!.noticeVersion);
  const start=await newRoot(db,f,0);const confirmed=await perform(f,await selected(db,f,start.body.requestId,"CONFIRM",{groupId:f.program.groups[0]!.id}));assert.equal(confirmed.result.outcome==="COMMITTED"&&confirmed.result.effect.active,17);assert.equal(confirmed.result.outcome==="COMMITTED"&&confirmed.result.effect.uniqueEdges,51);
 });
 await t.test("L06 explicit DUPLICATE has no accepted access; L07 remove revokes all linked access; receipts one effect",async()=>{
  const f=await seedLifecycle(db),start=await newRoot(db,f);await perform(f,await selected(db,f,start.body.requestId,"DUPLICATE",{targetRequestId:f.entries[0]!.id}));const privateSelf=await f.service.self(f.event,start.sessionSecret);assert.equal(privateSelf.participationVersion,null);assert.equal(privateSelf.acceptedRevision,null);
  const {result,command}=await perform(f,await selected(db,f,f.entries[0]!.id,"REMOVE",{reason:"ORGANIZER_REMOVAL"}));assert.equal(result.outcome==="COMMITTED"&&result.effect.active,15);assert.equal(result.outcome==="COMMITTED"&&result.effect.uniqueEdges,45);assert.deepEqual(await f.service.lifecycle.commit(f.user,f.event,command),result);assert.deepEqual(await f.service.lifecycle.receipt(f.user,f.event,command.operationKey),result);await assert.rejects(f.service.lifecycle.commit(f.user,f.event,{...command,approved:false}),{code:"IDEMPOTENCY_CONFLICT"});await assert.rejects(f.service.self(f.event,start.sessionSecret));await assert.rejects(f.service.self(f.event,f.entries[0]!.secret));assert.equal((await f.service.lifecycle.receipt(f.user,f.event,randomUUID())).outcome,"UNKNOWN");
  const c=await db.migrator.connect();try{const row=(await c.query("SELECT (SELECT count(*)::int FROM public.portal_control_command WHERE event_id=$1 AND operation_key=$2) receipts,(SELECT access_epoch FROM public.portal_person WHERE event_id=$1 AND primary_request_id=$3) epoch",[f.event,command.operationKey,f.entries[0]!.id])).rows[0]!;assert.equal(row.receipts,1);assert.equal(row.epoch,2);}finally{c.release();}
 });
 await t.test("L08/L09/R01-R08 known conflict REMOVE, strict block, atomic resource edit STALE -> fresh VALID",async()=>{
  const f=await conflictedFixture(db),start=await newRoot(db,f);const choice=await selected(db,f,f.entries[0]!.id,"REMOVE",{reason:"ORGANIZER_REMOVAL"});const preview=await f.service.lifecycle.preview(f.user,f.event,choice);await noteSensitive(preview.token);assert.equal(preview.conflictedRemovalApprovalRequired,true);
  await assert.rejects(f.service.lifecycle.commit(f.user,f.event,{operationKey:randomUUID(),token:preview.token,approved:true,conflictedRemovalApproved:false}),{code:"CONFLICT_APPROVAL_REQUIRED"});
  await f.service.lifecycle.commit(f.user,f.event,{operationKey:randomUUID(),token:preview.token,approved:true,conflictedRemovalApproved:true});let s=await source(db,f);assert.equal(s.nativeGate.state,"CONFLICTED");assert.equal(s.portal.people.filter(x=>x.status==="ACTIVE").length,15);assert.equal(s.nativeEvaluation.blockers.some(x=>x.rule==="R08"&&x.deficit===6),true);
  await f.service.lifecycle.state(f.user,f.event);assert.equal((await source(db,f)).nativeGate.state,"CONFLICTED");await assert.rejects(f.service.lifecycle.preview(f.user,f.event,await selected(db,f,start.body.requestId,"CONFIRM",{groupId:f.program.groups[0]!.id})),{code:"NATIVE_REVALIDATION_REQUIRED"});
  const pool=s.program.equipmentPools[0]!,beforeGroups=nativeHash(s.program.groups),notice=s.portal.requests[0]!.revisions[0]!.declaration!.noticeVersion;
  const equipmentBody=(p:typeof pool)=>({label:p.label,equipmentType:p.equipmentType,totalUnits:p.totalUnits,unavailableUnits:p.unavailableUnits});
  await assert.rejects(f.seminar.entity(f.user,f.event,"equipmentPools",pool.id,"PUT",{expectedRevision:s.programRevision,entity:{...equipmentBody(pool),totalUnits:16}}));
  await assert.rejects(f.seminar.entity(f.user,f.event,"equipmentPools",pool.id,"PUT",{expectedRevision:s.programRevision,entity:{...equipmentBody(pool),totalUnits:16,label:"forbidden"},restoration:{action:"RESOURCE_EDIT",operationKey:randomUUID()}}),{code:"INVALID_RESOURCE_DELTA"});
  const edit={expectedRevision:s.programRevision,entity:{...equipmentBody(pool),totalUnits:16},restoration:{action:"RESOURCE_EDIT" as const,operationKey:randomUUID()}};const receipt=await f.seminar.entity(f.user,f.event,"equipmentPools",pool.id,"PUT",edit);assert.equal(receipt.outcome==="COMMITTED"&&receipt.effect.nativeState,"STALE");assert.deepEqual(await f.seminar.entity(f.user,f.event,"equipmentPools",pool.id,"PUT",edit),receipt);
  s=await source(db,f);assert.equal(s.nativeGate.state,"STALE");assert.equal(nativeHash(s.program.groups),beforeGroups);assert.equal(s.portal.requests[0]!.revisions[0]!.declaration!.noticeVersion,notice);assert.equal(s.lastConflict!.blockers.some(x=>x.deficit===6),true);
  await assert.rejects(f.service.lifecycle.preview(f.user,f.event,await selected(db,f,start.body.requestId,"CONFIRM",{groupId:f.program.groups[0]!.id})),{code:"NATIVE_REVALIDATION_REQUIRED"});
  const check={expectedRevision:s.programRevision,entity:equipmentBody(s.program.equipmentPools[0]!),restoration:{action:"RESOURCE_RECHECK" as const,operationKey:randomUUID()}};const valid=await f.seminar.entity(f.user,f.event,"equipmentPools",pool.id,"PUT",check);assert.equal(valid.outcome==="COMMITTED"&&valid.effect.nativeState,"VALID");assert.deepEqual(await f.seminar.entity(f.user,f.event,"equipmentPools",pool.id,"PUT",check),valid);
  const c=await db.migrator.connect();try{const rows=(await c.query("SELECT action FROM public.seminar_decision WHERE event_id=$1",[f.event])).rows;assert.deepEqual(
  rows.map((r: { action: string }) => r.action).sort(),
  ["portal_lifecycle_remove", "portal_resource_edit", "portal_resource_recheck"].sort(),
);assert.equal((await c.query("SELECT count(*)::int n FROM budograph_private.portal_lifecycle_write")).rows[0]!.n,0);}finally{c.release();}
 });
 await t.test("L13 concurrent last-slot confirms at most one; stale snapshot cannot commit",async()=>{
  const f=await seedLifecycle(db);await perform(f,await selected(db,f,f.entries[0]!.id,"REMOVE",{reason:"ORGANIZER_REMOVAL"}));const a=await newRoot(db,f),b=await newRoot(db,f);const p=await f.service.lifecycle.preview(f.user,f.event,await selected(db,f,a.body.requestId,"CONFIRM",{groupId:f.program.groups[0]!.id})),q=await f.service.lifecycle.preview(f.user,f.event,await selected(db,f,b.body.requestId,"CONFIRM",{groupId:f.program.groups[0]!.id}));await noteSensitive(p.token,q.token);
  const results=await Promise.allSettled([p,q].map(x=>f.service.lifecycle.commit(f.user,f.event,{operationKey:randomUUID(),token:x.token,approved:true,conflictedRemovalApproved:false})));assert.equal(results.filter(x=>x.status==="fulfilled").length,1);assert.equal(results.filter(x=>x.status==="rejected").length,1);assert.equal((await source(db,f)).portal.people.filter(x=>x.status==="ACTIVE").length,16);
 });
 await t.test("L14 lost COMMIT reply exact receipt recovery; injected preCOMMIT abort has no effect",async()=>{
  const f=await seedLifecycle(db),p=await f.service.lifecycle.preview(f.user,f.event,await selected(db,f,f.entries[0]!.id,"REMOVE",{reason:"ORGANIZER_REMOVAL"}));await noteSensitive(p.token);let lose=true;
  const pool={async connect(){const c=await db.runtime.connect();return {query:async(sql:string,v?:unknown[])=>{const r=await c.query(sql,v);if(lose&&sql==="COMMIT"){lose=false;throw Object.assign(new Error("synthetic lost reply"),{code:"08006"});}return r;},on:c.on.bind(c),removeListener:c.removeListener.bind(c),release:c.release.bind(c)} as TransactionClient;}} satisfies TransactionPool;
  const svc=createParticipantPortalService(pool,f.optionsForService),key=randomUUID(),command={operationKey:key,token:p.token,approved:true,conflictedRemovalApproved:false};await assert.rejects(svc.lifecycle.commit(f.user,f.event,command),{code:"OUTCOME_UNKNOWN"});assert.equal((await f.service.lifecycle.receipt(f.user,f.event,key)).outcome,"COMMITTED");assert.equal((await source(db,f)).portal.people.filter(x=>x.status==="ACTIVE").length,15);
  const before=await source(db,f),pp=await f.service.lifecycle.preview(f.user,f.event,await selected(db,f,f.entries[1]!.id,"REMOVE",{reason:"ORGANIZER_REMOVAL"}));await noteSensitive(pp.token);
  const abortPool={async connect(){const c=await db.runtime.connect();return {query:async(sql:string,v?:unknown[])=>{if(sql==="COMMIT"){await c.query("ROLLBACK");throw Object.assign(new Error("synthetic precommit abort"),{code:"40001"});}return c.query(sql,v);},on:c.on.bind(c),removeListener:c.removeListener.bind(c),release:c.release.bind(c)} as TransactionClient;}} satisfies TransactionPool;
  const abortSvc=createParticipantPortalService(abortPool,f.optionsForService),absent=randomUUID();await assert.rejects(abortSvc.lifecycle.commit(f.user,f.event,{operationKey:absent,token:pp.token,approved:true,conflictedRemovalApproved:false}));assert.equal((await f.service.lifecycle.receipt(f.user,f.event,absent)).outcome,"UNKNOWN");const after=await source(db,f);assert.equal(nativeHash(after.portal.people),nativeHash(before.portal.people));assert.equal(after.programRevision,before.programRevision);
 });
 }finally{await db.close();}
});
