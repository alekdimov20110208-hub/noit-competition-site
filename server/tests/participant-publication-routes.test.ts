// SPDX-License-Identifier: GPL-3.0-only
import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createApp } from "../src/app.ts";
import { PortalError } from "../src/participant-portal/contracts.ts";
import type { ParticipantPortalService } from "../src/participant-portal/service.ts";
import type { AuthIntegration } from "../src/routes/auth.ts";

const origin="https://127.0.0.1:55602", event=randomUUID(), key=randomUUID();
const base="/api/events/"+event+"/participant-portal";
const state=base+"/admin/publication-state", preview=base+"/admin/publication-previews";
const command=base+"/admin/publication-commands", own=base+"/self/schedule";
const headers={origin,"content-type":"application/json","x-budograph-portal":"1",cookie:"synthetic=yes"};

test("P28 default OFF for all five publication routes",async()=>{
  const app=createApp({checkDatabase:async()=>{}});
  try {
    for(const url of [state,command+"/"+key,own]) assert.equal((await app.inject({url})).statusCode,404);
    for(const url of [preview,command]) assert.equal((await app.inject({url,method:"POST",payload:{}})).statusCode,404);
  } finally { await app.close(); }
});

test("P06 P21 P28 real router with synthetic auth seam, CSRF, private errors and cache policy",async()=>{
  const sessionId=randomUUID();
  let called=0,mode=0;
  function admin(user:{sessionId:string},ev:string) {
    called++; assert.equal(user.sessionId,sessionId);assert.equal(ev,event);
    return {outcome:"UNKNOWN"};
  }
  const service={publication:{state:admin,preview:admin,command:admin,receipt:admin,
    schedule:async(ev:string,secret:unknown)=>{
      assert.equal(ev,event);
      if(!secret)throw new PortalError(401,"ACCESS_UNAVAILABLE");
      if(mode===1)throw new PortalError(429,"RATE_LIMITED",30);
      if(mode===2)throw new PortalError(503,"CONTROLS_UNAVAILABLE");
      if(mode===3)throw new Error("PRIVATE_EXCEPTION_SENTINEL");
      return {state:"SUSPENDED",action:"CONTACT_ORGANIZER"};
    }}} as unknown as ParticipantPortalService;
  const authentication:AuthIntegration={baseURL:origin,auth:{
    handler:async()=>new Response(null,{status:404}),
    api:{getSession:async({headers:h,query})=>{
      assert.equal(query?.disableCookieCache,true);assert.equal(query.disableRefresh,true);
      if(!h.get("cookie")?.startsWith("synthetic="))return null;
      return {user:{id:"synthetic",name:"Synthetic",email:"test@example.invalid",active:true},
        session:h.get("cookie")==="synthetic=yes"?{id:sessionId}:undefined};
    }},
  }};
  const logs:string[]=[];
  const app=createApp({checkDatabase:async()=>{},authentication,participantPortal:{origin,service},
    logger:{stream:{write:(line:string)=>{ logs.push(line); }}}});
  const cookie="__Host-bg_portal=PRIVATE_COOKIE_SENTINEL";
  try {
    for(const url of [state,command+"/"+key]) {
      assert.equal((await app.inject({url,headers:{cookie}})).statusCode,401);
      assert.equal((await app.inject({url,headers:{cookie:"synthetic=no-session"}})).statusCode,401);
      assert.equal((await app.inject({url:url+"?actor=other",headers})).statusCode,400);
    }
    for(const url of [preview,command]){
      for(const [changes,expected] of [[{origin:"https://other.invalid"},403],[{"sec-fetch-site":"cross-site"},403],
        [{"x-budograph-portal":""},400],[{cookie},401]] as const) {
        const res=await app.inject({method:"POST",url,headers:{...headers,...changes},payload:{}});
        assert.equal(res.statusCode,expected);
      }
      assert.equal((await app.inject({method:"POST",url,headers,payload:{text:"x".repeat(9000)}})).statusCode,413);
    }
    assert.equal(called,0);
    for(const [url,status] of [[state,200],[command+"/"+key,202]] as const)
      assert.equal((await app.inject({url,headers})).statusCode,status);
    for(const [url,status] of [[preview,200],[command,202]] as const)
      assert.equal((await app.inject({url,method:"POST",headers,payload:{}})).statusCode,status);
    assert.equal(called,4);
    for(const tail of ["?personId=other","?version=1","?requestId=other"])
      assert.equal((await app.inject({url:own+tail,headers:{cookie}})).statusCode,400);
    assert.equal((await app.inject({url:own+"/other",headers:{cookie}})).statusCode,404);
    for(const value of ["",cookie+"; "+cookie])assert.equal((await app.inject({url:own,headers:{cookie:value}})).statusCode,401);
    const ok=await app.inject({url:own,headers:{cookie}});
    assert.deepEqual(ok.json(),{state:"SUSPENDED",action:"CONTACT_ORGANIZER"});
    assert.match(String(ok.headers["cache-control"]),/no-store/);
    assert.equal(ok.headers["set-cookie"],undefined);
    for(const status of [429,503,500]){
      mode++;
      const r=await app.inject({url:own,headers:{cookie}});
      assert.equal(r.statusCode,status); assert.doesNotMatch(r.body,/SENTINEL|sessions|secret/);
      if(status===429) assert.equal(r.headers["retry-after"],"30");
    }
    assert.equal(logs.join("").includes("SENTINEL"),false);
  } finally { await app.close(); }
});
