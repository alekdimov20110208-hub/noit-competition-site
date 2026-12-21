// SPDX-License-Identifier: GPL-3.0-only
import test from "node:test";
import assert from "node:assert/strict";
import { emptySelection,initialFilter,toggleSelection,selectPage,selectFiltered,pendingReview,rememberReview,forgetReview } from "./management-state.ts";
const id=(n:number)=>`00000000-0000-4000-8000-${String(n).padStart(12,"0")}`;
const refs=Array.from({length:120},(_,i)=>({id:id(i+1),version:2,revision:1}));
test("cross-page selection retains captured revisions, exact exclusions and the 120 boundary",()=>{
 let selection=selectPage(emptySelection(),refs.slice(0,25));selection=selectPage(selection,refs.slice(25,50));
 assert.equal(selection.items.length,50);selection=toggleSelection(selection,{...refs[0],version:99},true);assert.equal(selection.items.find(x=>x.id===id(1))?.version,2);
 const all=selectFiltered(initialFilter,refs),excluded=toggleSelection(all,refs[1],false);assert.equal(excluded.items.length,119);assert.equal(excluded.matchingIds?.length,120);assert.equal(excluded.mode,"FILTERED");
 assert.throws(()=>toggleSelection(all,{id:id(121),version:2,revision:1},true),/SELECTION_LIMIT/);assert.equal(all.items.length,120);
});
test("uncertainty pointer is actor/Event separated and stores no preview or private facts",()=>{
 const data=new Map<string,string>(),storage={getItem:(k:string)=>data.get(k)??null,setItem:(k:string,v:string)=>{data.set(k,v);},removeItem:(k:string)=>{data.delete(k);}};
 rememberReview(id(1),"organizer-a",id(3),storage);assert.equal(pendingReview(id(1),"organizer-a",storage),id(3));assert.equal(pendingReview(id(2),"organizer-a",storage),null);assert.equal(pendingReview(id(1),"organizer-b",storage),null);
 assert.deepEqual(JSON.parse([...data.values()][0]),{eventId:id(1),kind:"REVIEW_BATCH",key:id(3)});forgetReview(id(1),"organizer-a",storage);assert.equal(data.size,0);
});
