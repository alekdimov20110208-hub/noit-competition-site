// SPDX-License-Identifier: GPL-3.0-only
import { registrationKey, defaultPolicy } from "../events/registration-fields.ts";
import { portalCompatible } from "../seminar/operational.ts";
import type { Program } from "../seminar/model.ts";
import { randomUUID } from "node:crypto";
import {STAGING} from "../staging/target.ts";
import { currentContract, hostedNotice, type HostedPortal } from "./hosted.ts";
import {lockedSource,requireMinimalDeclaration,openingBlocker,supported} from "./eligibility.ts";
import {guardedPortalPool,portalTransaction} from "./transaction.ts";
import {safeDatabaseFailure} from "./repository.ts";
import { createParticipantManagementService } from "./management-service.ts";
import { createPublicationService } from "./publication-service.ts";
import { createLifecycleService } from "./lifecycle-service.ts";
import { createParticipationService } from "./participation-service.ts";
import type { TransactionPool } from "../db/transaction.ts";
import type { AuthenticatedUser } from "../auth/session.ts";
import { createPortalRepository } from "./repository.ts";
import {portalScopeSql} from "./repository.ts";
import { configuredPreview, normalizeConfiguration, normalizeDeclaration, programFacts } from "./public-config.ts";
import { parseRegistrationDeclaration } from "./validation.ts";
import { intakePolicy } from "./policy.ts";
import { createPortalControls } from "./rate-controls.ts";
import { credentialDigest, newPrivateSecret } from "./access.ts";
import { record, businessId, revision, availability, operationKind, operationFingerprint, boundedDto, PortalError, type AccessFact } from "./contracts.ts";

function registrationReady(program: Program) {
  const {groups,clubs,sessions}=program;
  return groups.length>=1 && groups.length<=intakePolicy.maxGroups && sessions.length>=1 && sessions.length<=intakePolicy.maxSessions &&
    groups.every(g=>g.compositionConfirmed && clubs.some(c=>c.id===g.clubId && c.confirmation==="confirmed") &&
      sessions.some(s=>s.groupIds.includes(g.id))) &&
    sessions.every(s=>s.groupIds.length && s.instructorId && s.zoneId);
}

export function createParticipantPortalService(database: TransactionPool, options: { publicAppUrl: string; hmacKey: string; trustedNetwork: boolean; hosted?:HostedPortal }) {
  const hosted = options.hosted;
  const pool = hosted ? guardedPortalPool(database,hosted.guard) : database;
  const origin = new URL(options.publicAppUrl);
  if (origin.protocol !== "https:" || (hosted ? STAGING.offline || origin.origin!==STAGING.origin : !["127.0.0.1", "localhost", "[::1]"].includes(origin.hostname)) || origin.origin !== options.publicAppUrl)
    throw new PortalError(503, "LOCAL_PORTAL_REQUIRED");
  const repo = createPortalRepository(pool), controls = createPortalControls(repo, options.hmacKey, options.trustedNetwork,!!hosted);
  // Navigation is only an authenticated membership hint. It returns neither
  // a registration nor a credential and never authorizes business operations.
  const navigationRepo = createPortalRepository(database);
  const digest = hosted?.digest ?? credentialDigest;
  const hash = (event: string, value: unknown) => digest("SESSION", event, value);
  const requireActor = (user: AuthenticatedUser) => {
    if (!user?.id) throw new PortalError(401, "ACCESS_UNAVAILABLE");
    return user.id;
  };
  async function access(event: string, secret: unknown): Promise<AccessFact> {
    return repo.call<AccessFact>("self", [event, hash(event, secret)], false);
  }
  const safeAccess = (a: AccessFact) => ({ requestId: a.requestId, requestVersion: a.requestVersion, workflow: a.workflow,
    latestRevision: a.latestRevision, sessionVersion: a.sessionVersion, codeVersion: a.codeVersion,
    expiresAt: a.expiresAt, absoluteExpiresAt: a.absoluteExpiresAt, accessState: "ACTIVE" as const,
    lastDecision: a.lastDecision ?? "NONE", canResubmit: a.canResubmit === true,
    ...(a.participationVersion===undefined?{}:{pendingRevision:a.pendingRevision??null,participationVersion:a.participationVersion,acceptedRevision:a.acceptedRevision??null,participationStatus:a.participationStatus??null}) });
  async function publicInformation(eventInput: unknown) {
    const event = businessId(eventInput);
    if(hosted){
      await controls.organizerRead(event);
    }
    const source=await repo.source(event);
    const state = source?.state;
    if (!source || source.event.archived || !state?.publicEntryEnabled || !state.publicInfo || !state.groupDisplay)
      throw new PortalError(404, "NOT_FOUND");
    const current = source.event, info = state.publicInfo, display = state.groupDisplay;
    if (hosted && state.config.availability==="CLOSED")
      return {availability:"CLOSED" as const,canStart:false,configVersion:state.config.version};
    if (state.sourceEventVersion !== current.version || state.sourceProgramRevision !== current.programRevision || !current.registrationAvailable)
      return { availability: "UNAVAILABLE" as const, canStart: false, ...(hosted?{configVersion:state.config.version}:{}) };
    return boundedDto({ eventId: event, ...info, availability: state.config.availability,
      configVersion: state.config.version, noticeVersion: state.config.version,
      ...(state.config.fieldPolicy.sport ? {profile:source.profile}:{}), block: state.config.block, fieldPolicy: state.config.fieldPolicy, groups: display.map(g => ({ ...g,
        clubId: current.program.groups.find(p => p.id === g.groupId)?.clubId ?? null })),
      ...(hosted?{permanent:true}:{}),
      canStart: state.config.availability === "OPEN" && (!hosted || Date.parse(state.config.block.endAt)>Date.now()) });
  }
  async function destinations(user:AuthenticatedUser) {
    const actor=requireActor(user);
    return portalTransaction(database,async tx=>{
      const rows=(await tx.query(`SELECT e.id FROM public.event e JOIN public.event_member m ON e.id=m.event_id
        JOIN public."user" u ON u.id=m.user_id JOIN public.seminar_program p ON p.event_id=e.id
        WHERE u.id=$1 AND e.archived_at IS NULL AND u.active AND m.active AND m.deactivated_at IS NULL
          AND m.access_role='ORGANIZER'
          AND ${portalScopeSql}
          ORDER BY e.id`,[actor])).rows as {id:string}[];
      return rows.map(row=>row.id);
    }).catch(safeDatabaseFailure);
  }
  async function navigation(user:AuthenticatedUser,eventInput:unknown){
    const source=await navigationRepo.source(businessId(eventInput),requireActor(user));
    if(!source || source.event.archived)throw new PortalError(403,"ORGANIZER_REQUIRED");
    return { ...(!source.state ? {reason:registrationReady(source.event.program)?"NOT_CONFIGURED" as const:"UNSUPPORTED_CONFIGURATION" as const}:
      {availability:source.state.config.availability}), historical: !!hosted && !!source.state && !currentContract(source.state.publicInfo?.noticeText) };
  }
  async function adminConfiguration(user: AuthenticatedUser, eventInput: unknown) {
    const actor = requireActor(user), event = businessId(eventInput);
    const {source,blocker,locked}=await portalTransaction(pool,async tx=>{
      const facts=await lockedSource(tx,repo,event,actor);
      const blocker=facts.source.state?await openingBlocker(tx,facts,!!hosted):null;
      const locked=!!facts.source.state && (facts.source.state.config.availability!=="CLOSED" ||
        !!(await tx.query("SELECT FROM public.portal_registration WHERE event_id=$1 LIMIT 1",[event])).rows.length);
      return {source:facts.source,blocker,locked};
    }).catch(safeDatabaseFailure);
    const { event: current } = source;
    const historical=!!hosted && !!source.state && !currentContract(source.state.publicInfo?.noticeText);
    if(hosted && !historical && source.state?.publicInfo){
      const info=source.state.publicInfo;
      info.noticeText=info.noticeText.slice(hostedNotice.length);
    }
    const key=registrationKey(source.profile);
    const ready=registrationReady(current.program);
    const modeGroups=current.program.groups.every(g=>!!g.mode);
    const defaults=key && ready && (!source.state || source.state.config.fieldPolicy.sport)
      ? defaultPolicy(key,current.program.sessions.map(s=>s.practiceType),modeGroups) : undefined;
    const groups = current.program.groups.slice(0,intakePolicy.maxGroups+1).map(g => ({ id: g.id, label: g.label, clubId: g.clubId,
      clubLabel: current.program.clubs.find(c => c.id === g.clubId)?.label ?? "", compositionConfirmed: g.compositionConfirmed,
      clubConfirmed: current.program.clubs.find(c => c.id === g.clubId)?.confirmation === "confirmed" }));
    return boundedDto({ eventId: event, eventName: current.name, startDate: current.startDate, endDate: current.endDate,
      timeZone: current.timeZone, eventVersion: current.version, programRevision: current.programRevision,
      groups, state: source.state, openingBlocker:blocker, profile:source.profile,ready,locked,modeGroups,defaults,
      ...(hosted?{permanent:true,historical}:{}), publicUrl: new URL("/register/" + event, origin).href });
  }
  async function configure(user: AuthenticatedUser, eventInput: unknown, input: unknown) {
    const actor = requireActor(user), event = businessId(eventInput);
    const b = record(input, ["expectedConfigVersion", "expectedEventVersion", "expectedProgramRevision", "config", "groupDisplay", "publicInfo", "operationKey"]);
    const expected = b.expectedConfigVersion === null ? null : revision(b.expectedConfigVersion);
    const ev = revision(b.expectedEventVersion), pr = revision(b.expectedProgramRevision), key = businessId(b.operationKey);
    const normalized = normalizeConfiguration(b.config, b.groupDisplay, b.publicInfo);
    // Closed legacy intake configurations remain readable locally. An
    // operational opening always needs the exact supported discipline.
    if (hosted && !supported(normalized.config,true))throw new PortalError(400,"UNSUPPORTED_CONFIGURATION");
    if (hosted) {
      const info = normalized.publicInput;
      // A server-owned format edition is recorded with each immutable
      // notice. The previous edition is checked under lock before every write.
      if (info.noticeText.startsWith(hostedNotice) || info.noticeText.length>2000-hostedNotice.length)
        throw new PortalError(400,"INVALID_INPUT");
      info.noticeText=hostedNotice+info.noticeText;
    }
    const intent = { expectedConfigVersion: expected, expectedEventVersion: ev, expectedProgramRevision: pr, ...normalized };
    const source = await repo.source(event, actor);
    if (!source || source.event.archived) throw new PortalError(403, "ORGANIZER_REQUIRED");
    // A portal key may remain unspecified. Explicit new keys must agree with
    // the chosen event. Never infer consent or admission from the profile.
    const keyBinding=registrationKey(source.profile);
    const sport=normalized.config.fieldPolicy.sport;
    if (sport ? (!keyBinding || normalized.config.disciplineKey!==keyBinding || sport.profileVersion!==source.profile?.version ||
        !registrationReady(source.event.program)) :
      ((keyBinding && keyBinding!=="aikido") || !portalCompatible(source.event.program) ||
        (normalized.config.disciplineKey!==null && normalized.config.disciplineKey!=="aikido")))
      throw new PortalError(409, "UNSUPPORTED_CONFIGURATION");
    let publicInfo: unknown = {};
    // A replay must reach the SQL receipt check before new-operation freshness checks.
    if ((source.state?.config.version ?? null) === expected && source.event.version === ev && source.event.programRevision === pr && (expected ?? 0)<2147483646)
      publicInfo = configuredPreview(source.event, normalized.config, normalized.groupDisplay, normalized.publicInput, (expected ?? 0)+1).publicInfo;
    return repo.call<{configVersion:number;availability:string;publicEntryEnabled:boolean;replayed:boolean}>("configure", [event, actor, expected, ev, pr, JSON.stringify(normalized.config), JSON.stringify(publicInfo),
      JSON.stringify(normalized.groupDisplay), key, operationFingerprint(event, actor, "CONFIGURE", intent)]);
  }
  async function setAvailability(user: AuthenticatedUser, eventInput: unknown, input: unknown) {
    const actor = requireActor(user), event = businessId(eventInput), b = record(input, ["expectedConfigVersion", "availability", "operationKey",...(hosted?["noticeApproved"]:[])],["expectedConfigVersion","availability","operationKey"]);
    if (hosted && b.availability==="OPEN" && b.noticeApproved!==true)
      throw new PortalError(409,"EXPLICIT_APPROVAL_REQUIRED");
    const intent = { expectedConfigVersion: revision(b.expectedConfigVersion), availability: availability(b.availability), ...(hosted && b.availability==="OPEN"?{noticeApproved:true}:{}) };
    return repo.call<{configVersion:number;availability:string;publicEntryEnabled:boolean;replayed:boolean}>("availability", [event, actor, intent.expectedConfigVersion, intent.availability, businessId(b.operationKey), operationFingerprint(event, actor, "AVAILABILITY", intent)],true,async tx=>{
      if(intent.availability==="CLOSED" || (intent.availability==="PAUSED" && !hosted))return;
      const facts=await lockedSource(tx,repo,event,actor);
      const state=facts.source.state;
      // Preserve idempotency. Only SQL can distinguish receipt replay from
      // stale input. It will never execute a command with an old version.
      if(state?.config.version!==intent.expectedConfigVersion)return;
      if(hosted && state.config.availability==="CLOSED" && intent.availability==="PAUSED")
        throw new PortalError(409,"REGISTRATION_CLOSED");
      if(hosted && state.config.availability==="CLOSED" && state.publicEntryEnabled){
        if(intent.availability!=="OPEN")throw new PortalError(409,"REGISTRATION_CLOSED");
        if(!user.sessionId)throw new PortalError(401,"ACCESS_UNAVAILABLE");
        if(state.config.attendanceMode==="DERIVED"){
          const row=(await tx.query("SELECT budograph_private.portal_publication_context($1,$2,$3,false)#>>'{head,state}' AS state",
              [event,actor,user.sessionId])).rows[0] as {state:string}|undefined;
          if(!row || !["NONE","SUSPENDED"].includes(row.state))throw new PortalError(409,"SUSPEND_BEFORE_REOPEN");
        }
      }
      if(intent.availability!=="OPEN")return;
      const denied=await openingBlocker(tx,facts,!!hosted);
      if(denied)throw new PortalError(409,denied);
    });
  }
  async function start(eventInput: unknown, input: unknown, ip: string) {
    const event = businessId(eventInput), b = record(input, hosted?["expectedConfigVersion","operationKey"]:["expectedConfigVersion"]), expected = revision(b.expectedConfigVersion);
    const requestId = hosted ? hosted.requestId(event,businessId(b.operationKey)) : randomUUID();
    await controls.start(event, ip);
    const code = newPrivateSecret(), secret = newPrivateSecret();
    let fact: AccessFact;
    try { fact = await repo.call<AccessFact>("start", [event, expected, requestId, randomUUID(), digest("CODE", event, code), randomUUID(), hash(event, secret)]); }
    catch (error) { if (error instanceof PortalError && error.statusCode === 401) throw new PortalError(404, "NOT_FOUND"); throw error; }
    return { body: { ...safeAccess(fact), privateCode: code }, sessionSecret: secret, cookieExpiresAt: fact.cookieExpiresAt };
  }
  async function exchange(eventInput: unknown, input: unknown, ip: string) {
    const event = businessId(eventInput), b = record(input, ["code"]);
    await controls.start(event, ip,"exchange");
    const codeHash = digest("CODE", event, b.code), secret = newPrivateSecret();
    const fact = await repo.call<AccessFact>("exchange", [event, codeHash, randomUUID(), hash(event, secret)]);
    return { body: safeAccess(fact), sessionSecret: secret, cookieExpiresAt: fact.cookieExpiresAt };
  }
  async function self(eventInput: unknown, secret: unknown) {
    const event = businessId(eventInput), a = await access(event, secret);
    await controls.read(event, a.sessionId);
    return boundedDto(safeAccess(a));
  }
  async function submit(eventInput: unknown, secret: unknown, input: unknown) {
    const event = businessId(eventInput), b = record(input, ["expectedRequestVersion", "expectedConfigVersion", "privateCodeSaved", "declaration", "operationKey"]);
    const a = await access(event, secret);
    const intent = { expectedRequestVersion: revision(b.expectedRequestVersion), expectedConfigVersion: revision(b.expectedConfigVersion),
      privateCodeSaved: b.privateCodeSaved, declaration: normalizeDeclaration(b.declaration) };
    if(hosted)requireMinimalDeclaration(intent.declaration);
    if (intent.privateCodeSaved !== true) throw new PortalError(400, "INVALID_INPUT");
    await controls.mutation(event, a.codeId);
    const source = await repo.source(event);
    if ((a.workflow === "DRAFT" || (a.workflow === "CLOSED" && a.lastDecision === "REJECTED")) && source?.state && source.state.config.version === intent.expectedConfigVersion &&
      source.state.sourceEventVersion === source.event.version && source.state.sourceProgramRevision === source.event.programRevision) {
      const parsed = parseRegistrationDeclaration(intent.declaration, source.state.config, intakePolicy, programFacts(source.event));
      if (!parsed.ok) throw new PortalError(400, parsed.error.code==="INCOMPATIBLE_GROUP"?"INCOMPATIBLE_GROUP":"INVALID_INPUT");
    }
    return repo.call<{requestId:string;revision:number;requestVersion:number;workflow:string;replayed:boolean}>("submit", [event, hash(event, secret), intent.expectedRequestVersion, intent.expectedConfigVersion,
      JSON.stringify(intent.declaration), true, businessId(b.operationKey), operationFingerprint(event, a.requestId, "INITIAL", intent)]);
  }
  async function change(eventInput: unknown, secret: unknown, input: unknown) {
    const event=businessId(eventInput),b=record(input,["kind","expectedRequestVersion","expectedConfigVersion","expectedParticipationVersion","declaration","operationKey"],["kind","expectedRequestVersion","expectedConfigVersion","expectedParticipationVersion","operationKey"]);
    if(b.kind!=="CORRECTION"&&b.kind!=="WITHDRAWAL")throw new PortalError(400,"INVALID_INPUT");
    if(b.kind==="WITHDRAWAL"&&b.declaration!==undefined&&b.declaration!==null)throw new PortalError(400,"INVALID_INPUT");
    const a=await access(event,secret),kind=b.kind,intent={kind,expectedRequestVersion:revision(b.expectedRequestVersion),expectedConfigVersion:revision(b.expectedConfigVersion),expectedParticipationVersion:revision(b.expectedParticipationVersion),declaration:kind==="CORRECTION"?normalizeDeclaration(b.declaration):null};
    await controls.mutation(event,a.codeId);
    if(hosted && intent.declaration)requireMinimalDeclaration(intent.declaration);
    // SQL reauthorizes this exact private root and checks the original receipt
    // before freshness. Current policy/reference admission is checked by SQL;
    // a stale notice never rewrites an earlier declaration on retry.
    return repo.call<{requestId:string;revision:number;requestVersion:number;workflow:string;replayed:boolean}>("change",[event,hash(event,secret),kind,intent.expectedRequestVersion,intent.expectedConfigVersion,intent.expectedParticipationVersion,intent.declaration===null?null:JSON.stringify(intent.declaration),businessId(b.operationKey),operationFingerprint(event,a.requestId,kind,intent)]);
  }
  async function refresh(eventInput: unknown, secret: unknown, input: unknown) {
    const event = businessId(eventInput), b = record(input, ["action", "expectedSessionVersion", "operationKey"]), a = await access(event, secret);
    if (b.action !== "REFRESH") throw new PortalError(400, "INVALID_INPUT");
    const intent = { action: "REFRESH", expectedSessionVersion: revision(b.expectedSessionVersion) };
    await controls.mutation(event, a.codeId);
    return repo.call<{sessionVersion:number;expiresAt:string;absoluteExpiresAt:string;replayed:boolean}>("refresh", [event, hash(event, secret), intent.expectedSessionVersion, businessId(b.operationKey), operationFingerprint(event, a.sessionId, "REFRESH", intent)]);
  }
  async function logout(eventInput: unknown, secret: unknown, input: unknown) {
    const event = businessId(eventInput), b = record(input, ["operationKey"]), key = businessId(b.operationKey);
    try {
      const a = await access(event, secret);await controls.mutation(event, a.codeId);
      await repo.call("logout", [event, hash(event, secret), key, operationFingerprint(event, a.sessionId, "LOGOUT", {})]);
    } catch (error) { if (!(error instanceof PortalError && error.statusCode === 401)) throw error; }
    return { loggedOut: true };
  }
  async function revoke(user: AuthenticatedUser, eventInput: unknown, requestInput: unknown, input: unknown) {
    const actor = requireActor(user), event = businessId(eventInput), requestId = businessId(requestInput), b = record(input, ["expectedCodeVersion", "operationKey"]);
    const intent = { requestId, expectedCodeVersion: revision(b.expectedCodeVersion) };
    return repo.call<{requestId:string;revoked:boolean;replayed:boolean}>("revoke", [event, actor, requestId, intent.expectedCodeVersion, businessId(b.operationKey), operationFingerprint(event, actor, "REVOKE_ACCESS", intent)]);
  }
  async function operation(eventInput: unknown, secret: unknown, user: AuthenticatedUser | null, kindInput: unknown, keyInput: unknown) {
    const event = businessId(eventInput), kind = operationKind(kindInput), key = businessId(keyInput);
    if (["CONFIGURE", "AVAILABILITY", "REVOKE_ACCESS"].includes(kind)) {
      if (!user) throw new PortalError(401, "ACCESS_UNAVAILABLE");
      await controls.organizerRead(event);
      return repo.call<{ outcome: "UNKNOWN" | "COMMITTED" }>("operation", [event, requireActor(user), null, kind, key], false);
    }
    const a = await access(event, secret);await controls.read(event, a.sessionId);
    return repo.call<{ outcome: "UNKNOWN" | "COMMITTED" }>("operation", [event, null, hash(event, secret), kind, key], false);
  }
  const management = createParticipantManagementService(pool,options);
  const participation = createParticipationService(pool,options);
  const lifecycle = createLifecycleService(pool,options);
  const publication = createPublicationService(pool,controls,options.hmacKey,hosted);
  return { publication, destinations, navigation, publicInformation, adminConfiguration, configure, setAvailability, start, exchange, self, submit, change, refresh, logout, revoke, operation, management, participation, lifecycle };
}
export type ParticipantPortalService = ReturnType<typeof createParticipantPortalService>;
