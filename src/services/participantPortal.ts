// SPDX-License-Identifier: GPL-3.0-only
import type { SportPolicy, Answers } from "../../server/src/events/registration-fields.ts";
import type { ProfileBinding } from "../../server/src/events/domain-profiles.ts";
export type PortalAvailability="OPEN"|"PAUSED"|"CLOSED";
export type PortalOperation="CORRECTION"|"WITHDRAWAL"|"INITIAL"|"CONFIGURE"|"AVAILABILITY"|"REFRESH"|"LOGOUT"|"REVOKE_ACCESS";
export interface FieldPolicy {sport?:SportPolicy;contactEmail:boolean;experienceText:boolean;preferredGroupId:boolean;personalEquipment:boolean}
export interface PortalBlock {id:string;startAt:string;endAt:string;label:string}
export interface GroupDisplay {groupId:string;publicName:string;description:string|null;eligibilityText:string|null;clubId:string|null}
export interface PublicInfo {eventName:string;startDate:string;endDate:string;timeZone:string;place:string|null;disciplineLabel:string|null;clubs:{id:string;label:string}[];noticeText:string}
export interface PublicPortal extends PublicInfo {profile?:ProfileBinding;permanent?:boolean;eventId:string;availability:PortalAvailability;canStart:boolean;configVersion:number;noticeVersion:number;block:PortalBlock;fieldPolicy:FieldPolicy;groups:GroupDisplay[]}
export interface OwnAccess {requestId:string;requestVersion:number;workflow:"DRAFT"|"PENDING"|"READY_FOR_CUTOVER"|"CLOSED";latestRevision:number|null;sessionVersion:number;codeVersion:number;expiresAt:string;absoluteExpiresAt:string;accessState:"ACTIVE";participationVersion?:number|null;pendingRevision?:number|null;acceptedRevision?:number|null;participationStatus?:"ACTIVE"|"REMOVED"|null;lastDecision?:"NONE"|"REJECTED"|"ACCEPTED"|"REMOVED"|"DUPLICATE";canResubmit?:boolean}
export interface Declaration {answers?:Answers;displayName:string;clubId:string;blockId:string;adultAttestation:true;noticeVersion:number;contactEmail:string|null;experienceText:string|null;preferredGroupId:string|null;personalEquipment:{kind:"jo"|"bokken"|"other";quantity:number;otherLabel:string|null}[]}
export interface InitialIntent {expectedRequestVersion:number;expectedConfigVersion:number;privateCodeSaved:true;declaration:Declaration;operationKey:string}
export interface PortalConfiguration {expectedConfigVersion:number|null;expectedEventVersion:number;expectedProgramRevision:number;config:{block:PortalBlock;allowedGroupIds:string[];disciplineKey:string|null;fieldPolicy:FieldPolicy};groupDisplay:Omit<GroupDisplay,"clubId">[];publicInfo:{place:string|null;disciplineLabel:string|null;noticeText:string};operationKey:string}
export interface AdminConfiguration {profile?:ProfileBinding|null;ready?:boolean;locked?:boolean;modeGroups?:boolean;defaults?:SportPolicy;openingBlocker?:"NATIVE_INPUT_UNAVAILABLE"|"CONFIG_REFRESH_REQUIRED"|null;permanent?:boolean;historical?:boolean;eventId:string;eventName:string;startDate:string;endDate:string;timeZone:string;eventVersion:number;programRevision:number;publicUrl:string;groups:{id:string;label:string;clubId:string|null;clubLabel:string;compositionConfirmed:boolean;clubConfirmed:boolean}[];state:null|{config:PortalConfiguration["config"]&{version:number;availability:PortalAvailability};publicEntryEnabled:boolean;sourceEventVersion:number;sourceProgramRevision:number;publicInfo:PublicInfo;groupDisplay:Omit<GroupDisplay,"clubId">[]}}
export interface Receipt {outcome:"UNKNOWN"|"COMMITTED";effect?:{requestId?:string;revision?:number;requestVersion?:number;workflow?:OwnAccess["workflow"];configVersion?:number;sessionVersion?:number;expiresAt?:string}}
export class PortalClientError extends Error {
 readonly status:number;readonly code:string;readonly uncertain:boolean;readonly retryAfter:number|null;
 constructor(status:number,code:string,uncertain=false,retryAfter:number|null=null){super(code);this.name="PortalClientError";this.status=status;this.code=code;this.uncertain=uncertain;this.retryAfter=retryAfter;}
}
const uuid=/^[a-f\d]{8}(-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
export interface ScheduleSession {
 id:string; title:string; startAt:string; endAt:string; practiceType:string; instructor:string; room:string;
}
export interface OwnSchedule {
 state:"ACTIVE"|"UNAFFECTED"; revision:number; publishedAt:string; checkedAt:string;
 timeZone:string; sessions:ScheduleSession[]; currentId:string|null; nextId:string|null;
 change:"FIRST_PUBLICATION"|"CHANGED"|"UNCHANGED"|"UNKNOWN";
}
const unavailableActions={
 NO_PUBLICATION:"REFRESH",AWAITING_PUBLICATION:"REFRESH",STALE:"CONTACT_ORGANIZER",
 SUSPENDED:"CONTACT_ORGANIZER",WITHDRAWAL_PENDING:"NONE",REMOVED:"NONE",REVOKED:"NONE",
 EXPIRED:"NONE",IDENTITY_MISMATCH:"NONE",RESPONSE_TOO_LARGE:"CONTACT_ORGANIZER",
} as const;
export type ScheduleResult=OwnSchedule|{
 state:keyof typeof unavailableActions; action?:typeof unavailableActions[keyof typeof unavailableActions];
};

export function exactFields(input:unknown,keys:string):boolean{
 return !!input&&typeof input==="object"&&!Array.isArray(input)&&
  Object.keys(input).sort().join(" ")===keys.split(" ").sort().join(" ");
}
export function utcInstant(value:unknown):value is string{
 return typeof value==="string"&&/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value)&&
  Number.isFinite(Date.parse(value))&&new Date(value).toISOString()===value;
}
export function scheduleZone(value:unknown):value is string{
 if(typeof value!=="string"||!/^[A-Za-z][A-Za-z0-9_+/-]{0,99}$/.test(value))return false;
 try{new Intl.DateTimeFormat("en",{timeZone:value});return true;}catch{return false;}
}
export function scheduleRows(rows:ScheduleSession[],aggregate=false){
 const label=(s:string)=>typeof s==="string"&&s.trim().length>0&&!/[\p{Cc}\p{Cf}]/u.test(s);
 return Array.isArray(rows)&&rows.length>0&&rows.length<=6&&rows.every((s,i)=>
  exactFields(s,"id title startAt endAt practiceType instructor room"+(aggregate?" count":""))&&
  typeof s.id==="string"&&uuid.test(s.id)&&[s.title,s.practiceType,s.instructor,s.room].every(label)&&
  utcInstant(s.startAt)&&utcInstant(s.endAt)&&s.startAt<s.endAt&&
  (!i||(aggregate?rows[i-1].startAt:rows[i-1].endAt)<=s.startAt))&&
  new Set(rows.map(s=>s.id)).size===rows.length;
}
export function verifySchedule(input:unknown):ScheduleResult{
 const s=input as ScheduleResult;
 if(s&&"object"===typeof s&&typeof s.state==="string"){
  if("sessions" in s){
   if(exactFields(s,"state revision publishedAt checkedAt timeZone sessions currentId nextId change")&&
    (s.state==="ACTIVE"||s.state==="UNAFFECTED")&&Number.isSafeInteger(s.revision)&&s.revision>0&&
    utcInstant(s.publishedAt)&&utcInstant(s.checkedAt)&&s.publishedAt<=s.checkedAt&&scheduleZone(s.timeZone)&&
    ["FIRST_PUBLICATION","CHANGED","UNCHANGED","UNKNOWN"].includes(s.change)&&
    (s.change!=="FIRST_PUBLICATION"||s.revision===1)&&scheduleRows(s.sessions)&&
    s.currentId===(s.sessions.find(r=>r.startAt<=s.checkedAt&&s.checkedAt<r.endAt)?.id??null)&&
    s.nextId===(s.sessions.find(r=>s.checkedAt<r.startAt)?.id??null))return s;
  }else if(Object.hasOwn(unavailableActions,s.state)&&(exactFields(s,"state")||
    (exactFields(s,"state action")&&s.action===unavailableActions[s.state])))return s;
 }
 throw new PortalClientError(503,"INVALID_RESPONSE");
}

export function eventTime(instant:string,timeZone:string,language:string,part:"day"|"time"|"stamp"){
 return new Intl.DateTimeFormat(language==="bg"?"bg-BG":"en-GB",{
  timeZone,...(part==="time"?{}:part==="day"?{dateStyle:"full"}:{day:"numeric",month:"short",year:"numeric"}),
  ...(part==="day"?{}:{hour:"2-digit",minute:"2-digit",hourCycle:"h23"}),
 }).format(new Date(instant));
}

// Ephemeral tab marker only. Never send or persist credentials on this channel.
export const portalTab=globalThis.crypto.randomUUID?.()??Array.from(globalThis.crypto.getRandomValues(new Uint32Array(4))).join("-");
export function portalApi(event:string,fetcher:typeof fetch=globalThis.fetch){
 if(!uuid.test(event))throw new PortalClientError(400,"INVALID_INPUT");
 const base="/api/events/"+event.toLowerCase()+"/participant-portal";
 async function request<T>(suffix:string,method="GET",body?:unknown,signal?:AbortSignal):Promise<T>{
  const control=new AbortController(),timer=setTimeout(()=>control.abort(),12000);
  const abort=()=>control.abort();
  if(signal?.aborted)abort();else signal?.addEventListener("abort",abort,{once:true});
  try{
   const response=await fetcher(base+suffix,{method,credentials:"same-origin",cache:"no-store",redirect:"error",referrerPolicy:"no-referrer",signal:control.signal,
    headers:method==="GET"?{accept:"application/json"}:{accept:"application/json","content-type":"application/json","x-budograph-portal":"1"},...(body===undefined?{}:{body:JSON.stringify(body)})});
   let text:string;
   if(suffix==="/self/schedule"){
    if(response.ok&&(response.status!==200||!response.headers.get("content-type")?.toLowerCase().startsWith("application/json")))
     throw new PortalClientError(503,"INVALID_RESPONSE");
    const reader=response.body?.getReader();
    if(!reader)throw new PortalClientError(503,"INVALID_RESPONSE");
    const decoder=new TextDecoder("utf-8",{fatal:true});let size=0;text="";
    while(true){
     const chunk=await reader.read();if(chunk.done)break;
     size+=chunk.value.byteLength;
     if(size>16384){await reader.cancel();throw new PortalClientError(503,"RESPONSE_TOO_LARGE");}
     text+=decoder.decode(chunk.value,{stream:true});
    }
    text+=decoder.decode();
   }else text=await response.text();
   if(text.length>16384)throw new PortalClientError(503,"OUTCOME_UNKNOWN",method!=="GET");
   let value:unknown;try{value=JSON.parse(text);}catch{throw new PortalClientError(503,"OUTCOME_UNKNOWN",method!=="GET");}
   if(!response.ok){const code=(value as {code?:unknown})?.code;throw new PortalClientError(response.status,typeof code==="string"&&/^[A-Z_]{1,64}$/.test(code)?code:"UNAVAILABLE",method!=="GET"&&response.status>=500,Number(response.headers.get("retry-after"))||null);}
   if(typeof window!=="undefined"&&typeof BroadcastChannel==="function"&&
     ["/access/exchange","/access/start","/access/logout"].includes(suffix)){
    try{
     const channel=new BroadcastChannel("budograph:private-session");
     channel.postMessage({kind:"invalidate",from:portalTab});channel.close();
    }catch{ /* The schedule also verifies the current root before display. */ }
   }
   return value as T;
  }catch(error){if(error instanceof PortalClientError)throw error;throw new PortalClientError(0,"CONNECTION_LOST",method!=="GET");}
  finally{clearTimeout(timer);signal?.removeEventListener("abort",abort);}
 }
 return {
  navigation:async()=>{
   const value=await request<unknown>("/navigation");
   if(!value||typeof value!=="object"||Array.isArray(value))throw new PortalClientError(503,"UNAVAILABLE");
   const v=value as Record<string,unknown>;
   const reason=v.reason==="UNSUPPORTED_PROFILE"||v.reason==="UNSUPPORTED_CONFIGURATION"||v.reason==="NOT_CONFIGURED"||v.reason==="PERMISSION"?v.reason:undefined;
   const availability=v.availability==="OPEN"||v.availability==="PAUSED"||v.availability==="CLOSED"?v.availability:undefined;
   if(Object.keys(v).sort().join(",")!==(v.historical===true?"available,eventId,historical":reason?"available,eventId,reason":availability?"availability,available,eventId":"available,eventId")||v.eventId!==event.toLowerCase()||typeof v.available!=="boolean")throw new PortalClientError(503,"UNAVAILABLE");
   return {eventId:v.eventId,available:v.available,...(reason?{reason}:{}),...(availability?{availability}:{}),...(v.historical===true?{historical:true}:{})};
  },
  information:()=>request<PublicPortal|{availability:"UNAVAILABLE"|"CLOSED";canStart:false;configVersion?:number}>(""),
  admin:()=>request<AdminConfiguration>("/admin/config"),
  configure:(intent:PortalConfiguration)=>request<{configVersion:number;replayed:boolean}>("/admin/config","PUT",intent),
  availability:(intent:{expectedConfigVersion:number;availability:PortalAvailability;operationKey:string;noticeApproved?:boolean})=>request<{configVersion:number;replayed:boolean}>("/admin/availability","POST",intent),
  start:(version:number,permanent=false)=>request<OwnAccess&{privateCode:string}>("/access/start","POST",{expectedConfigVersion:version,...(permanent?{operationKey:crypto.randomUUID()}:{})}),
  exchange:(code:string)=>request<OwnAccess>("/access/exchange","POST",{code}),
  self:(signal?:AbortSignal)=>request<OwnAccess>("/self","GET",undefined,signal),
  schedule:async(signal?:AbortSignal)=>verifySchedule(await request<unknown>("/self/schedule","GET",undefined,signal)),
  change:(intent:{kind:"CORRECTION"|"WITHDRAWAL";expectedRequestVersion:number;expectedParticipationVersion:number;expectedConfigVersion:number;declaration?:Declaration;operationKey:string})=>request<{requestId:string;revision:number;requestVersion:number;replayed:boolean}>("/changes","POST",intent),
  submit:(intent:InitialIntent)=>request<{requestId:string;revision:number;requestVersion:number;workflow:"PENDING";replayed:boolean}>("/requests","POST",intent),
  refresh:(intent:{action:"REFRESH";expectedSessionVersion:number;operationKey:string})=>request<{sessionVersion:number;expiresAt:string;absoluteExpiresAt:string;replayed:boolean}>("/access/session","POST",intent),
  logout:(operationKey:string)=>request<{loggedOut:true}>("/access/logout","POST",{operationKey}),
  operation:(kind:PortalOperation,key:string)=>{if(!uuid.test(key))throw new PortalClientError(400,"INVALID_INPUT");return request<Receipt>("/operations/"+key+"?kind="+kind);},
  revoke:(requestId:string,expectedCodeVersion:number,operationKey:string)=>{if(!uuid.test(requestId))throw new PortalClientError(400,"INVALID_INPUT");return request<{revoked:true}>("/admin/requests/"+requestId+"/access/revoke","POST",{expectedCodeVersion,operationKey});},
 };
}

export async function organizerDestinations(signal:AbortSignal){
  const res=await fetch("/api/participant-portal/navigation",{signal,credentials:"same-origin",redirect:"error",referrerPolicy:"no-referrer",cache:"no-store"});
  if(!res.ok)throw new PortalClientError(res.status,"UNAVAILABLE");
  const result=await res.json() as {available:string[]};
  if(!Array.isArray(result?.available)||result.available.some(id=>typeof id!=="string" || !uuid.test(id))||
     Object.keys(result).length!==1)throw new PortalClientError(503,"UNAVAILABLE");
  return result;
}
