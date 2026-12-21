// SPDX-License-Identifier: GPL-3.0-only
import test from "node:test";
import assert from "node:assert/strict";
import { participantManagementApi,ReviewNotAppliedError } from "./participantManagement.ts";
import { initialFilter } from "../features/participant-portal/management-state.ts";
const event="00000000-0000-4000-8000-000000000001";
test("management transport is same-origin no-store, exact body and purpose-specific endpoints",async()=>{
 const calls:{url:string;init:RequestInit}[]=[];
 const api=participantManagementApi(event,(async(url,init)=>{calls.push({url:String(url),init:init!});return new Response(JSON.stringify({outcome:"UNKNOWN"}),{status:202});}) as typeof fetch);
 await api.queue({...initialFilter,search:"Synthetic & name"});await api.receipt(event);const intent={operationKey:event,token:"signed-preview",approvedIds:[event]};await api.review(intent);
 assert.ok(calls[0].url.includes("search=Synthetic+%26+name"));assert.ok(calls[1].url.endsWith("/review-batches/"+event));assert.deepEqual(JSON.parse(calls[2].init.body as string),intent);
 for(const {init} of calls){assert.equal(init.credentials,"same-origin");assert.equal(init.cache,"no-store");assert.equal(init.redirect,"error");assert.equal(init.referrerPolicy,"no-referrer");}
 assert.equal((calls[2].init.headers as Record<string,string>)["x-budograph-portal"],"1");
});
test("write transport treats connection loss, malformed responses and bounds as uncertain",async()=>{
 const intent={operationKey:event,token:"proof",approvedIds:[event]};
 for(const fetcher of [(async()=>{throw Error("Disconnected");}),(async()=>new Response("not-json")),(async()=>new Response("x".repeat(65537)))])await assert.rejects(participantManagementApi(event,fetcher as typeof fetch).review(intent),{uncertain:true});
 const api=participantManagementApi(event,(async()=>new Response(JSON.stringify({code:"STALE_REVIEW"}),{status:409})) as typeof fetch);await assert.rejects(api.review(intent),{code:"STALE_REVIEW",uncertain:false});
 await assert.rejects(api.review({...intent,token:"x".repeat(65537)}),{code:"INVALID_INPUT",uncertain:false});
});

test("definitive per-item outcomes are accepted only for the exact original operation and subset",async()=>{
 const intent={operationKey:event,token:"signed-preview",approvedIds:[event]},review={outcome:"NOT_APPLIED",operationKey:event,action:"PREPARE",results:[{requestId:event,revision:1,requestVersion:2,outcome:"NOT_APPLIED",reasons:["REVISION_CHANGED"]}]};
 const fetcher=(v:unknown)=>async()=>new Response(JSON.stringify({code:"STALE_SELECTION",review:v}),{status:409});
 await assert.rejects(participantManagementApi(event,fetcher(review) as typeof fetch).review(intent),e=>e instanceof ReviewNotAppliedError&&e.uncertain===false&&JSON.stringify(e.review)===JSON.stringify(review));
 for(const bad of [{...review,operationKey:"00000000-0000-4000-8000-000000000002"},{...review,results:[]},{...review,results:[{...review.results[0],reasons:["UNTRUSTED_REASON"]}]},{...review,results:[{...review.results[0],requestId:"00000000-0000-4000-8000-000000000002"}]},{...review,outcome:"UNKNOWN"}])
  await assert.rejects(participantManagementApi(event,fetcher(bad) as typeof fetch).review(intent),{uncertain:true});
 const unknown=participantManagementApi(event,(async()=>new Response(JSON.stringify({outcome:"UNKNOWN"}),{status:202})) as typeof fetch);
 assert.deepEqual(await unknown.receipt(event),{outcome:"UNKNOWN"});
});
