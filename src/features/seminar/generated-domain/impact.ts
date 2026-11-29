// SPDX-License-Identifier: GPL-3.0-only
// Node admission/provenance boundary; portable computation is in impact-core.ts.
import { createHash } from '../bridge/browser-crypto.ts';
import { validateSeminarSnapshot,validateChangeRepresentation } from './validation.ts';
import { assessAdmittedChange } from './impact-core.ts';
import type { ImpactResult,ImpactProvenance } from './impact-types.ts';
export {canonicalImpactJson} from './impact-core.ts';
export type {ImpactResult,ImpactAssessment,ImpactNode,DetailedWitness} from './impact-types.ts';
const sha=(text:string)=>createHash('sha256').update(text).digest('hex');
export function analyzeInstructorChange(snapshot:unknown,change:unknown,pageIndex:number=0):ImpactResult {
  const s=validateSeminarSnapshot(snapshot);
  if(!s.ok)return {ok:false,scope:'instructor-unavailability-impact-only',outcome:'invalid_input',error:{stage:'snapshot',...s.error}};
  const c=validateChangeRepresentation(change,s.value);
  if(!c.ok)return {ok:false,scope:'instructor-unavailability-impact-only',outcome:'invalid_input',error:{stage:'change',...c.error}};
  if(!Number.isSafeInteger(pageIndex)||pageIndex<0||Object.is(pageIndex,-0))return {ok:false,scope:'instructor-unavailability-impact-only',outcome:'invalid_input',error:{stage:'request',code:'INVALID_PAGE',path:'$.pageIndex'}};
  const snapshotJson=JSON.stringify(s.value),changeJson=JSON.stringify(c.value);
  const combined=`{"snapshot":${snapshotJson},"change":${changeJson}}`;
  if(new TextEncoder().encode(combined).length>1048576)return {ok:false,scope:'instructor-unavailability-impact-only',outcome:'invalid_input',error:{stage:'request',code:'INPUT_LIMIT_EXCEEDED',path:'$'}};
  const provenance:ImpactProvenance={engineVersion:'ds02.3.0',eventId:s.value.event.id,schemaVersion:s.value.schemaVersion,snapshotRevision:s.value.revision,changeRecordedRevision:c.value.recordedRevision,revisionRelation:s.value.revision===c.value.recordedRevision?'matches_snapshot':'different_revision_review_required',policyRef:`${s.value.policy.id}/v${s.value.policy.version}`,canonicalSnapshotSha256:sha(snapshotJson),canonicalChangeSha256:sha(changeJson),assessmentInputSha256:sha(combined),digestMeaning:'content identity only; no authorization, freshness or approval guarantee'};
  return assessAdmittedChange(s.value,c.value,provenance,pageIndex);
}
