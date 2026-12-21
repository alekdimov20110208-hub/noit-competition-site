// SPDX-License-Identifier: GPL-3.0-only
import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createApp } from "../src/app.ts";
import type { ParticipantPortalService } from "../src/participant-portal/service.ts";
import type { AuthIntegration } from "../src/routes/auth.ts";
import { PortalError,ReviewNotAppliedError } from "../src/participant-portal/contracts.ts";
const origin="https://127.0.0.1:55602",event=randomUUID(),request=randomUUID(),key=randomUUID(),base=`/api/events/${event}/participant-portal/admin`;
test("management adapter separates Organizer authentication, preserves CSRF and bounds and confines query handling",async()=>{
 const calls:{kind:string;actor:string;event:unknown;body:unknown}[]=[];
 const call=(kind:string)=>(async(u:{id:string},event:unknown,...args:unknown[])=>{if(kind==="queue"||kind==="detail")assert.equal(Object.getPrototypeOf(args.at(-1)),Object.prototype);calls.push({kind,actor:u.id,event,body:args});return kind==="receipt"?{outcome:"UNKNOWN"}:{outcome:"COMMITTED"};});
 const service={management:{queue:call("queue"),detail:call("detail"),preview:call("preview"),review:call("review"),receipt:call("receipt")}} as unknown as ParticipantPortalService;
 const authentication={baseURL:origin,auth:{api:{getSession:async({headers}:{headers:Headers})=>headers.get("cookie")==="organizer=yes"?{user:{id:"synthetic-organizer",name:"Synthetic",email:"synthetic@example.invalid",active:true,emailVerified:true}}:null},handler:async()=>new Response(null,{status:404})}} as AuthIntegration;
 const app=createApp({checkDatabase:async()=>{},authentication,participantPortal:{origin,service}});
 const headers={origin,"content-type":"application/json","x-budograph-portal":"1",cookie:"organizer=yes"};
 try{
  for(const path of ["/requests","/requests/"+request,"/review-batches/"+key]){
   const r=await app.inject({url:base+path,headers:{cookie:"__Host-bg_portal="+"s".repeat(43)}});assert.equal(r.statusCode,401);
  }
  assert.equal(calls.length,0);
  const queue=await app.inject({url:base+"/requests?limit=25&search=Synthetic",headers:{cookie:"organizer=yes"}});assert.equal(queue.statusCode,200);assert.equal(queue.headers["cache-control"],"no-store");assert.equal(queue.headers["referrer-policy"],"no-referrer");
  assert.equal(calls[0]!.actor,"synthetic-organizer");assert.deepEqual({...((calls[0]!.body as unknown[])[0] as Record<string,unknown>)},{limit:"25",search:"Synthetic"});
  assert.equal((await app.inject({url:base+"/requests/"+request+"?revision=1",headers})).statusCode,200);
  for(const path of ["/review-previews","/review-batches"]){
   assert.equal((await app.inject({method:"POST",url:base+path,headers:{...headers,origin:"https://foreign.invalid"},payload:{}})).statusCode,403);
   assert.equal((await app.inject({method:"POST",url:base+path+"?actor=forged",headers,payload:{}})).statusCode,400);
   assert.equal((await app.inject({method:"POST",url:base+path,headers:{...headers,"x-budograph-portal":""},payload:{}})).statusCode,400);
   assert.equal((await app.inject({method:"POST",url:base+path,headers,payload:{value:"x".repeat(65536)}})).statusCode,413);
   assert.equal((await app.inject({method:"POST",url:base+path,headers,payload:{exact:true}})).statusCode,200);
  }
  const receipt=await app.inject({url:base+"/review-batches/"+key,headers});assert.equal(receipt.statusCode,202);assert.deepEqual(receipt.json(),{outcome:"UNKNOWN"});
  assert.equal((await app.inject({url:base+"/review-batches/"+key+"?actor=forged",headers})).statusCode,400);
  assert.equal((await app.inject({url:base.replace("/admin","")+"?search=not-authorized"})).statusCode,400);
 }finally{await app.close();}
});
test("management endpoints stay absent with feature default off",async()=>{const app=createApp({checkDatabase:async()=>{}});try{for(const path of ["/requests","/review-batches/"+key])assert.equal((await app.inject({url:base+path})).statusCode,404);}finally{await app.close();}});

test("management-only definitive409 projection is additive and authority errors disclose no items",async()=>{
 const review={outcome:"NOT_APPLIED" as const,operationKey:key,action:"PREPARE" as const,results:[{requestId:request,revision:1,requestVersion:2,outcome:"NOT_APPLIED" as const,reasons:["REVISION_CHANGED"]}]};let revoked=false;
 const service={management:{review:async()=>{if(revoked)throw new PortalError(403,"ORGANIZER_REQUIRED");throw new ReviewNotAppliedError("STALE_SELECTION",review);}}} as unknown as ParticipantPortalService;
 const authentication={baseURL:origin,auth:{api:{getSession:async()=>({user:{id:"synthetic-organizer",name:"Synthetic",email:"synthetic@example.invalid",active:true,emailVerified:true}})},handler:async()=>new Response(null,{status:404})}} as AuthIntegration;
 const app=createApp({checkDatabase:async()=>{},authentication,participantPortal:{origin,service}}),headers={origin,"content-type":"application/json","x-budograph-portal":"1"};
 try{
  const result=await app.inject({method:"POST",url:base+"/review-batches",headers,payload:{}});assert.equal(result.statusCode,409);assert.deepEqual(result.json(),{code:"STALE_SELECTION",review});assert.equal(result.headers["cache-control"],"no-store");
  revoked=true;const denied=await app.inject({method:"POST",url:base+"/review-batches",headers,payload:{}});assert.equal(denied.statusCode,403);assert.equal(denied.json().review,undefined);
 }finally{await app.close();}
});
