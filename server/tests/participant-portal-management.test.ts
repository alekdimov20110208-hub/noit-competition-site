// SPDX-License-Identifier: GPL-3.0-only
import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { defaultManagementFilter, managementOverview, filteredCandidates, selectionFacts, withAssignment, blockers,
  publicManagementRow, reviewSelectionBlockers, type ReviewCandidate, type ManagementSnapshot, type ExactSelection } from "../src/participant-portal/management.ts";
const club = randomUUID(), group = randomUUID();
function candidate(name: string): ReviewCandidate {
  return {id:randomUUID(),version:2,revision:1,workflow:"PENDING",lastDecision:"NONE",
    declaration:{displayName:name,clubId:club,blockId:randomUUID(),adultAttestation:true,noticeVersion:2,
      preferredGroupId:null,personalEquipment:[],contactEmail:null,experienceText:null},submittedAt:"2026-12-09T08:00:00Z",privacyExpiresAt:null,
    contractId:randomUUID(),currentContractId:randomUUID(),noticeVersion:2,groupId:group,compatibleGroupIds:[group],
    duplicates:[],distinctPersonAcknowledged:false,reasons:[],preparedReview:null,fingerprint:"a".repeat(64),
    source:{eventVersion:1,programRevision:1,configVersion:2,attendanceEpoch:1},admittedNotice:"Synthetic notice"};
}
function snapshot(items: ReviewCandidate[]): ManagementSnapshot {
  return {eventId:randomUUID(),memberId:randomUUID(),items,queueEpoch:1,groups:[{id:group,label:"Group",clubId:club}],clubs:[{id:club,label:"Club"}]};
}
const refs = (a: ReviewCandidate[])=>a.map(c=>({id:c.id,version:c.version,revision:c.revision!}));
test("exact explicit selection survives unrelated arrivals but never replaces selected versions",()=>{
  const c=candidate("Synthetic selected"),s=snapshot([c]);
  const selection:ExactSelection={mode:"EXPLICIT",items:refs([c]),filter:null,matchingIds:null};
  assert.deepEqual(selectionFacts({...s,queueEpoch:2,items:[c,candidate("New arrival")]},selection),[c]);
  assert.throws(()=>selectionFacts({...s,items:[{...c,version:3}]},selection),{code:"STALE_SELECTION"});
  assert.throws(()=>selectionFacts(s,{...selection,items:[...selection.items,...selection.items]}),{code:"INVALID_INPUT"});
  assert.throws(()=>selectionFacts(s,{...selection,items:[]}),{code:"INVALID_INPUT"});
});
test("all-filtered membership remains exact after explicit exclusions",()=>{
  const a=candidate("One"),b=candidate("Two"),s=snapshot([a,b]);
  const selection:ExactSelection={mode:"FILTERED",items:refs([a]),filter:defaultManagementFilter,matchingIds:[a.id,b.id]};
  assert.deepEqual(selectionFacts(s,selection),[a]);
  assert.throws(()=>selectionFacts({...s,items:[a,b,candidate("New")]},selection),{code:"STALE_SELECTION"});
  assert.throws(()=>selectionFacts(s,{...selection,matchingIds:[a.id]}),{code:"STALE_SELECTION"});
});
test("deterministic readiness remains separate from explicit duplicate acknowledgment",()=>{
  const c={...candidate("Shared name"),duplicates:[randomUUID()],reasons:["DUPLICATE_REVIEW_REQUIRED","SOURCE_CHANGED"] as ReviewCandidate["reasons"]};
  assert.deepEqual(blockers(withAssignment(c,{id:c.id,groupId:group,distinctPersonAcknowledged:true}),"PREPARE"),["SOURCE_CHANGED"]);
  assert.deepEqual(blockers(c,"REJECT"),["SOURCE_CHANGED"]);
  assert.ok(withAssignment(c).reasons.includes("DUPLICATE_REVIEW_REQUIRED"));
  assert.ok(withAssignment(c,{id:c.id,groupId:randomUUID(),distinctPersonAcknowledged:true}).reasons.includes("ASSIGNMENT_REQUIRED"));
  assert.throws(()=>withAssignment(c,{id:randomUUID(),groupId:group,distinctPersonAcknowledged:true}),{code:"INVALID_INPUT"});
});
test("queue is stable, filtered, private-field free and overview distinguishes retained roots",()=>{
  const a=candidate("Synthetic 2"),b=candidate("Synthetic 10"),expired={...candidate("Expired"),reasons:["ACCESS_EXPIRED"] as ReviewCandidate["reasons"]};
  const s=snapshot([b,a,expired,{...candidate("Draft"),workflow:"DRAFT",revision:null,declaration:null}]);
  assert.deepEqual(filteredCandidates(s,{...defaultManagementFilter,sort:"name"}).map(c=>c.id),[a.id,b.id]);
  assert.equal(filteredCandidates(s,{...defaultManagementFilter,search:"  SYNTHETIC 10 "}).length,1);
  assert.deepEqual(managementOverview(s),{pending:2,reviewed:0,declined:0,attention:0,drafts:1,expired:1,retained:4,retainedLimit:200});
  const row=publicManagementRow(a);assert.equal("declaration" in row,false);assert.equal("admittedNotice" in row,false);
  assert.equal("contactEmail" in row,false);assert.equal("personalEquipment" in row,false);
});

test("definitive review blockers cover the exact included set without substituting new revisions",()=>{
 const a=candidate("Private one"),b=candidate("Private two"),s=snapshot([a,b]);
 const selection:ExactSelection={mode:"EXPLICIT",items:refs([a,b]),filter:null,matchingIds:null};
 const choices=[a,b].map(c=>({id:c.id,groupId:c.groupId,distinctPersonAcknowledged:false})),pins=new Map([a,b].map(c=>[c.id,c.fingerprint]));
 assert.equal(reviewSelectionBlockers({...s,queueEpoch:99,items:[a,b,candidate("Unrelated arrival")]},selection,pins,choices,"PREPARE"),null);
 const changed={...a,version:3,revision:2,fingerprint:"b".repeat(64)};
 const results=reviewSelectionBlockers({...s,items:[changed,b]},selection,pins,choices,"PREPARE");
 assert.deepEqual(results,[{id:a.id,reasons:["REVISION_CHANGED","REQUEST_CHANGED","REVIEW_FACTS_CHANGED"]},{id:b.id,reasons:["BATCH_BLOCKED"]}]);
 assert.equal(JSON.stringify(results).includes("Private"),false);
});

test("filtered membership and newly blocked readiness never silently reduce an approved action",()=>{
 const a=candidate("One"),s=snapshot([a]),pins=new Map([[a.id,a.fingerprint]]),choices=[{id:a.id,groupId:a.groupId,distinctPersonAcknowledged:false}];
 const selection:ExactSelection={mode:"FILTERED",items:refs([a]),filter:defaultManagementFilter,matchingIds:[a.id]};
 assert.deepEqual(reviewSelectionBlockers({...s,items:[a,candidate("New")]},selection,pins,choices,"PREPARE"),[{id:a.id,reasons:["FILTERED_MEMBERSHIP_CHANGED"]}]);
 assert.deepEqual(reviewSelectionBlockers({...s,items:[]},{mode:"EXPLICIT",items:refs([a]),filter:null,matchingIds:null},pins,choices,"PREPARE"),[{id:a.id,reasons:["REQUEST_UNAVAILABLE"]}]);
 const blocked={...a,reasons:["SOURCE_CHANGED"] as ReviewCandidate["reasons"]};
 assert.deepEqual(reviewSelectionBlockers({...s,items:[blocked]},{mode:"EXPLICIT",items:refs([a]),filter:null,matchingIds:null},pins,choices,"PREPARE"),[{id:a.id,reasons:["SOURCE_CHANGED"]}]);
});
