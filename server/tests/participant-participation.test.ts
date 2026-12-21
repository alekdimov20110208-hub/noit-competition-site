// SPDX-License-Identifier: GPL-3.0-only
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { programFixture,fixtureId } from "./helpers/participant-participation-disposable.ts";
import { prepareParticipation,type ParticipationSource } from "../src/participant-portal/native-validation.ts";
import { programFacts } from "../src/participant-portal/public-config.ts";
import { canonicalJson,readData } from "../src/participant-portal/validation.ts";
import { projectAdmitted } from "../src/participant-portal/projection.ts";
import { intakePolicy } from "../src/participant-portal/policy.ts";
import { immutable,type PortalConfig,type RegistrationState } from "../src/participant-portal/model.ts";
import { createApp } from "../src/app.ts";
import type { ParticipantPortalService } from "../src/participant-portal/service.ts";
import type { AuthIntegration } from "../src/routes/auth.ts";

export function sourceFixture(options:Parameters<typeof programFixture>[0]={}):ParticipationSource {
 const program=programFixture(options),event={id:fixtureId(1),name:"Synthetic seminar",version:1,start_date:"2027-02-13",end_date:"2027-02-13",timezone:"Europe/Sofia",archived_at:null,created_at:"2026-12-17T10:00:00.000Z",updated_at:"2026-12-17T10:00:00.000Z"};
 const config:PortalConfig={eventId:event.id,version:2,availability:"OPEN",attendanceMode:"MANUAL",block:{id:fixtureId(3),startAt:"2027-02-13T06:00:00.000Z",endAt:"2027-02-13T16:00:00.000Z",label:"Synthetic full block"},allowedGroupIds:program.groups.map(g=>g.id),disciplineKey:"aikido",fieldPolicy:{contactEmail:true,experienceText:true,preferredGroupId:true,personalEquipment:true}};
 const requests:RegistrationState[]=program.groups.flatMap((g,gi)=>Array.from({length:8},(_,n)=>({
  id:fixtureId(100+gi*60+n),eventId:event.id,version:3,workflow:"READY_FOR_CUTOVER" as const,
  pendingRevision:1,canonicalPersonId:null,lastDecision:"NONE" as const,suspectedDuplicate:false,
  review:{personId:fixtureId(300+gi*60+n),groupId:g.id,resolution:"NEW" as const,distinctPersonAcknowledged:false,requestRevision:1,configVersion:2,programRevision:1},
  revisions:[{revision:1,kind:"INITIAL" as const,baseParticipationVersion:null,createdAt:"2026-12-17T10:00:00.000Z",configVersionSeen:2,
   declaration:{displayName:"P"+String(gi*8+n+1).padStart(2,"0"),clubId:g.clubId!,blockId:config.block.id,adultAttestation:true as const,noticeVersion:2,preferredGroupId:g.id,contactEmail:null,experienceText:null,personalEquipment:[]}}]})));
 const facts=programFacts({id:event.id,name:event.name,startDate:event.start_date,endDate:event.end_date,timeZone:event.timezone,version:1,archived:false,registrationAvailable:true,programRevision:1,program});
 return {digest:"a".repeat(64),memberId:fixtureId(2),now:"2026-12-17T11:00:00.000Z",event,program,programRevision:1,tasks:[],links:[],
  portal:{source:{eventId:event.id,eventVersion:1,configVersion:2,requestEpoch:17,attendanceEpoch:1,programRevision:1,completeCollectionDigest:"a".repeat(64)},completeness:"COMPLETE",program:facts,config,requests,people:[],
   admissionContracts:requests.map(r=>({requestId:r.id,revision:1,contractId:fixtureId(4),currentContractId:fixtureId(4),admittedConfig:config}))}};
}
const sourceHash=(v:unknown)=>createHash("sha256").update(canonicalJson(v)).digest("hex");
function remap(s:ParticipationSource){s.portal={...s.portal,program:programFacts({id:s.event.id,name:s.event.name,startDate:s.event.start_date,endDate:s.event.end_date,timeZone:s.event.timezone,version:1,archived:false,registrationAvailable:true,programRevision:1,program:s.program})};}

test("03D.1A independent native and projection oracles",async t=>{
 await t.test("A8 B8, 48 unique edges, deterministic ordering, defensive deep copy",()=>{
  const source=sourceFixture(),before=sourceHash(source),a=prepareParticipation(immutable(source));
  assert.equal(a.acceptable,true);assert.equal(a.summary.active,16);assert.equal(a.summary.uniqueEdges,48);assert.deepEqual(a.summary.counts.map(x=>x.proposed),[8,8]);assert.equal(sourceHash(source),before);
  const shuffled=structuredClone(source);shuffled.program.groups.reverse();shuffled.program.clubs.reverse();shuffled.program.sessions.reverse();
  shuffled.portal={...shuffled.portal,requests:[...shuffled.portal.requests].reverse()};remap(shuffled);
  const b=prepareParticipation(shuffled);assert.equal(b.acceptable,true);assert.equal(sourceHash(a.projection.edges),sourceHash(b.projection.edges));assert.deepEqual(a.summary,b.summary);
 });
 await t.test("R07 capacity, R06 availability, R03 lead, R04 capability, R05 composition",()=>{
  const cases:[string,(s:ParticipationSource)=>void][]=[
   ["R07",s=>{s.program.zones[0]!.configuredCapacity=7;}],
   ["R06",s=>{s.program.zones[0]!.availability=[];}],
   ["R03",s=>{s.program.sessions[0]!.assignmentConfirmed=false;}],
   ["R03",s=>{s.program.instructors[0]!.capabilityConfirmed=false;}],
   ["R04",s=>{s.program.instructors[0]!.availability[0]!.state="unavailable";}],
   ["R05",s=>{s.program.groups[0]!.compositionConfirmed=false;}],
  ];
  for(const [rule,change]of cases){const s=sourceFixture();change(s);remap(s);const p=prepareParticipation(s);assert.equal(p.acceptable,false);assert.ok(p.summary.blockers.some(f=>f.rule===rule));}
 });
 await t.test("R08 16 reservations minus supply 10 gives deficit 6",()=>{
  const p=prepareParticipation(sourceFixture({supply:10}));assert.equal(p.acceptable,false);
  const overload=p.validation.findings.filter(f=>f.code==="EQUIPMENT_OVERLOAD");assert.equal(overload.length,1);
  assert.ok(overload.every(f=>f.code==="EQUIPMENT_OVERLOAD"&&f.totalDemand===16&&f.availableSupply===10&&f.deficit===6));
 });
 await t.test("R09 5 plus 5 has no R08 overload but shortfall 3 in each jo session",()=>{
  const p=prepareParticipation(sourceFixture({supply:10,reservation:5}));assert.equal(p.acceptable,false);
  assert.equal(p.validation.findings.filter(f=>f.code==="EQUIPMENT_OVERLOAD").length,0);
  const shortfall=p.validation.findings.filter(f=>f.code==="EQUIPMENT_REQUIREMENT_SHORTFALL");assert.equal(shortfall.length,2);
  assert.ok(shortfall.every(f=>"actual"in f&&"required"in f&&typeof f.required==="number"&&typeof f.actual==="number"&&f.required-f.actual===3));
 });
 await t.test("personal equipment grants zero stock credit, unchanged reservations",()=>{
  const s=sourceFixture({supply:10});s.portal={...s.portal,requests:s.portal.requests.map(root=>({...root,
   revisions:root.revisions.map(rev=>({...rev,declaration:rev.declaration?{...rev.declaration,personalEquipment:[{kind:"jo" as const,quantity:99,otherLabel:null}]}:null}))}))};
  const p=prepareParticipation(s);assert.equal(p.acceptable,false);assert.equal(p.summary.inventoryOrReservationEffects,"NONE");
  assert.equal(sourceHash(p.program.equipmentPools),sourceHash(s.program.equipmentPools));assert.equal(sourceHash(p.program.sessions),sourceHash(s.program.sessions));
  assert.ok(p.validation.findings.some(f=>f.code==="EQUIPMENT_OVERLOAD"&&f.deficit===6));
 });
 await t.test("linked secondary root never increases canonical projection",()=>{
  const s=sourceFixture(),p=prepareParticipation(s),data=structuredClone(p.data),person=data.people[0]!,root=data.requests.find(r=>r.id===person.primaryRequestId)!;
  const secondary={...structuredClone(root),id:fixtureId(900),lastDecision:"DUPLICATE" as const};
  const admitted=readData({...data,requests:[...data.requests,secondary]},intakePolicy,s.portal.program);
  const projection=projectAdmitted(s.portal,admitted,"CANDIDATE");assert.equal(projection.edges.length,48);assert.deepEqual(projection.groupCounts.map(x=>x.count),[8,8]);
 });
 await t.test("unproven notice, unsupported profile, stale review and unprepared root refuse",()=>{
  const missing=sourceFixture();missing.portal={...missing.portal,admissionContracts:[]};assert.throws(()=>prepareParticipation(missing),{code:"CONTRACT_UNPROVEN"});
  const profile=sourceFixture();profile.portal={...profile.portal,config:{...profile.portal.config,disciplineKey:"unsupported"}};assert.throws(()=>prepareParticipation(profile),{code:"UNSUPPORTED_CONFIGURATION"});
  const stale=sourceFixture();stale.portal={...stale.portal,requests:stale.portal.requests.map((r,i)=>i? r:{...r,review:{...r.review!,programRevision:2}})};assert.throws(()=>prepareParticipation(stale),{code:"STALE_REVIEW"});
  const pending=sourceFixture();pending.portal={...pending.portal,requests:pending.portal.requests.map((r,i)=>i?r:{...r,workflow:"PENDING",review:null})};assert.throws(()=>prepareParticipation(pending),{code:"RECONCILIATION_REQUIRED"});
 });
 await t.test("60 ACTIVE, 200 retained roots, two groups and six sessions are explicit bounds",()=>{
  const many=sourceFixture({single:true}),base=many.portal.requests[0]!;
  many.portal={...many.portal,requests:Array.from({length:61},(_,i)=>({...base,id:fixtureId(1000+i),review:{...base.review!,personId:fixtureId(2000+i)},revisions:base.revisions.map(r=>({...r,declaration:{...r.declaration!,displayName:"P"+i}}))}))};
  many.portal={...many.portal,admissionContracts:many.portal.requests.map(r=>({requestId:r.id,revision:1,contractId:fixtureId(4),currentContractId:fixtureId(4),admittedConfig:many.portal.config}))};
  assert.throws(()=>prepareParticipation(many),{code:"ROSTER_LIMIT"});
  const retained=sourceFixture();retained.portal={...retained.portal,requests:Array.from({length:201},(_,i)=>({...base,id:fixtureId(3000+i),version:1,workflow:"DRAFT" as const,revisions:[],pendingRevision:null,review:null}))};
  assert.throws(()=>prepareParticipation(retained),{code:"INPUT_LIMIT_EXCEEDED"});
  const groups=sourceFixture();groups.program.groups.push({...groups.program.groups[0]!,id:fixtureId(9000)});remap(groups);assert.throws(()=>prepareParticipation(groups),{code:"INPUT_LIMIT_EXCEEDED"});
  const sessions=sourceFixture();sessions.program.sessions.push({...sessions.program.sessions[0]!,id:fixtureId(9001)});remap(sessions);assert.throws(()=>prepareParticipation(sessions),{code:"INPUT_LIMIT_EXCEEDED"});
 });
});

test("03D.1A injected API preserves default OFF, current Organizer boundary, CSRF and private response headers",async()=>{
 const origin="https://127.0.0.1:55602",event=fixtureId(1),key=fixtureId(2),base=`/api/events/${event}/participant-portal/admin`;
 let calls=0;
 const service={participation:{preview:async()=>{calls++;return {acceptable:true};},cutover:async()=>{calls++;return {outcome:"COMMITTED"};},receipt:async()=>{calls++;return {outcome:"UNKNOWN"};}}} as unknown as ParticipantPortalService;
 const authentication={baseURL:origin,auth:{api:{getSession:async({headers}:{headers:Headers})=>headers.get("cookie")==="organizer=yes"?{user:{id:"synthetic-organizer",name:"Synthetic",email:"synthetic@example.invalid",active:true,emailVerified:true}}:null},handler:async()=>new Response(null,{status:404})}} as AuthIntegration;
 const disabled=createApp({checkDatabase:async()=>{}});try{
  for(const path of ["/participation-previews","/participation-cutovers","/participation-cutovers/"+key])assert.equal((await disabled.inject({url:base+path})).statusCode,404);
 }finally{await disabled.close();}
 const app=createApp({checkDatabase:async()=>{},authentication,participantPortal:{origin,service}}),headers={origin,"content-type":"application/json","x-budograph-portal":"1",cookie:"organizer=yes"};
 try{
  assert.equal((await app.inject({method:"POST",url:base+"/participation-previews",headers:{...headers,cookie:"__Host-bg_portal="+"s".repeat(43)},payload:{}})).statusCode,401);assert.equal(calls,0);
  for(const path of ["/participation-previews","/participation-cutovers"]){
   assert.equal((await app.inject({method:"POST",url:base+path,headers:{...headers,origin:"https://foreign.invalid"},payload:{}})).statusCode,403);
   assert.equal((await app.inject({method:"POST",url:base+path+"?actor=forged",headers,payload:{}})).statusCode,400);
   assert.equal((await app.inject({method:"POST",url:base+path,headers:{...headers,"x-budograph-portal":""},payload:{}})).statusCode,400);
   assert.equal((await app.inject({method:"POST",url:base+path,headers,payload:{oversized:"x".repeat(8192)}})).statusCode,413);
   const valid=await app.inject({method:"POST",url:base+path,headers,payload:{}});assert.equal(valid.statusCode,200);assert.equal(valid.headers["cache-control"],"no-store");assert.equal(valid.headers["referrer-policy"],"no-referrer");
  }
  const receipt=await app.inject({url:base+"/participation-cutovers/"+key,headers});assert.equal(receipt.statusCode,202);assert.deepEqual(receipt.json(),{outcome:"UNKNOWN"});
 }finally{await app.close();}
});
