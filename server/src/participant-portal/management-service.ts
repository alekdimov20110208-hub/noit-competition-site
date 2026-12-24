// SPDX-License-Identifier: GPL-3.0-only
import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import type { TransactionPool } from "../db/transaction.ts";
import type { AuthenticatedUser } from "../auth/session.ts";
import type { HostedPortal } from "./hosted.ts";
import { privateIdentifier } from "../operations/crypto.ts";
import { createPortalRepository } from "./repository.ts";
import { createPortalControls } from "./rate-controls.ts";
import type { LifecycleSource } from "./native-validation.ts";
import type { ManagementSnapshot } from "./management.ts";
import { createManagementRepository, type ReviewReceipt, type ReviewBatchItem } from "./management-repository.ts";
import { PortalError, ReviewNotAppliedError, record, businessId, revision, admit } from "./contracts.ts";
import { canonicalJson, choice, integer, text } from "./validation.ts";
import { defaultManagementFilter, managementOverview, filteredCandidates, selectionFacts, publicManagementRow,
  withAssignment, blockers, reviewSelectionBlockers, type ReviewBlocker, type ReviewAction, type ManagementFilter, type ExactSelection, type AssignmentChoice } from "./management.ts";

type Ref = [string,number,number,string];
type SelectionChoice = [string,string | null,string | null,boolean];
interface PreviewManifest {
  p: "portal-management-preview-v1"; e: string; m: string; u: string; a: ReviewAction;
  i: number; x: number; mode: "EXPLICIT" | "FILTERED"; q: ManagementFilter | null;
  refs: Ref[]; membership: string[] | null; choices: SelectionChoice[];
}
const filterKeys = ["search","clubId","groupId","workflow","attention","sort","direction"] as const;
const hash = (value: unknown) => createHash("sha256").update(canonicalJson(value)).digest("hex");
function sized<T>(value: T, max = 65536): T {
  if (Buffer.byteLength(JSON.stringify(value),"utf8") > max) throw new PortalError(503,"CONTROLS_UNAVAILABLE");
  return value;
}
function filter(input: unknown): ManagementFilter {
  const b = record(input,filterKeys,[]), d = defaultManagementFilter;
  return admit(() => ({
    search: b.search === undefined || (typeof b.search === "string" && b.search.trim() === "") ? "" : text(typeof b.search === "string" ? b.search.normalize("NFC").trim() : b.search,120,"$search",480),
    clubId: b.clubId === undefined || b.clubId === null ? null : businessId(b.clubId),
    groupId: b.groupId === undefined || b.groupId === null ? null : businessId(b.groupId),
    workflow: b.workflow === undefined ? d.workflow : choice(b.workflow,["ALL","PENDING","READY_FOR_CUTOVER","CLOSED"] as const,"$workflow"),
    attention: b.attention === undefined ? d.attention : choice(b.attention,["ALL","READY","ATTENTION","DUPLICATES"] as const,"$attention"),
    sort: b.sort === undefined ? d.sort : choice(b.sort,["submitted","name","club","group","status"] as const,"$sort"),
    direction: b.direction === undefined ? d.direction : choice(b.direction,["asc","desc"] as const,"$direction"),
  }));
}
const action = (v: unknown): ReviewAction => admit(() => choice(v,["PREPARE","REJECT"] as const,"$action"));
const list = (v: unknown, max = 120): unknown[] => {
  if (!Array.isArray(v) || v.length > max) throw new PortalError(400,"INVALID_INPUT"); return v;
};
const ids = (v: unknown) => {
  const a = list(v).map(businessId);if (new Set(a).size !== a.length) throw new PortalError(400,"INVALID_INPUT");return a.sort();
};
function selected(input: unknown): ExactSelection {
  const s = record(input,["mode","items","filter","matchingIds"]);
  const items = list(s.items).map(v => {const r = record(v,["id","version","revision"]);return {
    id:businessId(r.id),version:revision(r.version),revision:admit(() => integer(r.revision,1,32,"$revision"))};});
  if (s.mode === "EXPLICIT" && s.filter === null && s.matchingIds === null) return {mode:"EXPLICIT",items,filter:null,matchingIds:null};
  if (s.mode === "FILTERED") return {mode:"FILTERED",items,filter:filter(s.filter),matchingIds:ids(s.matchingIds)};
  throw new PortalError(400,"INVALID_INPUT");
}
function assignments(input: unknown): AssignmentChoice[] {
  const a = list(input).map(v => {const r = record(v,["id","groupId","distinctPersonAcknowledged"]);
    if (typeof r.distinctPersonAcknowledged !== "boolean") throw new PortalError(400,"INVALID_INPUT");
    return {id:businessId(r.id),groupId:r.groupId === null ? null : businessId(r.groupId),distinctPersonAcknowledged:r.distinctPersonAcknowledged};});
  if (new Set(a.map(x => x.id)).size !== a.length) throw new PortalError(400,"INVALID_INPUT");return a;
}
function outwardReceipt(r: ReviewReceipt) {
  if (r.outcome === "UNKNOWN") return { outcome: "UNKNOWN" as const };
  if (r.outcome !== "COMMITTED" || !r.operationKey || !r.effect || !r.results ||
      !Number.isInteger(r.effect.count) || r.effect.count < 1 || r.effect.count > 120 ||
      !["PREPARE","REJECT"].includes(r.effect.action) || r.results.length !== r.effect.count ||
      new Set(r.results.map(x=>x.requestId)).size !== r.results.length ||
      r.results.some(x=>x.action!==r.effect!.action || x.outcome!=="APPLIED" || !Number.isInteger(x.revision) ||
        x.revision<1 || x.revision>32 || !Number.isInteger(x.requestVersion) || x.requestVersion<1))
    throw new PortalError(503,"CONTROLS_UNAVAILABLE");
  businessId(r.operationKey); businessId(r.effect.batchId); r.results.forEach(x=>businessId(x.requestId));
  return sized({outcome:"COMMITTED" as const,operationKey:r.operationKey,effect:r.effect,results:r.results});
}

function operationalRows(snapshot: ManagementSnapshot, source: LifecycleSource) {
  if (source.event.id !== snapshot.eventId || source.memberId !== snapshot.memberId ||
      source.portal.config.attendanceMode !== "DERIVED" || source.portal.completeness !== "COMPLETE")
    throw new PortalError(409, "STALE_QUEUE");
  const items = snapshot.items.map(item => {
    const root = source.portal.requests.find(r => r.id === item.id);
    if (!root || root.eventId !== snapshot.eventId || root.version !== item.version)
      throw new PortalError(409, "STALE_QUEUE");
    const person = source.portal.people.find(p => p.primaryRequestId === root.id &&
      p.eventId === root.eventId && p.id === root.canonicalPersonId && p.acceptedRequestId === root.id);
    const pending = root.revisions.find(r => r.revision === root.pendingRevision);
    const accepted = root.revisions.find(r => r.revision === person?.acceptedRevision);
    const visible = !item.reasons.includes("ACCESS_EXPIRED") &&
      source.rootMeta.find(m => m.id === root.id)?.accessExpired === false;
    // Withdrawal has no declaration. Retain the accepted identity, including after
    // a rejected correction. Never project the primary person's details on a duplicate.
    const current = person?.status === "ACTIVE" && pending?.kind !== "CORRECTION";
    return {
      ...item, declaration: !visible ? null : current ? accepted?.declaration ?? null : item.declaration,
      groupId: current ? person.groupId : item.groupId,
      lifecycle: {
        pendingKind: pending?.kind ?? null, lastDecision: root.lastDecision,
        acceptedRevision: person?.acceptedRevision ?? null, participationStatus: person?.status ?? null,
        acceptedGroupId: person?.groupId ?? null,
      },
    };
  });
  return { ...snapshot, items };
}

export function createParticipantManagementService(pool: TransactionPool, options: {hmacKey:string;trustedNetwork:boolean;hosted?:HostedPortal;now?:()=>number}) {
  const sourceRepo = createPortalRepository(pool), repo = createManagementRepository(pool);
  const controls = createPortalControls(sourceRepo,options.hmacKey,options.trustedNetwork), now = options.now ?? Date.now;
  const sign = (payload: string) => privateIdentifier(options.hmacKey,"participant-management-preview-v1",options.hosted?options.hosted.binding+":"+payload:payload);
  async function principal(user: AuthenticatedUser, eventInput: unknown) {
    if (!user?.id) throw new PortalError(401,"ACCESS_UNAVAILABLE");
    const event = businessId(eventInput), source = await sourceRepo.source(event,user.id);
    if (!source || source.event.archived) throw new PortalError(403,"ORGANIZER_REQUIRED");
    return {event,actor:user.id};
  }
  function decode(token: unknown): PreviewManifest {
    if (typeof token !== "string" || token.length > 60000) throw new PortalError(400,"INVALID_PREVIEW");
    const [payload,mac,...rest] = token.split(".");
    if (rest.length || !payload || !mac || !/^[A-Za-z0-9_-]+$/.test(payload) || !/^[a-f0-9]{64}$/.test(mac) ||
        !timingSafeEqual(Buffer.from(mac,"hex"),Buffer.from(sign(payload),"hex"))) throw new PortalError(403,"INVALID_PREVIEW");
    const bytes = Buffer.from(payload,"base64url"); if (bytes.toString("base64url") !== payload) throw new PortalError(403,"INVALID_PREVIEW");
    let value: unknown;try {value=JSON.parse(bytes.toString("utf8"));} catch {throw new PortalError(403,"INVALID_PREVIEW");}
    const m = record(value,["p","e","m","u","a","i","x","mode","q","refs","membership","choices"]);
    if (m.p !== "portal-management-preview-v1" || !Number.isSafeInteger(m.i) || !Number.isSafeInteger(m.x) ||
        (m.x as number)-(m.i as number)!==300000 || typeof m.u!=="string" || !m.u.length) throw new PortalError(403,"INVALID_PREVIEW");
    const refs = list(m.refs).map(v => {const a=list(v,4);if(a.length!==4 || typeof a[3]!=="string" || !/^[a-f0-9]{64}$/.test(a[3]))throw new PortalError(403,"INVALID_PREVIEW");
      return [businessId(a[0]),revision(a[1]),admit(()=>integer(a[2],1,32,"$revision")),a[3]] as Ref;});
    const choices = list(m.choices).map(v => {const a=list(v,4);if(a.length!==4 || typeof a[3]!=="boolean")throw new PortalError(403,"INVALID_PREVIEW");
      return [businessId(a[0]),a[1]===null?null:businessId(a[1]),a[2]===null?null:businessId(a[2]),a[3]] as SelectionChoice;});
    if (new Set(refs.map(x=>x[0])).size!==refs.length || new Set(choices.map(x=>x[0])).size!==choices.length || choices.some(x=>!refs.some(r=>r[0]===x[0]))) throw new PortalError(403,"INVALID_PREVIEW");
    if (m.mode!=="EXPLICIT" && m.mode!=="FILTERED")throw new PortalError(403,"INVALID_PREVIEW");
    if (m.mode==="EXPLICIT" && (m.q!==null || m.membership!==null))throw new PortalError(403,"INVALID_PREVIEW");
    return {p:m.p,e:businessId(m.e),m:businessId(m.m),u:m.u,a:action(m.a),i:m.i as number,x:m.x as number,mode:m.mode,
      q:m.mode==="FILTERED"?filter(m.q):null,refs,membership:m.mode==="FILTERED"?ids(m.membership):null,choices};
  }
  async function queue(user: AuthenticatedUser,eventInput: unknown,input: unknown) {
    const {event,actor}=await principal(user,eventInput), q=record(input,[...filterKeys,"limit","cursor"],[]);
    const f=filter(Object.fromEntries(filterKeys.filter(k=>q[k]!==undefined).map(k=>[k,q[k]])));
    const limit=q.limit===undefined?25:admit(()=>integer(typeof q.limit==="string" && /^\d{1,2}$/.test(q.limit)?Number(q.limit):q.limit,1,50,"$limit"));
    if(q.cursor!==undefined && (typeof q.cursor!=="string" || q.cursor.length>100))throw new PortalError(400,"INVALID_INPUT");
    await controls.organizerRead(event);
    return repo.withSnapshot(event,actor,async ctx=>{
      const source = await ctx.operationalQueue();
      const derived = source && operationalRows(ctx.snapshot, source);
      const s = derived ?? ctx.snapshot;
      const all=filteredCandidates(s,f), digest=hash(source ? [f,source.digest] : f).slice(0,16);let start=0;
      if(q.cursor){const [id,v,d,...extra]=(q.cursor as string).split(".");const at=all.findIndex(c=>c.id===id);
        if(extra.length || d!==digest || at<0 || String(all[at]!.version)!==v)throw new PortalError(409,"STALE_QUEUE");start=at+1;}
      const page=all.slice(start,start+limit),last=page.at(-1);
      const overview = managementOverview(s);
      if (derived) overview.declined = derived.items.filter(i => i.declaration &&
        i.workflow === "CLOSED" && i.lifecycle.lastDecision === "REJECTED" && !i.lifecycle.participationStatus).length;
      return sized({eventId:event,overview,groups:s.groups.map(g=>({id:g.id,label:g.label,clubId:g.clubId})),clubs:s.clubs.map(c=>({id:c.id,label:c.label})),
        ...(derived ? {attendanceMode:"DERIVED" as const} : {}),
        rows:page.map(c => ({...publicManagementRow(c), ...derived?.items.find(i => i.id === c.id)?.lifecycle})),total:all.length,start,limit,
        nextCursor:start+page.length<all.length && last?`${last.id}.${last.version}.${digest}`:null,
        matching:all.length<=120?all.map(c=>({id:c.id,version:c.version,revision:c.revision})):null,filter:f});
    });
  }
  async function detail(user: AuthenticatedUser,eventInput: unknown,requestInput: unknown,input: unknown): Promise<Record<string,unknown>&{decisions:unknown[];historyTotal:number;nextHistoryCursor:number|null}> {
    const {event,actor}=await principal(user,eventInput),id=businessId(requestInput),q=record(input,["revision","historyCursor"],[]);
    const n=(v:unknown,min:number,max:number)=>admit(()=>integer(typeof v==="string" && /^\d+$/.test(v)?Number(v):v,min,max,"$query"));
    const rev=q.revision===undefined?null:n(q.revision,1,32),offset=q.historyCursor===undefined?0:n(q.historyCursor,0,2147483646);
    await controls.organizerRead(event);
    return repo.withSnapshot(event,actor,async ctx=>{
      const d=await ctx.detail(id,rev), history=d.decisions as unknown[];
      return sized({...d,decisions:history.slice(offset,offset+50),historyTotal:history.length,nextHistoryCursor:offset+50<history.length?offset+50:null});
    });
  }
  async function preview(user: AuthenticatedUser,eventInput: unknown,input: unknown) {
    const {event,actor}=await principal(user,eventInput),b=record(input,["action","selection","assignments"]),kind=action(b.action),selection=selected(b.selection),choices=assignments(b.assignments);
    if(kind==="REJECT" && selection.items.length!==1)throw new PortalError(400,"INVALID_INPUT");
    if(choices.some(x=>!selection.items.some(r=>r.id===x.id)))throw new PortalError(400,"INVALID_INPUT");
    await controls.organizerPreview(event,actor);
    return repo.withSnapshot(event,actor,async ({snapshot:s})=>{
      const facts=selectionFacts(s,selection).sort((a,b)=>a.id.localeCompare(b.id));
      const projected=facts.map(c=>withAssignment(c,kind==="PREPARE"?choices.find(x=>x.id===c.id):undefined));
      const eligible=projected.filter(c=>blockers(c,kind).length===0),excluded=projected.filter(c=>blockers(c,kind).length>0);
      const issued=now(),manifest:PreviewManifest={p:"portal-management-preview-v1",e:event,m:s.memberId,u:actor,a:kind,i:issued,x:issued+300000,
        mode:selection.mode,q:selection.filter,refs:facts.map(c=>[c.id,c.version,c.revision!,c.fingerprint]),membership:selection.matchingIds,
        choices:eligible.map(c=>[c.id,c.groupId,kind==="PREPARE"?(c.preparedReview?.personId??randomUUID()):null,c.distinctPersonAcknowledged])};
      // Compact tuples keep the complete authenticated manifest within the64KiB body boundary.
      const payload=Buffer.from(JSON.stringify(manifest),"utf8").toString("base64url"),token=payload+"."+sign(payload);
      if(token.length>60000)throw new PortalError(503,"CONTROLS_UNAVAILABLE");
      const totals=new Map<string,{clubId:string;groupId:string|null;count:number}>();
      for(const c of eligible){const k=c.declaration!.clubId+":"+c.groupId;const t=totals.get(k)??{clubId:c.declaration!.clubId,groupId:c.groupId,count:0};t.count++;totals.set(k,t);}
      return sized({action:kind,selectionMode:selection.mode,selectedCount:facts.length,source:facts[0]!.source,included:eligible.map(c=>({...publicManagementRow(c),distinctPersonAcknowledged:c.distinctPersonAcknowledged})),
        excluded:excluded.map(c=>({id:c.id,name:c.declaration?.displayName??null,reasons:blockers(c,kind)})),totals:[...totals.values()],
        expiresAt:new Date(manifest.x).toISOString(),token,groups:s.groups.map(g=>({id:g.id,label:g.label})),clubs:s.clubs.map(c=>({id:c.id,label:c.label}))},262144);
    });
  }
  async function review(user: AuthenticatedUser,eventInput: unknown,input: unknown) {
    const {event,actor}=await principal(user,eventInput),b=record(input,["operationKey","token","approvedIds"]),key=businessId(b.operationKey),approved=ids(b.approvedIds);
    if(typeof b.token!=="string" || b.token.length>60000)throw new PortalError(400,"INVALID_INPUT");
    const fingerprint=hash(["participant-management-operation-v1",event,actor,b.token,approved]);
    await controls.organizerReviewWrite(event,actor);
    return repo.withSnapshot(event,actor,async ctx=>{
      const prior=await ctx.receipt(key);
      if(prior.outcome==="COMMITTED"){
        if(prior.intentFingerprint!==fingerprint)throw new PortalError(409,"IDEMPOTENCY_CONFLICT");return outwardReceipt(prior);
      }
      const m=decode(b.token);
      if(m.e!==event || m.m!==ctx.snapshot.memberId || m.u!==actor)throw new PortalError(403,"INVALID_PREVIEW");
      if(!m.choices.length || JSON.stringify(approved)!==JSON.stringify(m.choices.map(x=>x[0]).sort()) || (m.a==="REJECT" && m.choices.length!==1))throw new PortalError(400,"APPROVAL_MISMATCH");
      const notApplied=(code:"STALE_SELECTION"|"STALE_REVIEW"|"PREVIEW_EXPIRED",findings:{id:string;reasons:ReviewBlocker[]}[]):never=>{
        // Positive evidence: this authenticated attempt has not called execute.
        // The original receipt check above still takes precedence, including
        // committed same-key recovery after preview expiry.
        throw new ReviewNotAppliedError(code,sized({outcome:"NOT_APPLIED" as const,operationKey:key,action:m.a,
          results:m.choices.map(choice=>{const ref=m.refs.find(x=>x[0]===choice[0])!;return{requestId:ref[0],revision:ref[2],requestVersion:ref[1],outcome:"NOT_APPLIED" as const,reasons:findings.find(x=>x.id===ref[0])!.reasons};})}));
      };
      if(now()<m.i || now()>=m.x)notApplied("PREVIEW_EXPIRED",m.choices.map(c=>({id:c[0],reasons:["PREVIEW_EXPIRED"]})));
      const selection:ExactSelection=m.mode==="FILTERED"?{mode:m.mode,items:m.refs.map(r=>({id:r[0],version:r[1],revision:r[2]})),filter:m.q!,matchingIds:m.membership!}:
        {mode:"EXPLICIT",items:m.refs.map(r=>({id:r[0],version:r[1],revision:r[2]})),filter:null,matchingIds:null};
      const conflicts=reviewSelectionBlockers(ctx.snapshot,selection,new Map(m.refs.map(r=>[r[0],r[3]])),
        m.choices.map(c=>({id:c[0],groupId:c[1],distinctPersonAcknowledged:c[3]})),m.a);
      if(conflicts)notApplied(conflicts.some(x=>x.reasons.some(r=>["REQUEST_UNAVAILABLE","REVISION_CHANGED","REQUEST_CHANGED","FILTERED_MEMBERSHIP_CHANGED","BATCH_BLOCKED"].includes(r)))?"STALE_SELECTION":"STALE_REVIEW",conflicts);
      const facts=selectionFacts(ctx.snapshot,selection);
      if(facts.some(c=>c.fingerprint!==m.refs.find(r=>r[0]===c.id)![3]))throw new PortalError(409,"STALE_REVIEW");
      const projected=m.choices.map(c=>withAssignment(facts.find(x=>x.id===c[0])!,{id:c[0],groupId:c[1],distinctPersonAcknowledged:c[3]}));
      if(projected.some(c=>blockers(c,m.a).length))throw new PortalError(409,"STALE_REVIEW");
      const hashes=await ctx.hashes(projected);
      const items:ReviewBatchItem[]=m.choices.map(c=>({id:c[0],fingerprint:hashes.get(c[0])!,groupId:c[1],personId:c[2],distinctPersonAcknowledged:c[3]}));
      return outwardReceipt(await ctx.execute(key,fingerprint,m.a,items));
    });
  }
  async function receipt(user: AuthenticatedUser,eventInput: unknown,keyInput: unknown) {
    const {event,actor}=await principal(user,eventInput),key=businessId(keyInput);await controls.organizerRead(event);
    return repo.withSnapshot(event,actor,async ctx=>outwardReceipt(await ctx.receipt(key)));
  }
  return {queue,detail,preview,review,receipt};
}
