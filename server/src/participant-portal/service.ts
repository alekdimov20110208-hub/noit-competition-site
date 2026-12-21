// SPDX-License-Identifier: GPL-3.0-only
import { randomUUID } from "node:crypto";
import { createParticipantManagementService } from "./management-service.ts";
import { createPublicationService } from "./publication-service.ts";
import { createLifecycleService } from "./lifecycle-service.ts";
import { createParticipationService } from "./participation-service.ts";
import type { TransactionPool } from "../db/transaction.ts";
import type { AuthenticatedUser } from "../auth/session.ts";
import { createPortalRepository } from "./repository.ts";
import { configuredPreview, normalizeConfiguration, normalizeDeclaration, programFacts } from "./public-config.ts";
import { parseRegistrationDeclaration } from "./validation.ts";
import { intakePolicy } from "./policy.ts";
import { createPortalControls } from "./rate-controls.ts";
import { credentialDigest, newPrivateSecret } from "./access.ts";
import { record, businessId, revision, availability, operationKind, operationFingerprint, boundedDto, PortalError, type AccessFact } from "./contracts.ts";

export function createParticipantPortalService(pool: TransactionPool, options: { publicAppUrl: string; hmacKey: string; trustedNetwork: boolean }) {
  const origin = new URL(options.publicAppUrl);
  if (origin.protocol !== "https:" || !["127.0.0.1", "localhost", "[::1]"].includes(origin.hostname) || origin.origin !== options.publicAppUrl)
    throw new PortalError(503, "LOCAL_PORTAL_REQUIRED");
  const repo = createPortalRepository(pool), controls = createPortalControls(repo, options.hmacKey, options.trustedNetwork);
  const hash = (event: string, value: unknown) => credentialDigest("SESSION", event, value);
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
    const event = businessId(eventInput), source = await repo.source(event);
    const state = source?.state;
    if (!source || source.event.archived || !state?.publicEntryEnabled || !state.publicInfo || !state.groupDisplay)
      throw new PortalError(404, "NOT_FOUND");
    const current = source.event, info = state.publicInfo, display = state.groupDisplay;
    if (state.sourceEventVersion !== current.version || state.sourceProgramRevision !== current.programRevision || !current.registrationAvailable)
      return { availability: "UNAVAILABLE" as const, canStart: false };
    return boundedDto({ eventId: event, ...info, availability: state.config.availability,
      configVersion: state.config.version, noticeVersion: state.config.version,
      block: state.config.block, fieldPolicy: state.config.fieldPolicy, groups: display.map(g => ({ ...g,
        clubId: current.program.groups.find(p => p.id === g.groupId)?.clubId ?? null })),
      canStart: state.config.availability === "OPEN" });
  }
  async function adminConfiguration(user: AuthenticatedUser, eventInput: unknown) {
    const actor = requireActor(user), event = businessId(eventInput), source = await repo.source(event, actor);
    if (!source || source.event.archived) throw new PortalError(403, "ORGANIZER_REQUIRED");
    const { event: current } = source;
    const groups = current.program.groups.map(g => ({ id: g.id, label: g.label, clubId: g.clubId,
      clubLabel: current.program.clubs.find(c => c.id === g.clubId)?.label ?? "", compositionConfirmed: g.compositionConfirmed,
      clubConfirmed: current.program.clubs.find(c => c.id === g.clubId)?.confirmation === "confirmed" }));
    return boundedDto({ eventId: event, eventName: current.name, startDate: current.startDate, endDate: current.endDate,
      timeZone: current.timeZone, eventVersion: current.version, programRevision: current.programRevision,
      groups, state: source.state, publicUrl: new URL("/register/" + event, origin).href });
  }
  async function configure(user: AuthenticatedUser, eventInput: unknown, input: unknown) {
    const actor = requireActor(user), event = businessId(eventInput);
    const b = record(input, ["expectedConfigVersion", "expectedEventVersion", "expectedProgramRevision", "config", "groupDisplay", "publicInfo", "operationKey"]);
    const expected = b.expectedConfigVersion === null ? null : revision(b.expectedConfigVersion);
    const ev = revision(b.expectedEventVersion), pr = revision(b.expectedProgramRevision), key = businessId(b.operationKey);
    const normalized = normalizeConfiguration(b.config, b.groupDisplay, b.publicInfo);
    const intent = { expectedConfigVersion: expected, expectedEventVersion: ev, expectedProgramRevision: pr, ...normalized };
    const source = await repo.source(event, actor);
    if (!source || source.event.archived) throw new PortalError(403, "ORGANIZER_REQUIRED");
    let publicInfo: unknown = {};
    // A replay must reach the SQL receipt check before new-operation freshness checks.
    if ((source.state?.config.version ?? null) === expected && source.event.version === ev && source.event.programRevision === pr && (expected ?? 0)<2147483646)
      publicInfo = configuredPreview(source.event, normalized.config, normalized.groupDisplay, normalized.publicInput, (expected ?? 0)+1).publicInfo;
    return repo.call<{configVersion:number;availability:string;publicEntryEnabled:boolean;replayed:boolean}>("configure", [event, actor, expected, ev, pr, JSON.stringify(normalized.config), JSON.stringify(publicInfo),
      JSON.stringify(normalized.groupDisplay), key, operationFingerprint(event, actor, "CONFIGURE", intent)]);
  }
  async function setAvailability(user: AuthenticatedUser, eventInput: unknown, input: unknown) {
    const actor = requireActor(user), event = businessId(eventInput), b = record(input, ["expectedConfigVersion", "availability", "operationKey"]);
    const intent = { expectedConfigVersion: revision(b.expectedConfigVersion), availability: availability(b.availability) };
    return repo.call<{configVersion:number;availability:string;publicEntryEnabled:boolean;replayed:boolean}>("availability", [event, actor, intent.expectedConfigVersion, intent.availability, businessId(b.operationKey), operationFingerprint(event, actor, "AVAILABILITY", intent)]);
  }
  async function start(eventInput: unknown, input: unknown, ip: string) {
    const event = businessId(eventInput), b = record(input, ["expectedConfigVersion"]), expected = revision(b.expectedConfigVersion);
    await controls.start(event, ip);
    const code = newPrivateSecret(), secret = newPrivateSecret();
    let fact: AccessFact;
    try { fact = await repo.call<AccessFact>("start", [event, expected, randomUUID(), randomUUID(), credentialDigest("CODE", event, code), randomUUID(), hash(event, secret)]); }
    catch (error) { if (error instanceof PortalError && error.statusCode === 401) throw new PortalError(404, "NOT_FOUND"); throw error; }
    return { body: { ...safeAccess(fact), privateCode: code }, sessionSecret: secret, cookieExpiresAt: fact.cookieExpiresAt };
  }
  async function exchange(eventInput: unknown, input: unknown, ip: string) {
    const event = businessId(eventInput), b = record(input, ["code"]);
    await controls.start(event, ip);
    const codeHash = credentialDigest("CODE", event, b.code), secret = newPrivateSecret();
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
    if (intent.privateCodeSaved !== true) throw new PortalError(400, "INVALID_INPUT");
    await controls.mutation(event, a.codeId);
    const source = await repo.source(event);
    if ((a.workflow === "DRAFT" || (a.workflow === "CLOSED" && a.lastDecision === "REJECTED")) && source?.state && source.state.config.version === intent.expectedConfigVersion &&
      source.state.sourceEventVersion === source.event.version && source.state.sourceProgramRevision === source.event.programRevision) {
      const parsed = parseRegistrationDeclaration(intent.declaration, source.state.config, intakePolicy, programFacts(source.event));
      if (!parsed.ok) throw new PortalError(400, "INVALID_INPUT");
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
  const publication = createPublicationService(pool,controls,options.hmacKey);
  return { publication, publicInformation, adminConfiguration, configure, setAvailability, start, exchange, self, submit, change, refresh, logout, revoke, operation, management, participation, lifecycle };
}
export type ParticipantPortalService = ReturnType<typeof createParticipantPortalService>;
