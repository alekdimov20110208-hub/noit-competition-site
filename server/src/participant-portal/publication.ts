// SPDX-License-Identifier: GPL-3.0-only
// Internal trusted JSON facts only. No authorization, signing, persistence or clock.
import { collections, localInstant, parseEntity, SeminarError } from "../seminar/model.ts";
import { LIMITS } from "../seminar/domain/validation.ts";
import { PortalError } from "./contracts.ts";
import { immutable, PortalDomainError, type DomainCode, type SourceStamp, type Mutable } from "./model.ts";
import { lifecycleDeclaration, lifecycleSource, nativeCandidate, nativeHash, type LifecycleSource } from "./native-validation.ts";
import { accessPolicy, intakePolicy } from "./policy.ts";
import { projectAdmitted } from "./projection.ts";
import { canonicalJson, instant, integer, object, uuid, version } from "./validation.ts";

export const publicationLimits = Object.freeze({
  previewMs: 300_000, candidateBytes: 256 * 1024, personalBytes: accessPolicy.maxDtoBytes,
  sourceBytes: 64 * 1024 * 1024, activeRefreshSeconds: 30,
} as const);

export function fitsPublicationLimit(kind: "candidateBytes" | "personalBytes", value: unknown): boolean {
  return Buffer.byteLength(canonicalJson(value), "utf8") <= publicationLimits[kind];
}

// Supplied independently by a trusted reader. The stored evaluation's native_digest
// may refer to a historical SQL basis. It is never the new TS snapshot proof.
export interface PublicationBasis {
  eventId: string; contractId: string; evaluationId: string;
  currentSqlBasisDigest: string; engineDigest: string;
}
export type PublicationHead =
  | { state: "NONE"; eventId: string; revision: 0; epoch: 0 }
  | { state: "ACTIVE" | "SUSPENDED"; eventId: string; revision: number; epoch: number;
      versionId: string; approvalDigest: string; lastSuspendedRevision: number; changedAt: string };
export interface PreviewContext {
  basis: PublicationBasis;
  organizer: { role: "ORGANIZER"; memberId: string; ownershipDigest: string };
  head: PublicationHead;
}
export interface PublicationSession {
  id: string; title: string; startAt: string; endAt: string; practiceType: string;
  instructor: string; room: string;
}
export interface Assignment {
  personId: string; requestId: string; acceptedRevision: number; accessEpoch: number;
  groupId: string; clubId: string; blockId: string; sessionIds: string[];
}
export interface PublicationContent {
  eventId: string; timeZone: string; sessions: PublicationSession[]; assignments: Assignment[];
}
export interface PublicationReadSet {
  stamp: SourceStamp; basis: PublicationBasis; gateVersion: number; sourceDigest: string;
  impactDigest: string; nativeDigest: string; contentDigest: string;
}
export interface PublicationCandidate {
  kind: "CANDIDATE"; issuedAt: string; expiresAt: string;
  organizer: PreviewContext["organizer"]; head: PublicationHead; readSet: PublicationReadSet;
  nativeValidation: "VALID"; actualAttendance: "NOT_EVALUATED"; content: PublicationContent;
}
export type PublicationFailure = DomainCode | "CONTRACT_UNPROVEN" | "INVALID_HEAD" | "INVALID_ORGANIZER"
  | "NATIVE_STALE" | "NATIVE_CONFLICT" | "NATIVE_UNKNOWN" | "EMPTY_PROGRAM" | "EMPTY_ROSTER"
  | "MISSING_SESSION_LINK" | "PENDING_WITHDRAWAL" | "PENDING_MATERIAL_CORRECTION" | "CANDIDATE_TOO_LARGE";
export type PublicationResult =
  | { ok: true; candidate: PublicationCandidate }
  | { ok: false; reason: PublicationFailure; findings: readonly Record<string, unknown>[] };

class Ineligible extends Error {
  reason: PublicationFailure;
  findings: Record<string, unknown>[];
  constructor(reason: PublicationFailure, findings: Record<string, unknown>[] = []) {
    super(reason); this.reason = reason; this.findings = findings;
  }
}
function requireFact(condition: unknown, reason: PublicationFailure): asserts condition {
  if (!condition) throw new Ineligible(reason);
}
const digest = (v: string) => typeof v === "string" && /^[a-f0-9]{64}$/.test(v);
const id = (v: string) => uuid(v, "$id") === v;
const compare = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
const byId = (a: {id: string}, b: {id: string}) => compare(a.id, b.id);
const byValue = (a: unknown, b: unknown) => compare(canonicalJson(a), canonicalJson(b));

export function checkPublicationHead(head: PublicationHead, eventId: string): void {
  const keys = ["state", "eventId", "revision", "epoch"];
  requireFact(id(eventId) && head.eventId === eventId, "SCOPE_MISMATCH");
  if (head.state === "NONE") {
    object(head, keys, "$head");
    requireFact(head.revision === 0 && head.epoch === 0, "INVALID_HEAD");
    return;
  }
  object(head, [...keys, "versionId", "approvalDigest", "lastSuspendedRevision", "changedAt"], "$head");
  instant(head.changedAt, "$changedAt");
  version(head.revision, intakePolicy, "$revision");
  integer(head.epoch, head.revision, intakePolicy.maxRevision, "$epoch");
  integer(head.lastSuspendedRevision, 0, head.revision, "$lastSuspended");
  requireFact(id(head.versionId) && digest(head.approvalDigest) &&
    ((head.state === "ACTIVE" && head.lastSuspendedRevision < head.revision) ||
     (head.state === "SUSPENDED" && head.lastSuspendedRevision === head.revision)), "INVALID_HEAD");
}

// Sort detached sets before native validation as well as before hashing.
// Explicit revision numbers retain the chronology validated by readSnapshot.
function normalize(input: LifecycleSource): LifecycleSource {
  requireFact(input.tasks.length <= LIMITS.nodes && input.links.length <= LIMITS.relationships &&
    input.program.taskEdges.length <= LIMITS.relationships && input.rootMeta.length <= intakePolicy.maxRequestRoots &&
    input.portal.requests.length <= intakePolicy.maxRequestRoots &&
    input.program.sessions.length <= intakePolicy.maxSessions &&
    Buffer.byteLength(JSON.stringify(input)) <= publicationLimits.sourceBytes, "INPUT_LIMIT_EXCEEDED");
  const source = structuredClone(input);
  const portal = source.portal as Mutable<LifecycleSource["portal"]>;
  const { program: p, tasks, links, rootMeta } = source;
  object(p, [...collections, "taskEdges", "policy"], "$program");
  object(p.policy, ["setupMinutes","instructorBreakMinutes","groupBreakMinutes",
    "zoneTurnaroundMinutes","equipmentTurnaroundMinutes"], "$policy");
  for (const kind of collections) {
    p[kind].sort(byId);
    for (const row of p[kind]) {
      const { id: key, ...fields } = row;
      requireFact(id(key) && canonicalJson(parseEntity(kind, fields, key, source.event.profile)) === canonicalJson(row), "INVALID_INPUT");
    }
  }
  for (const i of p.instructors) {
    i.groupIds.sort(); i.practiceTypes.sort(); i.availability.sort(byValue);
  }
  for (const z of p.zones) z.availability.sort(byValue);
  for (const s of p.sessions) {
    s.groupIds.sort(); s.equipment.sort(byValue);
    requireFact(s.instructorId && s.zoneId && s.groupIds.length, "MISSING_SESSION_LINK");
  }
  requireFact(p.sessions.length, "EMPTY_PROGRAM");
  p.taskEdges.sort(byValue); tasks.sort(byId); links.sort(byValue); rootMeta.sort(byId);
  portal.people.sort(byId); portal.requests.sort(byId);
  for (const root of portal.requests) {
    root.revisions.sort((a,b) => a.revision - b.revision);
    for (const row of root.revisions) row.declaration?.personalEquipment.sort(byValue);
  }
  portal.admissionContracts?.sort((a,b) => compare(a.requestId,b.requestId) || a.revision - b.revision);
  portal.program.groups.sort(byId); portal.program.clubs.sort(byId);
  portal.program.sessions.sort(byId); portal.program.equipmentRules.sort(byValue);
  return source;
}

export function checkPublicationBasis(basis: PublicationBasis) {
  object(basis, ["eventId","contractId","evaluationId","currentSqlBasisDigest","engineDigest"], "$basis");
  requireFact(id(basis.eventId) && id(basis.contractId) && id(basis.evaluationId) &&
    digest(basis.engineDigest) && digest(basis.currentSqlBasisDigest), "NATIVE_STALE");
}

export function checkPreviewOrganizer(organizer: PreviewContext["organizer"], memberId: string) {
  object(organizer, ["role","memberId","ownershipDigest"], "$organizer");
  requireFact(organizer.role === "ORGANIZER" && id(memberId) && organizer.memberId === memberId &&
    digest(organizer.ownershipDigest), "INVALID_ORGANIZER");
}

function checkGate(source: LifecycleSource, basis: PublicationBasis) {
  const { nativeGate: gate, nativeEvaluation: evaluation, event, programRevision, portal } = source;
  checkPublicationBasis(basis);
  requireFact(event.archived_at === null && event.id === basis.eventId && id(source.memberId) &&
    programRevision === portal.source.programRevision, "STALE_SOURCE");
  requireFact(gate.state === "VALID" && evaluation.outcome === "VALID" &&
    Array.isArray(evaluation.blockers) && evaluation.blockers.length === 0, "NATIVE_STALE");
  version(gate.version, intakePolicy, "$gate");
  requireFact(gate.contract_id === basis.contractId && gate.evaluation_id === basis.evaluationId &&
    evaluation.sql_basis_digest === basis.currentSqlBasisDigest &&
    digest(evaluation.native_digest) && digest(evaluation.source_digest) &&
    evaluation.program_revision === programRevision && evaluation.attendance_epoch === portal.source.attendanceEpoch &&
    (gate.last_conflict_id === null ? source.lastConflict === null :
      id(gate.last_conflict_id) && source.lastConflict?.outcome === "CONFLICTED"), "NATIVE_STALE");
  // The richer repository row can carry these identities alongside the 03D fields.
  for (const [key, expected] of Object.entries({ id: gate.evaluation_id, event_id: event.id,
    contract_id: gate.contract_id, event_version: event.version })) {
    if (key in evaluation) requireFact(Reflect.get(evaluation, key) === expected, "NATIVE_STALE");
  }
}

// Shared internal read model. Blockers apply to a new preview. A personal read
// must independently prove current approval, own access and unchanged impact.
export function inspectPublicationSource(input: LifecycleSource, basis: PublicationBasis) {
  const source = normalize(input);
  const now = instant(source.now, "$now");
  checkGate(source, basis);
  const s = lifecycleSource(source);
  const { event, program, tasks, links, rootMeta, nativeGate, nativeEvaluation, lastConflict } = source;
  requireFact(rootMeta.length === s.requests.length, "SOURCE_INCOMPLETE");
  for (const [index, root] of s.requests.entries()) {
    const meta = rootMeta[index];
    requireFact(meta?.id === root.id && typeof meta.accessExpired === "boolean" &&
      (meta.privacyExpiresAt === null || instant(meta.privacyExpiresAt, "$privacy")), "SOURCE_INCOMPLETE");
    requireFact(root.workflow !== "READY_FOR_CUTOVER" && root.revisions.every(r => r.createdAt <= now), "STALE_SOURCE");
  }
  const projection = projectAdmitted(s, s, "CURRENT");
  const assignments: Assignment[] = s.people.filter(p => p.status === "ACTIVE").map(p => {
    const root = s.requests.find(r => r.id === p.primaryRequestId)!;
    const pending = root.revisions.find(r => r.revision === root.pendingRevision);
    const accepted = root.revisions.find(r => r.revision === p.acceptedRevision)!;
    requireFact((root.lastDecision === "ACCEPTED" || root.lastDecision === "REJECTED") &&
      accepted.createdAt <= p.confirmedAt && p.confirmedAt <= now &&
      (!pending || (pending.kind !== "INITIAL" && pending.baseParticipationVersion === p.version)),
      "SOURCE_INCONSISTENT");
    lifecycleDeclaration(s, root.id, p.acceptedRevision);
    if (pending?.kind === "CORRECTION") lifecycleDeclaration(s, root.id, pending.revision);
    const sessionIds = projection.edges.filter(e => e.personId === p.id).map(e => e.sessionId);
    requireFact(sessionIds.length, "MISSING_SESSION_LINK");
    return { personId: p.id, requestId: root.id, acceptedRevision: p.acceptedRevision, accessEpoch: p.accessEpoch,
      groupId: p.groupId, clubId: p.clubId, blockId: p.blockId, sessionIds };
  });
  requireFact(assignments.length, "EMPTY_ROSTER");

  const result = nativeCandidate(source, program, source.programRevision, s.source.attendanceEpoch);
  if (!result.valid || !result.proof || result.validation.rules.length !== 9 ||
      result.validation.rules.some(r => r.outcome !== "constraints_satisfied"))
    throw new Ineligible(result.validation.outcome === "conflict" ? "NATIVE_CONFLICT" : "NATIVE_UNKNOWN", result.blockers);

  const sessions = s.program.sessions.map(fact => {
    const row = program.sessions.find(x => x.id === fact.id)!;
    const instructor = program.instructors.find(x => x.id === row.instructorId)!;
    const zone = program.zones.find(x => x.id === row.zoneId)!;
    // The native snapshot includes positive zone windows only. Do not ignore
    // contradictory negative/unknown intervals overlapping the occupied span.
    const start = Date.parse(fact.startAt) - program.policy.setupMinutes * 60_000;
    const end = Date.parse(fact.endAt) + program.policy.zoneTurnaroundMinutes * 60_000;
    requireFact(!zone.availability.some(w => w.state !== "available" &&
      Date.parse(localInstant(w.startLocal, event.timezone)) < end &&
      Date.parse(localInstant(w.endLocal, event.timezone)) > start), "NATIVE_UNKNOWN");
    return { id: fact.id, title: row.title, startAt: fact.startAt, endAt: fact.endAt,
      practiceType: fact.practiceType, instructor: instructor.label, room: zone.label };
  }).sort((a,b) => compare(a.startAt,b.startAt) || byId(a,b));
  const content: PublicationContent = { eventId: event.id, timeZone: event.timezone, sessions, assignments };

  // Counts may legitimately change with the roster. All resource inputs must
  // still match and pass a fresh full evaluation, including the new counts.
  const groups = program.groups.map(g => ({ ...g, expectedHeadcount: null }));
  const eventFacts = { ...event, created_at: String(event.created_at instanceof Date ? event.created_at.toISOString() : event.created_at),
    updated_at: String(event.updated_at instanceof Date ? event.updated_at.toISOString() : event.updated_at) };
  const impactDigest = nativeHash({ event: eventFacts, program: { ...program, groups }, tasks, links,
    block: s.config.block, allowedGroups: s.config.allowedGroupIds, contract: basis.contractId, engine: basis.engineDigest });
  const sourceDigest = nativeHash({ event: eventFacts, program, tasks, links, portal: s, rootMeta,
    nativeGate, nativeEvaluation, lastConflict, basis });
  const readSet: PublicationReadSet = { stamp: s.source, basis: structuredClone(basis), gateVersion: nativeGate.version,
    sourceDigest, impactDigest, nativeDigest: result.proof.nativeDigest, contentDigest: nativeHash(content) };
  return { content, readSet, blockers: projection.publicationBlockers };
}

export function preparePublication(source: LifecycleSource, context: PreviewContext): PublicationResult {
  try {
    const { organizer, head, basis } = context;
    checkPreviewOrganizer(organizer, source.memberId);
    checkPublicationHead(head, source.event.id);
    if (head.state !== "NONE")
      requireFact(instant(head.changedAt,"$head") <= instant(source.now,"$now"), "INVALID_HEAD");
    requireFact(head.revision < intakePolicy.maxRevision && head.epoch < intakePolicy.maxRevision, "REVISION_EXHAUSTED");
    const { content, readSet, blockers } = inspectPublicationSource(source, basis);
    if (blockers.length) throw new Ineligible(blockers[0]!);
    const issuedAt = instant(source.now, "$now");
    const expiresAt = instant(new Date(Date.parse(issuedAt) + publicationLimits.previewMs).toISOString(), "$expires");
    const candidate: PublicationCandidate = { kind: "CANDIDATE", issuedAt, expiresAt,
      organizer: structuredClone(organizer), head: structuredClone(head), readSet,
      nativeValidation: "VALID", actualAttendance: "NOT_EVALUATED", content };
    requireFact(fitsPublicationLimit("candidateBytes", candidate), "CANDIDATE_TOO_LARGE");
    return immutable({ ok: true, candidate });
  } catch (error) {
    let reason: PublicationFailure = "INVALID_INPUT";
    if (error instanceof Ineligible) return immutable({ ok: false, reason: error.reason, findings: error.findings });
    if (error instanceof PortalDomainError) reason = error.code;
    if (error instanceof PortalError && (error.code === "CONTRACT_UNPROVEN" ||
      error.code === "SOURCE_INCONSISTENT" || error.code === "RECONCILIATION_REQUIRED")) reason = error.code;
    if (error instanceof SeminarError && ["AMBIGUOUS_OR_INVALID_LOCAL_TIME","OUTSIDE_EVENT","INVALID_INTERVAL"].includes(error.code))
      reason = "INVALID_TIME";
    return { ok: false, reason, findings: [] };
  }
}

// Rebuild against freshly supplied facts. Equality is not a signature or approval.
export function previewMatches(preview: PublicationCandidate, source: LifecycleSource, context: PreviewContext): boolean {
  try {
    const current = preparePublication(source, context);
    if (!current.ok) return false;
    const { issuedAt, expiresAt } = preview;
    const now = current.candidate.issuedAt;
    return instant(issuedAt,"$issued") === issuedAt && instant(expiresAt,"$expires") === expiresAt &&
      issuedAt <= now && now < expiresAt && Date.parse(expiresAt) - Date.parse(issuedAt) === publicationLimits.previewMs &&
      nativeHash(preview) === nativeHash({ ...current.candidate, issuedAt, expiresAt });
  } catch { return false; }
}
