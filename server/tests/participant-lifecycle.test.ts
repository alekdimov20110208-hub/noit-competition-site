// SPDX-License-Identifier: GPL-3.0-only
import test from "node:test";
import assert from "node:assert/strict";
import {fixtureId,lifecycleSourceFixture} from "./helpers/participant-lifecycle-disposable.ts";
import {prepareLifecycle,prepareResourceRestoration,nativeHash,type LifecycleSource,type LifecycleSelection} from "../src/participant-portal/native-validation.ts";
import {programFacts} from "../src/participant-portal/public-config.ts";
import {immutable} from "../src/participant-portal/model.ts";
function remove(s:LifecycleSource):LifecycleSelection {const r=s.portal.requests[0]!;return {action:"REMOVE",requestId:r.id,requestVersion:r.version,reviewedRevision:1,groupId:null,targetRequestId:null,distinctPersonAcknowledged:false,reason:"ORGANIZER_REMOVAL"};}
function plan(s:LifecycleSource){return prepareLifecycle(s,remove(s),fixtureId(9800),fixtureId(9801));}
function remap(s:LifecycleSource){s.portal={...s.portal,program:programFacts({id:s.event.id,name:s.event.name,startDate:s.event.start_date,endDate:s.event.end_date,timeZone:s.event.timezone,version:s.event.version,archived:false,registrationAvailable:true,programRevision:s.programRevision,program:s.program})};}
test("1B independent arithmetic/native restoration oracles",async t=>{
 await t.test("L07 frozen 16/48 ->15/45, counts7/8, unchanged reservations and deep clone",()=>{
  const s=lifecycleSourceFixture(),hash=nativeHash(s),p=plan(immutable(s));assert.equal(p.acceptable,true);assert.equal(p.valid,true);assert.equal(p.summary.active,15);assert.equal(p.summary.uniqueEdges,45);assert.deepEqual(p.projection.groupCounts.map(c=>c.count).sort(),[7,8]);assert.equal(nativeHash(s),hash);assert.equal(nativeHash(p.program.sessions),nativeHash(s.program.sessions));
 });
 await t.test("L08/L09 known deterministic R08 remains deficit6 after REMOVE",()=>{
  const s=lifecycleSourceFixture({supply:10}),p=plan(s);assert.equal(p.knownConflict,true);assert.equal(p.acceptable,true);assert.equal(p.valid,false);assert.equal(p.proof!.outcome,"CONFLICTED");const f=p.proof!.blockers.find(x=>x.code==="EQUIPMENT_OVERLOAD")!;assert.equal(f.deficit,6);assert.equal(f.totalDemand,16);assert.equal(f.availableSupply,10);
 });
 await t.test("L10 R09 requirements7/8 versus reservations5/5",()=>{
  const p=plan(lifecycleSourceFixture({supply:10,reservation:5}));assert.equal(p.knownConflict,true);assert.equal(p.proof!.blockers.some(x=>x.code==="EQUIPMENT_OVERLOAD"),false);const short=p.proof!.blockers.filter(x=>x.code==="EQUIPMENT_REQUIREMENT_SHORTFALL");assert.equal(short.length,2);assert.deepEqual(short.map(x=>(x.required as number)-(x.actual as number)).sort(),[2,3]);
 });
 await t.test("L11 R03 through R07 real evaluator facts",()=>{
  const cases:[string,(s:LifecycleSource)=>void][]=[
   ["R03",s=>{s.program.sessions[0]!.assignmentConfirmed=false;}],["R04",s=>{s.program.instructors[0]!.availability[0]!.state="unavailable";}],
   ["R05",s=>{s.program.groups[0]!.compositionConfirmed=false;}],["R06",s=>{s.program.zones[0]!.availability=[];}],["R07",s=>{s.program.zones[1]!.configuredCapacity=7;}]];
  for(const [rule,change]of cases){const s=lifecycleSourceFixture();change(s);remap(s);if(rule==="R05"){assert.throws(()=>plan(s),{code:"RECONCILIATION_REQUIRED"});continue;}const p=plan(s);assert.equal(p.valid,false);assert.equal(p.summary.blockers.some(x=>x.rule===rule),true);}
 });
 await t.test("R01-R04 resource-only delta; fresh recheck; no forged validity",()=>{
  const s=lifecycleSourceFixture({supply:10});s.nativeGate.state="CONFLICTED";s.nativeGate.last_conflict_id=fixtureId(9802);s.lastConflict={...s.nativeEvaluation,outcome:"CONFLICTED",blockers:plan(s).proof!.blockers};
  const old=s.program.equipmentPools[0]!,before=nativeHash(s),fixed={...old,totalUnits:16};
  const p=prepareResourceRestoration(immutable(s),"equipmentPools",old.id,fixed,"RESOURCE_EDIT");assert.equal(p.valid,true);assert.equal(p.acceptable,true);assert.equal(nativeHash(s),before);assert.equal(nativeHash(p.program.groups),nativeHash(s.program.groups));
  const still=prepareResourceRestoration(s,"equipmentPools",old.id,old,"RESOURCE_RECHECK");assert.equal(still.knownConflict,true);assert.equal(still.valid,false);
  assert.throws(()=>prepareResourceRestoration(s,"equipmentPools",old.id,{...fixed,label:"Unapproved rename"},"RESOURCE_EDIT"),{code:"INVALID_RESOURCE_DELTA"});
  assert.throws(()=>prepareResourceRestoration(s,"sessions",s.program.sessions[0]!.id,{...s.program.sessions[0]!,startLocal:"2027-02-13T10:00"},"RESOURCE_EDIT"),{code:"INVALID_RESOURCE_DELTA"});
 });
 await t.test("stale source/mode/gate and unknown native never restore",()=>{
  const s=lifecycleSourceFixture();s.nativeGate.program_revision++;assert.throws(()=>plan(s),{code:"SOURCE_INCONSISTENT"});
  const v=lifecycleSourceFixture();assert.throws(()=>prepareResourceRestoration(v,"equipmentPools",v.program.equipmentPools[0]!.id,v.program.equipmentPools[0],"RESOURCE_RECHECK"),{code:"RESTORATION_NOT_REQUIRED"});
  const unknown=lifecycleSourceFixture();unknown.program.instructors[0]!.availability[0]!.state="unknown";remap(unknown);const p=plan(unknown);assert.equal(p.acceptable,false);assert.equal(p.proof,null);
 });
});
