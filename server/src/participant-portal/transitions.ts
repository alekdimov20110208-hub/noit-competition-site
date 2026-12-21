// SPDX-License-Identifier: GPL-3.0-only
import { evaluate, reject, detached, type PortalPolicy, type PortalSnapshot,
  type PortalData, type RegistrationState, type PortalCommand,
  type ReviewSelection, type TransitionContext, type TransitionPlan, type DomainResult,
  type Mutable, type EffectReference } from "./model.ts";
import { readPolicy, readSnapshot, readCommand, readContext, readDeclaration, readData,
  compatibleGroup, canonicalJson, commandFingerprint } from "./validation.ts";
import { projectAdmitted } from "./projection.ts";
import { readReviewedDeclaration } from "./review-contract.ts";

function increment(n: number, p: PortalPolicy): number {
  if (n >= p.maxRevision) reject("REVISION_EXHAUSTED", "$version");
  return n + 1;
}
function currentPending(root: RegistrationState, reviewed: number) {
  if (root.pendingRevision === null) reject("NO_PENDING_CHANGE", "$request");
  if (root.pendingRevision !== reviewed) reject("STALE_REVIEW", "$command.reviewedRevision");
  return root.revisions.find(r => r.revision === reviewed)!;
}
function reviewSelection(selection: ReviewSelection, root: RegistrationState,
  declaration: NonNullable<RegistrationState["revisions"][number]["declaration"]>,
  data: PortalData, s: PortalSnapshot): void {
  compatibleGroup(selection.groupId, declaration.clubId, data.config, s.program);
  const known = data.people.find(p => p.id === selection.personId);
  if (known?.status === "REMOVED") reject("REJOIN_REVIEW_REQUIRED", "$selection.personId");
  if (root.canonicalPersonId !== null) {
    if (!known || known.id !== root.canonicalPersonId || known.primaryRequestId !== root.id ||
        selection.resolution !== "EXISTING") reject("KNOWN_DUPLICATE", "$selection.personId");
  } else {
    if (known) reject("KNOWN_DUPLICATE", "$selection.personId");
    if (selection.resolution === "EXISTING") reject("INVALID_REFERENCE", "$selection.personId");
    if ((root.suspectedDuplicate || selection.resolution === "DISTINCT") &&
        !(selection.resolution === "DISTINCT" && selection.distinctPersonAcknowledged))
      reject("DUPLICATE_REVIEW_REQUIRED", "$selection");
  }
}
function accept(root: Mutable<RegistrationState>, selection: ReviewSelection, s: PortalSnapshot,
  data: Mutable<PortalData>, context: TransitionContext, p: PortalPolicy): void {
  const revision = root.revisions.find(r => r.revision === root.pendingRevision)!;
  if (!revision.declaration || revision.kind === "WITHDRAWAL")
    reject("WITHDRAWAL_REMOVAL_REQUIRED", "$request");
  const declaration = readDeclaration(revision.declaration, p, data.config, s.program);
  reviewSelection(selection, root, declaration, data, s);
  const known = data.people.find(x => x.id === selection.personId);
  if (known) {
    if (revision.kind !== "CORRECTION" || revision.baseParticipationVersion !== known.version)
      reject("STALE_PERSON", "$request.revision.baseParticipationVersion");
    known.version = increment(known.version, p);
    known.acceptedRevision = revision.revision;
    known.groupId = selection.groupId; known.clubId = declaration.clubId;
    known.blockId = declaration.blockId;
    known.confirmedByMemberId = context.principal.id; known.confirmedAt = context.now;
  } else {
    if (revision.kind !== "INITIAL") reject("INVALID_TRANSITION", "$request.revision.kind");
    data.people.push({
      id: selection.personId, eventId: data.config.eventId, version: 1, status: "ACTIVE",
      primaryRequestId: root.id, acceptedRequestId: root.id, acceptedRevision: revision.revision,
      groupId: selection.groupId, clubId: declaration.clubId, blockId: declaration.blockId,
      accessEpoch: 1, confirmedByMemberId: context.principal.id, confirmedAt: context.now,
      removedAt: null, removalReason: null,
    });
  }
  root.canonicalPersonId = selection.personId; root.pendingRevision = null;
  root.workflow = "CLOSED"; root.review = null; root.lastDecision = "ACCEPTED";
}
function scope(command: PortalCommand, context: TransitionContext): void {
  const requestOwned = command.kind === "INITIAL" || command.kind === "CORRECTION" || command.kind === "WITHDRAWAL";
  if (requestOwned ? context.principal.kind !== "REQUEST" || context.principal.id !== command.requestId
    : context.principal.kind !== "ORGANIZER") reject("SCOPE_MISMATCH", "$context.principal");
}
export function planPortalTransition(input: unknown, commandInput: unknown,
  contextInput: unknown, policy: PortalPolicy): DomainResult<TransitionPlan> {
  return evaluate(() => {
    const p = readPolicy(policy), s = readSnapshot(input, p);
    const command = readCommand(commandInput, p), context = readContext(contextInput, p);
    scope(command, context);
    const fingerprint = commandFingerprint(command, context.principal);
    const receipt = context.priorReceipt;
    const requirements = [
      "Reauthorize current principal and Event scope in the future service.",
      "Lock and re-read exact source, request and person versions in one future transaction.",
      "Run native validation on the full proposed Program before any acceptance.",
      "Persist effect, count replacement, epochs and receipt atomically; resolve unknown outcomes by the same key.",
      "No source completeness, legal identity, human approval or permission is proved by these input facts.",
    ];
    const assurances = { authentication: "NOT_EVALUATED", authorization: "NOT_EVALUATED",
      persistence: "NOT_PERFORMED", nativeValidation: "NOT_EVALUATED" } as const;
    if (receipt) {
      if (receipt.eventId !== s.config.eventId ||
          canonicalJson(receipt.principal) !== canonicalJson(context.principal) ||
          receipt.operationKind !== command.kind || receipt.operationKey !== command.operationKey)
        reject("RECEIPT_SCOPE_MISMATCH", "$receipt");
      if (receipt.fingerprint !== fingerprint) reject("IDEMPOTENCY_CONFLICT", "$receipt.fingerprint");
      return { kind: "REPLAY_PLAN" as const, proposedData: detached({ config: s.config, requests: s.requests, people: s.people }),
        preconditions: s.source, collectionRevisionIntents: { requestEpoch: s.source.requestEpoch,
          attendanceEpoch: s.source.attendanceEpoch, configVersion: s.config.version },
        projection: null, receiptIntent: receipt, personalAccessRevocationRequired: [],
        duplicateLinkGrantsPersonalAccess: false as const, requirements, assurances };
    }
    // Freshness negative control mutates only this condition in an evidence copy.
    if (canonicalJson(command.expectedSource) !== canonicalJson(s.source))
      reject("STALE_SOURCE", "$command.expectedSource");
    if (s.config.attendanceMode === "DERIVED") projectAdmitted(s, s, "CURRENT");
    else if (s.people.some(x => x.status === "ACTIVE")) reject("RECONCILIATION_REQUIRED", "$people");
    const data = detached<PortalData>({ config: s.config, requests: s.requests, people: s.people });
    const revoke: string[] = [];
    let attendanceChanged = false;
    let effect: EffectReference = { requestId: null, requestRevision: null, personId: null };
    if (command.kind === "CUTOVER") {
      if (data.config.attendanceMode !== "MANUAL") reject("ATTENDANCE_MODE_REQUIRED", "$config.attendanceMode");
      if (!command.rosterCompleteAcknowledged || !command.discrepanciesAcknowledged ||
          data.requests.some(r => r.pendingRevision !== null && r.workflow !== "READY_FOR_CUTOVER") ||
          canonicalJson(command.requestIds) !== canonicalJson(data.requests.filter(r => r.workflow === "READY_FOR_CUTOVER").map(r => r.id).sort()))
        reject("RECONCILIATION_REQUIRED", "$command.requestIds");
      // Accept against the reviewed MANUAL config, then propose the mode/config replacement.
      for (const id of command.requestIds) {
        const root = data.requests.find(r => r.id === id)!;
        const review = root.review!;
        if (review.configVersion !== data.config.version || review.programRevision !== s.program.revision ||
            review.requestRevision !== root.pendingRevision) reject("STALE_REVIEW", "$request.review");
        if (root.revisions[root.pendingRevision! - 1]!.createdAt > context.now) reject("INVALID_TIME", "$context.now");
        accept(root, review, s, data, context, p);
        root.version = increment(root.version, p);
      }
      data.config.attendanceMode = "DERIVED";
      data.config.version = increment(data.config.version, p);
      attendanceChanged = true;
      requirements.push("Organizer must attest complete roster/composition and reconcile discrepancies; no actual cutover is performed.");
    } else {
      const root = data.requests.find(r => r.id === command.requestId);
      if (!root) reject("INVALID_REFERENCE", "$command.requestId");
      if (root.version !== command.expectedRequestVersion) reject("STALE_REQUEST", "$command.expectedRequestVersion");
      const own = data.people.find(x => x.id === root.canonicalPersonId);
      const target = command.kind === "DUPLICATE" ? data.people.find(x => x.id === command.personId) : own;
      if ((target?.version ?? null) !== command.expectedPersonVersion) reject("STALE_PERSON", "$command.expectedPersonVersion");
      if (root.revisions.some(r => r.createdAt > context.now) || (own && own.confirmedAt > context.now))
        reject("INVALID_TIME", "$context.now");
      if (own && own.primaryRequestId !== root.id) reject("KNOWN_DUPLICATE", "$request.canonicalPersonId");
      if (own?.status === "REMOVED") reject("REJOIN_REVIEW_REQUIRED", "$request.canonicalPersonId");
      if (command.kind === "INITIAL" || command.kind === "CORRECTION" || command.kind === "WITHDRAWAL") {
        if (command.kind !== "WITHDRAWAL" && data.config.availability !== "OPEN") reject("INVALID_TRANSITION", "$config.availability");
        if (command.kind === "INITIAL" ? own !== undefined ||
            !(root.workflow === "DRAFT" || (root.workflow === "CLOSED" && root.lastDecision === "REJECTED"))
          : own?.status !== "ACTIVE") reject("INVALID_TRANSITION", "$request");
        const pending = root.revisions.find(r => r.revision === root.pendingRevision);
        if (pending && !(command.kind === "WITHDRAWAL" && pending.kind === "CORRECTION"))
          reject("CHANGE_PENDING", "$request.pendingRevision");
        if (command.kind === "WITHDRAWAL" ? root.revisions.some(r => r.kind === "WITHDRAWAL")
          : root.revisions.filter(r => r.kind !== "WITHDRAWAL").length >= p.maxNonWithdrawalRevisions)
          reject("REVISION_LIMIT", "$request.revisions");
        const revision = increment(root.revisions.length, p);
        const declaration = command.kind === "WITHDRAWAL" ? null :
          detached(readDeclaration(command.declaration, p, data.config, s.program));
        root.revisions.push({ revision, kind: command.kind, declaration,
          baseParticipationVersion: own?.version ?? null, createdAt: context.now, configVersionSeen: data.config.version });
        root.pendingRevision = revision; root.workflow = "PENDING"; root.review = null;
      } else if (command.kind === "PREPARE" || command.kind === "CONFIRM") {
        const pending = currentPending(root, command.reviewedRevision);
        if (!pending.declaration || pending.kind === "WITHDRAWAL") reject("WITHDRAWAL_REMOVAL_REQUIRED", "$request");
        const declaration = command.kind === "PREPARE" ? readReviewedDeclaration(s, root, pending, p) :
          readDeclaration(pending.declaration, p, data.config, s.program);
        reviewSelection(command.selection, root, declaration, data, s);
        if (command.kind === "PREPARE") {
          if (data.config.attendanceMode !== "MANUAL" || pending.kind !== "INITIAL")
            reject("ATTENDANCE_MODE_REQUIRED", "$config.attendanceMode");
          root.review = { ...command.selection, requestRevision: pending.revision,
            configVersion: data.config.version, programRevision: s.program.revision };
          root.workflow = "READY_FOR_CUTOVER";
        } else {
          if (data.config.attendanceMode !== "DERIVED") reject("ATTENDANCE_MODE_REQUIRED", "$config.attendanceMode");
          accept(root, command.selection, s, data, context, p); attendanceChanged = true;
        }
      } else if (command.kind === "REJECT") {
        const pending = currentPending(root, command.reviewedRevision);
        if (pending.kind === "WITHDRAWAL") reject("WITHDRAWAL_REMOVAL_REQUIRED", "$request");
        root.pendingRevision = null; root.workflow = "CLOSED"; root.review = null; root.lastDecision = "REJECTED";
      } else if (command.kind === "DUPLICATE") {
        const pending = currentPending(root, command.reviewedRevision);
        if (pending.kind !== "INITIAL" || own || !target) reject("INVALID_TRANSITION", "$request");
        if (target.status === "REMOVED") reject("REJOIN_REVIEW_REQUIRED", "$command.personId");
        root.canonicalPersonId = target.id; root.pendingRevision = null;
        root.workflow = "CLOSED"; root.review = null; root.lastDecision = "DUPLICATE";
      } else if (command.kind === "REMOVE") {
        if (!own || own.status !== "ACTIVE" || data.config.attendanceMode !== "DERIVED")
          reject("INVALID_TRANSITION", "$person");
        const reviewed = root.pendingRevision ?? own.acceptedRevision;
        if (command.reviewedRevision !== reviewed) reject("STALE_REVIEW", "$command.reviewedRevision");
        const pending = root.revisions.find(r => r.revision === root.pendingRevision);
        if (command.reason === "WITHDRAWAL" && pending?.kind !== "WITHDRAWAL")
          reject("WITHDRAWAL_REMOVAL_REQUIRED", "$command.reason");
        own.version = increment(own.version, p); own.accessEpoch = increment(own.accessEpoch, p);
        own.status = "REMOVED"; own.removedAt = context.now; own.removalReason = command.reason;
        root.pendingRevision = null; root.workflow = "CLOSED"; root.review = null; root.lastDecision = "REMOVED";
        revoke.push(own.id); attendanceChanged = true;
      } else reject("INVALID_TRANSITION", "$command.kind");
      root.version = increment(root.version, p);
      effect = { requestId: root.id, requestRevision: "reviewedRevision" in command ? command.reviewedRevision : root.revisions.length || null,
        personId: root.canonicalPersonId };
    }
    const admitted = readData(data, p, s.program);
    const projection = admitted.config.attendanceMode === "DERIVED" ? projectAdmitted(s, admitted, "CANDIDATE") : null;
    return {
      kind: "PROPOSED_TRANSITION" as const, proposedData: admitted, preconditions: s.source,
      collectionRevisionIntents: { requestEpoch: increment(s.source.requestEpoch, p),
        attendanceEpoch: attendanceChanged ? increment(s.source.attendanceEpoch, p) : s.source.attendanceEpoch,
        configVersion: admitted.config.version },
      projection, receiptIntent: { eventId: s.config.eventId, principal: context.principal,
        operationKind: command.kind, operationKey: command.operationKey, fingerprint, effect },
      personalAccessRevocationRequired: revoke, duplicateLinkGrantsPersonalAccess: false as const,
      requirements, assurances,
    };
  });
}

