// SPDX-License-Identifier: GPL-3.0-only
// Deterministic management projections. Authority and durable execution stay in SQL/service.
import type { RegistrationDeclaration, PreparedReview } from "./model.ts";
import { PortalError } from "./contracts.ts";

export type ReviewAction = "PREPARE" | "REJECT";
export type AttentionReason = "ACCESS_EXPIRED" | "NOT_PENDING" | "CONTRACT_UNPROVEN" | "CONTRACT_CHANGED" |
  "SOURCE_CHANGED" | "INVALID_DECLARATION" | "ASSIGNMENT_REQUIRED" | "DUPLICATE_REVIEW_REQUIRED";
export type ReviewBlocker = AttentionReason | "REQUEST_UNAVAILABLE" | "REVISION_CHANGED" | "REQUEST_CHANGED" |
  "REVIEW_FACTS_CHANGED" | "FILTERED_MEMBERSHIP_CHANGED" | "BATCH_BLOCKED" | "PREVIEW_EXPIRED";
export interface ReviewCandidate {
  id: string; version: number; revision: number | null;
  workflow: "DRAFT" | "PENDING" | "READY_FOR_CUTOVER" | "CLOSED";
  lastDecision: "NONE" | "REJECTED"; declaration: RegistrationDeclaration | null;
  submittedAt: string | null; privacyExpiresAt: string | null;
  contractId: string | null; currentContractId: string | null; noticeVersion: number | null;
  groupId: string | null; compatibleGroupIds: string[]; duplicates: string[];
  distinctPersonAcknowledged: boolean; reasons: AttentionReason[];
  preparedReview: PreparedReview | null; fingerprint: string;
  source: { eventVersion: number; programRevision: number; configVersion: number; attendanceEpoch: number };
  admittedNotice: string | null;
}
export interface ManagementSnapshot {
  eventId: string; memberId: string; items: ReviewCandidate[]; queueEpoch: number;
  groups: { id: string; label: string; clubId: string | null }[];
  clubs: { id: string; label: string }[];
}
export interface ManagementFilter {
  search: string; clubId: string | null; groupId: string | null;
  workflow: "ALL" | "PENDING" | "READY_FOR_CUTOVER" | "CLOSED";
  attention: "ALL" | "READY" | "ATTENTION" | "DUPLICATES";
  sort: "submitted" | "name" | "club" | "group" | "status";
  direction: "asc" | "desc";
}
export const defaultManagementFilter: ManagementFilter = {
  search: "", clubId: null, groupId: null, workflow: "PENDING", attention: "ALL", sort: "submitted", direction: "asc",
};
export interface SelectedRevision { id: string; version: number; revision: number }
export interface AssignmentChoice { id: string; groupId: string | null; distinctPersonAcknowledged: boolean }
export type ExactSelection = {
  mode: "EXPLICIT"; items: SelectedRevision[]; filter: null; matchingIds: null;
} | {
  mode: "FILTERED"; items: SelectedRevision[]; filter: ManagementFilter; matchingIds: string[];
};

/** Only repository-sourced candidates enter this function; never browser-supplied facts.
 * Hashing the resulting JSONB uses PostgreSQL's native representation in the repository. */
export function withAssignment(base: ReviewCandidate, choice?: AssignmentChoice): ReviewCandidate {
  if (choice && choice.id !== base.id) throw new PortalError(400,"INVALID_INPUT");
  const groupId = choice ? choice.groupId : base.groupId;
  const acknowledged = choice?.distinctPersonAcknowledged ?? false;
  const reasons: AttentionReason[] = base.reasons.filter(r => r !== "ASSIGNMENT_REQUIRED" && r !== "DUPLICATE_REVIEW_REQUIRED");
  if (!groupId || !base.compatibleGroupIds.includes(groupId)) reasons.push("ASSIGNMENT_REQUIRED");
  if (base.duplicates.length && !acknowledged) reasons.push("DUPLICATE_REVIEW_REQUIRED");
  return { ...base, groupId, distinctPersonAcknowledged: acknowledged, reasons };
}
export function blockers(candidate: ReviewCandidate, action: ReviewAction): AttentionReason[] {
  return candidate.reasons.filter(r => action !== "REJECT" || (r !== "ASSIGNMENT_REQUIRED" && r !== "DUPLICATE_REVIEW_REQUIRED"));
}
export function hasAttention(c: ReviewCandidate): boolean {
  return c.reasons.some(r => r !== "NOT_PENDING");
}
export function managementOverview(s: ManagementSnapshot) {
  const active = s.items.filter(c => !c.reasons.includes("ACCESS_EXPIRED"));
  return {
    pending: active.filter(c => c.workflow === "PENDING").length,
    reviewed: active.filter(c => c.workflow === "READY_FOR_CUTOVER").length,
    declined: active.filter(c => c.workflow === "CLOSED").length,
    attention: active.filter(c => c.workflow !== "DRAFT" && hasAttention(c)).length,
    drafts: s.items.filter(c => c.workflow === "DRAFT").length,
    expired: s.items.filter(c => c.reasons.includes("ACCESS_EXPIRED")).length,
    retained: s.items.length, retainedLimit: 200,
  };
}
export function filteredCandidates(s: ManagementSnapshot, f: ManagementFilter): ReviewCandidate[] {
  const query = f.search.normalize("NFC").trim().toLocaleLowerCase("bg");
  const items = s.items.filter(c => c.declaration && !c.reasons.includes("ACCESS_EXPIRED") && c.workflow !== "DRAFT" &&
    (f.workflow === "ALL" || c.workflow === f.workflow) &&
    (!f.clubId || c.declaration.clubId === f.clubId) && (!f.groupId || c.groupId === f.groupId) &&
    (!query || c.declaration.displayName.toLocaleLowerCase("bg").includes(query) || c.id.includes(query)) &&
    (f.attention === "ALL" || (f.attention === "READY" ? blockers(c,"PREPARE").length === 0 :
      f.attention === "DUPLICATES" ? c.duplicates.length > 0 : hasAttention(c))));
  const label = (c: ReviewCandidate) => f.sort === "name" ? c.declaration!.displayName :
    f.sort === "club" ? s.clubs.find(x => x.id === c.declaration!.clubId)?.label ?? "" :
    f.sort === "group" ? s.groups.find(x => x.id === c.groupId)?.label ?? "" :
    f.sort === "status" ? c.workflow : c.submittedAt ?? "";
  return [...items].sort((a,b) => {
    const av = label(a), bv = label(b);
    const primary = av.localeCompare(bv,"bg",{ sensitivity: "base", numeric: true });
    return (f.direction === "asc" ? primary : -primary) || a.id.localeCompare(b.id);
  });
}
export function selectionFacts(s: ManagementSnapshot, selection: ExactSelection) {
  if (!selection.items.length || selection.items.length > 120 || new Set(selection.items.map(x => x.id)).size !== selection.items.length)
    throw new PortalError(400,"INVALID_INPUT");
  if (selection.mode === "FILTERED") {
    const current = filteredCandidates(s, selection.filter).map(x => x.id).sort();
    const captured = [...selection.matchingIds].sort();
    if (captured.length > 120 || new Set(captured).size !== captured.length ||
        JSON.stringify(current) !== JSON.stringify(captured) || selection.items.some(x => !captured.includes(x.id)))
      throw new PortalError(409,"STALE_SELECTION");
  }
  return selection.items.map(ref => {
    const c = s.items.find(x => x.id === ref.id);
    if (!c || c.version !== ref.version || c.revision !== ref.revision) throw new PortalError(409,"STALE_SELECTION");
    return c;
  });
}

/** Current trusted facts versus the authenticated preview. Results identify the
 * captured approved subset; they contain neither fresh private content nor new
 * versions suggesting a silently substituted selection. */
export function reviewSelectionBlockers(s: ManagementSnapshot, selection: ExactSelection,
  fingerprints: ReadonlyMap<string,string>, choices: AssignmentChoice[], action: ReviewAction) {
  const reasons=new Map<string,ReviewBlocker[]>();
  const add=(id:string,reason:ReviewBlocker)=>{const a=reasons.get(id)??[];if(!a.includes(reason))a.push(reason);reasons.set(id,a);};
  if(selection.mode==="FILTERED" && JSON.stringify(filteredCandidates(s,selection.filter).map(x=>x.id).sort())!==JSON.stringify([...selection.matchingIds].sort()))
    for(const choice of choices)add(choice.id,"FILTERED_MEMBERSHIP_CHANGED");
  for(const ref of selection.items){
    const c=s.items.find(x=>x.id===ref.id);
    if(!c){add(ref.id,"REQUEST_UNAVAILABLE");continue;}
    if(c.revision!==ref.revision)add(ref.id,"REVISION_CHANGED");
    if(c.version!==ref.version)add(ref.id,"REQUEST_CHANGED");
    if(c.fingerprint!==fingerprints.get(ref.id))add(ref.id,"REVIEW_FACTS_CHANGED");
    const choice=choices.find(x=>x.id===ref.id);
    if(choice)for(const reason of blockers(withAssignment(c,action==="PREPARE"?choice:undefined),action))add(ref.id,reason);
  }
  return reasons.size ? choices.map(choice=>({id:choice.id,reasons:reasons.get(choice.id)??["BATCH_BLOCKED"] as ReviewBlocker[]})) : null;
}
export function publicManagementRow(c: ReviewCandidate) {
  return { id: c.id, version: c.version, revision: c.revision, name: c.declaration!.displayName,
    clubId: c.declaration!.clubId, groupId: c.groupId, workflow: c.workflow,
    submittedAt: c.submittedAt, reasons: c.reasons, duplicateCount: c.duplicates.length };
}
