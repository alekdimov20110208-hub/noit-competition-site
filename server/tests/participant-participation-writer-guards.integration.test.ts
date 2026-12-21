// SPDX-License-Identifier: GPL-3.0-only
import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { openDisposable,seedParticipation } from "./helpers/participant-participation-disposable.ts";
import { createParticipantPortalService } from "../src/participant-portal/service.ts";
import { createTaskService } from "../src/tasks/service.ts";
import { createTemplateApplicationService } from "../src/templates/service.ts";
import { createSeminarService } from "../src/seminar/service.ts";
import { archiveEvent } from "../src/events/archive.ts";
import { previewTaskClear,clearEventTasks } from "../src/events/clear.ts";
import type { TransactionPool } from "../src/db/transaction.ts";

const approved=(token:string)=>({operationKey:randomUUID(),token,rosterCompleteAcknowledged:true,discrepanciesAcknowledged:true});
const deferred=()=>{let resolve!:()=>void;const promise=new Promise<void>(r=>{resolve=r;});return {promise,resolve};};
type DB=Awaited<ReturnType<typeof openDisposable>>;
async function state(db:DB,event:string){const c=await db.migrator.connect();try{return (await c.query(`SELECT jsonb_build_object(
 'mode',s.attendance_mode,'epoch',s.attendance_epoch,'revision',p.revision,
 'active',(SELECT count(*) FROM public.portal_person WHERE event_id=$1 AND status='ACTIVE'),
 'receipts',(SELECT count(*) FROM public.portal_control_command WHERE event_id=$1 AND operation_kind='CUTOVER'),
 'counts',(SELECT jsonb_agg(g->'expectedHeadcount' ORDER BY g->>'id') FROM jsonb_array_elements(p.document->'groups') g),
 'tasks',(SELECT count(*) FROM public.task WHERE event_id=$1 AND deleted_at IS NULL)) value
 FROM public.portal_event_state s JOIN public.seminar_program p USING(event_id) WHERE event_id=$1`,[event])).rows[0]!.value;}finally{c.release();}}
async function query(db:DB,sql:string,args:unknown[]){const c=await db.migrator.connect();try{return await c.query(sql,args);}finally{c.release();}}

test("03D.1A genuine source, authority and writer boundaries",async t=>{
 const db=await openDisposable();
 try{
  await t.test("new/deleted retained roots and complete native collection changes invalidate preview",async()=>{
   const f=await seedParticipation(db,{single:true}),before=await state(db,f.event);
   let p=await f.service.participation.preview(f.user,f.event,{});const draft=randomUUID();
   await query(db,"INSERT INTO public.portal_registration(id,event_id,version,workflow,last_decision,privacy_expires_at) VALUES($1,$2,1,'DRAFT','NONE',clock_timestamp()+interval '1 day')",[draft,f.event]);
   await assert.rejects(f.service.participation.cutover(f.user,f.event,approved(p.token)),{code:"STALE_SOURCE"});
   p=await f.service.participation.preview(f.user,f.event,{});await query(db,"DELETE FROM public.portal_registration WHERE id=$1 AND event_id=$2",[draft,f.event]);
   await assert.rejects(f.service.participation.cutover(f.user,f.event,approved(p.token)),{code:"STALE_SOURCE"});
   p=await f.service.participation.preview(f.user,f.event,{});await createTaskService(db.runtime).mutate(f.user,f.event,f.task,"status",{expectedVersion:1,status:"blocked"});
   await assert.rejects(f.service.participation.cutover(f.user,f.event,approved(p.token)),{code:"STALE_SOURCE"});
   assert.deepEqual(await state(db,f.event),before);
  });
  await t.test("pending root, stale config, stale Program and forged source payload refuse",async()=>{
   for(const kind of ["pending","config","program"]){
    const f=await seedParticipation(db,{single:true}),p=await f.service.participation.preview(f.user,f.event,{}),before=await state(db,f.event);
    if(kind==="pending"){
     const a=await f.service.start(f.event,{expectedConfigVersion:f.opened.configVersion},"198.51.100.1");
     await f.service.submit(f.event,a.sessionSecret,{expectedRequestVersion:a.body.requestVersion,expectedConfigVersion:f.opened.configVersion,privateCodeSaved:true,
      declaration:{displayName:"Private extra "+randomUUID(),clubId:f.program.groups[0]!.clubId,blockId:f.block,adultAttestation:true,noticeVersion:f.opened.configVersion,preferredGroupId:f.program.groups[0]!.id,contactEmail:null,experienceText:null,personalEquipment:[]},operationKey:randomUUID()});
    }else if(kind==="config")await f.service.setAvailability(f.user,f.event,{expectedConfigVersion:f.opened.configVersion,availability:"PAUSED",operationKey:randomUUID()});
    else await createSeminarService(db.runtime).policy(f.user,f.event,{expectedRevision:1,policy:{...f.program.policy,instructorBreakMinutes:16}});
    await assert.rejects(f.service.participation.cutover(f.user,f.event,approved(p.token)),e=>["RECONCILIATION_REQUIRED","STALE_SOURCE","STALE_REVIEW"].includes((e as {code:string}).code));
    const after=await state(db,f.event) as {active:number;receipts:number;mode:string};assert.equal(after.active,0);assert.equal(after.receipts,0);assert.equal(after.mode,"MANUAL");
    await assert.rejects(f.service.participation.cutover(f.user,f.event,{...approved(p.token),nativeValidated:true,completeRoster:true}),{code:"INVALID_INPUT"});
    assert.ok(before);
   }
  });
  await t.test("R08 and R09 failures refuse the whole genuine transaction",async()=>{
   for(const reservation of [8,5]){
    const f=await seedParticipation(db,{supply:10,reservation}),p=await f.service.participation.preview(f.user,f.event,{}),before=await state(db,f.event);
    assert.equal(p.acceptable,false);assert.ok(p.blockers.some(x=>x.rule===(reservation===8?"R08":"R09")));
    await assert.rejects(f.service.participation.cutover(f.user,f.event,approved(p.token)),{code:"NATIVE_CONFLICT"});assert.deepEqual(await state(db,f.event),before);
   }
  });
  await t.test("revoked Organizer, wrong Event, expired private access, and direct runtime table rights",async()=>{
   const f=await seedParticipation(db,{single:true}),other=await seedParticipation(db,{single:true}),p=await f.service.participation.preview(f.user,f.event,{}),intent=approved(p.token);
   await f.service.participation.cutover(f.user,f.event,intent);const before=await state(db,f.event);
   await assert.rejects(f.service.participation.receipt(other.user,f.event,intent.operationKey),{code:"ORGANIZER_REQUIRED"});
   await assert.rejects(f.service.participation.preview({id:f.entries[0]!.id,name:"Synthetic",email:"synthetic@example.invalid"},f.event,{}),{code:"ORGANIZER_REQUIRED"});
   await query(db,"UPDATE public.portal_access SET expires_at=clock_timestamp()-interval '1 second' WHERE event_id=$1 AND request_id=$2 AND kind='SESSION'",[f.event,f.entries[0]!.id]);
   await assert.rejects(f.service.self(f.event,f.entries[0]!.secret),{code:"ACCESS_UNAVAILABLE"});
   const c=await db.runtime.connect();try{
    await assert.rejects(c.query("SELECT * FROM public.portal_person WHERE event_id=$1",[f.event]),{code:"42501"});
    await assert.rejects(c.query("UPDATE public.portal_person SET access_epoch=access_epoch+1 WHERE event_id=$1",[f.event]),{code:"42501"});
   }finally{c.release();}
   await query(db,'UPDATE public."user" SET active=false WHERE id=$1',[f.user.id]);
   await assert.rejects(f.service.participation.receipt(f.user,f.event,intent.operationKey),{code:"ORGANIZER_REQUIRED"});
   assert.deepEqual(await state(db,f.event),before);
  });
  await t.test("DERIVED headcount, mode, task, template, clear, proposal table and Event writes fail closed",async()=>{
   const f=await seedParticipation(db,{single:true}),p=await f.service.participation.preview(f.user,f.event,{});await f.service.participation.cutover(f.user,f.event,approved(p.token));
   const before=await state(db,f.event),c=await db.runtime.connect();
   try{for(const sql of [
    "UPDATE public.seminar_program SET document=jsonb_set(document,'{groups,0,expectedHeadcount}','18') WHERE event_id=$1",
    "UPDATE public.portal_event_state SET attendance_mode='MANUAL' WHERE event_id=$1",
    "UPDATE public.task SET title='Synthetic changed' WHERE event_id=$1",
    "UPDATE public.event SET name='Synthetic changed' WHERE id=$1",
    "INSERT INTO public.seminar_response(event_id) VALUES($1)",
    "INSERT INTO public.seminar_decision(event_id) VALUES($1)",
    "INSERT INTO public.seminar_receipt(event_id) VALUES($1)",
    "INSERT INTO public.seminar_task_link(event_id,session_id,task_id) VALUES($1,'00000000-0000-4000-8000-00000000003c',$2)",
   ])await assert.rejects(c.query(sql,sql.includes('$2')?[f.event,f.task]:[f.event]),e=>sql.startsWith("UPDATE public.portal_event_state")?
     (e as {code:string}).code==="42501":(e as {code:string}).code==="P0021"&&(e as Error).message==="DERIVED_WRITER_BLOCKED");
   }finally{c.release();}
   const clear=await previewTaskClear(db.runtime,f.user,f.event);
   await assert.rejects(clearEventTasks(db.runtime,f.user,f.event,randomUUID(),{expectedVersion:clear.event.version,confirmationName:clear.event.name,scopeRevision:clear.scopeRevision}),{code:"P0021"});
   await assert.rejects(archiveEvent(db.runtime,f.user,f.event,randomUUID(),{expectedVersion:1,confirmationName:"Synthetic seminar"}),{code:"P0021"});
   await assert.rejects(createSeminarService(db.runtime).policy(f.user,f.event,{expectedRevision:2,policy:f.program.policy}),{code:"P0021"});
   assert.deepEqual(await state(db,f.event),before);
  });
  for(const kind of ["task","template","clear","archive","policy"] as const)await t.test("actual "+kind+" writer waits on CUTOVER and cannot invalidate the accepted roster",async()=>{
   const f=await seedParticipation(db,{single:true}),p=await f.service.participation.preview(f.user,f.event,{}),ready=deferred(),release=deferred();
   const selection={templateId:"international-aikido-seminar",templateVersion:1,itemIds:["training-session-preparation"],language:"en"};
   const template=kind==="template"?await createTemplateApplicationService(db.runtime).preview(f.user,f.event,selection):null;
   const clear=kind==="clear"?await previewTaskClear(db.runtime,f.user,f.event):null;
   const heldPool:TransactionPool={async connect(){const c=await db.runtime.connect();return {query:async(sql,values)=>{const r=await c.query(sql,values);if(sql.startsWith("SELECT budograph_private.portal_cutover(")){ready.resolve();await release.promise;}return r;},on:c.on.bind(c),removeListener:c.removeListener.bind(c),release:c.release.bind(c)};}};
   const committing=createParticipantPortalService(heldPool,f.optionsForService).participation.cutover(f.user,f.event,approved(p.token));
   let writerPid=0;const observedPool:TransactionPool={async connect(){const c=await db.runtime.connect();writerPid=Number((await c.query("SELECT pg_backend_pid() pid")).rows[0]!.pid);return c;}};
   try{
    await Promise.race([ready.promise,new Promise<never>((_,reject)=>setTimeout(()=>reject(new Error("Synthetic CUTOVER barrier timeout")),3000))]);
    const write=kind==="task"?createTaskService(observedPool).mutate(f.user,f.event,f.task,"status",{expectedVersion:1,status:"blocked"}):
     kind==="template"?createTemplateApplicationService(observedPool).apply(f.user,f.event,randomUUID(),{...selection,expectedEventVersion:template!.event.version,reviewRevision:template!.reviewRevision,confirmed:true}):
     kind==="clear"?clearEventTasks(observedPool,f.user,f.event,randomUUID(),{expectedVersion:clear!.event.version,confirmationName:clear!.event.name,scopeRevision:clear!.scopeRevision}):
     kind==="archive"?archiveEvent(observedPool,f.user,f.event,randomUUID(),{expectedVersion:1,confirmationName:"Synthetic seminar"}):
     createSeminarService(observedPool).policy(f.user,f.event,{expectedRevision:1,policy:f.program.policy});
    const settled=write.then(()=>({code:"UNEXPECTED_SUCCESS"}),e=>({code:(e as {code:string}).code}));
    const witness=await db.migrator.connect();let blocked=false;
    try{
     await witness.query("RESET ROLE");
     for(let i=0;i<30;i++){
      if(writerPid){const row=(await witness.query("SELECT wait_event_type FROM pg_stat_activity WHERE pid=$1",[writerPid])).rows[0];if(row?.wait_event_type==="Lock"){blocked=true;break;}}
      await new Promise(r=>setTimeout(r,10));
     }
    }finally{await witness.query("SET ROLE budograph_migrator");witness.release();}
    assert.equal(blocked,true);release.resolve();assert.equal((await committing).outcome,"COMMITTED");
    const outcome=await settled;assert.ok(["P0021","STALE_SOURCE"].includes(outcome.code));
    const final=await state(db,f.event) as {active:number;receipts:number;counts:number[];tasks:number};assert.equal(final.active,8);assert.equal(final.receipts,1);assert.deepEqual(final.counts,[8]);assert.equal(final.tasks,1);
   }finally{release.resolve();await committing.catch(()=>{});}
  });
 }finally{await db.close();}
});
