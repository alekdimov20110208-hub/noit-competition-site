// SPDX-License-Identifier: GPL-3.0-only
import type { ManagementFilter,RequestRef,Selection } from "../../services/participantManagement.ts";
export const initialFilter:ManagementFilter={search:"",clubId:null,groupId:null,workflow:"PENDING",attention:"ALL",sort:"submitted",direction:"asc"};
export const emptySelection=():Selection=>({mode:"EXPLICIT",items:[],filter:null,matchingIds:null});
export function toggleSelection(selection:Selection,ref:RequestRef,checked:boolean):Selection{
 const items=selection.items.filter(x=>x.id!==ref.id);
 if(checked){const existing=selection.items.find(x=>x.id===ref.id);items.push(existing??{id:ref.id,version:ref.version,revision:ref.revision});}
 if(items.length>120)throw Error("SELECTION_LIMIT");return {...selection,items};
}
export function selectPage(selection:Selection,refs:RequestRef[]):Selection{
 return refs.reduce((s,ref)=>toggleSelection(s,ref,true),selection);
}
export function selectFiltered(filter:ManagementFilter,refs:RequestRef[]):Selection{
 if(refs.length>120||new Set(refs.map(x=>x.id)).size!==refs.length)throw Error("SELECTION_LIMIT");
 return {mode:"FILTERED",items:refs.map(x=>({...x})),filter:{...filter},matchingIds:refs.map(x=>x.id)};
}
type SafeStorage=Pick<Storage,"getItem"|"setItem"|"removeItem">;
const key=(event:string,actor:string)=>`budograph:management:pending:v1:${actor}:${event}`;
const uuid=/^[a-f\d]{8}(-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
export function rememberReview(event:string,actor:string,operationKey:string,storage?:SafeStorage){
 if(!uuid.test(event)||!uuid.test(operationKey)||!actor)throw Error("INVALID_POINTER");
 try{storage?.setItem(key(event,actor),JSON.stringify({eventId:event,kind:"REVIEW_BATCH",key:operationKey}));}catch{/* In-memory uncertainty remains locked. */}
}
export function pendingReview(event:string,actor:string,storage?:SafeStorage):string|null{
 try{const p=JSON.parse(storage?.getItem(key(event,actor))??"null");return p&&Object.keys(p).length===3&&p.eventId===event&&p.kind==="REVIEW_BATCH"&&uuid.test(p.key)?p.key:null;}catch{return null;}
}
export function forgetReview(event:string,actor:string,storage?:SafeStorage){try{storage?.removeItem(key(event,actor));}catch{/* Pointer has no authority. */}}
