// SPDX-License-Identifier: GPL-3.0-only
import test from "node:test";
import assert from "node:assert/strict";
import {portalApi,PortalClientError,type InitialIntent} from "./participantPortal.ts";
const id="1a2b3c4d-1234-4567-89ab-0123456789ab";
test("client uses same-origin JSON mutations, never puts codes in URLs and preserves original retry bytes",async()=>{const calls:{url:string;init:RequestInit}[]=[];const fake:typeof fetch=async(url,init)=>{calls.push({url:String(url),init:init!});return new Response('{"outcome":"UNKNOWN"}',{status:202});};const api=portalApi(id,fake);await api.exchange("synthetic-secret");const intent={operationKey:id,declaration:{displayName:"Synthetic"}} as InitialIntent;await api.submit(intent);await api.submit(intent);assert.equal(calls[0].url.includes("synthetic-secret"),false);assert.equal(calls[0].init.body,'{"code":"synthetic-secret"}');assert.equal(calls[0].init.credentials,"same-origin");assert.equal(calls[0].init.cache,"no-store");assert.equal(calls[0].init.redirect,"error");assert.equal((calls[0].init.headers as Record<string,string>)["x-budograph-portal"],"1");assert.equal(calls[1].init.body,calls[2].init.body);assert.deepEqual(await api.operation("INITIAL",id),{outcome:"UNKNOWN"});});
test("lost/malformed/oversized mutation replies remain uncertain while explicit conflicts are definitive",async()=>{for(const fake of [async()=>{throw Error("private upstream details");},async()=>new Response("not-json"),async()=>new Response('"'+"x".repeat(17000)+'"')]){const api=portalApi(id,fake);await assert.rejects(api.submit({} as InitialIntent),(e:unknown)=>e instanceof PortalClientError&&e.uncertain&&!e.message.includes("private"));}await assert.rejects(portalApi(id,async()=>new Response('{"code":"IDEMPOTENCY_CONFLICT","private":"omit"}',{status:409})).submit({} as InitialIntent),{code:"IDEMPOTENCY_CONFLICT",uncertain:false});});

test("navigation capability is an exact same-Event boolean read and fails closed on invalid contracts",async()=>{
 for(const available of [true,false]){
  const api=portalApi(id,async(url,init)=>{assert.equal(String(url),`/api/events/${id}/participant-portal/navigation`);assert.equal(init?.method,"GET");assert.equal(init?.credentials,"same-origin");assert.equal(init?.cache,"no-store");assert.equal(init?.body,undefined);return new Response(JSON.stringify({eventId:id,available}));});
  assert.deepEqual(await api.navigation(),{eventId:id,available});
 }
 for(const value of [null,{},[],{eventId:id},{eventId:id,available:"true"},{eventId:"00000000-0000-4000-8000-000000000001",available:true},{eventId:id,available:true,private:"omit"}]){
  await assert.rejects(portalApi(id,async()=>new Response(JSON.stringify(value))).navigation(),{code:"UNAVAILABLE",uncertain:false});
 }
 await assert.rejects(portalApi(id,async()=>new Response('{"code":"UNAVAILABLE"}',{status:503})).navigation(),{uncertain:false});
});
