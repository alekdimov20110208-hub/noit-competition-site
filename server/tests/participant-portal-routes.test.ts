// SPDX-License-Identifier: GPL-3.0-only
import test from "node:test";
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {createApp} from "../src/app.ts";
import type {ParticipantPortalService} from "../src/participant-portal/service.ts";
import type {AuthIntegration} from "../src/routes/auth.ts";
import {PortalError} from "../src/participant-portal/contracts.ts";

const origin="https://127.0.0.1:55602",event=randomUUID(),base=`/api/events/${event}/participant-portal`;
test("route adapter has read-only entry, explicit mutation protection, bounded inputs and safe cookies",async()=>{
 let starts=0,authReads=0;const calls:string[]=[];
 const service={
  publicInformation:async()=>({availability:"OPEN",canStart:true}),
  start:async(_e:string,_b:unknown,ip:string)=>{starts++;calls.push(ip);return {body:{privateCode:"synthetic-once"},sessionSecret:"s".repeat(43),cookieExpiresAt:new Date(Date.now()+3600000).toISOString()};},
  self:async(_e:string,s:unknown)=>{if(s!=="s".repeat(43))throw new PortalError(401,"ACCESS_UNAVAILABLE");return {workflow:"DRAFT"};},
  adminConfiguration:async(u:{id:string})=>({actor:u.id,publicUrl:origin+"/register/"+event}),
  operation:async()=>({outcome:"UNKNOWN"}),
  logout:async()=>({loggedOut:true}),
 } as unknown as ParticipantPortalService;
 const authentication={baseURL:origin,auth:{api:{getSession:async({headers}:{headers:Headers})=>{authReads++;return headers.get("cookie")==="organizer=yes"?{user:{id:"organizer",name:"Synthetic",email:"synthetic@example.invalid",active:true,emailVerified:true}}:null;}},handler:async()=>new Response(null,{status:404})}} as AuthIntegration;
 const app=createApp({checkDatabase:async()=>{},authentication,participantPortal:{origin,service}});
 try{
  for(const method of ["GET","HEAD"] as const){const r=await app.inject({method,url:base});assert.equal(r.statusCode,200);assert.equal(r.headers["set-cookie"],undefined);assert.equal(r.headers["cache-control"],"no-store");assert.equal(r.headers["referrer-policy"],"no-referrer");}
  assert.equal(starts,0);assert.equal(authReads,0);
  for(const headers of [{},{origin,"content-type":"application/json"},{origin:"https://foreign.invalid","content-type":"application/json","x-budograph-portal":"1"},{origin,"content-type":"application/json","x-budograph-portal":"1","sec-fetch-site":"cross-site"}]){
   const r=await app.inject({method:"POST",url:base+"/access/start",headers,payload:{expectedConfigVersion:2}});assert.equal(r.statusCode>=400,true);
  }
  assert.equal(starts,0);
  const headers={origin,"content-type":"application/json","x-budograph-portal":"1","x-forwarded-for":"198.51.100.1","host":"forged.invalid"};
  const started=await app.inject({method:"POST",url:base+"/access/start",headers,payload:{expectedConfigVersion:2}});
  assert.equal(started.statusCode,201);assert.deepEqual(calls,["127.0.0.1"]);assert.match(String(started.headers["set-cookie"]),/^__Host-bg_portal=.+; Path=\/; Secure; HttpOnly; SameSite=Strict; Max-Age=/);assert.equal(String(started.headers["set-cookie"]).includes("Domain"),false);
  assert.equal((await app.inject({method:"GET",url:base+"?actor=forged"})).statusCode,400);
  assert.equal((await app.inject({method:"POST",url:base+"/access/start",headers,payload:{value:"x".repeat(1025)}})).statusCode,413);
  assert.equal((await app.inject({method:"GET",url:base+"/admin/config",headers:{cookie:"__Host-bg_portal="+"s".repeat(43)}})).statusCode,401);
  assert.equal((await app.inject({method:"GET",url:base+"/admin/config",headers:{cookie:"organizer=yes",host:"forged.invalid"}})).json().publicUrl,origin+"/register/"+event);
  assert.equal((await app.inject({method:"GET",url:base+"/self",headers:{cookie:"__Host-bg_portal="+"s".repeat(43)}})).statusCode,200);
  const operation=await app.inject({method:"GET",url:base+"/operations/"+randomUUID()+"?kind=INITIAL",headers:{cookie:"__Host-bg_portal="+"s".repeat(43)}});assert.equal(operation.statusCode,202);
  assert.equal((await app.inject({method:"GET",url:base+"/operations/"+randomUUID()+"?kind=INITIAL&kind=CONFIGURE"})).statusCode,400);
  const logout=await app.inject({method:"POST",url:base+"/access/logout",headers,payload:{operationKey:randomUUID()}});assert.match(String(logout.headers["set-cookie"]),/Max-Age=0$/);
 }finally{await app.close();}
});
test("portal routes are absent when the local feature is disabled",async()=>{const app=createApp({checkDatabase:async()=>{}});try{assert.equal((await app.inject({url:base})).statusCode,404);}finally{await app.close();}});
