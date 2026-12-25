// SPDX-License-Identifier: GPL-3.0-only
import test from "node:test";
import assert from "node:assert/strict";
import {pendingOperation,rememberOperation,forgetOperation,compatibleGroups,validateDeclaration,safePanel,instantFromLocal} from "./state.ts";
import type {PublicPortal,OwnAccess} from "../../services/participantPortal.ts";
const id="1a2b3c4d-1234-4567-89ab-0123456789ab";
test("recovery pointer stores only Event, operation and original key; never private input",()=>{let value:string|null=null;const storage={getItem:()=>value,setItem:(_k:string,v:string)=>{value=v;},removeItem:()=>{value=null;}};rememberOperation({eventId:id,kind:"INITIAL",key:id,...{code:"must-not-persist",declaration:{displayName:"private"}}},storage);assert.deepEqual(JSON.parse(value!),{eventId:id,kind:"INITIAL",key:id});assert.deepEqual(pendingOperation(id,storage),{eventId:id,kind:"INITIAL",key:id});assert.equal(pendingOperation("different",storage),null);forgetOperation(storage);assert.equal(value,null);});
test("scope and expiry clear private panels and group preference is compatible and optional",()=>{const info={fieldPolicy:{personalEquipment:false,contactEmail:false,preferredGroupId:true,experienceText:false},clubs:[{id:"club",label:"Club"}],groups:[{groupId:"a",clubId:"club"},{groupId:"b",clubId:"other"}]} as PublicPortal;assert.equal(compatibleGroups(info,"club").length,1);const d={displayName:"Synthetic",clubId:"club",blockId:id,adultAttestation:true,noticeVersion:2,preferredGroupId:null,contactEmail:null,experienceText:null,personalEquipment:[]};assert.deepEqual(validateDeclaration(d,info),[]);assert.deepEqual(validateDeclaration({...d,displayName:"\u202eUnsafe",adultAttestation:false,preferredGroupId:"b"},info),["name","adult","preference"]);assert.equal(safePanel({workflow:"PENDING",expiresAt:new Date(100).toISOString()} as OwnAccess,100),"entry");assert.equal(safePanel({workflow:"PENDING",expiresAt:new Date(101).toISOString()} as OwnAccess,100),"status");});
test("Event wall time conversion is timezone independent and rejects DST gaps/folds",()=>{assert.equal(instantFromLocal("2030-02-13T09:00","Europe/Sofia"),"2030-02-13T07:00:00.000Z");assert.throws(()=>instantFromLocal("2026-03-29T03:30","Europe/Sofia"));assert.throws(()=>instantFromLocal("2026-10-25T03:30","Europe/Sofia"));assert.throws(()=>instantFromLocal("2026-02-30T10:00","Europe/Sofia"));});
test("reviewed and declined requests restore to status without implicitly resubmitting",()=>{for(const workflow of ["PENDING","READY_FOR_CUTOVER","CLOSED"] as const)assert.equal(safePanel({workflow,expiresAt:new Date(101).toISOString()} as OwnAccess,100),"status");});

test("DP03 public draft checks required fields against the offered choices",()=>{
 const info={
  clubs:[{id:"studio",label:"Studio"}],groups:[{groupId:"one",clubId:"studio"}],
  fieldPolicy:{personalEquipment:false,contactEmail:false,preferredGroupId:false,experienceText:false,
   sport:{version:1,profileVersion:1,experience:"required",rank:"off",mode:"off",interests:"optional",options:["pads"]}}
 } as PublicPortal;
 const d={displayName:"Synthetic",clubId:"studio",blockId:id,adultAttestation:true,noticeVersion:2,
  preferredGroupId:null,contactEmail:null,experienceText:null,personalEquipment:[]};
 assert.deepEqual(validateDeclaration(d,info),["sport"]);
 assert.deepEqual(validateDeclaration({...d,answers:{experience:"regular",interests:["jo"]}},info),["sport"]);
 assert.deepEqual(validateDeclaration({...d,answers:{experience:"regular",interests:["pads"]}},info),[]);
});
