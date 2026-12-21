// SPDX-License-Identifier: GPL-3.0-only
import test from "node:test";
import assert from "node:assert/strict";
import {acceptedDetailRevision,committed,correctionNames,recoverPointer,selection} from "./lifecycle.ts";
import {participantManagementApi,type Detail,type ManagementRow} from "../../services/participantManagement.ts";
import {portalApi,type Declaration} from "../../services/participantPortal.ts";
import {rememberOperation,pendingOperation,forgetOperation} from "./state.ts";

const id="00000000-0000-4000-8000-000000000011",key="00000000-0000-4000-8000-000000000012";
const row:ManagementRow={id,workflow:"PENDING",revision:4,version:9,name:"Sample",clubId:id,groupId:null,submittedAt:null,
 reasons:[],duplicateCount:0,participationStatus:"ACTIVE",acceptedRevision:2,pendingKind:"WITHDRAWAL"};
test("Review the pending withdrawal, otherwise remove against accepted revision",()=>{
 const c=selection(row,"REMOVE","",false,"");
 assert.deepEqual(c,{requestId:id,requestVersion:9,reviewedRevision:4,action:"REMOVE",reason:"WITHDRAWAL"});
 assert.equal(selection({...row,pendingKind:null},"REMOVE","",false,"").reviewedRevision,2);
 for(const kind of ["CONFIRM","REJECT","DUPLICATE"] as const)assert.throws(()=>selection(row,kind,key,true,key));
});
test("A correction compares the exact accepted revision with the pending declaration",()=>{
 const edit:ManagementRow={...row,name:"Proposed",pendingKind:"CORRECTION",acceptedGroupId:id,groupId:key};
 const declaration:Declaration={displayName:"Proposed",clubId:id,blockId:id,adultAttestation:true,noticeVersion:1,
  contactEmail:null,experienceText:null,preferredGroupId:key,personalEquipment:[]};
 const detail:Detail={
  item:{...edit,declaration,compatibleGroupIds:[id,key],duplicates:[],admittedNotice:null,noticeVersion:1,contractId:id},
  revisions:[1,2,3,4].map(revision=>({revision,kind:revision===1?"INITIAL":"CORRECTION",notice_version:1,created_at:"",
   declaration:revision===2?{...declaration,displayName:"Accepted"}:null})),
  decisions:[],historyTotal:0,nextHistoryCursor:null
 };
 assert.equal(acceptedDetailRevision(edit),2);
 assert.deepEqual(correctionNames(edit,detail),{accepted:"Accepted",proposed:"Proposed"});
 assert.equal(correctionNames(edit,{...detail,revisions:[]})?.accepted,null);
 for(const mismatch of [{id:key},{version:10},{revision:5}])assert.equal(correctionNames({...edit,...mismatch},detail),null);
 for(const other of [row,{...edit,pendingKind:null},{...edit,acceptedRevision:null},{...edit,participationStatus:null}])
  assert.equal(acceptedDetailRevision(other),undefined);
 assert.equal(selection(edit,"CONFIRM",key,false,"").reviewedRevision,4);
 assert.equal(selection(edit,"REJECT","",false,"").reviewedRevision,4);
});
test("Receipt recovery requires the original key, action and an authoritative outcome",()=>{
 const p=recoverPointer(JSON.stringify({key,kind:"CONFIRM"}))!;
 const r={outcome:"COMMITTED",operationKey:key,effect:{active:17,programRevision:8,uniqueEdges:51,action:"CONFIRM"}} as const;
 assert.equal(committed(r,p)?.active,17);
 assert.equal(committed(r,{...p,kind:"REJECT"}),null);
 assert.equal(committed({...r,operationKey:id},p),null);
 assert.equal(committed({outcome:"UNKNOWN"},p),null);
 assert.throws(()=>recoverPointer('{"kind":"CONFIRM"}'));
});
test("Portal changes retain separate Event-scoped operation pointers",()=>{
 const values=new Map<string,string>();
 const store={getItem:(k:string)=>values.get(k)??null,setItem:(k:string,v:string)=>values.set(k,v),removeItem:(k:string)=>values.delete(k)};
 rememberOperation({eventId:id,kind:"WITHDRAWAL",key},store);
 rememberOperation({eventId:key,kind:"CORRECTION",key:id},store);
 forgetOperation(store,key);
 assert.equal(pendingOperation(id,store,true)?.kind,"WITHDRAWAL");
 assert.equal(pendingOperation(key,store,true),null);
 assert.equal(pendingOperation(id,store,false),null);
});
test("Exact stock body, receipt recovery and private withdrawal transport",async()=>{
 const calls:{url:string;init:RequestInit}[]=[];
 const fetcher:typeof fetch=async(url,init)=>{calls.push({url:String(url),init:init!});return Response.json({outcome:"UNKNOWN"},{status:202});};
 const api=participantManagementApi(id,fetcher);
 const stock={label:"Jo",equipmentType:"jo",totalUnits:16,unavailableUnits:0};
 await api.restore({action:"RESOURCE_EDIT",revision:8,item:{...stock,id}},key);
 assert.equal(calls[0].init.method,"PUT");
 assert.equal(calls[0].url,"/api/events/"+id+"/seminar/entities/equipmentPools/"+id);
 assert.deepEqual(JSON.parse(String(calls[0].init.body)),{entity:stock,expectedRevision:8,restoration:{action:"RESOURCE_EDIT",operationKey:key}});
 assert.equal((await api.recover(key,false)).outcome,"UNKNOWN");
 assert.ok(calls[1].url.endsWith("/admin/lifecycle-commands/"+key));
 await portalApi(id,fetcher).change({kind:"WITHDRAWAL",expectedRequestVersion:5,expectedConfigVersion:2,expectedParticipationVersion:1,operationKey:key});
 assert.ok(calls[2].url.endsWith("/participant-portal/changes"));
 assert.equal(calls[2].init.credentials,"same-origin");
 assert.equal(new Headers(calls[2].init.headers).get("x-budograph-portal"),"1");
});
