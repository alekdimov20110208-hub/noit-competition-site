// SPDX-License-Identifier: GPL-3.0-only
import type {SeminarSnapshot,InstructorUnavailableChange} from './types.ts';
import type {CandidateEvaluation,CandidatePlan,Replacement,ImpactComputer} from './response-types.ts';
import type {ImpactAssessment} from './impact-types.ts';
import {evaluateAdmittedProgram} from './program-evaluate.ts';
import {instantEpoch} from './time.ts';
import {ascii} from './program-arithmetic.ts';
export function canonicalResponseValue(value:unknown):string {
  function order(v:unknown):unknown {
    if(Array.isArray(v))return v.map(order);
    if(v!==null&&typeof v==='object')return Object.fromEntries(Object.entries(v).sort(([a],[b])=>ascii(a,b)).map(([k,x])=>[k,order(x)]));
    return v;
  }
  return JSON.stringify(order(value));
}
export function assignmentProjection(s:SeminarSnapshot,operations:readonly Replacement[],confirmation:'confirmed'|'pending'):SeminarSnapshot {
  return {...s,relationships:s.relationships.map(r=>{
    if(r.kind!=='teaching_assignment'||r.role!=='lead')return r;
    const operation=operations.find(o=>o.sessionId===r.sessionId);
    return operation?{...r,instructorId:operation.instructorId,confirmation}:r;
  })};
}
function operationProblems(s:SeminarSnapshot,c:InstructorUnavailableChange,impact:ImpactAssessment,ops:readonly Replacement[]):string[] {
  const reasons:string[]=[];
  for(const o of ops) {
    if(!impact.directSessionIds.includes(o.sessionId))reasons.push('OPERATION_OUTSIDE_IMPACT');
    if(o.instructorId===c.instructorId)reasons.push('EXPLICIT_UNAVAILABILITY');
    if(s.relationships.some(r=>r.kind==='teaching_assignment'&&r.sessionId===o.sessionId&&r.role==='assistant'&&r.instructorId===o.instructorId))reasons.push('ASSISTANT_ROLE_CHANGE_NOT_AUTHORIZED');
  }
  return [...new Set(reasons)].sort(ascii);
}
export function evaluateResponseOperations(s:SeminarSnapshot,c:InstructorUnavailableChange,impact:ImpactAssessment,ops:readonly Replacement[],computeImpact:ImpactComputer):CandidatePlan {
  const ordered=[...impact.directSessionIds].sort((a,b)=>{
    const aa=s.sessions.find(x=>x.id===a)!,bb=s.sessions.find(x=>x.id===b)!;
    return instantEpoch(aa.interval.startAt)!-instantEpoch(bb.interval.startAt)!||ascii(a,b);
  });
  const proposed=assignmentProjection(s,ops,'confirmed');
  const validation=evaluateAdmittedProgram(proposed),remaining=computeImpact(proposed,c);
  const reasons=operationProblems(s,c,impact,ops);
  if(validation.outcome!=='constraints_satisfied')reasons.push(`PROGRAM_${validation.outcome.toUpperCase()}`);
  if(!remaining.ok)reasons.push('INVALID_PROPOSED_GRAPH');
  const unresolved=ordered.filter(id=>!ops.some(o=>o.sessionId===id));
  if(unresolved.length)reasons.push('UNRESOLVED_SESSIONS');
  if(remaining.ok&&remaining.directSessionIds.length)reasons.push('CANCELLATION_UNRESOLVED');
  if(!ordered.length)reasons.push('NO_RESPONSE_REQUIRED');
  return {orderedSessionIds:ordered,operations:[...ops],candidates:[],unresolvedSessionIds:unresolved,blockingReasons:[...new Set(reasons)].sort(ascii),technicalValidation:validation,remainingDisruptedSessionIds:remaining.ok?remaining.directSessionIds:ordered,enumeration:{evaluationBudget:256,evaluations:0,budgetExhausted:false,strategy:'deterministic prefix enumeration; not a global optimum'},technicalAssumption:'proposed confirmations are simulated only for constraint evaluation; consent remains separate'};
}
export function enumerateResponse(s:SeminarSnapshot,c:InstructorUnavailableChange,impact:ImpactAssessment,computeImpact:ImpactComputer):CandidatePlan {
  const ordered=[...impact.directSessionIds].sort((a,b)=>{
    const aa=s.sessions.find(x=>x.id===a)!,bb=s.sessions.find(x=>x.id===b)!;
    return instantEpoch(aa.interval.startAt)!-instantEpoch(bb.interval.startAt)!||ascii(a,b);
  });
  const ops:Replacement[]=[],candidates:CandidateEvaluation[]=[];
  let evaluations=0,budgetExhausted=false;
  for(const sessionId of ordered) {
    const feasible:Replacement[]=[];
    for(const instructor of [...s.instructors].sort((a,b)=>ascii(a.id,b.id))) {
      const operation:Replacement={kind:'replace_lead_instructor',sessionId,instructorId:instructor.id};
      const problems=operationProblems(s,c,impact,[operation]);
      if(problems.length){candidates.push({sessionId,instructorId:instructor.id,suitability:'rejected',reasonCodes:problems,findings:[],findingsTruncated:false,consent:'not_inferred'});continue;}
      if(evaluations>=256){budgetExhausted=true;break;}
      evaluations++;
      const result=evaluateAdmittedProgram(assignmentProjection(s,[...ops,operation],'confirmed'));
      const accepted=result.outcome==='constraints_satisfied';
      candidates.push({sessionId,instructorId:instructor.id,suitability:accepted?'confirmed_constraints':'rejected',reasonCodes:accepted?[]:[...new Set(result.findings.map(f=>f.code))].sort(ascii),findings:result.findings.slice(0,20),findingsTruncated:result.findings.length>20,consent:'not_inferred'});
      if(accepted)feasible.push(operation);
    }
    if(budgetExhausted)break;
    if(feasible[0])ops.push(feasible[0]);
  }
  const base=evaluateResponseOperations(s,c,impact,ops,computeImpact);
  return {...base,candidates,blockingReasons:budgetExhausted?[...base.blockingReasons,'ENUMERATION_BUDGET_EXHAUSTED'].sort(ascii):base.blockingReasons,enumeration:{evaluationBudget:256,evaluations,budgetExhausted,strategy:'deterministic prefix enumeration; not a global optimum'}};
}
export function orderedOperations(s:SeminarSnapshot,ops:readonly Replacement[]):readonly Replacement[] {
  return [...ops].sort((a,b)=>{
    const aa=s.sessions.find(x=>x.id===a.sessionId)!,bb=s.sessions.find(x=>x.id===b.sessionId)!;
    return instantEpoch(aa.interval.startAt)!-instantEpoch(bb.interval.startAt)!||ascii(a.sessionId,b.sessionId)||ascii(a.instructorId,b.instructorId);
  });
}
