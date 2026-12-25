// SPDX-License-Identifier: GPL-3.0-only
import type { SeminarSnapshot, SessionId, OperationalRelationship, TrainingSession } from './types.ts';
import type { ProgramEvaluation, ProgramFinding, Rule, Outcome, ConstraintFinding } from './program-types.ts';
import { instantEpoch, localStamp } from './time.ts';
import { ArithmeticBounds, exact, expand, intersection, interval, ascii } from './program-arithmetic.ts';
import type { Span } from './program-arithmetic.ts';
import { sweepEquipment } from './equipment-sweep.ts';
const RULES: readonly Rule[]=['R01','R02','R03','R04','R05','R06','R07','R08','R09'];
const rank: Record<Outcome,number>={constraints_satisfied:0,unknown:1,conflict:2,invalid_input:3};
function worst(values: readonly Outcome[]): Outcome { return values.reduce((a,b)=>rank[a]>=rank[b]?a:b,'constraints_satisfied'); }
function ordered(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(ordered);
  if (value!==null && typeof value==='object') return Object.fromEntries(Object.entries(value).sort(([a],[b])=>ascii(a,b)).map(([k,v])=>[k,ordered(v)]));
  return value;
}
export function canonicalProgramJson(result: ProgramEvaluation): string { return JSON.stringify(ordered(result)); }
export function finish(findings: readonly ProgramFinding[], invalid=false): ProgramEvaluation {
  const sorted=[...findings].map(f=>({...f,sessionIds:[...f.sessionIds].sort(ascii),entityIds:[...f.entityIds].sort(ascii)})).sort((a,b)=>ascii(a.rule,b.rule)||ascii(a.code,b.code)||ascii(JSON.stringify(a.entityIds),JSON.stringify(b.entityIds))||ascii(a.interval?.startAt??'',b.interval?.startAt??'')||ascii(a.interval?.endAt??'',b.interval?.endAt??'')||ascii(JSON.stringify(ordered(a)),JSON.stringify(ordered(b))));
  return {scope:'program-resource-validation-only',outcome:worst(sorted.map(f=>f.status)),
    rules:RULES.map(rule=>({rule,outcome:invalid && !sorted.some(f=>f.rule===rule)?'not_evaluated':worst(sorted.filter(f=>f.rule===rule).map(f=>f.status))})),
    findings:sorted,context:'synthetic-organizer-policy; no authentication, qualification or physical safety certification',humanEventApproval:'not_evaluated'};
}
type Kind = OperationalRelationship['kind'];
function links<K extends Kind>(s: SeminarSnapshot,kind: K): Extract<OperationalRelationship,{kind:K}>[] {
  return s.relationships.filter((l): l is Extract<OperationalRelationship,{kind:K}>=>l.kind===kind);
}
function span(s: TrainingSession): Span { return {start:instantEpoch(s.interval.startAt)!,end:instantEpoch(s.interval.endAt)!}; }
// Internal kernel: requires an accepted, detached DS02.1 snapshot. No schema alternative.
export function evaluateAdmittedProgram(s: SeminarSnapshot): ProgramEvaluation {
  const findings: ProgramFinding[]=[];
  const policyRef=`${s.policy.id}/v${s.policy.version}`;
  function add(f: Omit<ConstraintFinding,'policyRef'>): void { findings.push({...f,policyRef}); }
  try {
    const sessions=[...s.sessions].filter(x=>x.status!=='cancelled').sort((a,b)=>ascii(a.id,b.id));
    const p=s.policy;
    if (p.ownerMemberRefId!==s.event.organizerRefId) add({rule:'R03',code:'POLICY_OWNERSHIP_UNCONFIRMED',status:'unknown',sessionIds:[],entityIds:[],explanation:'Policy owner differs from the declared synthetic Event organizer. A membership reference does not establish authority; all policy-dependent conclusions require owner review.'});
    const teaching=links(s,'teaching_assignment'), grouping=links(s,'session_group'), allocations=links(s,'session_zone_allocation');
    const segments=links(s,'zone_segment'), reservations=links(s,'equipment_reservation');
    const groupIds=(id: SessionId)=>grouping.filter(l=>l.sessionId===id).map(l=>l.groupId).sort(ascii);
    const heads=new Map<SessionId,number|undefined>();
    for (const session of sessions) {
      const ids=groupIds(session.id), groups=ids.map(id=>s.groups.find(g=>g.id===id)!);
      const unknown=groups.filter(g=>!g.compositionConfirmed);
      if (unknown.length) {
        add({rule:'R05',code:'GROUP_COMPOSITION_UNKNOWN',status:'unknown',sessionIds:[session.id],entityIds:unknown.map(g=>g.id),explanation:'Aggregate group composition is unconfirmed. Declared count is not confirmed attendance or evidence of zero risk; disjoint membership is a synthetic assumption.'});
        heads.set(session.id,undefined);
      } else heads.set(session.id,exact(groups.reduce((n,g)=>n+BigInt(g.expectedHeadcount),0n),'R07',[session.id]));
      for (const g of groups) for (const contribution of links(s,'group_club_contribution').filter(l=>l.groupId===g.id)) {
        const club=s.clubs.find(c=>c.id===contribution.clubId)!;
        if (club.confirmation!=='confirmed') add({rule:'R05',code:club.confirmation==='declined'?'CLUB_DECLINED':'CLUB_CONFIRMATION_UNKNOWN',status:club.confirmation==='declined'?'conflict':'unknown',sessionIds:[session.id],entityIds:[g.id],explanation:`A contributing club has ${club.confirmation} participation. Declared aggregate composition does not establish consent.`});
      }
      const assignments=teaching.filter(l=>l.sessionId===session.id);
      if (assignments.filter(l=>l.role==='lead' && l.confirmation==='confirmed').length<p.requiredLeadCount) add({rule:'R03',code:'LEAD_UNCONFIRMED',status:assignments.some(l=>l.role==='lead'&&l.confirmation==='declined')?'conflict':'unknown',sessionIds:[session.id],entityIds:[],explanation:'The required declared lead has no confirmed assignment; missing consent is not inferred.'});
      for (const assignment of assignments) {
        const instructor=s.instructors.find(i=>i.id===assignment.instructorId)!;
        const base={sessionIds:[session.id],entityIds:[instructor.id]};
        if (assignment.confirmation!=='confirmed') add({...base,rule:'R03',code:assignment.confirmation==='declined'?'ASSIGNMENT_DECLINED':'ASSIGNMENT_PENDING',status:assignment.confirmation==='declined'?'conflict':'unknown',interval:interval(span(session)),explanation:`Teaching assignment is ${assignment.confirmation}; it remains a declared booking, without inferred consent.`});
        const capability=instructor.capabilities.find(c=>c.practiceType===session.practiceType);
        if (!capability || capability.evidenceState==='unknown') add({...base,rule:'R03',code:'CAPABILITY_UNKNOWN',status:'unknown',interval:interval(span(session)),explanation:'Applicable synthetic capability evidence is missing or unknown; membership verification is not professional qualification.'});
        else if (ids.some(id=>!capability.allowedGroupIds.includes(id))) add({...base,rule:'R03',code:'CAPABILITY_GROUP_MISMATCH',status:'conflict',interval:interval(span(session)),explanation:'Declared synthetic capability does not cover every assigned group. No rank or federation qualification is inferred.'});
        const required=expand(span(session),p.setupMinutes,p.instructorBreakMinutes,'R04',[session.id]);
        const windows=instructor.availability.map(w=>({state:w.state,start:instantEpoch(w.interval.startAt)!,end:instantEpoch(w.interval.endAt)!}));
        const points=[...new Set([required.start,required.end,...windows.flatMap(w=>[w.start,w.end]).filter(t=>t>required.start&&t<required.end)])].sort((a,b)=>a-b);
        for (let i=0;i<points.length-1;i++) {
          const start=points[i]!,end=points[i+1]!;
          const states=new Set(windows.filter(w=>w.start<=start&&w.end>=end).map(w=>w.state));
          if (states.size===1 && states.has('available')) continue;
          const code=states.size>1?'AVAILABILITY_CONTRADICTORY':states.has('unavailable')?'INSTRUCTOR_UNAVAILABLE':states.size===0?'AVAILABILITY_MISSING':'AVAILABILITY_UNKNOWN';
          add({...base,rule:'R04',code,status:code==='INSTRUCTOR_UNAVAILABLE'?'conflict':'unknown',interval:interval({start,end}),explanation:code==='AVAILABILITY_CONTRADICTORY'?'Contradictory declarations cover this required buffered interval; availability is not confirmed.':'Required buffered interval lacks uncontested confirmed availability.'});
        }
      }
      const zone=s.zones.find(z=>z.id===allocations.find(a=>a.sessionId===session.id)!.zoneId)!;
      const zoneSpan=expand(span(session),p.setupMinutes,p.zoneTurnaroundMinutes,'R06',[session.id]);
      let covered=zoneSpan.start;
      for (const w of zone.availability.map(w=>({start:instantEpoch(w.startAt)!,end:instantEpoch(w.endAt)!})).sort((a,b)=>a.start-b.start||a.end-b.end)) {
        if (w.start<=covered && w.end>covered) covered=w.end;
      }
      if (covered<zoneSpan.end) add({rule:'R06',code:'ZONE_AVAILABILITY_UNKNOWN',status:'unknown',sessionIds:[session.id],entityIds:[zone.id],interval:interval(zoneSpan),explanation:'Positive zone availability declarations do not cover the full setup/training/turnaround interval. Missing coverage is unknown.'});
      const count=heads.get(session.id);
      if (count===undefined) add({rule:'R07',code:'CAPACITY_UNKNOWN',status:'unknown',sessionIds:[session.id],entityIds:[zone.id],explanation:'Capacity comparison requires confirmed complete aggregate counts; unconfirmed counts are not zero.'});
      else if (count>zone.configuredCapacity) add({rule:'R07',code:'CAPACITY_EXCEEDED',status:'conflict',sessionIds:[session.id],entityIds:[zone.id],interval:interval(span(session)),actual:count,required:zone.configuredCapacity,explanation:'Known expected count exceeds the configured zone capacity; this is independent of exclusive occupancy and is not safety certification.'});
      // Operating windows constrain training time, not setup or turnaround.
      const start=localStamp(span(session).start,s.event.timeZone),end=localStamp(span(session).end-1,s.event.timeZone);
      const operating=s.event.operatingWindows.find(w=>w.date===start.slice(0,10));
      if (!operating || end.slice(0,10)!==operating.date || start.slice(11,16)<operating.startTime || end.slice(11,16)>=operating.endTime) add({rule:'R06',code:'ZONE_AVAILABILITY_UNKNOWN',status:'unknown',sessionIds:[session.id],entityIds:[zone.id],interval:interval(span(session)),explanation:'Training interval is not contained within a declared daily Event operating window.'});
    }
    for (let i=0;i<sessions.length;i++) for (let j=i+1;j<sessions.length;j++) {
      const a=sessions[i]!, b=sessions[j]!, ids=[a.id,b.id];
      const raw=intersection(span(a),span(b));
      const commonInstructors=[...new Set(teaching.filter(l=>l.sessionId===a.id).map(l=>l.instructorId))].filter(id=>teaching.some(l=>l.sessionId===b.id&&l.instructorId===id));
      const commonGroups=groupIds(a.id).filter(id=>groupIds(b.id).includes(id));
      for (const [entities,rule,minutes,overlapCode,breakCode] of [[commonInstructors,'R03',p.instructorBreakMinutes,'INSTRUCTOR_OVERLAP','INSTRUCTOR_BREAK'],[commonGroups,'R05',p.groupBreakMinutes,'GROUP_OVERLAP','GROUP_BREAK']] as const) {
        if (!entities.length) continue;
        const buffered=intersection(expand(span(a),0,minutes,rule,ids),expand(span(b),0,minutes,rule,ids));
        if (buffered) add({rule,code:raw?overlapCode:breakCode,status:'conflict',sessionIds:ids,entityIds:entities,interval:interval(raw??buffered),explanation:raw?'The same declared instructor or group has overlapping training intervals.':'The same declared instructor or group has less than the configured minimum break.'});
      }
      const za=allocations.find(l=>l.sessionId===a.id)!.zoneId,zb=allocations.find(l=>l.sessionId===b.id)!.zoneId;
      const shared=segments.filter(l=>l.zoneId===za).map(l=>l.segmentId).filter(id=>segments.some(l=>l.zoneId===zb&&l.segmentId===id));
      if (za===zb || shared.length) {
        const overlap=intersection(expand(span(a),p.setupMinutes,p.zoneTurnaroundMinutes,'R06',ids),expand(span(b),p.setupMinutes,p.zoneTurnaroundMinutes,'R06',ids));
        if (overlap) add({rule:'R06',code:za===zb?'ZONE_OCCUPANCY':'SHARED_SEGMENT_OCCUPANCY',status:'conflict',sessionIds:ids,entityIds:[...new Set([za,zb,...shared])],interval:interval(overlap),explanation:'Exclusive physical occupancy overlaps after setup and turnaround expansion, regardless of spare headcount capacity.'});
      }
    }
    for (const pool of [...s.equipmentPools].sort((a,b)=>ascii(a.id,b.id))) {
      const bookings=reservations.filter(r=>r.poolId===pool.id).flatMap(r=>{
        const session=sessions.find(x=>x.id===r.sessionId);
        if (!session) return [];
        return [{sessionId:r.sessionId,quantity:r.quantity,...expand(span(session),p.setupMinutes,p.equipmentTurnaroundMinutes,'R08',[session.id])}];
      });
      for (const overload of sweepEquipment(bookings,exact(BigInt(pool.totalUnits)-BigInt(pool.unavailableUnits),'R08'))) findings.push({rule:'R08',code:'EQUIPMENT_OVERLOAD',status:'conflict',poolId:pool.id,entityIds:[pool.id],sessionIds:overload.sessionIds,interval:interval(overload),totalDemand:overload.totalDemand,availableSupply:overload.availableSupply,deficit:overload.deficit,policyRef,explanation:'Concurrent buffered reservations exceed available pool supply (total minus unavailable units).'});
    }
    for (const session of sessions) {
      if (session.practiceType!=='jo' && session.practiceType!=='bokken') continue;
      const requirement=p.equipmentRequirements.find(r=>r.practiceType===session.practiceType);
      if (!requirement) { add({rule:'R09',code:'PRACTICE_POLICY_MISSING',status:'unknown',sessionIds:[session.id],entityIds:[],explanation:'Applicable practice equipment policy is absent; requirements are not inferred.'}); continue; }
      if (requirement.unitsPerParticipant===0) { add({rule:'R09',code:'PRACTICE_POLICY_INVALID',status:'invalid_input',sessionIds:[session.id],entityIds:[],explanation:'An applicable weapons practice policy requires a positive per-participant quantity. Zero is structurally representable but does not define this practice requirement.'}); continue; }
      const count=heads.get(session.id);
      if (count===undefined) { add({rule:'R09',code:'EQUIPMENT_DEMAND_UNKNOWN',status:'unknown',sessionIds:[session.id],entityIds:[],explanation:'Required equipment quantity is unknown because aggregate group composition is unconfirmed; zero demand is not inferred.'}); continue; }
      const required=exact(BigInt(count)*BigInt(requirement.unitsPerParticipant),'R09',[session.id]);
      const matching=reservations.filter(r=>r.sessionId===session.id && s.equipmentPools.find(x=>x.id===r.poolId)!.equipmentType===requirement.equipmentType);
      const actual=exact(matching.reduce((n,r)=>n+BigInt(r.quantity),0n),'R09',[session.id]);
      if (actual<required) add({rule:'R09',code:'EQUIPMENT_REQUIREMENT_SHORTFALL',status:'conflict',sessionIds:[session.id],entityIds:matching.map(r=>r.poolId),interval:interval(span(session)),actual,required,explanation:'Compatible reserved equipment does not meet the policy quantity derived from known participants.'});
    }
    return finish(findings);
  } catch (error) {
    if (!(error instanceof ArithmeticBounds)) throw error;
    return finish([{rule:error.rule,code:'ARITHMETIC_BOUNDS',status:'invalid_input',sessionIds:error.sessionIds,entityIds:[],policyRef,explanation:error.message}],true);
  }
}
