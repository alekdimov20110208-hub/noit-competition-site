// SPDX-License-Identifier: GPL-3.0-only
import type { Choice, CommandKind, Decision, Detail, ManagementRow, OperationalReceipt } from "../../services/participantManagement.ts";

// The organizer detail always returns the latest item. Its revision parameter
// selects the one historical declaration available alongside that item.
export function acceptedDetailRevision(row:ManagementRow){
 return row.pendingKind==="CORRECTION"&&row.participationStatus==="ACTIVE"&&row.acceptedRevision
  &&row.acceptedRevision<row.revision?row.acceptedRevision:undefined;
}

export function correctionNames(row:ManagementRow,detail:Detail){
 const revision=acceptedDetailRevision(row);
 const {item}=detail;
 if(item.id!==row.id||item.version!==row.version||item.revision!==row.revision||row.pendingKind!=="CORRECTION")return null;
 const accepted=revision?detail.revisions.find(r=>r.revision===revision)?.declaration:null;
 return {accepted:accepted?.displayName??null,proposed:item.declaration?.displayName??row.name};
}

export function selection(row:ManagementRow, action:Decision, group:string, distinct:boolean, target:string):Choice {
 const revision=row.pendingKind?row.revision:row.acceptedRevision;
 if(!revision)throw Error("STALE_REVIEW");
 const base={action,requestId:row.id,requestVersion:row.version,reviewedRevision:revision};
 if(action==="REMOVE"&&row.participationStatus==="ACTIVE")
  return {...base,reason:row.pendingKind==="WITHDRAWAL"?"WITHDRAWAL":"ORGANIZER_REMOVAL"};
 if(!row.pendingKind||row.pendingKind==="WITHDRAWAL")throw Error("STALE_REVIEW");
 if(action==="CONFIRM"&&group)return {...base,groupId:group,distinctPersonAcknowledged:distinct};
 if(action==="DUPLICATE"&&row.pendingKind==="INITIAL"&&target&&target!==row.id)return {...base,targetRequestId:target};
 if(action==="REJECT")return base;
 throw Error("INVALID_SELECTION");
}

export interface Pointer {key:string;kind:CommandKind}
const actions:CommandKind[]=["CONFIRM","REJECT","REMOVE","DUPLICATE","CUTOVER","RESOURCE_EDIT","RESOURCE_RECHECK"];
export function recoverPointer(value:string|null):Pointer|null{
 if(value===null)return null;
 const p=JSON.parse(value);
 if(!p||!actions.includes(p.kind)||typeof p.key!=="string"||!/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(p.key))throw Error("INVALID_POINTER");
 return {key:p.key,kind:p.kind};
}
export function committed(r:OperationalReceipt,p:Pointer){
 return r?.outcome==="COMMITTED"&&r.operationKey===p.key&&r.effect&&Number.isSafeInteger(r.effect.active)
  &&Number.isSafeInteger(r.effect.programRevision)&&Number.isSafeInteger(r.effect.uniqueEdges)
  &&(p.kind==="CUTOVER"||r.effect.action===p.kind)?r.effect:null;
}
export function useLabelsFor(language:string){
 return (bg:string,en:string)=>language==="bg"?bg:en;
}
