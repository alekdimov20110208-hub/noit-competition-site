// SPDX-License-Identifier: GPL-3.0-only
import { validAnswers } from "../../../server/src/events/registration-fields.ts";
import type {Declaration,PublicPortal,OwnAccess,PortalOperation} from "../../services/participantPortal.ts";
export interface PendingOperation {eventId:string;kind:PortalOperation;key:string}
const uuid=/^[a-f\d]{8}(-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
const allowed=["CORRECTION","WITHDRAWAL","INITIAL","CONFIGURE","AVAILABILITY","REFRESH","LOGOUT","REVOKE_ACCESS"];
const storageKey=(event:string)=>"budograph:portal:pending:v1:"+event;
type SafeStorage=Pick<Storage,"getItem"|"setItem"|"removeItem">;
export function rememberOperation(value:PendingOperation,storage?:SafeStorage){if(!uuid.test(value.eventId)||!uuid.test(value.key)||!allowed.includes(value.kind))throw Error("Invalid operation pointer");try{storage?.setItem(["CONFIGURE","AVAILABILITY","REVOKE_ACCESS"].includes(value.kind)?"budograph:portal:pending:v1":storageKey(value.eventId),JSON.stringify({eventId:value.eventId,kind:value.kind,key:value.key}));}catch{/* In-memory command remains locked. */}}
export function pendingOperation(event:string,storage?:SafeStorage,participant?:boolean):PendingOperation|null{try{const p=JSON.parse((participant?storage?.getItem(storageKey(event)):undefined)??storage?.getItem("budograph:portal:pending:v1")??"null") as PendingOperation|null;return p&&Object.keys(p).length===3&&p.eventId===event&&uuid.test(p.key)&&allowed.includes(p.kind)&&(participant===undefined||participant!==["CONFIGURE","AVAILABILITY","REVOKE_ACCESS"].includes(p.kind))?p:null;}catch{return null;}}
export function forgetOperation(storage?:SafeStorage,event?:string){try{if(event)storage?.removeItem(storageKey(event));if(!event||pendingOperation(event,storage,true))storage?.removeItem("budograph:portal:pending:v1");}catch{/* No authority is stored here. */}}
export function compatibleGroups(info:PublicPortal,club:string){return info.groups.filter(g=>g.clubId===club);}
export function safePanel(access:OwnAccess|null,now=Date.now()){return access&&new Date(access.expiresAt).getTime()>now?access.workflow!=="DRAFT"?"status":"draft":"entry";}
export function eventLocal(instant:string,zone:string){const parts=new Intl.DateTimeFormat("en-CA",{timeZone:zone,year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",hourCycle:"h23"}).formatToParts(new Date(instant));const p=(key:string)=>parts.find(x=>x.type===key)?.value;return `${p("year")}-${p("month")}-${p("day")}T${p("hour")}:${p("minute")}`;}
/** Ambiguous/nonexistent wall times require the organizer to choose another time. */
export function instantFromLocal(wall:string,zone:string){
 if(!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(wall))throw Error("Invalid local time");
 const naive=Date.parse(wall+":00Z");if(!Number.isFinite(naive))throw Error("Invalid local time");
 const offsets=new Set([-86400000,0,86400000].map(delta=>{const t=naive+delta;return Date.parse(eventLocal(new Date(t).toISOString(),zone)+":00Z")-t;}));
 const candidates=[...offsets].map(offset=>naive-offset).filter(t=>eventLocal(new Date(t).toISOString(),zone)===wall);
 if(candidates.length!==1)throw Error("Ambiguous local time");return new Date(candidates[0]).toISOString();
}
export function validateDeclaration(d:Omit<Declaration,"adultAttestation">&{adultAttestation:boolean},info:PublicPortal):string[]{
 const errors:string[]=[];
 if(!d.displayName.trim()||[...d.displayName].length>120||/[\p{Cc}\p{Cf}]/u.test(d.displayName))errors.push("name");
 if(!info.clubs.some(c=>c.id===d.clubId)||!compatibleGroups(info,d.clubId).length)errors.push("club");
 if(!validAnswers(info.fieldPolicy.sport,d.answers))errors.push("sport");
 if(!d.adultAttestation)errors.push("adult");
 if(d.preferredGroupId&&!compatibleGroups(info,d.clubId).some(g=>g.groupId===d.preferredGroupId))errors.push("preference");
 if(d.contactEmail&&!/^[a-z0-9_+'.-]+@[a-z0-9.-]+\.[a-z]{2,}$/i.test(d.contactEmail))errors.push("email");
 return errors;
}
