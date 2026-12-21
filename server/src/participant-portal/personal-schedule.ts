// SPDX-License-Identifier: GPL-3.0-only
// Internal projection only. 04B must verify the live session, D3 retention,
// Event, current head, approval record and complete source in one consistent read.
import { immutable } from "./model.ts";
import { nativeHash, type LifecycleSource } from "./native-validation.ts";
import { intakePolicy } from "./policy.ts";
import { instant, readStamp, version } from "./validation.ts";
import { checkPublicationHead, checkPublicationBasis, checkPreviewOrganizer, fitsPublicationLimit,
  inspectPublicationSource, publicationLimits, type PreviewContext,
  type PublicationBasis, type PublicationHead, type PublicationContent,
  type PublicationReadSet, type PublicationSession } from "./publication.ts";

export interface VerifiedParticipant {
  access: "VERIFIED" | "REVOKED" | "EXPIRED";
  eventId: string; personId: string; requestId: string;
  acceptedRevision: number; accessEpoch: number; expiresAt: string;
}

// Facts of an immutable revision, supplied separately from the current pointer.
// No preview by itself satisfies this contract. The digest covers this whole record.
export interface ApprovedPublication {
  kind: "APPROVED"; versionId: string; revision: number; priorHead: PublicationHead;
  previewOrganizer: PreviewContext["organizer"]; approvedByMemberId: string;
  validatedAt: string; publishedAt: string;
  nativeValidation: "VALID"; readSet: PublicationReadSet; content: PublicationContent;
}
export interface PersonalScheduleInput {
  participant: VerifiedParticipant;
  source: LifecycleSource; basis: PublicationBasis;
  head: PublicationHead; approval: ApprovedPublication | null;
  previousOwnView?: { eventId: string; personId: string; revision: number; digest: string };
}
export type UnavailableReason = "NO_PUBLICATION" | "AWAITING_PUBLICATION" | "STALE" | "SUSPENDED"
  | "WITHDRAWAL_PENDING" | "REMOVED" | "REVOKED" | "EXPIRED" | "IDENTITY_MISMATCH" | "RESPONSE_TOO_LARGE";
export interface OwnSchedule {
  state: "ACTIVE" | "UNAFFECTED"; revision: number; publishedAt: string; checkedAt: string;
  timeZone: string; sessions: PublicationSession[]; currentId: string | null; nextId: string | null;
  change: "FIRST_PUBLICATION" | "CHANGED" | "UNCHANGED" | "UNKNOWN";
}
export type PersonalSchedule = OwnSchedule | {
  state: UnavailableReason; action: "CONTACT_ORGANIZER" | "REFRESH" | "NONE";
};

function hidden(state: UnavailableReason): PersonalSchedule {
  const action = state === "SUSPENDED" || state === "STALE" || state === "RESPONSE_TOO_LARGE" ? "CONTACT_ORGANIZER" :
    state === "NO_PUBLICATION" || state === "AWAITING_PUBLICATION" ? "REFRESH" : "NONE";
  return { state, action };
}

function currentApproval(head: PublicationHead, record: ApprovedPublication, now: string): boolean {
  if (head.state !== "ACTIVE" || record.kind !== "APPROVED" || record.nativeValidation !== "VALID" ||
      head.versionId !== record.versionId || head.revision !== record.revision ||
      record.content.eventId !== head.eventId || record.readSet.stamp.eventId !== head.eventId ||
      record.readSet.basis.eventId !== head.eventId) return false;
  checkPreviewOrganizer(record.previewOrganizer, record.approvedByMemberId);
  checkPublicationBasis(record.readSet.basis);
  readStamp(record.readSet.stamp, intakePolicy);
  version(record.readSet.gateVersion, intakePolicy, "$gate");
  const prior = record.priorHead;
  checkPublicationHead(prior, head.eventId);
  const validated = instant(record.validatedAt, "$validated");
  const approved = instant(record.publishedAt, "$published");
  if (prior.state !== "NONE" && instant(prior.changedAt, "$prior") > validated) return false;
  return instant(head.changedAt, "$head") === approved &&
    prior.revision + 1 === head.revision && prior.epoch + 1 === head.epoch &&
    (prior.state === "NONE" || prior.versionId !== head.versionId) &&
    head.lastSuspendedRevision === (prior.state === "NONE" ? 0 : prior.lastSuspendedRevision) &&
    validated <= approved && approved <= now && Date.parse(approved) - Date.parse(validated) < publicationLimits.previewMs &&
    [record.readSet.sourceDigest, record.readSet.impactDigest, record.readSet.nativeDigest,
      record.readSet.contentDigest].every(d => typeof d === "string" && /^[a-f0-9]{64}$/.test(d)) &&
    fitsPublicationLimit("candidateBytes", record.content) &&
    record.readSet.contentDigest === nativeHash(record.content) && head.approvalDigest === nativeHash(record);
}

// Digest for a previously observed own view, never an authorization credential.
export function ownViewDigest(view: Pick<OwnSchedule, "timeZone" | "sessions">): string {
  return nativeHash({ timeZone: view.timeZone, sessions: view.sessions });
}

function project(input: PersonalScheduleInput): PersonalSchedule {
  const { participant: auth, source, basis, head, approval, previousOwnView: previous } = input;
  if (auth.access === "REVOKED") return hidden("REVOKED");
  if (auth.access === "EXPIRED") return hidden("EXPIRED");
  if (auth.access !== "VERIFIED" || auth.eventId !== source.event.id || auth.eventId !== basis.eventId ||
      auth.eventId !== head.eventId || source.portal.source.eventId !== auth.eventId)
    return hidden("IDENTITY_MISMATCH");
  const now = instant(source.now, "$now");
  if (instant(auth.expiresAt, "$expires") <= now) return hidden("EXPIRED");
  const person = source.portal.people.find(p => p.id === auth.personId);
  const root = source.portal.requests.find(r => r.id === auth.requestId);
  if (!person || !root || person.eventId !== auth.eventId || root.eventId !== auth.eventId ||
      root.canonicalPersonId !== person.id || person.primaryRequestId !== root.id ||
      person.acceptedRequestId !== root.id) return hidden("IDENTITY_MISMATCH");
  if (person.status === "REMOVED") return hidden("REMOVED");
  if (person.status !== "ACTIVE" || person.acceptedRevision !== auth.acceptedRevision ||
      person.accessEpoch !== auth.accessEpoch) return hidden("IDENTITY_MISMATCH");
  const meta = source.rootMeta.find(m => m.id === root.id);
  if (!meta || meta.accessExpired !== false || !meta.privacyExpiresAt ||
      instant(meta.privacyExpiresAt, "$privacy") <= now) return hidden("EXPIRED");
  if (root.revisions.find(r => r.revision === root.pendingRevision)?.kind === "WITHDRAWAL")
    return hidden("WITHDRAWAL_PENDING");
  checkPublicationHead(head, auth.eventId);
  if (head.state === "NONE") return hidden(approval ? "STALE" : "NO_PUBLICATION");
  if (head.state === "SUSPENDED") return hidden("SUSPENDED");
  if (!approval || !currentApproval(head, approval, now)) return hidden("STALE");

  const current = inspectPublicationSource(source, basis);
  const before = approval.readSet.stamp, after = current.readSet.stamp;
  if (before.programRevision > after.programRevision || before.eventVersion > after.eventVersion ||
      before.configVersion > after.configVersion || before.attendanceEpoch > after.attendanceEpoch ||
      before.requestEpoch > after.requestEpoch || approval.readSet.gateVersion > current.readSet.gateVersion)
    return hidden("STALE");
  const { timeZone, assignments, sessions } = approval.content;
  const matches = assignments.filter(a => a.personId === person.id || a.requestId === root.id);
  if (matches.length === 0) return hidden("AWAITING_PUBLICATION");
  const own = current.content.assignments.find(a => a.personId === person.id);
  if (matches.length !== 1 || !own || nativeHash(matches[0]) !== nativeHash(own) ||
      current.readSet.impactDigest !== approval.readSet.impactDigest ||
      current.content.timeZone !== timeZone || nativeHash(current.content.sessions) !== nativeHash(sessions))
    return hidden("STALE");

  // Emit only allowlisted fields of the approved sessions. Never expose the
  // roster, request IDs, proof material, or sessions inferred via shared resources.
  const selected = sessions.filter(s => own.sessionIds.includes(s.id)).map(s => ({
    id: s.id, title: s.title, startAt: s.startAt, endAt: s.endAt, practiceType: s.practiceType,
    instructor: s.instructor, room: s.room,
  }));
  if (!selected.length || selected.length !== own.sessionIds.length) return hidden("STALE");
  const currentSession = selected.find(s => s.startAt <= now && now < s.endAt);
  const next = selected.find(s => s.startAt > now);
  let change: OwnSchedule["change"] = head.revision === 1 ? "FIRST_PUBLICATION" : "UNKNOWN";
  if (previous && previous.eventId === auth.eventId && previous.personId === auth.personId &&
      version(previous.revision, intakePolicy, "$previous") < head.revision && /^[a-f0-9]{64}$/.test(previous.digest))
    change = previous.digest === ownViewDigest({ timeZone, sessions: selected }) ? "UNCHANGED" : "CHANGED";
  return {
    state: current.readSet.sourceDigest === approval.readSet.sourceDigest ? "ACTIVE" : "UNAFFECTED",
    revision: head.revision, publishedAt: instant(approval.publishedAt, "$published"), checkedAt: now,
    timeZone, sessions: selected, currentId: currentSession?.id ?? null, nextId: next?.id ?? null, change,
  };
}

export function projectPersonalSchedule(input: PersonalScheduleInput): PersonalSchedule {
  try {
    const response = project(input);
    return immutable(fitsPublicationLimit("personalBytes", response) ? response : hidden("RESPONSE_TOO_LARGE"));
  } catch { return hidden("STALE"); }
}
