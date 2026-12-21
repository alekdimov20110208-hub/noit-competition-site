// SPDX-License-Identifier: GPL-3.0-only
import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { openDisposable,seedParticipation } from "./helpers/participant-participation-disposable.ts";
import { createParticipantPortalService } from "../src/participant-portal/service.ts";
import type { TransactionPool } from "../src/db/transaction.ts";
import { verifyProductionSchema } from "../src/db/production-schema.ts";
import { privateIdentifier } from "../src/operations/crypto.ts";

export async function participationState(db:Awaited<ReturnType<typeof openDisposable>>,event:string){
 const c=await db.migrator.connect();try{
  return (await c.query(`SELECT jsonb_build_object('active',(SELECT count(*) FROM public.portal_person WHERE event_id=$1 AND status='ACTIVE'),
   'mode',s.attendance_mode,'configVersion',s.config_version,'requestEpoch',s.request_epoch,'attendanceEpoch',s.attendance_epoch,
   'revision',p.revision,'counts',(SELECT jsonb_agg(x->'expectedHeadcount' ORDER BY x->>'id') FROM jsonb_array_elements(p.document->'groups') x),
   'receipts',(SELECT count(*) FROM public.portal_control_command WHERE event_id=$1 AND operation_kind='CUTOVER')) value
   FROM public.portal_event_state s JOIN public.seminar_program p USING(event_id) WHERE s.event_id=$1`,[event])).rows[0]!.value as {
    active:number;mode:string;configVersion:number;requestEpoch:number;attendanceEpoch:number;revision:number;counts:number[];receipts:number};
 }finally{c.release();}
}
const approved=(token:string)=>({operationKey:randomUUID(),token,rosterCompleteAcknowledged:true,discrepanciesAcknowledged:true});

test("03D.1A genuine owned PG transactions",async t=>{
 const db=await openDisposable();
 try{
  await t.test("v6/23 exact runtime readiness",async()=>{
   const ready=await verifyProductionSchema(db.runtime,"C:/NOIT/budograph-next/server/migrations");
   assert.equal(ready.applied,23);assert.equal(ready.recognized,23);
  });
  await t.test("M10 to N8, acknowledgements, original notice, one exact effect and replay",async()=>{
   const f=await seedParticipation(db,{single:true,manual:10,oldNotice:true});
   const before=await participationState(db,f.event);assert.equal(before.active,0);assert.deepEqual(before.counts,[10]);assert.equal(before.mode,"MANUAL");
   const preview=await f.service.participation.preview(f.user,f.event,{});
   assert.equal(preview.acceptable,true);assert.equal(preview.active,8);assert.equal(preview.uniqueEdges,24);
   assert.deepEqual(preview.counts.map(x=>[x.previous,x.proposed]),[[10,8]]);
   const intent=approved(preview.token);
   for(const field of ["rosterCompleteAcknowledged","discrepanciesAcknowledged"] as const){
    await assert.rejects(f.service.participation.cutover(f.user,f.event,{...intent,[field]:false}),{code:"RECONCILIATION_REQUIRED"});
    assert.deepEqual(await participationState(db,f.event),before);
   }
   const receipt=await f.service.participation.cutover(f.user,f.event,intent);
   assert.equal(receipt.outcome,"COMMITTED");
   const after=await participationState(db,f.event);assert.equal(after.active,8);assert.deepEqual(after.counts,[8]);assert.equal(after.mode,"DERIVED");assert.equal(after.receipts,1);
   assert.equal(after.revision,before.revision+1);assert.equal(after.attendanceEpoch,before.attendanceEpoch+1);
   assert.deepEqual(await f.service.participation.cutover(f.user,f.event,intent),receipt);
   assert.deepEqual(await participationState(db,f.event),after);
   const information=await f.service.publicInformation(f.event);assert.equal(information.availability,"OPEN");assert.equal("canStart" in information&&information.canStart,true);
   const c=await db.migrator.connect();try{
    const row=(await c.query("SELECT min(notice_version) notice,count(*) n FROM public.portal_registration_revision WHERE event_id=$1",[f.event])).rows[0]!;
    assert.equal(row.notice,2);assert.equal(Number(row.n),8);
   }finally{c.release();}
  });
  await t.test("base A8 B8 and exactly 48 unique edges",async()=>{
   const f=await seedParticipation(db),p=await f.service.participation.preview(f.user,f.event,{});
   assert.equal(p.acceptable,true);assert.equal(p.active,16);assert.equal(p.uniqueEdges,48);
   const r=await f.service.participation.cutover(f.user,f.event,approved(p.token));
   assert.equal(r.outcome,"COMMITTED");if(r.outcome!=="COMMITTED")throw new Error("Expected one committed synthetic effect");
   assert.equal(r.effect.uniqueEdges,48);assert.deepEqual(r.effect.counts.map(x=>x.count),[8,8]);
  });
  await t.test("lost COMMIT acknowledgement, exact-key recovery and UNKNOWN absence",async()=>{
   const f=await seedParticipation(db,{single:true}),p=await f.service.participation.preview(f.user,f.event,{}),intent=approved(p.token);
   let lose=true;
   const pool:TransactionPool={async connect(){
    const c=await db.runtime.connect();return {query:async(sql,values)=>{const r=await c.query(sql,values);
      if(sql==="COMMIT"&&lose){lose=false;throw new Error("Synthetic lost acknowledgement");}return r;},on:c.on.bind(c),removeListener:c.removeListener.bind(c),release:c.release.bind(c)};
   }};
   const faulty=createParticipantPortalService(pool,f.optionsForService);
   await assert.rejects(faulty.participation.cutover(f.user,f.event,intent),{code:"OUTCOME_UNKNOWN"});
   const recovered=await f.service.participation.cutover(f.user,f.event,intent);assert.equal(recovered.outcome,"COMMITTED");
   assert.equal((await participationState(db,f.event)).receipts,1);
   assert.deepEqual(await f.service.participation.receipt(f.user,f.event,randomUUID()),{outcome:"UNKNOWN"});
   await assert.rejects(f.service.participation.cutover(f.user,f.event,{...intent,discrepanciesAcknowledged:false}),{code:"IDEMPOTENCY_CONFLICT"});
  });
  await t.test("positive rollback acknowledgement after an injected pre-COMMIT failure",async()=>{
   const f=await seedParticipation(db,{single:true}),p=await f.service.participation.preview(f.user,f.event,{}),before=await participationState(db,f.event);let rollbackReplies=0;
   const pool:TransactionPool={async connect(){const c=await db.runtime.connect();return {query:async(sql,values)=>{
    const r=await c.query(sql,values);if(sql==="ROLLBACK")rollbackReplies++;if(sql.startsWith("SELECT budograph_private.portal_cutover("))throw new Error("Synthetic pre-COMMIT failure");return r;
   },on:c.on.bind(c),removeListener:c.removeListener.bind(c),release:c.release.bind(c)};}};
   const intent=approved(p.token);await assert.rejects(createParticipantPortalService(pool,f.optionsForService).participation.cutover(f.user,f.event,intent),{code:"CONTROLS_UNAVAILABLE"});
   assert.equal(rollbackReplies,1);assert.deepEqual(await participationState(db,f.event),before);
   assert.deepEqual(await f.service.participation.receipt(f.user,f.event,intent.operationKey),{outcome:"UNKNOWN"});
  });
  await t.test("original same-key receipt precedes expired-preview freshness",async()=>{
   const f=await seedParticipation(db,{single:true}),p=await f.service.participation.preview(f.user,f.event,{});
   // Trusted test issuer owns this ephemeral signing key. Production never takes
   // an unsigned browser clock; the normal manifest duration remains five minutes.
   const m=JSON.parse(Buffer.from(p.token.split('.')[0]!,"base64url").toString());m.i=Date.now()-299000;m.x=m.i+300000;
   const payload=Buffer.from(JSON.stringify(m)).toString("base64url"),token=payload+"."+privateIdentifier(f.optionsForService.hmacKey,"participant-cutover-preview-v1",payload);
   const intent=approved(token),receipt=await f.service.participation.cutover(f.user,f.event,intent);
   await new Promise(r=>setTimeout(r,1100));assert.ok(Date.now()>=m.x);
   assert.deepEqual(await f.service.participation.cutover(f.user,f.event,intent),receipt);assert.equal((await participationState(db,f.event)).receipts,1);
  });
  await t.test("two distinct last-place candidates: exact full-roster CUTOVER has at most one winner",async()=>{
   const f=await seedParticipation(db,{single:true}),first=await f.service.participation.preview(f.user,f.event,{}),x=f.entries.at(-1)!;
   const self=await f.service.self(f.event,x.secret),reject=await f.service.management.preview(f.user,f.event,{action:"REJECT",selection:{mode:"EXPLICIT",items:[{id:x.id,version:self.requestVersion,revision:1}],filter:null,matchingIds:null},assignments:[]});
   await f.service.management.review(f.user,f.event,{operationKey:randomUUID(),token:reject.token,approvedIds:[x.id]});
   const y=await f.service.start(f.event,{expectedConfigVersion:f.opened.configVersion},"198.51.100.220"),g=f.program.groups[0]!;
   const submitted=await f.service.submit(f.event,y.sessionSecret,{expectedRequestVersion:y.body.requestVersion,expectedConfigVersion:f.opened.configVersion,privateCodeSaved:true,
    declaration:{displayName:"Private contender "+randomUUID(),clubId:g.clubId,blockId:f.block,adultAttestation:true,noticeVersion:f.opened.configVersion,preferredGroupId:g.id,contactEmail:null,experienceText:null,personalEquipment:[]},operationKey:randomUUID()});
   await f.prepare([{id:y.body.requestId,secret:y.sessionSecret,code:y.body.privateCode,groupId:g.id,clubId:g.clubId!,revision:1,version:submitted.requestVersion}]);
   const second=await f.service.participation.preview(f.user,f.event,{});assert.equal(second.acceptable,true);assert.equal(second.active,8);assert.equal(f.program.zones[0]!.configuredCapacity,8);
   const outcomes=await Promise.allSettled([f.service.participation.cutover(f.user,f.event,approved(first.token)),f.service.participation.cutover(f.user,f.event,approved(second.token))]);
   assert.equal(outcomes.filter(x=>x.status==="fulfilled"&&x.value.outcome==="COMMITTED").length,1);assert.equal(outcomes.filter(x=>x.status==="rejected").length,1);
   const final=await participationState(db,f.event);assert.equal(final.active,8);assert.deepEqual(final.counts,[8]);assert.equal(final.receipts,1);
  });
 }finally{await db.close();}
});

test("03D.1A genuine 60-person policy bound and 61-person explicit refusal, without a load-ceiling claim",async()=>{
 const db=await openDisposable();try{
  const sixty=await seedParticipation(db,{people:30,capacity:30,supply:60,reservation:30}),p=await sixty.service.participation.preview(sixty.user,sixty.event,{});
  assert.equal(p.acceptable,true);assert.equal(p.active,60);assert.equal(p.uniqueEdges,180);
  const receipt=await sixty.service.participation.cutover(sixty.user,sixty.event,approved(p.token));assert.equal(receipt.outcome,"COMMITTED");
  const committed=await participationState(db,sixty.event);assert.equal(committed.active,60);assert.deepEqual(committed.counts,[30,30]);assert.equal(committed.receipts,1);
  const sixtyOne=await seedParticipation(db,{single:true,people:61,capacity:61,supply:61,reservation:61}),before=await participationState(db,sixtyOne.event);
  await assert.rejects(sixtyOne.service.participation.preview(sixtyOne.user,sixtyOne.event,{}),{code:"ROSTER_LIMIT"});
  assert.deepEqual(await participationState(db,sixtyOne.event),before);assert.equal(before.active,0);assert.equal(before.mode,"MANUAL");assert.equal(before.receipts,0);
 }finally{await db.close();}
});
