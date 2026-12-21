// SPDX-License-Identifier: GPL-3.0-only
import { PortalClientError, exactFields, scheduleRows, scheduleZone, utcInstant, type ScheduleSession, type Declaration } from "./participantPortal.ts";
export type ReviewAction="PREPARE"|"REJECT";
export type Reason="ACCESS_EXPIRED"|"NOT_PENDING"|"CONTRACT_UNPROVEN"|"CONTRACT_CHANGED"|"SOURCE_CHANGED"|"INVALID_DECLARATION"|"ASSIGNMENT_REQUIRED"|"DUPLICATE_REVIEW_REQUIRED";
export const reviewBlockerCodes=["ACCESS_EXPIRED","NOT_PENDING","CONTRACT_UNPROVEN","CONTRACT_CHANGED","SOURCE_CHANGED","INVALID_DECLARATION","ASSIGNMENT_REQUIRED","DUPLICATE_REVIEW_REQUIRED","REQUEST_UNAVAILABLE","REVISION_CHANGED","REQUEST_CHANGED","REVIEW_FACTS_CHANGED","FILTERED_MEMBERSHIP_CHANGED","BATCH_BLOCKED","PREVIEW_EXPIRED"] as const;
export type ReviewBlocker=typeof reviewBlockerCodes[number];
export interface ReviewNonapplication {outcome:"NOT_APPLIED";operationKey:string;action:ReviewAction;results:{requestId:string;revision:number;requestVersion:number;outcome:"NOT_APPLIED";reasons:ReviewBlocker[]}[]}
export class ReviewNotAppliedError extends PortalClientError {
 readonly review:ReviewNonapplication;
 constructor(code:string,review:ReviewNonapplication){super(409,code,false);this.review=review;}
}
export interface ManagementFilter {search:string;clubId:string|null;groupId:string|null;workflow:"ALL"|"PENDING"|"READY_FOR_CUTOVER"|"CLOSED";attention:"ALL"|"READY"|"ATTENTION"|"DUPLICATES";sort:"submitted"|"name"|"club"|"group"|"status";direction:"asc"|"desc"}
export interface RequestRef {id:string;version:number;revision:number}
export interface ManagementRow extends RequestRef {
 pendingKind?:"INITIAL"|"CORRECTION"|"WITHDRAWAL"|null;lastDecision?:string;
 acceptedRevision?:number|null;participationStatus?:"ACTIVE"|"REMOVED"|null;acceptedGroupId?:string|null;
 name:string;clubId:string;groupId:string|null;workflow:"PENDING"|"READY_FOR_CUTOVER"|"CLOSED";submittedAt:string|null;reasons:Reason[];duplicateCount:number}
export interface Assignment {id:string;groupId:string|null;distinctPersonAcknowledged:boolean}
export type Selection={mode:"EXPLICIT";items:RequestRef[];filter:null;matchingIds:null}|{mode:"FILTERED";items:RequestRef[];filter:ManagementFilter;matchingIds:string[]};
export interface Queue {attendanceMode?:"DERIVED";eventId:string;overview:{pending:number;reviewed:number;declined:number;attention:number;drafts:number;expired:number;retained:number;retainedLimit:number};rows:ManagementRow[];groups:{id:string;label:string;clubId:string|null}[];clubs:{id:string;label:string}[];total:number;start:number;limit:number;nextCursor:string|null;matching:RequestRef[]|null;filter:ManagementFilter}
export interface Detail {item:{id:string;version:number;revision:number;workflow:ManagementRow["workflow"];declaration:Declaration|null;groupId:string|null;compatibleGroupIds:string[];duplicates:string[];reasons:Reason[];admittedNotice:string|null;noticeVersion:number|null;contractId:string|null;submittedAt:string|null};revisions:{revision:number;kind:string;declaration:Declaration|null;created_at:string;notice_version:number;admission?:{status:"PROVEN"|"UNPROVEN";contractId:string|null;noticeVersion:number;noticeText:string|null}|null}[];decisions:{id:string;operation_kind:string;actor_member_id:string;effect_revision:number;resulting_request_version:number;created_at:string;batch_id:string;reviewed_selection:{groupId:string;distinctPersonAcknowledged:boolean}|null}[];historyTotal:number;nextHistoryCursor:number|null}
export interface Preview {action:ReviewAction;selectionMode:Selection["mode"];selectedCount:number;source:{eventVersion:number;programRevision:number;configVersion:number;attendanceEpoch:number};included:(ManagementRow&{distinctPersonAcknowledged:boolean})[];excluded:{id:string;name:string|null;reasons:Reason[]}[];totals:{clubId:string;groupId:string|null;count:number}[];expiresAt:string;token:string;clubs:{id:string;label:string}[];groups:{id:string;label:string}[]}
export type BatchReceipt={outcome:"UNKNOWN"}|{outcome:"COMMITTED";operationKey:string;effect:{batchId:string;action:ReviewAction;count:number};results:{requestId:string;revision:number;requestVersion:number;action:ReviewAction;outcome:"APPLIED"}[]};
export type Decision="CONFIRM"|"REMOVE"|"REJECT"|"DUPLICATE";
export interface Choice {
 action:Decision;requestId:string;requestVersion:number;reviewedRevision:number;groupId?:string;
 targetRequestId?:string;distinctPersonAcknowledged?:boolean;reason?:"WITHDRAWAL"|"ORGANIZER_REMOVAL";
}
export type NativeState="VALID"|"CONFLICTED"|"STALE";
export interface Finding {rule:string;code:string;deficit?:number;actual?:number;required?:number;totalDemand?:number;availableSupply?:number}
export interface OperationalState {
 state:NativeState;programRevision:number;attendanceEpoch:number;active:number;
 counts:{groupId:string;count:number}[];blockers:Finding[];publicationHolds:string[];
}
export interface Projection {
 action?:Decision;active:number;beforeActive?:number;uniqueEdges:number;nativeOutcome:string;
 counts:{groupId:string;previous:number;proposed:number}[];blockers:Finding[];acceptable:boolean;
 conflictedRemovalApprovalRequired?:boolean;expiresAt:string;token:string;
}
export type CommandKind=Decision|"CUTOVER"|"RESOURCE_EDIT"|"RESOURCE_RECHECK";
export type OperationalReceipt={outcome:"UNKNOWN"}|{outcome:"COMMITTED";operationKey:string;effect:{
 action?:CommandKind;active:number;uniqueEdges:number;programRevision:number;nativeState?:NativeState;
}};
export interface Stock {id:string;label:string;equipmentType:string;totalUnits:number;unavailableUnits:number}
export interface Slot {id:string;title:string;practiceType:string;startLocal:string;endLocal:string;instructorId:string|null;groupIds:string[];
 zoneId:string|null;equipment:{poolId:string;quantity:number}[];assignmentConfirmed:boolean}
export interface Resources {revision:number;program:{equipmentPools:Stock[];sessions:Slot[]}}
export type Repair={action:"RESOURCE_EDIT"|"RESOURCE_RECHECK";revision:number;item:Stock|Slot};
export interface ReviewIntent {operationKey:string;token:string;approvedIds:string[]}
const uuid=/^[a-f\d]{8}(-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
export type ScheduleHead={state:"NONE";epoch:0;revision:0}|
 {state:"ACTIVE"|"SUSPENDED";epoch:number;revision:number;versionId:string;changedAt:string};
export type PublicationState={head:ScheduleHead;status:ScheduleHead["state"]|"STALE"};
export interface SignedPreview {
 token:string; expiresAt:string; head:ScheduleHead; nextRevision:number; nativeValidation:"VALID";
 actualAttendance:"NOT_EVALUATED"; programRevision:number; attendanceEpoch:number; contentDigest:string;
 sourceDigest:string; timeZone:string; participants:number; edges:number; sessions:(ScheduleSession&{count:number})[];
}
export const suspensionReasons=["SAFETY","SCHEDULE_ERROR","EMERGENCY"] as const;
export type SuspensionReason=typeof suspensionReasons[number];
export type PublicationCommand={operationKey:string;confirmed:true}&(
 {action:"PUBLISH";token:string}|{action:"SUSPEND";versionId:string;epoch:number;revision:number;reason:SuspensionReason});
export interface PublicationPointer{
 operationKey:string;action:"PUBLISH"|"SUSPEND";revision:number;epoch:number;versionId:string|null;
}
export interface PublicationEffect{
 action:PublicationPointer["action"];state:"ACTIVE"|"SUSPENDED";revision:number;epoch:number;versionId:string;
}
export type PublicationReceipt={operationKey:string;outcome:"COMMITTED";effect:PublicationEffect}|
 {operationKey:string;outcome:"UNKNOWN"};

const integer=(n:number,min=1)=>Number.isSafeInteger(n)&&n>=min&&n<=2147483646;
const identity=(s:unknown):s is string=>typeof s==="string"&&uuid.test(s);
const validToken=(s:unknown)=>typeof s==="string"&&s.length>0&&s.length<=4096&&!/\s/.test(s);
function invalidResponse(uncertain=false):never{
 throw new PortalClientError(503,"INVALID_RESPONSE",uncertain);
}
function validHead(h:ScheduleHead){
 if(!h)return false;
 return h.state==="NONE"?exactFields(h,"state epoch revision")&&h.epoch===0&&h.revision===0:
  exactFields(h,"state epoch revision versionId changedAt")&&(h.state==="ACTIVE"||h.state==="SUSPENDED")&&
  integer(h.revision)&&integer(h.epoch,h.revision+Number(h.state==="SUSPENDED"))&&identity(h.versionId)&&utcInstant(h.changedAt);
}
export function sameHead(a:ScheduleHead,b:ScheduleHead){
 return a.state===b.state&&a.epoch===b.epoch&&a.revision===b.revision&&
  (a.state==="NONE"||(b.state!=="NONE"&&a.versionId===b.versionId&&a.changedAt===b.changedAt));
}
function verifyPreview(p:SignedPreview){
 const digest=(s:unknown)=>typeof s==="string"&&/^[a-f0-9]{64}$/.test(s);
 if(!exactFields(p,"token expiresAt head nextRevision nativeValidation actualAttendance programRevision attendanceEpoch contentDigest sourceDigest timeZone participants edges sessions")||
   !validToken(p.token)||!utcInstant(p.expiresAt)||!validHead(p.head)||!integer(p.nextRevision)||
   p.nextRevision!==p.head.revision+1||p.nativeValidation!=="VALID"||p.actualAttendance!=="NOT_EVALUATED"||
   !integer(p.programRevision)||!integer(p.attendanceEpoch,0)||!digest(p.contentDigest)||!digest(p.sourceDigest)||
   !scheduleZone(p.timeZone)||!integer(p.participants)||p.participants>60||!integer(p.edges,p.participants)||
   !scheduleRows(p.sessions,true)||p.sessions.some(s=>!integer(s.count,0)||s.count>p.participants)||
   p.edges!==p.sessions.reduce((n,s)=>n+s.count,0))return invalidResponse();
 return p;
}
export function publicationPointer(raw:string|null):PublicationPointer|null{
 if(raw===null)return null;
 let p:PublicationPointer;
 try{p=JSON.parse(raw);}catch{return invalidResponse();}
 if(!exactFields(p,"operationKey action revision epoch versionId")||!identity(p.operationKey)||
   !integer(p.revision)||!integer(p.epoch,p.revision)||
   !(p.action==="PUBLISH"?(p.revision===1?p.versionId===null:identity(p.versionId)):
     p.action==="SUSPEND"&&identity(p.versionId)&&p.epoch>p.revision))return invalidResponse();
 return p;
}
export function expectedPublication(key:string,action:PublicationPointer["action"],h:ScheduleHead):PublicationPointer{
 return {operationKey:key,action,epoch:h.epoch+1,revision:h.revision+Number(action==="PUBLISH"),
  versionId:h.state==="NONE"?null:h.versionId};
}
function verifiedReceipt(r:PublicationReceipt,status:number,p:PublicationPointer){
 if(!r||r.operationKey!==p.operationKey)return invalidResponse(true);
 if(status===202&&r.outcome==="UNKNOWN"&&exactFields(r,"operationKey outcome"))return r;
 if(status!==200||r.outcome!=="COMMITTED"||!exactFields(r,"operationKey outcome effect"))return invalidResponse(true);
 const e=r.effect;
 if(!exactFields(e,"action state revision epoch versionId")||e.action!==p.action||e.epoch!==p.epoch||
   e.revision!==p.revision||!identity(e.versionId)||(p.action==="PUBLISH"?
     e.state!=="ACTIVE"||e.versionId===p.versionId:e.state!=="SUSPENDED"||e.versionId!==p.versionId))return invalidResponse(true);
 return r;
}

function verifiedNonapplication(value:unknown,intent:ReviewIntent):ReviewNonapplication {
 const object=(v:unknown,keys:string[])=>!!v&&typeof v==="object"&&!Array.isArray(v)&&JSON.stringify(Object.keys(v).sort())===JSON.stringify([...keys].sort());
 if(!object(value,["outcome","operationKey","action","results"]))throw new PortalClientError(503,"OUTCOME_UNKNOWN",true);
 const v=value as ReviewNonapplication;
 if(v.outcome!=="NOT_APPLIED"||v.operationKey!==intent.operationKey||!["PREPARE","REJECT"].includes(v.action)||!Array.isArray(v.results)||!v.results.length||v.results.length>120||
   v.results.some(r=>!object(r,["requestId","revision","requestVersion","outcome","reasons"])||!uuid.test(r.requestId)||r.outcome!=="NOT_APPLIED"||!Number.isInteger(r.revision)||r.revision<1||r.revision>32||!Number.isInteger(r.requestVersion)||r.requestVersion<1||r.requestVersion>2147483646||!Array.isArray(r.reasons)||!r.reasons.length||r.reasons.length>reviewBlockerCodes.length||new Set(r.reasons).size!==r.reasons.length||r.reasons.some(x=>!reviewBlockerCodes.includes(x)))||
   new Set(v.results.map(r=>r.requestId)).size!==v.results.length||JSON.stringify(v.results.map(r=>r.requestId).sort())!==JSON.stringify([...intent.approvedIds].sort())||v.action==="REJECT"&&v.results.length!==1)
  throw new PortalClientError(503,"OUTCOME_UNKNOWN",true);
 return v;
}
export function participantManagementApi(event:string,fetcher:typeof fetch=globalThis.fetch){
 if(!uuid.test(event))throw new PortalClientError(400,"INVALID_INPUT");
 const base=`/api/events/${event.toLowerCase()}/participant-portal/admin`;
 const id=(v:string)=>{if(!uuid.test(v))throw new PortalClientError(400,"INVALID_INPUT");return v;};
 async function request<T>(suffix:string,body?:unknown,max=65536,seminar=false,verify?:(v:T,status:number)=>T):Promise<T>{
  const write=body!==undefined,controller=new AbortController(),timer=setTimeout(()=>controller.abort(),12000);
  try{
   const encoded=write?JSON.stringify(body):undefined;
   if(encoded && new TextEncoder().encode(encoded).byteLength>65536)throw new PortalClientError(400,"INVALID_INPUT");
   const response=await fetcher((seminar?"/api/events/"+event.toLowerCase()+"/seminar":base)+suffix,{method:write?(seminar?"PUT":"POST"):"GET",credentials:"same-origin",cache:"no-store",redirect:"error",referrerPolicy:"no-referrer",signal:controller.signal,
    headers:write?{accept:"application/json","content-type":"application/json","x-budograph-portal":"1"}:{accept:"application/json"},...(encoded?{body:encoded}:{})});
   const reader=response.body?.getReader();let size=0;const chunks:Uint8Array[]=[];
   if(!reader)throw new PortalClientError(503,"OUTCOME_UNKNOWN",write);
   while(true){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>max){await reader.cancel();throw new PortalClientError(503,"OUTCOME_UNKNOWN",write);}chunks.push(value);}
   const bytes=new Uint8Array(size);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.length;}
   let value:unknown;try{value=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(bytes));}catch{throw new PortalClientError(503,"OUTCOME_UNKNOWN",write);}
   if(!response.ok){const code=(value as {code?:unknown})?.code;
    if(suffix==="/review-batches"&&response.status===409&&(value as {review?:unknown})?.review!==undefined){
     if(!["STALE_SELECTION","STALE_REVIEW","PREVIEW_EXPIRED"].includes(String(code)))throw new PortalClientError(503,"OUTCOME_UNKNOWN",true);
     throw new ReviewNotAppliedError(String(code),verifiedNonapplication((value as {review:unknown}).review,body as ReviewIntent));
    }
    throw new PortalClientError(response.status,typeof code==="string"&&/^[A-Z_]{1,64}$/.test(code)?code:"UNAVAILABLE",write&&response.status>=500,Number(response.headers.get("retry-after"))||null);}
   if(verify){
    if(!response.headers.get("content-type")?.toLowerCase().startsWith("application/json"))return invalidResponse(write);
    return verify(value as T,response.status);
   }
   return value as T;
  }catch(e){if(e instanceof PortalClientError)throw e;throw new PortalClientError(0,"CONNECTION_LOST",write);}
  finally{clearTimeout(timer);}
 }
 return {
  publicationState:()=>request<PublicationState>("/publication-state",undefined,16384,false,(s,status)=>{
   if(status!==200||!exactFields(s,"head status")||!validHead(s.head)||
     !(s.head.state===s.status||s.head.state==="ACTIVE"&&s.status==="STALE"))return invalidResponse();
   return s;
  }),
  publicationPreview:()=>request<SignedPreview>("/publication-previews",{},16384,false,
   (p,status)=>status===200?verifyPreview(p):invalidResponse()),
  publicationCommand:(cmd:PublicationCommand,p:PublicationPointer)=>{
   if(!identity(cmd.operationKey)||cmd.operationKey!==p.operationKey||cmd.action!==p.action||cmd.confirmed!==true||
    !(cmd.action==="PUBLISH"?exactFields(cmd,"action operationKey token confirmed")&&validToken(cmd.token):
     cmd.action==="SUSPEND"&&exactFields(cmd,"action operationKey versionId epoch revision reason confirmed")&&
     identity(cmd.versionId)&&cmd.versionId===p.versionId&&cmd.revision===p.revision&&cmd.epoch===p.epoch-1&&
     suspensionReasons.includes(cmd.reason)))throw new PortalClientError(400,"INVALID_INPUT");
   return request<PublicationReceipt>("/publication-commands",cmd,16384,false,(r,status)=>verifiedReceipt(r,status,p));
  },
  publicationReceipt:(p:PublicationPointer)=>request<PublicationReceipt>("/publication-commands/"+id(p.operationKey),
   undefined,16384,false,(r,status)=>verifiedReceipt(r,status,p)),
  state:()=>request<OperationalState>("/lifecycle-state"),
  project:(choice:Choice|null)=>request<Projection>(choice?"/lifecycle-previews":"/participation-previews",choice??{}),
  decide:(operationKey:string,token:string,cutover:boolean,conflictedRemovalApproved:boolean)=>cutover
   ?request<OperationalReceipt>("/participation-cutovers",{operationKey,token,rosterCompleteAcknowledged:true,discrepanciesAcknowledged:true})
   :request<OperationalReceipt>("/lifecycle-commands",{operationKey,token,approved:true,conflictedRemovalApproved}),
  recover:(key:string,cutover:boolean)=>request<OperationalReceipt>((cutover?"/participation-cutovers/":"/lifecycle-commands/")+id(key)),
  resources:()=>request<Resources>("",undefined,2097152,true),
  restore:({item,revision,action}:Repair,operationKey:string)=>{
   const pool="equipmentType" in item;
   const entity=pool?{label:item.label,equipmentType:item.equipmentType,totalUnits:item.totalUnits,unavailableUnits:item.unavailableUnits}:
    {title:item.title,practiceType:item.practiceType,startLocal:item.startLocal,endLocal:item.endLocal,instructorId:item.instructorId,
     groupIds:item.groupIds,zoneId:item.zoneId,equipment:item.equipment,assignmentConfirmed:item.assignmentConfirmed};
   return request<OperationalReceipt>("/entities/"+(pool?"equipmentPools":"sessions")+"/"+id(item.id),
    {expectedRevision:revision,entity,restoration:{action,operationKey}},65536,true);
  },
  queue:(filter:ManagementFilter,limit=25,cursor:string|null=null)=>{const q=new URLSearchParams(Object.entries(filter).filter(([,v])=>v!==null).map(([k,v])=>[k,String(v)]));q.set("limit",String(limit));if(cursor)q.set("cursor",cursor);return request<Queue>("/requests?"+q);},
  detail:(requestId:string,revision?:number,historyCursor?:number)=>{const q=new URLSearchParams();if(revision!==undefined)q.set("revision",String(revision));if(historyCursor!==undefined)q.set("historyCursor",String(historyCursor));return request<Detail>("/requests/"+id(requestId)+(q.size?"?"+q:""));},
  preview:(action:ReviewAction,selection:Selection,assignments:Assignment[])=>request<Preview>("/review-previews",{action,selection,assignments},262144),
  review:(intent:ReviewIntent)=>request<BatchReceipt>("/review-batches",intent),
  receipt:(key:string)=>request<BatchReceipt>("/review-batches/"+id(key)),
 };
}
