// SPDX-License-Identifier: GPL-3.0-only
import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID,randomBytes } from "node:crypto";
import { resolve } from "node:path";
import { openPublicationDisposable, seedPublication, type PublicationDatabase } from "./helpers/participant-publication-disposable.ts";
import { seedParticipation,fixtureId } from "./helpers/participant-participation-disposable.ts";
import { runProductionMigrations } from "../src/db/production-migrations.ts";
import { verifyProductionSchema } from "../src/db/production-schema.ts";
import { restoreResourceInTransaction } from "../src/participant-portal/lifecycle-service.ts";
import { inTransaction, type TransactionPool } from "../src/db/transaction.ts";
import { createApp } from "../src/app.ts";
import { createParticipantPortalService } from "../src/participant-portal/service.ts";
import { createLifecycleRepository } from "../src/participant-portal/lifecycle-repository.ts";
import { buildSnapshot } from "../src/seminar/snapshot.ts";
import { createSeminarService } from "../src/seminar/service.ts";
import { nativeHash,type LifecycleSource } from "../src/participant-portal/native-validation.ts";
import { credentialDigest } from "../src/participant-portal/access.ts";
import { privateIdentifier } from "../src/operations/crypto.ts";
import { canonicalJson } from "../src/participant-portal/validation.ts";

type Fixture = Awaited<ReturnType<typeof seedPublication>>;
type Subject = Pick<Fixture,"service"|"event"|"user">;
async function sql(db:PublicationDatabase,text:string,values:unknown[]=[]){
  const c=await db.migrator.connect();
  try{return (await c.query(text,values)).rows;}finally{c.release();}
}
async function organizer(db:PublicationDatabase,f:Pick<Awaited<ReturnType<typeof seedParticipation>>,"event"|"user">,other=false){
  const uid=other?"synthetic-"+randomUUID():f.user.id, sessionId=randomUUID();
  if(other){
    await sql(db,'INSERT INTO public."user"(id,name,email,"emailVerified",active,"createdAt","updatedAt") VALUES($1,$2,$3,true,true,clock_timestamp(),clock_timestamp())',[uid,"Synthetic",uid+"@example.invalid"]);
    await sql(db,"INSERT INTO public.event_member(id,event_id,user_id,access_role,operational_role) VALUES($1,$2,$3,'ORGANIZER','Synthetic')",[randomUUID(),f.event,uid]);
  }
  await sql(db,'INSERT INTO public.session(id,"userId",token,"updatedAt","expiresAt") VALUES($1,$2,$3,clock_timestamp(),clock_timestamp()+interval \'1 hour\')',[sessionId,uid,randomBytes(32).toString("hex")]);
  return {...f.user,id:uid,sessionId};
}
async function readLifecycleSource(db:PublicationDatabase,event:string,user:string){
  return createLifecycleRepository(db.runtime).transaction(event,user,ctx=>ctx.source());
}
const source=(db:PublicationDatabase,f:Subject)=>readLifecycleSource(db,f.event,f.user.id);
const preview=(f:Subject)=>f.service.publication.preview(f.user,f.event,{});
const publish=(token:string)=>({operationKey:randomUUID(),action:"PUBLISH",confirmed:true,token});
const command=(f:Subject,input:unknown)=>f.service.publication.command(f.user,f.event,input);
const own=(f:Fixture,index=0)=>f.service.publication.schedule(f.event,f.entries[index]!.secret);
async function counts(db:PublicationDatabase,f:Subject,expected:number[]){
  const [a]=await sql(db,`SELECT (SELECT count(*)::int FROM public.portal_publication WHERE event_id=$1) versions,
    (SELECT count(*)::int FROM public.portal_publication_head WHERE event_id=$1) heads,
    (SELECT count(*)::int FROM public.portal_control_command WHERE event_id=$1 AND operation_kind='PUBLICATION') receipts`,[f.event]);
  assert.deepEqual([a!.versions,a!.heads,a!.receipts],expected);
}
async function lifecycle(db:PublicationDatabase,f:Subject,requestId:string,action:"REMOVE"|"CONFIRM"|"DUPLICATE",
  options:Record<string,unknown>,conflict=false){
  const s=await source(db,f),root=s.portal.requests.find(r=>r.id===requestId)!;
  const reviewedRevision=root.pendingRevision??s.portal.people.find(p=>p.id===root.canonicalPersonId)!.acceptedRevision;
  const p=await f.service.lifecycle.preview(f.user,f.event,{action,requestId,requestVersion:root.version,reviewedRevision,...options});
  assert.equal(p.acceptable,true);
  return ()=>f.service.lifecycle.commit(f.user,f.event,{operationKey:randomUUID(),token:p.token,approved:true,conflictedRemovalApproved:conflict});
}
async function add(db:PublicationDatabase,f:Fixture){
  const s=await source(db,f),g=s.program.groups[0]!,version=s.portal.config.version;
  const start=await f.service.start(f.event,{expectedConfigVersion:version},"198.51.100.82");
  await f.service.submit(f.event,start.sessionSecret,{expectedRequestVersion:start.body.requestVersion,expectedConfigVersion:version,
    privateCodeSaved:true,declaration:{displayName:"Synthetic "+randomUUID(),clubId:g.clubId,blockId:f.block,adultAttestation:true,
      noticeVersion:version,preferredGroupId:g.id,contactEmail:null,experienceText:null,personalEquipment:[]},operationKey:randomUUID()});
  return start;
}
async function change(db:PublicationDatabase,f:Fixture,kind:"CORRECTION"|"WITHDRAWAL"){
  const s=await source(db,f),r=s.portal.requests.find(r=>r.id===f.entries[0]!.id)!;
  const p=s.portal.people.find(p=>p.id===r.canonicalPersonId)!,group=s.program.groups[1]!;
  const declaration={...r.revisions[p.acceptedRevision-1]!.declaration!,noticeVersion:s.portal.config.version,clubId:group.clubId,preferredGroupId:group.id};
  return f.service.change(f.event,f.entries[0]!.secret,{kind,operationKey:randomUUID(),expectedRequestVersion:r.version,
    expectedConfigVersion:s.portal.config.version,expectedParticipationVersion:p.version,...(kind==="CORRECTION"?{declaration}:{})});
}
/** Fresh negative snapshot only. No submitted roots, access credentials or CUTOVER receipt. */
async function conflictedFixture(db:PublicationDatabase){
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
  const f=await seedParticipation(db,{people:0,prepare:false,supply:10,closedForConflict:true});
  // A fresh intake for this historical R08 state is now forbidden.
  await assert.rejects(f.service.setAvailability(f.user,f.event,{
    expectedConfigVersion:f.opened.configVersion,availability:"OPEN",operationKey:randomUUID()
  }),{code:"NATIVE_INPUT_UNAVAILABLE"});
  const retained=await f.service.adminConfiguration(f.user,f.event);
  assert.equal(retained.state?.config.availability,"CLOSED");
  assert.equal(retained.state?.publicEntryEnabled,false);
  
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
  return {...f,user:await organizer(db,f),entries,seminar:createSeminarService(db.runtime)};
 }catch(e){if(!committed)await c.query("ROLLBACK");throw e;}finally{c.release();}
}


test("04B synthetic PG17 transaction and privacy oracles",async t=>{
  const db=await openPublicationDisposable();
  try{
    assert.match(db.profile.caseName,/^integration[0-3]$/);
    const dir=resolve("server/migrations");
    assert.deepEqual(await runProductionMigrations(db.migrator,dir,"fresh"),{applied:28,alreadyApplied:0});
    const guards=()=>sql(db,`SELECT oid,xmin::text generation,tgenabled,current_setting('session_replication_role') mode
      FROM pg_trigger WHERE tgname='portal_derived_writer_v6' ORDER BY oid`);
    const original=await guards();
    assert.ok(original.length>=2 && original.every(g=>g.tgenabled==="O"&&g.mode==="origin"));
    await t.test("P05 P12 P21 P22 P23 P27 HTTP preview -> v1, 16/48, exact own DTO, read-only lifetime",async()=>{
      const f=await seedPublication(db);
      const origin=f.optionsForService.publicAppUrl;
      const app=createApp({checkDatabase:async()=>{},participantPortal:{origin,service:f.service},authentication:{
        baseURL:origin,auth:{handler:async()=>new Response(null,{status:404}),api:{
          getSession:async({headers})=>headers.get("cookie")==="local=yes"?{user:{...f.user,active:true,emailVerified:true},session:{id:f.user.sessionId}}:null,
        }},
      }});
      const base="/api/events/"+f.event+"/participant-portal",headers={cookie:"local=yes",origin,"content-type":"application/json","x-budograph-portal":"1"};
      const get=(i:number)=>app.inject({url:base+"/self/schedule",headers:{cookie:"__Host-bg_portal="+f.entries[i]!.secret}});
      try{
        assert.equal((await get(0)).json().state,"NO_PUBLICATION");
        const response=await app.inject({method:"POST",url:base+"/admin/publication-previews",headers,payload:{}});
        assert.equal(response.statusCode,200,response.statusCode===200?"ok":response.json().code);
        const p=response.json();
        assert.equal(p.participants,16);assert.equal(p.edges,48);assert.equal(p.sessions.length,6);
        assert.equal(p.nativeValidation,"VALID");assert.equal(p.actualAttendance,"NOT_EVALUATED");
        assert.deepEqual(p.sessions.map((s:{count:number})=>s.count),[8,8,8,8,8,8]);
        assert.equal(/PRIVATE|displayName|assignments|declaration|requestId|personId|task|contactEmail/i.test(response.body),false);
        await counts(db,f,[0,0,0]);
        const body=publish(p.token);
        const posted=await app.inject({method:"POST",url:base+"/admin/publication-commands",headers,payload:body});
        assert.equal(posted.statusCode,200,posted.statusCode===200?"ok":posted.json().code);
        const answer=posted.json();
        assert.equal(answer.effect.revision,1);assert.equal(answer.effect.state,"ACTIVE");
        assert.deepEqual((await app.inject({url:base+"/admin/publication-commands/"+body.operationKey,headers})).json(),answer);
        assert.equal((await app.inject({url:base+"/admin/publication-state",headers})).json().status,"ACTIVE");
        await counts(db,f,[1,1,1]);
        const [row]=await sql(db,`SELECT approval->'content' AS doc FROM public.portal_publication WHERE event_id=$1`,[f.event]);
        const map=row!.doc.assignments as {personId:string;groupId:string;sessionIds:string[]}[];
        assert.equal(map.length,16);assert.equal(new Set(map.flatMap(a=>a.sessionIds.map(id=>a.personId+"/"+id))).size,48);
        assert.deepEqual([20,21].map(n=>map.filter(a=>a.groupId===fixtureId(n)).length),[8,8]);
        assert.equal(/declaration|contactEmail|task|displayName|token|secret|Private synthetic/i.test(JSON.stringify(row)),false);
        const lifetime=()=>sql(db,"SELECT id,version,expires_at,last_refreshed_at FROM public.portal_access WHERE event_id=$1 ORDER BY id",[f.event]);
        const before=await lifetime();
        for(const i of [0,8]){
          const res=await get(i),view=res.json();assert.equal(res.statusCode,200);assert.equal(view.state,"ACTIVE");
          assert.equal(view.timeZone,"Europe/Sofia");assert.equal(view.revision,1);
          assert.deepEqual(view.sessions.map((s:{id:string})=>s.id),[60,62,64].map(n=>fixtureId(n+i/8)));
          assert.equal(view.sessions[0].startAt,"2027-02-13T07:00:00.000Z");
          assert.equal(res.headers["set-cookie"],undefined);assert.ok(Buffer.byteLength(res.body)<=16384);
          assert.equal(/personId|requestId|assignment|displayName|secret|declaration|token|task|Private synthetic/i.test(res.body),false);
        }
        assert.deepEqual(await lifetime(),before);
        await assert.rejects(sql(db,"UPDATE public.portal_publication SET revision=revision WHERE event_id=$1",[f.event]));
        await assert.rejects(sql(db,"UPDATE public.seminar_program SET document=document WHERE event_id=$1",[f.event]),{message:"DERIVED_WRITER_BLOCKED"});
        await counts(db,f,[1,1,1]);
      }finally{await app.close();}
    });

    await t.test("P06 P07 P08 reject actor, session, event, revoked role and session, tamper, expiration, unconfirmed",async()=>{
      const f=await seedPublication(db), second=await organizer(db,f), other=await organizer(db,f,true);
      const p=await preview(f),cmd=publish(p.token);
      await assert.rejects(command({...f,user:second},cmd),{code:"INVALID_PREVIEW"});
      await assert.rejects(command({...f,user:other},cmd),{code:"INVALID_PREVIEW"});
      await assert.rejects(command({...f,event:randomUUID()},cmd),{statusCode:401});
      await assert.rejects(command(f,{...cmd,token:p.token+"0"}),{code:"INVALID_PREVIEW"});
      await assert.rejects(command(f,{...cmd,confirmed:false}),{code:"EXPLICIT_APPROVAL_REQUIRED"});
      await assert.rejects(command(f,{...cmd,sourceDigest:"forged"}),{statusCode:400});
      const m=JSON.parse(Buffer.from(p.token.split(".")[0]!,"base64url").toString());
      assert.equal(Date.parse(m.expiresAt)-Date.parse(m.issuedAt),300000);
      m.expiresAt=m.issuedAt;m.issuedAt=new Date(Date.parse(m.expiresAt)-300000).toISOString();
      const raw=Buffer.from(canonicalJson(m)).toString("base64url");
      const signature=privateIdentifier(f.optionsForService.hmacKey,"portal-publication-preview-v1",raw);
      await assert.rejects(command(f,publish(raw+"."+signature)),{code:"PREVIEW_EXPIRED"});
      const otherCmd=publish((await preview({...f,user:other})).token);
      await sql(db,"UPDATE public.event_member SET access_role='MEMBER' WHERE event_id=$1 AND user_id=$2",[f.event,other.id]);
      await assert.rejects(command({...f,user:other},otherCmd),{statusCode:403});
      await sql(db,"DELETE FROM public.session WHERE id=$1",[f.user.sessionId]);
      await assert.rejects(command(f,cmd),{statusCode:401});await counts(db,f,[0,0,0]);
    });

    await t.test("P13 P14 P16 P19 P20 concurrent publishers, replay, suspension, exact new approval",async()=>{
      const f=await seedPublication(db),p=await preview(f),a=publish(p.token),b=publish(p.token);
      const results=await Promise.allSettled([command(f,a),command(f,b)]);
      assert.equal(results.filter(x=>x.status==="fulfilled").length,1);
      const winner=results[0]!.status==="fulfilled"?a:b;
      const loser=results.find(x=>x.status==="rejected")!;
      assert.equal(loser.status==="rejected"&&loser.reason.code,"STALE_SOURCE");
      const one=await command(f,winner);assert.equal(one.outcome,"COMMITTED");
      if(one.outcome!=="COMMITTED")assert.fail();
      await counts(db,f,[1,1,1]);
      const suspend={operationKey:randomUUID(),action:"SUSPEND",confirmed:true,reason:"EMERGENCY",
        revision:1,versionId:one.effect.versionId,epoch:1};
      await assert.rejects(command(f,{...suspend,operationKey:winner.operationKey}),{code:"IDEMPOTENCY_CONFLICT"});
      const stopped=await command(f,suspend);
      assert.deepEqual(await command(f,suspend),stopped);
      for(const i of [0,8])assert.deepEqual(await own(f,i),{state:"SUSPENDED",action:"CONTACT_ORGANIZER"});
      const next=await command(f,publish((await preview(f)).token));
      assert.ok(next.outcome==="COMMITTED"&&next.effect.revision===2&&next.effect.versionId!==one.effect.versionId);
      assert.equal((await own(f)).state,"ACTIVE");await counts(db,f,[2,1,3]);
      const [link]=await sql(db,"SELECT previous_id FROM public.portal_publication WHERE event_id=$1 AND revision=2",[f.event]);
      assert.equal(link!.previous_id,one.effect.versionId);
    });
    await t.test("P15 lost reply after actual COMMIT, key lookup proves exactly one effect",async()=>{
      const f=await seedPublication(db),body=publish((await preview(f)).token);
      let lost=0;
      const pool:TransactionPool={async connect(){
        const c=await db.runtime.connect();
        return {async query(text,values){
          const result=await c.query(text,values);
          if(text==="COMMIT"){lost++;throw new Error("Synthetic lost reply");}
          return result;
        },on:c.on.bind(c),removeListener:c.removeListener.bind(c),release:c.release.bind(c)};
      }};
      const api=createParticipantPortalService(pool,f.optionsForService).publication;
      assert.deepEqual(await api.command(f.user,f.event,body),{outcome:"UNKNOWN",operationKey:body.operationKey});
      assert.equal(lost,1);
      const receipt=await f.service.publication.receipt(f.user,f.event,body.operationKey);
      assert.equal(receipt.outcome,"COMMITTED");
      assert.equal((await f.service.publication.receipt(f.user,f.event,randomUUID())).outcome,"UNKNOWN");
      assert.deepEqual(await command(f,body),receipt);await counts(db,f,[1,1,1]);
      if(receipt.outcome!=="COMMITTED")assert.fail();
      const suspend={operationKey:randomUUID(),action:"SUSPEND",confirmed:true,reason:"EMERGENCY",
        revision:1,versionId:receipt.effect.versionId,epoch:1};
      await assert.rejects(command(f,{...suspend,reason:"other"}),{statusCode:400});
      await assert.rejects(command(f,{...suspend,epoch:2}),{code:"STALE_SOURCE"});
      await assert.rejects(command(f,{...suspend,confirmed:false}),{code:"EXPLICIT_APPROVAL_REQUIRED"});
      await counts(db,f,[1,1,1]);
    });
    await t.test("P09 P17 P25 inserted root invalidates preview, confirm race, new active waits",async()=>{
      const f=await seedPublication(db,{capacity:9,supply:18,reservation:9});
      await command(f,publish((await preview(f)).token));
      const stale=publish((await preview(f)).token), added=await add(db,f);
      await assert.rejects(command(f,stale),{code:"STALE_SOURCE"});
      await assert.rejects(f.service.publication.schedule(f.event,added.sessionSecret),{statusCode:401});
      const confirm=await lifecycle(db,f,added.body.requestId,"CONFIRM",{groupId:f.program.groups[0]!.id});
      const pending=publish((await preview(f)).token);
      const [writer,reader]=await Promise.allSettled([confirm(),command(f,pending)]);
      assert.equal(writer.status,"fulfilled");
      if(reader.status==="rejected")assert.equal(reader.reason.code,"STALE_SOURCE");
      else assert.equal(reader.value.outcome,"COMMITTED");
      const latest=await f.service.publication.schedule(f.event,added.sessionSecret);
      assert.deepEqual(latest,{state:"AWAITING_PUBLICATION",action:"REFRESH"});
      assert.equal((await own(f,8)).state,"UNAFFECTED");
      const n=reader.status==="rejected"?1:2;await counts(db,f,[n,1,n]);
      await command(f,publish((await preview(f)).token));
      assert.equal((await f.service.publication.schedule(f.event,added.sessionSecret)).state,"ACTIVE");
    });
    await t.test("P21 P23 duplicate root, revoked code, foreign event, expired private session",async()=>{
      const f=await seedPublication(db),added=await add(db,f);
      await (await lifecycle(db,f,added.body.requestId,"DUPLICATE",{targetRequestId:f.entries[0]!.id}))();
      await command(f,publish((await preview(f)).token));
      const schedule=f.service.publication.schedule;
      await assert.rejects(schedule(f.event,added.sessionSecret),{statusCode:401});
      await assert.rejects(schedule(randomUUID(),f.entries[0]!.secret),{statusCode:401});
      const expired=randomBytes(32).toString("base64url");
      await sql(db,`INSERT INTO public.portal_access(id,event_id,request_id,kind,token_hash,created_at,expires_at,version,
        parent_code_id,parent_kind,last_refreshed_at,absolute_expires_at)
        SELECT gen_random_uuid(),event_id,request_id,'SESSION',$3,statement_timestamp(),statement_timestamp()+interval '1 millisecond',
        1,id,'CODE',statement_timestamp(),statement_timestamp()+interval '1 hour' FROM public.portal_access
        WHERE event_id=$1 AND request_id=$2 AND kind='CODE'`,[f.event,f.entries[8]!.id,credentialDigest("SESSION",f.event,expired)]);
      const [expiredRow]=await sql(db,"SELECT count(*)::int AS n FROM public.portal_access WHERE event_id=$1 AND expires_at<=clock_timestamp()",[f.event]);
      assert.equal(expiredRow!.n,1);
      await assert.rejects(schedule(f.event,expired),{statusCode:401});
      const account=await f.service.self(f.event,f.entries[0]!.secret);
      await f.service.revoke(f.user,f.event,f.entries[0]!.id,{expectedCodeVersion:account.codeVersion,operationKey:randomUUID()});
      await assert.rejects(own(f),{statusCode:401});
      assert.equal((await own(f,8)).state,"ACTIVE");
    });
    await t.test("P24 P26 material correction blocks publication, approved group change hides v1",async()=>{
      const f=await seedPublication(db,{capacity:9,supply:18,reservation:9});
      await command(f,publish((await preview(f)).token));const intent=publish((await preview(f)).token);
      await change(db,f,"CORRECTION");
      await assert.rejects(preview(f),{code:"PUBLICATION_BLOCKED"});
      await assert.rejects(command(f,intent),{code:"PUBLICATION_BLOCKED"});
      await (await lifecycle(db,f,f.entries[0]!.id,"CONFIRM",{groupId:f.program.groups[1]!.id}))();
      assert.deepEqual(await own(f),{state:"STALE",action:"CONTACT_ORGANIZER"});
      await command(f,publish((await preview(f)).token));
      const next=await own(f);assert.ok("sessions" in next);
      assert.deepEqual(next.sessions.map(s=>s.id),[61,63,65].map(fixtureId));
    });
    await t.test("P24 withdrawal hides immediately without changing the active count",async()=>{
      const f=await seedPublication(db);
      await command(f,publish((await preview(f)).token));
      await change(db,f,"WITHDRAWAL");
      assert.deepEqual(await own(f),{state:"WITHDRAWAL_PENDING",action:"NONE"});
      assert.equal((await source(db,f)).portal.people.filter(p=>p.status==="ACTIVE").length,16);
      await assert.rejects(preview(f),{code:"PUBLICATION_BLOCKED"});
      await counts(db,f,[1,1,1]);
    });
    await t.test("P17 P26 REMOVE versus publish, old grants denied and no torn version",async()=>{
      const f=await seedPublication(db);
      await command(f,publish((await preview(f)).token));
      const remove=await lifecycle(db,f,f.entries[0]!.id,"REMOVE",{reason:"ORGANIZER_REMOVAL"});
      const body=publish((await preview(f)).token);
      const [a,z]=await Promise.allSettled([remove(),command(f,body)]);
      assert.equal(a.status,"fulfilled");
      if(z.status==="rejected")assert.equal(z.reason.code,"STALE_SOURCE");
      else assert.equal(z.value.outcome,"COMMITTED");
      await assert.rejects(own(f),{statusCode:401});
      assert.equal((await own(f,8)).state,"UNAFFECTED");
      const n=z.status==="rejected"?1:2;await counts(db,f,[n,1,n]);
      const rows=await sql(db,"SELECT jsonb_array_length(approval#>'{content,assignments}') AS n FROM public.portal_publication WHERE event_id=$1",[f.event]);
      assert.ok(rows.every(r=>r.n===16));
    });
    await t.test("P10 P11 P17 P26 R08 after removal, resource change versus blocked publish, recheck",async()=>{
      const f=await conflictedFixture(db);
      await assert.rejects(preview(f),{code:"PUBLICATION_BLOCKED"});
      await (await lifecycle(db,f,f.entries[0]!.id,"REMOVE",{reason:"ORGANIZER_REMOVAL"},true))();
      const s=await source(db,f);
      assert.equal(s.nativeGate.state,"CONFLICTED");
      assert.deepEqual(s.nativeEvaluation.blockers.map(x=>[x.rule,x.deficit,x.totalDemand,x.availableSupply]),[["R08",6,16,10]]);
      const p=s.program.equipmentPools[0]!;
      const entity={label:p.label,equipmentType:p.equipmentType,totalUnits:16,unavailableUnits:0};
      // Deployment stays OFF. Check that the existing UI-facing service denies activation.
      await assert.rejects(f.seminar.entity(f.user,f.event,"equipmentPools",p.id,"PUT",{
        expectedRevision:s.programRevision,entity,restoration:{action:"RESOURCE_EDIT",operationKey:randomUUID()},
      }),{code:"LOCAL_PORTAL_REQUIRED"});
      // Exercise the existing 03D transactional service on the limited runtime lease.
      const restore=(action:"RESOURCE_EDIT"|"RESOURCE_RECHECK",expectedRevision:number)=>inTransaction(db.runtime,async tx=>{
        const key=randomUUID();
        await tx.query("SELECT budograph_private.portal_publication_receipt($1,$2,$3,$4)",[f.event,f.user.id,f.user.sessionId,key]);
        return restoreResourceInTransaction(tx,f.user.id,f.event,"equipmentPools",p.id,"PUT",{
          expectedRevision,entity,restoration:{action,operationKey:key},
        });
      });
      const [edit,publishAttempt]=await Promise.allSettled([restore("RESOURCE_EDIT",s.programRevision),command(f,publish("invalid"))]);
      if(edit.status==="rejected")throw edit.reason;
      assert.equal(edit.status,"fulfilled");
      assert.ok(publishAttempt.status==="rejected" && publishAttempt.reason.code==="PUBLICATION_BLOCKED");
      const stale=await source(db,f);assert.equal(stale.nativeGate.state,"STALE");
      await assert.rejects(preview(f),{code:"PUBLICATION_BLOCKED"});
      await restore("RESOURCE_RECHECK",stale.programRevision);
      assert.equal((await source(db,f)).nativeGate.state,"VALID");await counts(db,f,[0,0,0]);
      const fresh=await preview(f);assert.equal(fresh.participants,15);assert.equal(fresh.edges,45);
    });
    await t.test("P09 P10 P11 denied deletion, missing root and damaged read sets never publish",async()=>{
      const f=await seedPublication(db);
      const old=await source(db,f);
      const draft=await f.service.start(f.event,{expectedConfigVersion:old.portal.config.version},"198.51.100.220");
      const cmd=publish((await preview(f)).token);
      const c=await db.runtime.connect();
      try {
        await assert.rejects(c.query("DELETE FROM public.portal_registration WHERE event_id=$1 AND id=$2",
          [f.event,draft.body.requestId]),{code:"42501"});
      } finally { c.release(); }
      // Fault injection at the trusted reader boundary, after real SQL gate and
      // locks. No protected row is deleted or modified by fixture privileges.
      for(const [fault,reason] of [
        ["missing","STALE_SOURCE"],["unknown","SOURCE_INCOMPLETE"],["incomplete","SOURCE_INCOMPLETE"],
        ["capacity","NATIVE_CONFLICT"],["reservations","NATIVE_CONFLICT"],["coverage","NATIVE_UNKNOWN"],
      ] as const){
        let intercepted=0, writes=0;
        const pool:TransactionPool={async connect(){
          const client=await db.runtime.connect();
          return {async query(text,values){
            if(text.includes("portal_publication_commit("))writes++;
            const result=await client.query(text,values);
            if(text.includes("portal_publication_context(")){
              intercepted++;
              const s=result.rows[0]!.result.source as LifecycleSource;
              if(fault==="missing"){
                assert.equal(s.portal.requests.length,17);
                s.portal={...s.portal,requests:s.portal.requests.filter(r=>r.id!==draft.body.requestId)};
                s.rootMeta=s.rootMeta.filter(r=>r.id!==draft.body.requestId);
                assert.equal(s.portal.requests.length,16);
              }else if(fault==="unknown"||fault==="incomplete"){
                s.portal={...s.portal,completeness:fault==="unknown"?"UNKNOWN":"INCOMPLETE"};
              }else if(fault==="capacity")s.program.zones[0]!.configuredCapacity=7;
              else if(fault==="reservations"){
                for(const session of s.program.sessions)for(const e of session.equipment)e.quantity=5;
              }else s.program.instructors[0]!.availability[0]!.state="unknown";
            }
            return result;
          },on:client.on.bind(client),removeListener:client.removeListener.bind(client),release:client.release.bind(client)};
        }};
        const service=createParticipantPortalService(pool,f.optionsForService);
        await assert.rejects(service.publication.command(f.user,f.event,cmd),{code:reason});
        assert.equal(intercepted,1);assert.equal(writes,0);
      }
      await counts(db,f,[0,0,0]);
      assert.equal((await source(db,f)).portal.requests.length,17);
    });
    await t.test("P18 held Event lock times out with no receipt or publication",async()=>{
      const f=await seedPublication(db),body=publish((await preview(f)).token);
      const c=await db.migrator.connect();
      try{
        await c.query("BEGIN");await c.query("SELECT id FROM public.event WHERE id=$1 FOR UPDATE",[f.event]);
        await assert.rejects(command(f,body),{code:"REVIEW_CONFLICT"});
      } finally {await c.query("ROLLBACK");c.release();}
      await counts(db,f,[0,0,0]);
    });
    assert.deepEqual(await guards(),original);
    assert.deepEqual(await verifyProductionSchema(db.runtime,dir,"production"),{recognized:28,applied:28});
  }finally{await db.close();}
});
