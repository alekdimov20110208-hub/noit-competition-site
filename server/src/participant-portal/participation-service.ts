// SPDX-License-Identifier: GPL-3.0-only
import { createHash,timingSafeEqual } from "node:crypto";
import type { TransactionPool } from "../db/transaction.ts";
import type { AuthenticatedUser } from "../auth/session.ts";
import { requireOperational } from "./eligibility.ts";
import type { HostedPortal } from "./hosted.ts";
import { privateIdentifier } from "../operations/crypto.ts";
import { PortalError,record,businessId,boundedDto } from "./contracts.ts";
import { PortalDomainError } from "./model.ts";
import { canonicalJson } from "./validation.ts";
import { createPortalRepository } from "./repository.ts";
import { createPortalControls } from "./rate-controls.ts";
import { createParticipationRepository,type ParticipationReceipt } from "./participation-repository.ts";
import { prepareParticipation,type ParticipationSource } from "./native-validation.ts";

interface Manifest {v:1;e:string;u:string;m:string;d:string;i:number;x:number}
function outward(r:ParticipationReceipt) {
  if(r.outcome==="UNKNOWN")return {outcome:"UNKNOWN" as const};
  const e=r.effect;
  if(r.outcome!=="COMMITTED" || !r.operationKey || !e || !Number.isSafeInteger(e.active) || e.active<1 || e.active>60 ||
      !Array.isArray(e.counts) || e.counts.length<1 || e.counts.length>2 ||
      e.counts.some(c=>!Number.isSafeInteger(c.count) || c.count<0 || c.count>60) ||
      !Number.isSafeInteger(e.uniqueEdges) || e.uniqueEdges<0 || e.uniqueEdges>360 ||
      !Number.isSafeInteger(e.programRevision) || !Number.isSafeInteger(e.attendanceEpoch) || !/^[a-f0-9]{64}$/.test(e.sourceDigest))
    throw new PortalError(503,"CONTROLS_UNAVAILABLE");
  businessId(r.operationKey);e.counts.forEach(c=>businessId(c.groupId));
  return boundedDto({outcome:"COMMITTED" as const,operationKey:r.operationKey,effect:e});
}
export function createParticipationService(pool:TransactionPool,options:{hmacKey:string;trustedNetwork:boolean;hosted?:HostedPortal}) {
  const repo=createParticipationRepository(pool),sourceRepo=createPortalRepository(pool);
  const controls=createPortalControls(sourceRepo,options.hmacKey,options.trustedNetwork);
  const sign=(payload:string)=>privateIdentifier(options.hmacKey,"participant-cutover-preview-v1",options.hosted?options.hosted.binding+":"+payload:payload);
  const fingerprint=(v:unknown)=>createHash("sha256").update(canonicalJson(v)).digest("hex");
  async function principal(user:AuthenticatedUser,eventInput:unknown){
    if(!user?.id)throw new PortalError(401,"ACCESS_UNAVAILABLE");
    const event=businessId(eventInput),source=await sourceRepo.source(event,user.id);
    if(!source || source.event.archived)throw new PortalError(403,"ORGANIZER_REQUIRED");
    return {event,actor:user.id};
  }
  function prepare(source:ParticipationSource){
    if(options.hosted)requireOperational(source.portal.config);
    try{return prepareParticipation(source);}
    catch(e){
      if(e instanceof PortalError)throw e;
      if(e instanceof PortalDomainError)throw new PortalError(409,e.code);
      throw new PortalError(409,"NATIVE_INPUT_UNAVAILABLE");
    }
  }
  function decode(token:unknown):Manifest {
    if(typeof token!=="string" || token.length>4096)throw new PortalError(400,"INVALID_PREVIEW");
    const [p,mac,...rest]=token.split(".");
    if(rest.length || !p || !/^[A-Za-z0-9_-]+$/.test(p) || !mac || !/^[a-f0-9]{64}$/.test(mac) ||
        !timingSafeEqual(Buffer.from(mac,"hex"),Buffer.from(sign(p),"hex")))throw new PortalError(403,"INVALID_PREVIEW");
    const bytes=Buffer.from(p,"base64url");if(bytes.toString("base64url")!==p)throw new PortalError(403,"INVALID_PREVIEW");
    let value:unknown;try{value=JSON.parse(bytes.toString("utf8"));}catch{throw new PortalError(403,"INVALID_PREVIEW");}
    const m=record(value,["v","e","u","m","d","i","x"]);
    if(m.v!==1 || typeof m.u!=="string" || m.u.length<1 || m.u.length>200 || typeof m.d!=="string" || !/^[a-f0-9]{64}$/.test(m.d) ||
        !Number.isSafeInteger(m.i) || !Number.isSafeInteger(m.x) || (m.x as number)-(m.i as number)!==300000)
      throw new PortalError(403,"INVALID_PREVIEW");
    return {v:1,e:businessId(m.e),u:m.u,m:businessId(m.m),d:m.d,i:m.i as number,x:m.x as number};
  }
  async function preview(user:AuthenticatedUser,eventInput:unknown,input:unknown){
    const {event,actor}=await principal(user,eventInput);record(input,[]);
    await controls.organizerPreview(event,actor);
    return repo.transaction(event,actor,async ctx=>{
      const source=await ctx.source(),candidate=prepare(source),issued=Date.parse(source.now);
      if(!Number.isSafeInteger(issued) || !/^[a-f0-9]{64}$/.test(source.digest))throw new PortalError(503,"CONTROLS_UNAVAILABLE");
      const m:Manifest={v:1,e:event,u:actor,m:source.memberId,d:source.digest,i:issued,x:issued+300000};
      const payload=Buffer.from(JSON.stringify(m)).toString("base64url");
      return boundedDto({...candidate.summary,acceptable:candidate.acceptable,expiresAt:new Date(m.x).toISOString(),
        token:payload+"."+sign(payload),requiredAcknowledgements:["rosterCompleteAcknowledged","discrepanciesAcknowledged"]});
    });
  }
  async function cutover(user:AuthenticatedUser,eventInput:unknown,input:unknown){
    const {event,actor}=await principal(user,eventInput),b=record(input,["operationKey","token","rosterCompleteAcknowledged","discrepanciesAcknowledged"]),key=businessId(b.operationKey);
    if(typeof b.token!=="string" || b.token.length>4096 || typeof b.rosterCompleteAcknowledged!=="boolean" || typeof b.discrepanciesAcknowledged!=="boolean")
      throw new PortalError(400,"INVALID_INPUT");
    const intent=fingerprint(["participant-cutover-operation-v1",event,actor,b]);
    await controls.organizerReviewWrite(event,actor);
    return repo.transaction(event,actor,async ctx=>{
      const prior=await ctx.receipt(key);
      if(prior.outcome==="COMMITTED"){
        if(prior.intentFingerprint!==intent)throw new PortalError(409,"IDEMPOTENCY_CONFLICT");return outward(prior);
      }
      const m=decode(b.token);
      if(m.e!==event || m.u!==actor)throw new PortalError(403,"INVALID_PREVIEW");
      if(!b.rosterCompleteAcknowledged || !b.discrepanciesAcknowledged)throw new PortalError(409,"RECONCILIATION_REQUIRED");
      const source=await ctx.source(),now=Date.parse(source.now);
      if(m.m!==source.memberId)throw new PortalError(403,"INVALID_PREVIEW");
      if(!Number.isSafeInteger(now) || now<m.i || now>=m.x)throw new PortalError(409,"PREVIEW_EXPIRED");
      if(source.digest!==m.d)throw new PortalError(409,"STALE_SOURCE");
      const candidate=prepare(source);
      if(!candidate.acceptable)throw new PortalError(409,candidate.validation.outcome==="conflict"?"NATIVE_CONFLICT":"NATIVE_INPUT_UNAVAILABLE");
      return outward(await ctx.execute(key,intent,source.digest,candidate.projection.groupCounts,true,true));
    });
  }
  async function receipt(user:AuthenticatedUser,eventInput:unknown,keyInput:unknown){
    const {event,actor}=await principal(user,eventInput),key=businessId(keyInput);await controls.organizerRead(event);
    return repo.transaction(event,actor,async ctx=>outward(await ctx.receipt(key)));
  }
  return {preview,cutover,receipt};
}
