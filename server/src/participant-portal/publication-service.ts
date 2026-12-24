// SPDX-License-Identifier: GPL-3.0-only
import { timingSafeEqual } from "node:crypto";
import type { AuthenticatedUser } from "../auth/session.ts";
import { TransactionOutcomeUnknownError, type TransactionPool } from "../db/transaction.ts";
import { requireOperational } from "./eligibility.ts";
import { createPortalRepository } from "./repository.ts";
import type { HostedPortal } from "./hosted.ts";
import { privateIdentifier } from "../operations/crypto.ts";
import { credentialDigest } from "./access.ts";
import { boundedDto, businessId, PortalError, record, revision } from "./contracts.ts";
import { nativeHash } from "./native-validation.ts";
import { projectPersonalSchedule, type PersonalSchedule } from "./personal-schedule.ts";
import { checkPublicationHead, fitsPublicationLimit, preparePublication, publicationLimits,
  type PublicationBasis, type PublicationCandidate, type PublicationHead } from "./publication.ts";
import { createPublicationRepository, type PreviewFacts, type PublicationActor,
  type PublicationFacts, type Receipt } from "./publication-repository.ts";
import type { PortalControls } from "./rate-controls.ts";
import { canonicalJson } from "./validation.ts";

// v1 binds the accepted deterministic distribution and v8 SQL/projection contract.
// Change identity whenever the projection, native semantics or encoding changes.
const engineDigest = nativeHash(["publication-v1","v8/25","R01-R09",
  "13d288a6b8bcf90642b4c7d2749c4cb6c569f4158bfa5220dd7407b341cfd345"]);
const unavailable = () => new PortalError(503,"CONTROLS_UNAVAILABLE");
const invalid = () => new PortalError(403,"INVALID_PREVIEW");

function actor(user:AuthenticatedUser): PublicationActor {
  if (!user?.id || !user.sessionId) throw new PortalError(401,"ACCESS_UNAVAILABLE");
  return { userId:user.id, sessionId:user.sessionId };
}

function basis(eventId:string, facts:PublicationFacts): PublicationBasis {
  const { nativeGate, rootMeta } = facts.source;
  // PostgreSQL timestamptz JSON uses an offset and may include microseconds.
  for (const meta of rootMeta) {
    if (meta.privacyExpiresAt !== null) meta.privacyExpiresAt = new Date(meta.privacyExpiresAt).toISOString();
  }
  return { eventId, contractId:nativeGate.contract_id, evaluationId:nativeGate.evaluation_id,
    currentSqlBasisDigest:facts.basisDigest, engineDigest };
}

function build(event:string, facts:PreviewFacts) {
  const result = preparePublication(facts.source,{ organizer:facts.organizer, head:facts.head, basis:basis(event,facts) });
  if (!result.ok) throw new PortalError(409,result.reason);
  return result.candidate;
}
function outward(value:Receipt,key:string) {
  if (value.outcome === "UNKNOWN") return { outcome:"UNKNOWN" as const, operationKey:key };
  if (value.outcome !== "COMMITTED" || value.operationKey !== key) throw unavailable();
  const e = value.effect;
  if (!e || !((e.action==="PUBLISH" && e.state==="ACTIVE") || (e.action==="SUSPEND" && e.state==="SUSPENDED")))
    throw unavailable();
  return { outcome:"COMMITTED" as const, operationKey:key, effect:{
    action:e.action, state:e.state, revision:revision(e.revision), epoch:revision(e.epoch), versionId:businessId(e.versionId),
  } };
}

function publicHead(head:PublicationHead) {
  return head.state === "NONE" ? { state:head.state, epoch:0, revision:0 } : {
    state:head.state, epoch:head.epoch, revision:head.revision, versionId:head.versionId, changedAt:head.changedAt,
  };
}

export function createPublicationService(pool:TransactionPool,controls:PortalControls,hmacKey:string,hosted?:HostedPortal) {
  const repo = createPublicationRepository(pool);
  const mac = (payload:string) => privateIdentifier(hmacKey,"portal-publication-preview-v1",hosted?hosted.binding+":"+payload:payload);
  function binding(event:string, who:PublicationActor) {
    return privateIdentifier(hmacKey,"portal-publication-session-v1",canonicalJson([event,who.userId,who.sessionId]));
  }
  function manifest(event:string, who:PublicationActor, c:PublicationCandidate) {
    return { format:1, intent:"PUBLISH", event, session:binding(event,who), issuedAt:c.issuedAt, expiresAt:c.expiresAt,
      engineDigest, headDigest:nativeHash(c.head), readSetDigest:nativeHash(c.readSet), candidateDigest:nativeHash(c) };
  }
  function verify(token:string,event:string,who:PublicationActor,now:string) {
    const [payload,signature,...extra] = token.split(".");
    if (!payload || !signature || extra.length || !/^[a-zA-Z0-9_-]+$/.test(payload) || !/^[a-f0-9]{64}$/.test(signature) ||
      !timingSafeEqual(Buffer.from(signature,"hex"),Buffer.from(mac(payload),"hex"))) throw invalid();
    let m: ReturnType<typeof manifest>;
    try { m=JSON.parse(Buffer.from(payload,"base64url").toString("utf8")); } catch { throw invalid(); }
    if (!m || m.intent!=="PUBLISH" || m.format!==1 || m.event!==event || m.session!==binding(event,who) ||
      Buffer.from(canonicalJson(m)).toString("base64url")!==payload) throw invalid();
    const issued = Date.parse(m.issuedAt), at = Date.parse(now), expires = Date.parse(m.expiresAt);
    if (!Number.isFinite(at) || expires-issued!==publicationLimits.previewMs || at<issued || at>=expires)
      throw new PortalError(409,"PREVIEW_EXPIRED");
    return m;
  }

  async function state(user:AuthenticatedUser,eventInput:unknown) {
    const event=businessId(eventInput), who=actor(user);
    await controls.organizerRead(event);
    return repo.organizer(event,who,async ctx => {
      const {head,fresh}=await ctx.state();
      checkPublicationHead(head,event);
      return { head:publicHead(head), status:head.state==="ACTIVE" && fresh!==true ? "STALE" : head.state };
    });
  }
  async function preview(user:AuthenticatedUser,eventInput:unknown,input:unknown) {
    const event=businessId(eventInput), who=actor(user);
    record(input,[]); await controls.organizerPreview(event,who.userId);
    return repo.organizer(event,who,async ctx => {
      const facts=await ctx.preview();
      if(hosted)requireOperational(facts.source.portal.config);
      const c=build(event,facts);
      const payload=Buffer.from(canonicalJson(manifest(event,who,c))).toString("base64url");
      return boundedDto({ token:payload+"."+mac(payload), expiresAt:c.expiresAt, head:publicHead(c.head),
        nextRevision:c.head.revision+1, nativeValidation:c.nativeValidation, actualAttendance:c.actualAttendance,
        programRevision:c.readSet.stamp.programRevision, attendanceEpoch:c.readSet.stamp.attendanceEpoch,
        contentDigest:c.readSet.contentDigest, sourceDigest:c.readSet.sourceDigest, timeZone:c.content.timeZone,
        participants:c.content.assignments.length, edges:c.content.assignments.reduce((n,a)=>n+a.sessionIds.length,0),
        sessions:c.content.sessions.map(s=>({ ...s, count:c.content.assignments.filter(a=>a.sessionIds.includes(s.id)).length })) });
    });
  }
  async function receipt(user:AuthenticatedUser,eventInput:unknown,keyInput:unknown) {
    const event=businessId(eventInput), key=businessId(keyInput), who=actor(user);
    await controls.organizerRead(event);
    return repo.organizer(event,who,async ctx=>outward(await ctx.receipt(key),key));
  }
  async function command(user:AuthenticatedUser,eventInput:unknown,input:unknown) {
    const event=businessId(eventInput),who=actor(user);
    const common=["operationKey","action","confirmed"];
    const body=record(input,[...common,"token","versionId","epoch","revision","reason"],common);
    const key=businessId(body.operationKey),action=body.action;
    if (action!=="PUBLISH" && action!=="SUSPEND") throw new PortalError(400,"INVALID_INPUT");
    record(input,action==="PUBLISH"?[...common,"token"]:[...common,"versionId","epoch","revision","reason"]);
    const fingerprint=nativeHash(["publication-operation-v1",event,who.userId,body]);
    await controls.organizerReviewWrite(event,who.userId,!!hosted && action==="SUSPEND");
    try {
      return await repo.organizer(event,who,async ctx=>{
        const prior=await ctx.receipt(key);
        if (prior.outcome==="COMMITTED") {
          if (prior.fingerprint!==fingerprint) throw new PortalError(409,"IDEMPOTENCY_CONFLICT");
          return outward(prior,key);
        }
        if (body.confirmed!==true) throw new PortalError(409,"EXPLICIT_APPROVAL_REQUIRED");
        if (action==="SUSPEND") {
          if (typeof body.reason!=="string" || !["SAFETY","SCHEDULE_ERROR","EMERGENCY"].includes(body.reason))
            throw new PortalError(400,"INVALID_INPUT");
          const {head}=await ctx.state();
          if (head.state!=="ACTIVE" || head.versionId!==businessId(body.versionId) ||
            head.epoch!==revision(body.epoch) || head.revision!==revision(body.revision))
            throw new PortalError(409,"STALE_SOURCE");
          return outward(await ctx.commit(key,fingerprint,action,head,body.reason,null),key);
        }
        if (typeof body.token!=="string" || body.token.length>4096) throw invalid();
        const facts=await ctx.preview(), signed=verify(body.token,event,who,facts.source.now);
        if(hosted)requireOperational(facts.source.portal.config);
        const fresh=build(event,facts);
        const exact={ ...fresh, issuedAt:signed.issuedAt, expiresAt:signed.expiresAt };
        if (canonicalJson(manifest(event,who,exact))!==canonicalJson(signed) || !fitsPublicationLimit("candidateBytes",exact))
          throw new PortalError(409,"STALE_SOURCE");
        return outward(await ctx.commit(key,fingerprint,action,exact.head,null,exact),key);
      });
    } catch (error) {
      if (error instanceof TransactionOutcomeUnknownError) return {outcome:"UNKNOWN" as const,operationKey:key};
      throw error;
    }
  }
  async function schedule(eventInput:unknown,secret:unknown): Promise<PersonalSchedule> {
    const event=businessId(eventInput),hash=(hosted?.digest??credentialDigest)("SESSION",event,secret);
    // A forged session must not allocate an arbitrary durable quota key.
    const session=hosted ? await createPortalRepository(pool).call<{sessionId:string}>("self",[event,hash],false) : null;
    await controls.read(event,session?.sessionId??hash);
    const facts=await repo.own(event,hash);
    if ("hidden" in facts) {
      if (facts.hidden==="NO_PUBLICATION") return {state:facts.hidden,action:"REFRESH"};
      if (facts.hidden==="WITHDRAWAL_PENDING") return {state:facts.hidden,action:"NONE"};
      return {state:facts.hidden==="SUSPENDED"?"SUSPENDED":"STALE",action:"CONTACT_ORGANIZER"};
    }
    const result=projectPersonalSchedule({ ...facts, basis:basis(event,facts) });
    return boundedDto(result);
  }
  return { state,preview,receipt,command,schedule };
}
