// SPDX-License-Identifier: GPL-3.0-only
import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import type { openDisposable as OpenDisposable, seedPortalFixture as SeedPortalFixture } from "./helpers/participant-portal-access-disposable.ts";
import { runProductionMigrations } from "../src/db/production-migrations.ts";
import { verifyProductionSchema } from "../src/db/production-schema.ts";
import { createParticipantPortalService } from "../src/participant-portal/service.ts";
import { createParticipantManagementService } from "../src/participant-portal/management-service.ts";
import { credentialDigest } from "../src/participant-portal/access.ts";
import { withAssignment, type ReviewCandidate, type ManagementSnapshot } from "../src/participant-portal/management.ts";
import { ReviewNotAppliedError } from "../src/participant-portal/contracts.ts";

type Fixture = Awaited<ReturnType<typeof seedPortalFixture>>;
const { openDisposable, seedPortalFixture } = await import(new URL("file:///C:/NOIT/budograph-noit-2027/NOIT-03C1-R6/evidence/disposable.ts").href) as {
  openDisposable: typeof OpenDisposable; seedPortalFixture: typeof SeedPortalFixture;
};
type BatchItem = { id: string; fingerprint: string; groupId: string | null; personId: string | null; distinctPersonAcknowledged: boolean };

test("Stage1 and Stage2 native contracts, atomic management service, security and concurrency gate", async () => {
  const db = await openDisposable();
  const capture = dirname(process.env.NOIT03B2C1_CONTROL!);
  const cases: Record<string, unknown>[] = [];
  let current = "initialization";
  const mark = (name: string, actual: Record<string, unknown> = {}) => cases.push({ case: name,
    preconditions: "Owned witnessed PostgreSQL17.12 target22; synthetic principals and requests",
    stimulus: name, expected: name.startsWith("R5_")?"Frozen R5 projection-oracle.json / outcome-oracle.json":name.startsWith("service_")?"Frozen stage2-service-oracles.json":"Frozen business-native-oracles.json", actual, verdict: "PASS" });
  async function q(owner: boolean, sql: string, args: unknown[] = []) {
    const c = await (owner ? db.migrator : db.runtime).connect();
    try { return (await c.query(sql,args)).rows; } finally { c.release(); }
  }
  async function denied(owner: boolean, sql: string, args: unknown[], code: string, detail?: string) {
    const c = await (owner ? db.migrator : db.runtime).connect();
    try {
      await c.query("BEGIN");
      await assert.rejects(c.query(sql,args), (e: unknown) => {
        const x = e as { code?: string; detail?: string };
        return x.code === code && (detail === undefined || x.detail === detail);
      });
    } finally { await c.query("ROLLBACK"); c.release(); }
  }
  async function fixture() {
    const f = await seedPortalFixture(db);
    await service.configure(f.user,f.event,f.configuration);
    await service.setAvailability(f.user,f.event,{expectedConfigVersion:1,availability:"OPEN",operationKey:randomUUID()});
    return f;
  }
  async function submit(f: Fixture, name: string) {
    const a = await service.start(f.event,{expectedConfigVersion:2},"127.0.0.1");
    await service.submit(f.event,a.sessionSecret,{expectedRequestVersion:1,expectedConfigVersion:2,privateCodeSaved:true,
      declaration:{...f.declaration(2),displayName:name},operationKey:randomUUID()});
    return a;
  }
  async function snapshot(f: Fixture): Promise<ManagementSnapshot> {
    return (await q(false,"SELECT budograph_private.portal_management_snapshot($1,$2) result",[f.event,f.user.id]))[0]!.result;
  }
  async function item(c: ReviewCandidate, distinct = false, groupId = c.groupId): Promise<BatchItem> {
    const selected = withAssignment(c,{id:c.id,groupId,distinctPersonAcknowledged:distinct});
    const fingerprint = (await q(false,"SELECT encode(sha256(convert_to(($1::jsonb-'fingerprint')::text,'UTF8')),'hex') fingerprint",[JSON.stringify(selected)]))[0]!.fingerprint;
    return {id:c.id,fingerprint,groupId,personId:c.preparedReview?.personId ?? randomUUID(),distinctPersonAcknowledged:distinct};
  }
  async function batch(f: Fixture, items: BatchItem[], key = randomUUID(), fingerprint = "a".repeat(64), action = "PREPARE", actor = f.user.id) {
    const c = await db.runtime.connect();
    try {
      await c.query("BEGIN"); await c.query("SET LOCAL lock_timeout='2s'"); await c.query("SET LOCAL statement_timeout='5s'");
      const r = (await c.query("SELECT budograph_private.portal_review_batch($1,$2,$3,$4,$5,$6::jsonb) result",[f.event,actor,key,fingerprint,action,JSON.stringify(items)])).rows[0]!.result;
      await c.query("COMMIT"); return r;
    } catch (e) { await c.query("ROLLBACK"); throw e; } finally { c.release(); }
  }
  async function audit(f: Fixture) {
    return (await q(true,`SELECT jsonb_build_object(
      'state',(SELECT to_jsonb(s) FROM public.portal_event_state s WHERE event_id=$1),
      'roots',(SELECT jsonb_agg(to_jsonb(r) ORDER BY id) FROM public.portal_registration r WHERE event_id=$1),
      'revisions',(SELECT jsonb_agg(to_jsonb(r) ORDER BY request_id,revision) FROM public.portal_registration_revision r WHERE event_id=$1),
      'decisions',(SELECT jsonb_agg(to_jsonb(r) ORDER BY id) FROM public.portal_command r WHERE event_id=$1),
      'receipts',(SELECT jsonb_agg(to_jsonb(r) ORDER BY id) FROM public.portal_control_command r WHERE event_id=$1),
      'access',(SELECT jsonb_agg(to_jsonb(r) ORDER BY id) FROM public.portal_access r WHERE event_id=$1),
      'event',(SELECT to_jsonb(r) FROM public.event r WHERE id=$1),
      'program',(SELECT to_jsonb(r) FROM public.seminar_program r WHERE event_id=$1),
      'members',(SELECT jsonb_agg(to_jsonb(r) ORDER BY id) FROM public.event_member r WHERE event_id=$1)) result`,[f.event]))[0]!.result;
  }
  const error = (code: string, detail?: string) => (e: unknown) => {
    const x = e as {code?: string; detail?: string}; return x.code === code && (detail === undefined || x.detail === detail);
  };
  const service = createParticipantPortalService(db.runtime,{publicAppUrl:"https://127.0.0.1:55602",hmacKey:randomBytes(32).toString("base64"),trustedNetwork:true});
  try {
    await runProductionMigrations(db.migrator,resolve("server/migrations"),"fresh");
    current = "atomic_prepare";
    const f = await fixture(), starts = [];
    for (let i=0;i<3;i++) starts.push(await submit(f,"Synthetic atomic "+i));
    const before = await audit(f), pending = (await snapshot(f)).items;
    const items = await Promise.all(pending.map(c => item(c))), key = randomUUID();
    assert.ok(pending.every(c => c.reasons.length === 0));
    const receipt = await batch(f,items,key), after = await audit(f);
    assert.equal(receipt.results.length,3); assert.ok(receipt.results.every((x: { outcome: string }) => x.outcome === "APPLIED"));
    assert.ok(after.roots.every((x: { workflow: string }) => x.workflow === "READY_FOR_CUTOVER"));
    assert.equal(after.state.attendance_mode,"MANUAL");assert.equal(after.state.attendance_epoch,before.state.attendance_epoch);
    assert.equal(after.state.request_epoch,before.state.request_epoch+3);
    for (const k of ["event","program","members","access","revisions"]) assert.deepEqual(after[k],before[k]);
    assert.equal(after.decisions.filter((x: { operation_kind: string }) => x.operation_kind === "PREPARE").length,3);
    assert.equal(after.receipts.filter((x: { operation_kind: string }) => x.operation_kind === "REVIEW_BATCH").length,1);
    mark(current,{prepared:3,decisions:3,batchReceipts:1,activeCanonical:0,programAttendanceAccessEffects:0});

    current = "replay_conflict";
    assert.deepEqual(await batch(f,items,key),receipt);
    await assert.rejects(batch(f,items,key,"b".repeat(64)),error("P0021","409"));
    assert.deepEqual(await audit(f),after);
    const missing = (await q(false,"SELECT budograph_private.portal_review_receipt($1,$2,$3) result",[f.event,f.user.id,randomUUID()]))[0]!.result;
    assert.deepEqual(missing,{outcome:"UNKNOWN"});mark(current,{secondEffects:0,missingReceipt:"UNKNOWN"});

    current = "immutable_history";
    for (const [table,column] of [["portal_registration_revision","notice_version"],["portal_command","fingerprint"],
      ["portal_control_command","effect"],["portal_registration_contract","config"],["portal_revision_admission","admitted_notice_version"]]) {
      await denied(true,`UPDATE public.${table} SET ${column}=${column} WHERE event_id=$1`,[f.event],"55000");
      await denied(true,`DELETE FROM public.${table} WHERE event_id=$1`,[f.event],"55000");
      await denied(false,`UPDATE public.${table} SET ${column}=${column} WHERE event_id=$1`,[f.event],"42501");
    }
    await denied(true,"TRUNCATE public.portal_revision_admission",[],"55000");
    await denied(true,"UPDATE public.portal_registration SET workflow='ACTIVE' WHERE event_id=$1",[f.event],"23514");
    assert.deepEqual(await audit(f),after);mark(current,{ownerHistoryMutationsDenied:11,runtimeUpdatesDenied:5,activeWorkflowDenied:true});

    current = "rejected_resubmission";
    const first = (await snapshot(f)).items[0]!, own = starts.find(s => s.body.requestId === first.id)!;
    const oldRevisions = after.revisions.filter((x: {request_id:string}) => x.request_id === first.id);
    await batch(f,[{...await item(first),personId:null}],randomUUID(),"c".repeat(64),"REJECT");
    const raw = (await q(false,"SELECT budograph_private.portal_self($1,$2) result",[f.event,credentialDigest("SESSION",f.event,own.sessionSecret)]))[0]!.result;
    assert.equal(raw.workflow,"CLOSED");assert.equal(raw.lastDecision,"REJECTED");assert.equal(raw.canResubmit,true);
    const intent = {expectedRequestVersion:raw.requestVersion,expectedConfigVersion:2,privateCodeSaved:true,
      declaration:{...f.declaration(2),displayName:"Synthetic revised"},operationKey:randomUUID()};
    const resub = await service.submit(f.event,own.sessionSecret,intent);
    assert.equal(resub.requestId,first.id);assert.equal(resub.revision,2);
    assert.equal((await service.submit(f.event,own.sessionSecret,intent)).replayed,true);
    const resubAudit = await audit(f);
    assert.deepEqual(resubAudit.revisions.filter((x: {request_id:string;revision:number}) => x.request_id === first.id && x.revision===1),oldRevisions);
    assert.deepEqual(resubAudit.access,before.access);
    const owner = await db.migrator.connect();
    try {
      await owner.query("BEGIN");
      await owner.query("INSERT INTO public.portal_registration_revision(event_id,request_id,revision,kind,declaration,created_at,config_version_seen,notice_version) SELECT $1,$2,n,'INITIAL',$3::jsonb,clock_timestamp()+n*interval '1 microsecond',2,2 FROM generate_series(3,32) n",[f.event,first.id,JSON.stringify(f.declaration(2))]);
      await owner.query("UPDATE public.portal_registration SET latest_revision=32,pending_revision=NULL,workflow='CLOSED',last_decision='REJECTED',prepared_review=NULL,version=version+30 WHERE event_id=$1 AND id=$2",[f.event,first.id]);
      await owner.query("COMMIT");
    } finally { owner.release(); }
    const capped = await service.self(f.event,own.sessionSecret);
    await assert.rejects(service.submit(f.event,own.sessionSecret,{...intent,expectedRequestVersion:capped.requestVersion,operationKey:randomUUID()}),(e:unknown) => (e as {code:string}).code === "REVISION_EXHAUSTED");
    assert.equal((await q(true,"SELECT count(*)::int n FROM public.portal_registration_revision WHERE event_id=$1 AND request_id=$2",[f.event,first.id]))[0]!.n,32);
    mark(current,{sameRoot:true,immutableRevision1:true,revision2Once:true,limit32Retained:true});

    current = "availability_contract";
    const a = await fixture();await submit(a,"Synthetic paused");
    const admitted = (await snapshot(a)).items[0]!;
    await service.setAvailability(a.user,a.event,{expectedConfigVersion:2,availability:"PAUSED",operationKey:randomUUID()});
    await service.setAvailability(a.user,a.event,{expectedConfigVersion:3,availability:"CLOSED",operationKey:randomUUID()});
    const paused = (await snapshot(a)).items[0]!;
    assert.deepEqual(paused.reasons,[]);assert.equal(paused.noticeVersion,2);assert.equal(paused.contractId,admitted.contractId);
    assert.equal(paused.source.configVersion,4);await batch(a,[await item(paused)]);mark(current,{noticeVersion:2,currentConfigVersion:4,reviewAllowed:true});

    current = "material_contract";
    const m = await fixture();await submit(m,"Synthetic material");const old = (await snapshot(m)).items[0]!;
    await service.configure(m.user,m.event,{...m.configuration,expectedConfigVersion:2,publicInfo:{...m.configuration.publicInfo,noticeText:"Changed synthetic registration conditions"},operationKey:randomUUID()});
    const changed = (await snapshot(m)).items[0]!;assert.ok(changed.reasons.includes("CONTRACT_CHANGED"));assert.notEqual(changed.currentContractId,old.contractId);
    const materialBefore = await audit(m);await assert.rejects(batch(m,[await item(changed)]),error("P0021","409"));assert.deepEqual(await audit(m),materialBefore);mark(current);

    current = "legacy_unproven";
    const l = await fixture(), legacy = randomUUID(), lc = await db.migrator.connect();
    try {
      await lc.query("BEGIN");
      const contract = (await lc.query("SELECT registration_contract_id cid FROM public.portal_event_state WHERE event_id=$1",[l.event])).rows[0]!.cid;
      await lc.query("UPDATE public.portal_event_state SET registration_contract_id=NULL WHERE event_id=$1",[l.event]);
      await lc.query("INSERT INTO public.portal_registration(id,event_id,version,workflow,latest_revision,pending_revision,last_decision,privacy_expires_at) VALUES($1,$2,2,'PENDING',1,1,'NONE',clock_timestamp()+interval '1 day')",[legacy,l.event]);
      await lc.query("INSERT INTO public.portal_registration_revision(event_id,request_id,revision,kind,declaration,config_version_seen,notice_version) VALUES($1,$2,1,'INITIAL',$3::jsonb,2,2)",[l.event,legacy,JSON.stringify(l.declaration(2))]);
      await lc.query("UPDATE public.portal_event_state SET registration_contract_id=$2 WHERE event_id=$1",[l.event,contract]);await lc.query("COMMIT");
    } finally {lc.release();}
    const legacyItem = (await snapshot(l)).items[0]!;assert.ok(legacyItem.reasons.includes("CONTRACT_UNPROVEN"));
    const legacyBefore = await audit(l);await assert.rejects(batch(l,[await item(legacyItem)]),error("P0021","409"));assert.deepEqual(await audit(l),legacyBefore);mark(current);

    current = "scoping";
    const foreign = await fixture();await submit(foreign,"Synthetic foreign");
    await denied(false,"SELECT budograph_private.portal_management_snapshot($1,$2)",[f.event,foreign.user.id],"P0021","403");
    await denied(false,"SELECT budograph_private.portal_management_detail($1,$2,$3,NULL)",[foreign.event,foreign.user.id,first.id],"P0021","404");
    await denied(false,"SELECT budograph_private.portal_management_snapshot($1,$2)",[f.event,first.id],"P0021","403");
    const foreignContract = (await snapshot(foreign)).items[0]!.contractId;
    await denied(true,"INSERT INTO public.portal_revision_admission(event_id,request_id,revision,contract_id,admitted_notice_version) VALUES($1,$2,1,$3,2)",[l.event,legacy,foreignContract],"23503");mark(current);

    current = "source_freshness";
    for (const source of ["EVENT","PROGRAM"]) {
      const s = await fixture();await submit(s,"Synthetic stale source");
      await q(true,source === "EVENT" ? "UPDATE public.event SET version=version+1 WHERE id=$1" : "UPDATE public.seminar_program SET revision=revision+1 WHERE event_id=$1",[s.event]);
      const c = (await snapshot(s)).items[0]!;assert.ok(c.reasons.includes("SOURCE_CHANGED"));
      const b = await audit(s);await assert.rejects(batch(s,[await item(c)]),error("P0021","409"));assert.deepEqual(await audit(s),b);
    }mark(current,{eventAndProgramChecked:true});

    current = "duplicates";
    const d = await fixture();await submit(d,"Synthetic shared name");await submit(d,"Synthetic shared name");
    const dc = (await snapshot(d)).items[0]!;assert.equal(dc.duplicates.length,1);assert.ok(dc.reasons.includes("DUPLICATE_REVIEW_REQUIRED"));
    const dupeBefore = await audit(d);await assert.rejects(batch(d,[await item(dc)]),error("P0021","409"));assert.deepEqual(await audit(d),dupeBefore);
    await batch(d,[await item(dc,true)]);const dr = (await snapshot(d)).items.find(x => x.id===dc.id)!;
    assert.equal(dr.preparedReview!.resolution,"DISTINCT");assert.equal(dr.preparedReview!.distinctPersonAcknowledged,true);
    assert.equal((await snapshot(d)).items.filter(x => x.workflow === "PENDING").length,1);mark(current,{automaticMergeOrReject:false,explicitDistinct:true});

    current = "expired";
    const e = await fixture();await submit(e,"Synthetic expired");
    await q(true,"UPDATE public.portal_registration SET privacy_expires_at=clock_timestamp()-interval '1 second' WHERE event_id=$1",[e.event]);
    const ec = (await snapshot(e)).items[0]!;assert.equal(ec.declaration,null);assert.equal(ec.admittedNotice,null);
    await denied(false,"SELECT budograph_private.portal_management_detail($1,$2,$3,NULL)",[e.event,e.user.id,ec.id],"P0021","404");
    const expiredBefore = await audit(e);await assert.rejects(batch(e,[await item(ec)]),error("P0021","409"));assert.deepEqual(await audit(e),expiredBefore);mark(current);

    current = "stale_batch";
    const st = await fixture();await submit(st,"Synthetic stale A");await submit(st,"Synthetic stale B");
    const staleItems = await Promise.all((await snapshot(st)).items.map(c => item(c)));
    await batch(st,[staleItems[0]!],randomUUID(),"e".repeat(64));
    const staleBefore = await audit(st);await assert.rejects(batch(st,staleItems),error("P0021","409"));assert.deepEqual(await audit(st),staleBefore);mark(current,{additionalApplied:0});

    current = "authority_revoked";
    const rev = await fixture();await submit(rev,"Synthetic revoked authority");const ri = await item((await snapshot(rev)).items[0]!);
    await q(true,"UPDATE public.event_member SET active=false,deactivated_at=clock_timestamp(),version=version+1 WHERE event_id=$1 AND id=$2",[rev.event,rev.member]);
    const revokedBefore = await audit(rev);await assert.rejects(batch(rev,[ri]),error("P0021","403"));assert.deepEqual(await audit(rev),revokedBefore);mark(current);

    current = "concurrent_organizers";
    const co = await fixture();await submit(co,"Synthetic race A");await submit(co,"Synthetic race B");
    const uid = "synthetic-co-"+randomUUID(), mid = randomUUID();
    await q(true,'INSERT INTO public."user"(id,name,email,"emailVerified",active,"createdAt","updatedAt") VALUES($1,\'Synthetic second organizer\',$2,true,true,clock_timestamp(),clock_timestamp())',[uid,uid+"@example.invalid"]);
    await q(true,"INSERT INTO public.event_member(id,event_id,user_id,access_role,operational_role) VALUES($1,$2,$3,'ORGANIZER','Synthetic race')",[mid,co.event,uid]);
    const ci = await Promise.all((await snapshot(co)).items.map(c => item(c)));
    const race = await Promise.allSettled([batch(co,ci,randomUUID(),"a".repeat(64)),batch(co,ci,randomUUID(),"b".repeat(64),"PREPARE",uid)]);
    assert.equal(race.filter(x => x.status === "fulfilled").length,1);
    const loser = race.find(x => x.status === "rejected") as PromiseRejectedResult;assert.ok(error("P0021","409")(loser.reason));
    const ca = await audit(co);assert.equal(ca.decisions.filter((x: {operation_kind:string}) => x.operation_kind === "PREPARE").length,2);
    assert.equal(ca.receipts.filter((x: {operation_kind:string}) => x.operation_kind === "REVIEW_BATCH").length,1);mark(current,{winner:1,conflict:1,decisions:2,receipts:1});

    current = "intermediate_failure";
    const rb = await fixture();await submit(rb,"Synthetic rollback A");await submit(rb,"Synthetic rollback B");
    const rc = (await snapshot(rb)).items.sort((a,b) => a.id.localeCompare(b.id));
    const rollbackItems = await Promise.all(rc.map(c => item(c))), rollbackKey = randomUUID();
    assert.match(rc[1]!.id,/^[a-f0-9-]{36}$/);
    const rollbackBefore = await audit(rb);
    await q(true,`CREATE TRIGGER noit_review_rollback BEFORE INSERT ON public.portal_command FOR EACH ROW WHEN(NEW.effect_request_id='${rc[1]!.id}'::uuid) EXECUTE FUNCTION public.reject_activity_entry_mutation()`);
    try {await assert.rejects(batch(rb,rollbackItems,rollbackKey),error("55000"));}
    finally {await q(true,"DROP TRIGGER noit_review_rollback ON public.portal_command");}
    assert.deepEqual(await audit(rb),rollbackBefore);
    assert.deepEqual((await q(false,"SELECT budograph_private.portal_review_receipt($1,$2,$3) result",[rb.event,rb.user.id,rollbackKey]))[0]!.result,{outcome:"UNKNOWN"});mark(current,{applied:0,decisions:0,batchReceipt:0});

    current = "timeouts";
    const lock = await db.runtime.connect();
    try {
      await lock.query("BEGIN");await lock.query("SELECT budograph_private.portal_management_snapshot($1,$2)",[rb.event,rb.user.id]);
      const started = Date.now();await assert.rejects(batch(rb,rollbackItems),error("55P03"));
      const elapsed = Date.now()-started;assert.ok(elapsed>=1800 && elapsed<5000);
    } finally {await lock.query("ROLLBACK");lock.release();}
    const timeout = await db.runtime.connect();
    try {
      await timeout.query("BEGIN");await timeout.query("SET LOCAL statement_timeout='5s'");const started = Date.now();
      await assert.rejects(timeout.query("SELECT pg_sleep(6)"),error("57014"));assert.ok(Date.now()-started>=4500);
    } finally {await timeout.query("ROLLBACK");timeout.release();}
    mark(current,{lockSeconds:2,statementSeconds:5,capacityClaim:false});
    current = "retained_root_bound";
    const bounded = await fixture();
    await q(true,"INSERT INTO public.portal_registration(id,event_id,version,workflow,last_decision,privacy_expires_at) SELECT gen_random_uuid(),$1,1,'DRAFT','NONE',clock_timestamp()+interval '1 day' FROM generate_series(1,200)",[bounded.event]);
    assert.equal((await q(true,"SELECT count(*)::int n FROM public.portal_registration WHERE event_id=$1",[bounded.event]))[0]!.n,200);
    await denied(true,"INSERT INTO public.portal_registration(id,event_id,version,workflow,last_decision,privacy_expires_at) VALUES(gen_random_uuid(),$1,1,'DRAFT','NONE',clock_timestamp()+interval '1 day')",[bounded.event],"23514");
    assert.equal((await q(true,"SELECT count(*)::int n FROM public.portal_registration WHERE event_id=$1",[bounded.event]))[0]!.n,200);
    mark(current,{retained:200,nextDenied:true,syntheticSeed:true,loadCampaign:false});
    current = "service_120_queue";
    const scale=await fixture(),seeded:string[]=[],seed=await db.migrator.connect();
    try{
      await seed.query("BEGIN");
      for(let i=1;i<=120;i++){
        const id=randomUUID();seeded.push(id);
        await seed.query("INSERT INTO public.portal_registration(id,event_id,version,workflow,latest_revision,pending_revision,last_decision,privacy_expires_at) VALUES($1,$2,2,'PENDING',1,1,'NONE',clock_timestamp()+interval '1 day')",[id,scale.event]);
        await seed.query("INSERT INTO public.portal_registration_revision(event_id,request_id,revision,kind,declaration,config_version_seen,notice_version) VALUES($1,$2,1,'INITIAL',$3::jsonb,2,2)",[scale.event,id,JSON.stringify({...scale.declaration(2),displayName:`Synthetic queue ${String(i).padStart(3,"0")}`,clubId:i<=60?scale.clubA:scale.clubB})]);
      }
      await seed.query("COMMIT");
    }catch(e){await seed.query("ROLLBACK");throw e;}finally{seed.release();}
    const hmacKey=randomBytes(32).toString("base64");let clock=Date.now();
    const management=createParticipantManagementService(db.runtime,{hmacKey,trustedNetwork:true,now:()=>clock});
    const firstPage=await management.queue(scale.user,scale.event,{}),allRows=[...firstPage.rows];let cursor=firstPage.nextCursor,pages=1;
    assert.equal(firstPage.overview.pending,120);assert.equal(firstPage.rows.length,25);assert.equal(firstPage.matching!.length,120);
    while(cursor){const page=await management.queue(scale.user,scale.event,{cursor});assert.ok(Buffer.byteLength(JSON.stringify(page))<=65536);allRows.push(...page.rows);cursor=page.nextCursor;pages++;}
    assert.equal(pages,5);assert.equal(new Set(allRows.map(r=>r.id)).size,120);assert.deepEqual(allRows.map(r=>r.id).sort(),seeded.sort());
    assert.equal((await management.queue(scale.user,scale.event,{search:"queue 120"})).total,1);
    assert.equal((await management.queue(scale.user,scale.event,{groupId:scale.groupB,limit:"50",sort:"name",direction:"desc"})).total,60);
    mark(current,{syntheticSeed:true,simultaneousIntake:false,pending:120,pages:5,uniqueRows:120,groupB:60});
    current="service_exact_preview";
    const scaleBefore=await audit(scale),explicit={mode:"EXPLICIT",items:firstPage.matching,filter:null,matchingIds:null};
    const pagePreview=await management.preview(scale.user,scale.event,{action:"PREPARE",selection:{...explicit,items:firstPage.rows.map(r=>({id:r.id,version:r.version,revision:r.revision}))},assignments:[]});
    assert.equal(pagePreview.included.length,25);assert.deepEqual(await audit(scale),scaleBefore);
    const fullPreview=await management.preview(scale.user,scale.event,{action:"PREPARE",selection:explicit,assignments:[]});
    assert.equal(fullPreview.included.length,120);assert.equal(fullPreview.excluded.length,0);assert.ok(fullPreview.token.length<=60000);
    assert.ok(Buffer.byteLength(JSON.stringify(fullPreview))<=262144);assert.deepEqual(fullPreview.totals.map(t=>t.count).sort(),[60,60]);
    assert.deepEqual(fullPreview.source,{eventVersion:1,programRevision:1,configVersion:2,attendanceEpoch:1});
    assert.deepEqual(await audit(scale),scaleBefore);
    assert.equal((await q(true,"SELECT count(*)::int n FROM pg_stat_activity WHERE usename='budograph_runtime' AND state='idle in transaction'"))[0]!.n,0);
    mark(current,{pageIncluded:25,fullIncluded:120,totals:[60,60],previewBytes:Buffer.byteLength(JSON.stringify(fullPreview)),idleReviewTransactions:0});
    current="service_proof";
    const scaleIntent={operationKey:randomUUID(),token:fullPreview.token,approvedIds:fullPreview.included.map(r=>r.id)};
    await assert.rejects(management.review(scale.user,scale.event,{...scaleIntent,operationKey:randomUUID(),token:fullPreview.token.slice(0,-1)+(fullPreview.token.endsWith("a")?"b":"a")}),{code:"INVALID_PREVIEW"});
    clock+=300000;await assert.rejects(management.review(scale.user,scale.event,{...scaleIntent,operationKey:randomUUID()}),{code:"PREVIEW_EXPIRED"});clock-=300000;
    await assert.rejects(management.review(f.user,scale.event,{...scaleIntent,operationKey:randomUUID()}),{code:"ORGANIZER_REQUIRED"});
    assert.deepEqual(await audit(scale),scaleBefore);mark(current,{tamperedDenied:true,expiredDenied:true,foreignActorDenied:true,effects:0});
    current="service_atomic_120";
    const fullReceipt=await management.review(scale.user,scale.event,scaleIntent),scaleAfter=await audit(scale);
    assert.equal(fullReceipt.outcome,"COMMITTED");if(fullReceipt.outcome!=="COMMITTED")throw Error("Expected committed receipt");
    assert.equal(fullReceipt.results.length,120);assert.equal(fullReceipt.effect.count,120);
    assert.ok(scaleAfter.roots.every((r:{workflow:string})=>r.workflow==="READY_FOR_CUTOVER"));
    assert.equal(scaleAfter.decisions.length,120);assert.equal(scaleAfter.receipts.filter((r:{operation_kind:string})=>r.operation_kind==="REVIEW_BATCH").length,1);
    for(const k of ["event","program","members","access","revisions"])assert.deepEqual(scaleAfter[k],scaleBefore[k]);
    assert.equal(scaleAfter.state.attendance_mode,"MANUAL");assert.equal(scaleAfter.state.attendance_epoch,scaleBefore.state.attendance_epoch);
    mark(current,{prepared:120,decisions:120,batchReceipts:1,activeCanonical:0,programAttendanceResourcePublicationEffects:0});
    current="service_recovery";
    clock+=300001;assert.deepEqual(await management.review(scale.user,scale.event,scaleIntent),fullReceipt);
    assert.deepEqual(await management.receipt(scale.user,scale.event,scaleIntent.operationKey),fullReceipt);
    assert.equal("intentFingerprint" in fullReceipt,false);
    await assert.rejects(management.review(scale.user,scale.event,{...scaleIntent,approvedIds:scaleIntent.approvedIds.slice(1)}),{code:"IDEMPOTENCY_CONFLICT"});
    assert.deepEqual(await management.receipt(scale.user,scale.event,randomUUID()),{outcome:"UNKNOWN"});
    assert.deepEqual(await audit(scale),scaleAfter);clock=Date.now();mark(current,{afterExpiryReplay:true,changedBodyDenied:true,unknownPreserved:true,extraDecisions:0});
    current="service_new_arrival";
    const arrival=await fixture();await submit(arrival,"Synthetic original selection");
    const mq=await management.queue(arrival.user,arrival.event,{}),selection={mode:"EXPLICIT",items:mq.matching,filter:null,matchingIds:null};
    const ep=await management.preview(arrival.user,arrival.event,{action:"PREPARE",selection,assignments:[]});
    const fp=await management.preview(arrival.user,arrival.event,{action:"PREPARE",selection:{mode:"FILTERED",items:mq.matching,filter:mq.filter,matchingIds:mq.matching!.map(r=>r.id)},assignments:[]});
    await submit(arrival,"Synthetic unrelated newcomer");
    await assert.rejects(management.review(arrival.user,arrival.event,{operationKey:randomUUID(),token:fp.token,approvedIds:fp.included.map(r=>r.id)}),{code:"STALE_SELECTION"});
    const epResult=await management.review(arrival.user,arrival.event,{operationKey:randomUUID(),token:ep.token,approvedIds:ep.included.map(r=>r.id)});assert.equal(epResult.outcome,"COMMITTED");
    assert.equal((await management.queue(arrival.user,arrival.event,{})).overview.pending,1);mark(current,{explicitSurvived:true,filteredDenied:true,newArrivalUnchanged:true});
    current="service_mixed";
    const mixed=await fixture();await submit(mixed,"Synthetic shared");await submit(mixed,"Synthetic shared");await submit(mixed,"Synthetic unique");
    const mixq=await management.queue(mixed.user,mixed.event,{}),mixp=await management.preview(mixed.user,mixed.event,{action:"PREPARE",selection:{mode:"EXPLICIT",items:mixq.matching,filter:null,matchingIds:null},assignments:[]});
    assert.equal(mixp.included.length,1);assert.equal(mixp.excluded.length,2);
    const mixResult=await management.review(mixed.user,mixed.event,{operationKey:randomUUID(),token:mixp.token,approvedIds:mixp.included.map(r=>r.id)});assert.equal(mixResult.outcome,"COMMITTED");
    const duplicate=(await management.queue(mixed.user,mixed.event,{})).rows[0]!;
    const dp=await management.preview(mixed.user,mixed.event,{action:"PREPARE",selection:{mode:"EXPLICIT",items:[{id:duplicate.id,version:duplicate.version,revision:duplicate.revision}],filter:null,matchingIds:null},assignments:[{id:duplicate.id,groupId:duplicate.groupId,distinctPersonAcknowledged:true}]});
    assert.equal(dp.included.length,1);await management.review(mixed.user,mixed.event,{operationKey:randomUUID(),token:dp.token,approvedIds:[duplicate.id]});mark(current,{explicitSubset:1,exceptionsUnchanged:2,individualAcknowledged:1,merged:0});
    current="service_status_resubmit";
    const lifecycle=await fixture(),participant=await submit(lifecycle,"Synthetic public lifecycle");
    const lq=await management.queue(lifecycle.user,lifecycle.event,{}),lref=lq.matching!;
    const lp=await management.preview(lifecycle.user,lifecycle.event,{action:"PREPARE",selection:{mode:"EXPLICIT",items:lref,filter:null,matchingIds:null},assignments:[]});
    await management.review(lifecycle.user,lifecycle.event,{operationKey:randomUUID(),token:lp.token,approvedIds:lref.map(r=>r.id)});
    const preparedSelf=await service.self(lifecycle.event,participant.sessionSecret);assert.equal(preparedSelf.workflow,"READY_FOR_CUTOVER");assert.equal(preparedSelf.canResubmit,false);
    const lall=await management.queue(lifecycle.user,lifecycle.event,{workflow:"ALL"});
    const rejectPreview=await management.preview(lifecycle.user,lifecycle.event,{action:"REJECT",selection:{mode:"EXPLICIT",items:lall.matching,filter:null,matchingIds:null},assignments:[]});
    await management.review(lifecycle.user,lifecycle.event,{operationKey:randomUUID(),token:rejectPreview.token,approvedIds:rejectPreview.included.map(r=>r.id)});
    const declinedSelf=await service.self(lifecycle.event,participant.sessionSecret);assert.equal(declinedSelf.workflow,"CLOSED");assert.equal(declinedSelf.lastDecision,"REJECTED");assert.equal(declinedSelf.canResubmit,true);
    assert.equal(declinedSelf.absoluteExpiresAt,preparedSelf.absoluteExpiresAt);
    const initialIntent={expectedRequestVersion:declinedSelf.requestVersion,expectedConfigVersion:2,privateCodeSaved:true,declaration:{...lifecycle.declaration(2),displayName:"Synthetic revised lifecycle"},operationKey:randomUUID()};
    assert.equal((await service.submit(lifecycle.event,participant.sessionSecret,initialIntent)).revision,2);
    assert.equal((await service.submit(lifecycle.event,participant.sessionSecret,initialIntent)).replayed,true);
    const lifecycleDetail=await management.detail(lifecycle.user,lifecycle.event,participant.body.requestId,{});assert.equal((lifecycleDetail.revisions as unknown[]).length,2);assert.equal(lifecycleDetail.historyTotal,2);
    mark(current,{preparedSafe:true,declinedSafe:true,explicitRevision2:true,historyPreserved:true,reviewAccessRenewal:false});
    current="service_limits";
    const limits=await fixture();await submit(limits,"Synthetic administrative limits");const limitsq=await management.queue(limits.user,limits.event,{}),limitsBody={action:"PREPARE",selection:{mode:"EXPLICIT",items:limitsq.matching,filter:null,matchingIds:null},assignments:[]};
    for(let i=0;i<20;i++)await management.preview(limits.user,limits.event,limitsBody);
    await assert.rejects(management.preview(limits.user,limits.event,limitsBody),{code:"RATE_LIMITED"});
    for(let i=0;i<10;i++)await assert.rejects(management.review(limits.user,limits.event,{operationKey:randomUUID(),token:"invalid",approvedIds:[]}),{code:"INVALID_PREVIEW"});
    await assert.rejects(management.review(limits.user,limits.event,{operationKey:randomUUID(),token:"invalid",approvedIds:[]}),{code:"RATE_LIMITED"});mark(current,{previewAllowed:20,previewNextDenied:true,writeChargedPerAttempt:10,writeNextDenied:true});
    current="service_authority";
    for(const operation of [()=>management.queue(rev.user,rev.event,{}),()=>management.detail(rev.user,rev.event,ri.id,{}),()=>management.receipt(rev.user,rev.event,randomUUID()),()=>management.preview(rev.user,rev.event,{action:"PREPARE",selection:{mode:"EXPLICIT",items:[{id:ri.id,version:2,revision:1}],filter:null,matchingIds:null},assignments:[]})])await assert.rejects(operation(),{code:"ORGANIZER_REQUIRED"});
    mark(current,{revokedReadDetailPreviewReceiptDenied:true});

    current="R5_historical_notice";
    const history=await seedPortalFixture(db),oldNotice="Historical synthetic notice ONE. Adults declare this exact notice.",newNotice="Current synthetic notice TWO. Separate current conditions.";
    await service.configure(history.user,history.event,{...history.configuration,publicInfo:{...history.configuration.publicInfo,noticeText:oldNotice}});
    await service.setAvailability(history.user,history.event,{expectedConfigVersion:1,availability:"OPEN",operationKey:randomUUID()});
    const historicalAccess=await submit(history,"Synthetic historical declaration");
    const historyCandidate=(await snapshot(history)).items[0]!;
    await batch(history,[await item(historyCandidate)],randomUUID(),"6".repeat(64),"REJECT");
    await service.configure(history.user,history.event,{...history.configuration,expectedConfigVersion:2,publicInfo:{...history.configuration.publicInfo,noticeText:newNotice},operationKey:randomUUID()});
    await service.setAvailability(history.user,history.event,{expectedConfigVersion:3,availability:"OPEN",operationKey:randomUUID()});
    const historicalSelf=await service.self(history.event,historicalAccess.sessionSecret);
    await service.submit(history.event,historicalAccess.sessionSecret,{expectedRequestVersion:historicalSelf.requestVersion,expectedConfigVersion:4,privateCodeSaved:true,declaration:{...history.declaration(4),displayName:"Synthetic current declaration"},operationKey:randomUUID()});
    const historyBefore=await audit(history),oldDetail=await management.detail(history.user,history.event,historicalAccess.body.requestId,{revision:1}),newDetail=await management.detail(history.user,history.event,historicalAccess.body.requestId,{revision:2});
    type HistoricalRow={revision:number;declaration:{displayName:string}|null;notice_version:number;admission:{status:string;contractId:string|null;noticeVersion:number;noticeText:string|null}|null};
    const oldRows=oldDetail.revisions as HistoricalRow[],newRows=newDetail.revisions as HistoricalRow[];
    assert.equal(oldRows[0]!.declaration!.displayName,"Synthetic historical declaration");assert.equal(oldRows[0]!.admission!.status,"PROVEN");assert.equal(oldRows[0]!.admission!.noticeVersion,2);assert.equal(oldRows[0]!.admission!.noticeText,oldNotice);
    assert.equal(newRows[1]!.declaration!.displayName,"Synthetic current declaration");assert.equal(newRows[1]!.admission!.noticeVersion,4);assert.equal(newRows[1]!.admission!.noticeText,newNotice);assert.notEqual(newRows[1]!.admission!.contractId,oldRows[0]!.admission!.contractId);
    assert.equal(oldRows[1]!.declaration,null);assert.equal(oldRows[1]!.admission,null);assert.equal(newRows[0]!.declaration,null);assert.equal(newRows[0]!.admission,null);
    assert.deepEqual(oldDetail.item,newDetail.item,"Historical selection preserves current readiness/actions");assert.deepEqual(await audit(history),historyBefore,"Historical reads rewrite no records");
    const defaultDetail=await management.detail(history.user,history.event,historicalAccess.body.requestId,{});assert.deepEqual(defaultDetail.item,newDetail.item);assert.deepEqual(defaultDetail.revisions,newDetail.revisions);
    mark(current,{historicalNoticeVersion:2,currentNoticeVersion:4,differentNoticeTexts:true,unselectedPayloadNull:true,currentReadinessUnchanged:true,recordRewrites:0});

    current="R5_historical_uncertainty_isolation";
    const missingDetail=await management.detail(l.user,l.event,legacy,{revision:1}),missingRow=(missingDetail.revisions as HistoricalRow[])[0]!;
    assert.deepEqual(missingRow.admission,{status:"UNPROVEN",contractId:null,noticeVersion:2,noticeText:null});
    const localContract=(await q(true,"SELECT registration_contract_id id FROM public.portal_event_state WHERE event_id=$1",[l.event]))[0]!.id;
    // New synthetic immutable binding with deliberately mismatched evidence;
    // no existing declaration, notice, contract or binding is updated.
    await q(true,"INSERT INTO public.portal_revision_admission(event_id,request_id,revision,contract_id,admitted_notice_version) VALUES($1,$2,1,$3,99)",[l.event,legacy,localContract]);
    const unprovenBefore=await audit(l),unprovenDetail=await management.detail(l.user,l.event,legacy,{revision:1});
    assert.deepEqual((unprovenDetail.revisions as HistoricalRow[])[0]!.admission,{status:"UNPROVEN",contractId:null,noticeVersion:2,noticeText:null});assert.deepEqual(await audit(l),unprovenBefore);
    await denied(false,"SELECT budograph_private.portal_management_detail($1,$2,$3,1)",[foreign.event,foreign.user.id,historicalAccess.body.requestId],"P0021","404");
    await denied(false,"SELECT budograph_private.portal_management_detail($1,$2,$3,1)",[history.event,foreign.user.id,historicalAccess.body.requestId],"P0021","403");
    await denied(false,"SELECT budograph_private.portal_management_detail($1,$2,$3,1)",[history.event,historicalAccess.body.requestId,historicalAccess.body.requestId],"P0021","403");
    await denied(false,"SELECT budograph_private.portal_management_detail($1,$2,$3,1)",[e.event,e.user.id,ec.id],"P0021","404");
    await assert.rejects(management.detail(rev.user,rev.event,ri.id,{revision:1}),{code:"ORGANIZER_REQUIRED"});
    mark(current,{missingBinding:"UNPROVEN",mismatchedBinding:"UNPROVEN",fabricatedNotice:false,crossEventDenied:true,foreignRevokedExpiredAndParticipantDenied:true,immutableRowsUnchanged:true});

    current="R5_definitive_per_item";
    const definitive=await fixture(),da=await submit(definitive,"Synthetic selected first"),dbb=await submit(definitive,"Synthetic selected second"),dq=await management.queue(definitive.user,definitive.event,{});
    const dpv=await management.preview(definitive.user,definitive.event,{action:"PREPARE",selection:{mode:"EXPLICIT",items:dq.matching,filter:null,matchingIds:null},assignments:[]});
    const firstCandidate=(await snapshot(definitive)).items.find(x=>x.id===da.body.requestId)!;
    await batch(definitive,[await item(firstCandidate)],randomUUID(),"7".repeat(64),"REJECT");
    const ds=await service.self(definitive.event,da.sessionSecret);
    await service.submit(definitive.event,da.sessionSecret,{expectedRequestVersion:ds.requestVersion,expectedConfigVersion:2,privateCodeSaved:true,declaration:{...definitive.declaration(2),displayName:"Synthetic revised first"},operationKey:randomUUID()});
    const definiteKey=randomUUID(),definiteBefore=await audit(definitive);
    await assert.rejects(management.review(definitive.user,definitive.event,{operationKey:definiteKey,token:dpv.token,approvedIds:dpv.included.map(x=>x.id)}),error=>{
      assert.ok(error instanceof ReviewNotAppliedError);assert.equal(error.code,"STALE_SELECTION");assert.equal(error.review.operationKey,definiteKey);assert.equal(error.review.results.length,2);
      assert.deepEqual(error.review.results.map(x=>x.requestId).sort(),[da.body.requestId,dbb.body.requestId].sort());
      assert.ok(error.review.results.find(x=>x.requestId===da.body.requestId)!.reasons.includes("REVISION_CHANGED"));assert.deepEqual(error.review.results.find(x=>x.requestId===dbb.body.requestId)!.reasons,["BATCH_BLOCKED"]);assert.ok(error.review.results.every(x=>x.outcome==="NOT_APPLIED"&&x.revision===1&&x.requestVersion===2));return true;
    });
    assert.deepEqual(await audit(definitive),definiteBefore);
    assert.deepEqual(await management.receipt(definitive.user,definitive.event,definiteKey),{outcome:"UNKNOWN"},"Missing receipt staysUNKNOWN, separate from positive pre-execution refusal");
    const revokedFixture=await fixture();await submit(revokedFixture,"Synthetic revoke outcome");const rq=await management.queue(revokedFixture.user,revokedFixture.event,{}),rp=await management.preview(revokedFixture.user,revokedFixture.event,{action:"PREPARE",selection:{mode:"EXPLICIT",items:rq.matching,filter:null,matchingIds:null},assignments:[]});
    await q(true,"UPDATE public.event_member SET active=false,deactivated_at=clock_timestamp(),version=version+1 WHERE id=$1",[revokedFixture.member]);
    await assert.rejects(management.review(revokedFixture.user,revokedFixture.event,{operationKey:randomUUID(),token:rp.token,approvedIds:rp.included.map(x=>x.id)}),error=>{assert.equal((error as {code:string}).code,"ORGANIZER_REQUIRED");assert.equal((error as {review?:unknown}).review,undefined);return true;});
    mark(current,{exactIncluded:2,notApplied:2,positivePreExecutionRefusal:true,batchEffects:0,missingReceipt:"UNKNOWN",revokedPerItemDisclosure:false});
    current = "catalog_restore";
    assert.deepEqual(await verifyProductionSchema(db.runtime,resolve("server/migrations")),{recognized:22,applied:22});mark(current);
  } catch (e) {
    cases.push({case:current,actual:{errorName:(e as Error).name,code:(e as {code?:string}).code ?? "ASSERTION"},verdict:"FAIL"});throw e;
  } finally {
    await writeFile(resolve(capture,"management-native-business.json"),JSON.stringify({cases,verdict:cases.some(x => x.verdict === "FAIL") ? "FAIL" : "PASS",scope:"Source/native Stage1+Stage2; not browser/BetterAuth integrated acceptance"},null,2)+"\n");
    await db.close();
  }
});
