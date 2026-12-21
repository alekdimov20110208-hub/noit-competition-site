// SPDX-License-Identifier: GPL-3.0-only
import test from "node:test";
import assert from "node:assert/strict";
import {eventTime,portalApi,PortalClientError,verifySchedule} from "../../services/participantPortal.ts";
import {participantManagementApi,expectedPublication,publicationPointer,type ScheduleHead,type PublicationCommand} from "../../services/participantManagement.ts";

const id=(n:number)=>"00000000-0000-4000-8000-"+String(n).padStart(12,"0");
const event=id(1),key=id(2),empty={state:"NONE",epoch:0,revision:0} as const;
const changedAt="2027-02-11T12:00:00.000Z";
const active={state:"ACTIVE",epoch:1,revision:1,versionId:id(3),changedAt} as const;
const row={id:id(60),title:"Test A",room:"Room A",instructor:"Demo",practiceType:"jo",
 startAt:"2027-02-13T21:30:00.000Z",endAt:"2027-02-13T22:30:00.000Z"};
const schedule={state:"ACTIVE",revision:1,change:"FIRST_PUBLICATION",publishedAt:changedAt,checkedAt:row.startAt,
 timeZone:"Europe/Sofia",currentId:row.id,nextId:null,sessions:[row]};
const candidate={token:"opaque",expiresAt:"2027-02-11T12:05:00.000Z",head:empty,nextRevision:1,nativeValidation:"VALID",
 actualAttendance:"NOT_EVALUATED",programRevision:7,attendanceEpoch:2,sourceDigest:"1".repeat(64),contentDigest:"2".repeat(64),
 timeZone:"Europe/Sofia",participants:16,edges:48,sessions:Array.from({length:6},(_,i)=>({...row,id:id(60+i),count:8}))};
function fixture(value:unknown,status=200){
 const requests:{url:string;init:RequestInit}[]=[];
 const fetcher:typeof fetch=async(url,init={})=>{
  requests.push({url:String(url),init});
  return Response.json(value,{status,headers:{"retry-after":"31"}});
 };
 return {requests,management:participantManagementApi(event,fetcher),privateApi:portalApi(event,fetcher)};
}
const base="/api/events/"+event+"/participant-portal";
test("F01 exact publication states and consistent pointer",async()=>{
 const stopped={...active,state:"SUSPENDED",epoch:2};
 for(const [head,status] of [[empty,"NONE"],[active,"ACTIVE"],[active,"STALE"],[stopped,"SUSPENDED"]]){
  const f=fixture({head,status});assert.deepEqual(await f.management.publicationState(),{head,status});
  assert.equal(f.requests[0].url,base+"/admin/publication-state");
 }
 for(const v of [{head:active,status:"NONE"},{head:empty,status:"ACTIVE"},{head:{...active,epoch:0},status:"ACTIVE"},{head:active,status:"FUTURE"}])
  await assert.rejects(fixture(v).management.publicationState(),PortalClientError);
});
test("F02 F03 exact aggregate, CSRF, POST {}, never accept fabricated totals or extra fields",async()=>{
 const f=fixture(candidate);assert.deepEqual(await f.management.publicationPreview(),candidate);
 const {url,init}=f.requests[0];assert.equal(url,base+"/admin/publication-previews");
 assert.equal(init.body,"{}");assert.equal(init.method,"POST");assert.equal(init.credentials,"same-origin");
 assert.equal(new Headers(init.headers).get("x-budograph-portal"),"1");assert.equal(init.cache,"no-store");
 for(const change of [{token:""},{edges:47},{nextRevision:2},{nativeValidation:"CONFLICTED"},{participants:7},{assignments:[]},
   {timeZone:"Broken/Zone"},{sessions:Array(6).fill(candidate.sessions[0])},{actualAttendance:"ATTENDED"},{expiresAt:"invalid"}])
  await assert.rejects(fixture({...candidate,...change}).management.publicationPreview(),PortalClientError);
});
const pointer=expectedPublication(key,"PUBLISH",empty),cmd:PublicationCommand={action:"PUBLISH",operationKey:key,token:"opaque",confirmed:true};
const receipt={operationKey:key,outcome:"COMMITTED",effect:{action:"PUBLISH",state:"ACTIVE",versionId:id(3),revision:1,epoch:1}};
test("F03 F04 exact command bodies, no unsupported reason or missing confirmation",async()=>{
 const f=fixture(receipt);
 await f.management.publicationCommand(cmd,pointer);
 assert.deepEqual(JSON.parse(String(f.requests[0].init.body)),cmd);
 assert.equal(f.requests[0].url,base+"/admin/publication-commands");
 const p=expectedPublication(key,"SUSPEND",active);
 const stop:PublicationCommand={operationKey:key,action:"SUSPEND",versionId:id(3),revision:1,epoch:1,reason:"EMERGENCY",confirmed:true};
 for(const reason of ["SAFETY","SCHEDULE_ERROR","EMERGENCY"] as const){
  const g=fixture({operationKey:key,outcome:"UNKNOWN"},202);
  await g.management.publicationCommand({...stop,reason},p);
  assert.deepEqual(JSON.parse(String(g.requests[0].init.body)),{...stop,reason});
 }
 for(const change of [{reason:"other"},{confirmed:false},{epoch:2},{versionId:id(9)},{approved:true}]){
  assert.throws(()=>f.management.publicationCommand({...stop,...change} as PublicationCommand,p),PortalClientError);
 }
 assert.equal(f.requests.length,1);
});
test("F05 receipt requires exact original key, effect and HTTP outcome",async()=>{
 const unknown={outcome:"UNKNOWN",operationKey:key};
 const g=fixture(unknown,202);assert.deepEqual(await g.management.publicationCommand(cmd,pointer),unknown);
 const f=fixture(receipt);assert.deepEqual(await f.management.publicationReceipt(pointer),receipt);
 assert.equal(f.requests[0].url,base+"/admin/publication-commands/"+key);assert.equal(f.requests[0].init.body,undefined);
 for(const [bad,status] of [[receipt,202],[unknown,200],[{...receipt,operationKey:id(40)},200],
  ...[{epoch:2},{state:"SUSPENDED"},{action:"SUSPEND"},{revision:2},{versionId:null}].map(m=>[{...receipt,effect:{...receipt.effect,...m}},200] as const)] as const)
  await assert.rejects(fixture(bad,status).management.publicationCommand(cmd,pointer),{uncertain:true});
 assert.deepEqual(publicationPointer(JSON.stringify(pointer)),pointer);
 assert.throws(()=>publicationPointer(JSON.stringify({...pointer,token:"forbidden"})));
 const h:ScheduleHead={...active,state:"SUSPENDED",epoch:2};
 assert.equal(expectedPublication(key,"PUBLISH",h).epoch,3);
});
test("F06 F12 safe errors, backoff and lost write remain distinguishable",async()=>{
 for(const status of [401,403,409,429,503]){
  const f=fixture({code:"UNAVAILABLE",message:"private diagnostic"},status);
  for(const operation of [f.management.publicationState(),f.privateApi.schedule()]){
   await assert.rejects(operation,{status,code:"UNAVAILABLE",retryAfter:31});
  }
 }
 const lost=participantManagementApi(event,async()=>{throw Error("signal");});
 await assert.rejects(lost.publicationCommand(cmd,pointer),{status:0,uncertain:true});
});
test("F07 F15 private request has no selector, no write, no credentials in URL",async()=>{
 const f=fixture(schedule);assert.deepEqual(await f.privateApi.schedule(),schedule);
 const {url,init}=f.requests[0];assert.equal(url,base+"/self/schedule");assert.equal(init.body,undefined);
 assert.equal(init.method,"GET");assert.equal(init.credentials,"same-origin");assert.equal(init.cache,"no-store");
 assert.equal(init.redirect,"error");assert.equal(init.referrerPolicy,"no-referrer");
 await assert.rejects(fixture({...schedule,sessions:[{...row,title:"Я".repeat(8300)}]}).privateApi.schedule(),{code:"RESPONSE_TOO_LARGE"});
});
test("F08 Sofia cross-midnight, half-open session boundaries and exact next id",()=>{
 assert.equal(eventTime(row.startAt,"Europe/Sofia","en","time"),"23:30");
 assert.equal(eventTime(row.endAt,"Europe/Sofia","en","time"),"00:30");
 assert.notEqual(eventTime(row.startAt,"Europe/Sofia","bg","day"),eventTime(row.endAt,"Europe/Sofia","bg","day"));
 verifySchedule({...schedule,checkedAt:changedAt,currentId:null,nextId:row.id});
 verifySchedule({...schedule,checkedAt:row.endAt,currentId:null});
 assert.throws(()=>verifySchedule({...schedule,checkedAt:row.endAt}));
});
test("F09 F10 preserve change, warning and every safe unavailable state",()=>{
 for(const change of ["FIRST_PUBLICATION","CHANGED","UNCHANGED","UNKNOWN"])
  for(const state of ["ACTIVE","UNAFFECTED"])verifySchedule({...schedule,state,change,revision:change==="FIRST_PUBLICATION"?1:2});
 for(const state of ["NO_PUBLICATION","AWAITING_PUBLICATION","STALE","SUSPENDED","WITHDRAWAL_PENDING","REMOVED","REVOKED","EXPIRED","IDENTITY_MISMATCH","RESPONSE_TOO_LARGE"]){
  assert.deepEqual(verifySchedule({state}),{state});assert.throws(()=>verifySchedule({state,sessions:[row]}));
 }
});
test("F11 external cancellation reaches the private request",async()=>{
 const api=portalApi(event,async(_url,init)=>new Promise<Response>((_,reject)=>{
  init!.signal!.addEventListener("abort",()=>reject(Error("cancelled")));
 }));
 const control=new AbortController(),pending=api.schedule(control.signal);control.abort();
 await assert.rejects(pending,{status:0});
});
test("F12 reject excess fields, unavailable payloads with sessions and inconsistent dates",()=>{
 for(const extra of [{personId:id(4)},{declaration:{}},{state:"SUSPENDED"},{nextId:id(3)},{checkedAt:"wrong"},{change:"INVALID"},
  {sessions:[{...row,place:"other"}]},{sessions:[row,row]},{sessions:[]},{timeZone:"invalid"}])
  assert.throws(()=>verifySchedule({...schedule,...extra}),PortalClientError);
});

// A schedule rejection is not a participation decision. Both checks are read-only.
test("U01 U02 U04 distinguish authorization, throttling and transient failures on both reads",async()=>{
 for(const status of [401,403,429,503]){
  const {privateApi,requests}=fixture({code:"UNAVAILABLE"},status);
  await assert.rejects(privateApi.schedule(),{status,code:"UNAVAILABLE"});
  await assert.rejects(privateApi.self(),{status,code:"UNAVAILABLE"});
  assert.deepEqual(requests.map(r=>r.url),[base+"/self/schedule",base+"/self"]);
  for(const {init} of requests){
   assert.equal(init.method,"GET");assert.equal(init.cache,"no-store");
   assert.equal(init.credentials,"same-origin");assert.equal(init.body,undefined);
  }
 }
});

test("U07 U09 U10 a recheck is independent of the last accepted head and pending key",async()=>{
 const responses=[Response.json({status:"ACTIVE",head:active}),Response.json({code:"UNAVAILABLE"},{status:429,headers:{"retry-after":"9"}}),
  Response.json({status:"STALE",head:active}),Response.json({operationKey:key,outcome:"UNKNOWN"},{status:202})];
 const seen:string[]=[];
 const api=participantManagementApi(event,async(url,init)=>{
  seen.push(String(url));assert.equal(init?.method,"GET");assert.equal(init?.cache,"no-store");return responses.shift()!;
 });
 const original=JSON.stringify(pointer);
 assert.equal((await api.publicationState()).status,"ACTIVE");
 await assert.rejects(api.publicationState(),{status:429,retryAfter:9});
 assert.equal((await api.publicationState()).status,"STALE");
 assert.equal((await api.publicationReceipt(publicationPointer(original)!)).outcome,"UNKNOWN");
 assert.deepEqual(seen,[...Array<string>(3).fill(base+"/admin/publication-state"),base+"/admin/publication-commands/"+key]);
});
