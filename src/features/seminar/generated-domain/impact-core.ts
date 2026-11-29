// SPDX-License-Identifier: GPL-3.0-only
import type { SeminarSnapshot,InstructorUnavailableChange,TaskId,SessionId } from './types.ts';
import type { ImpactNode,WitnessRelation,ImpactProvenance,ImpactResult,WitnessIndexEntry,DetailedWitness,MissingAssignment } from './impact-types.ts';
import { ascii,intersection,interval } from './program-arithmetic.ts';
import { instantEpoch } from './time.ts';
import { evaluateAdmittedProgram } from './program-evaluate.ts';
interface Edge {readonly to:ImpactNode;readonly relationship:WitnessRelation}
interface Path {readonly nodes:readonly ImpactNode[];readonly relationships:readonly WitnessRelation[]}
const key=(entity:ImpactNode)=>`${entity.kind}:${entity.id}`;
const pathKey=(path:Path)=>path.nodes.map((n,i)=>`${key(n)}|${path.relationships[i]??''}`).join('\n');
function better(a:Path,b:Path):boolean {return a.nodes.length<b.nodes.length || (a.nodes.length===b.nodes.length&&ascii(pathKey(a),pathKey(b))<0);}
function append(path:Path,edge:Edge):Path {return {nodes:[...path.nodes,edge.to],relationships:[...path.relationships,edge.relationship]};}
function canonical(value:unknown):unknown {
  if(Array.isArray(value))return value.map(canonical);
  if(value!==null&&typeof value==='object')return Object.fromEntries(Object.entries(value).sort(([a],[b])=>ascii(a,b)).map(([k,v])=>[k,canonical(v)]));
  return value;
}
export function canonicalImpactJson(result:ImpactResult):string {return JSON.stringify(canonical(result));}
// Admitted-input kernel only. Public untrusted input is assessed by impact.ts.
export function assessAdmittedChange(s:SeminarSnapshot,c:InstructorUnavailableChange,provenance:ImpactProvenance,pageIndex:number):ImpactResult {
  const root:ImpactNode={kind:'instructor',id:c.instructorId};
  const graph=new Map<string,Edge[]>();
  const add=(from:ImpactNode,to:ImpactNode,relationship:WitnessRelation)=>{
    const k=key(from),existing=graph.get(k)??[];existing.push({to,relationship});graph.set(k,existing);
  };
  const changeSpan={start:instantEpoch(c.interval.startAt)!,end:instantEpoch(c.interval.endAt)!};
  const missing:MissingAssignment[]=[];
  for(const a of s.relationships) {
    if(a.kind!=='teaching_assignment'||a.instructorId!==c.instructorId||a.role!=='lead'||a.confirmation==='declined')continue;
    const session=s.sessions.find(x=>x.id===a.sessionId)!;
    if(session.status!=='planned')continue;
    const overlap=intersection(changeSpan,{start:instantEpoch(session.interval.startAt)!,end:instantEpoch(session.interval.endAt)!});
    if(!overlap)continue;
    add(root,{kind:'session',id:session.id},'required_teaching_assignment');
    missing.push({rule:'R12',code:'REQUIRED_INSTRUCTOR_UNAVAILABLE',instructorId:c.instructorId,sessionId:session.id,role:'lead',previousConfirmation:a.confirmation,assignmentSourceRevision:a.sourceRevision,originalSessionInterval:{...session.interval},overlapInterval:interval(overlap),missingRequiredLeadCount:1,resolution:'pending_human_resolution',explanation:'Explicit unavailability overlaps this planned required-lead assignment. Existing availability declarations do not erase this known disruption; session and reservations remain unchanged.'});
  }
  // Only permitted causal directions. Groups have no outgoing causal edges.
  for(const r of s.relationships) {
    if(r.kind==='session_group')add({kind:'session',id:r.sessionId},{kind:'group',id:r.groupId},'session_group');
    if(r.kind==='task_session_link')add({kind:'session',id:r.sessionId},{kind:'task',id:r.taskId},'review_on_change');
    if(r.kind==='task_prerequisite')add({kind:'task',id:r.prerequisiteTaskId},{kind:'task',id:r.dependentTaskId},'task_prerequisite');
  }
  for(const edges of graph.values())edges.sort((a,b)=>ascii(key(a.to),key(b.to))||ascii(a.relationship,b.relationship));
  const paths=new Map<string,Path>([[key(root),{nodes:[root],relationships:[]}]]);
  const queue:ImpactNode[]=[root];
  // Sorted-neighbor BFS discovers shortest, ASCII-first permitted paths once.
  for(let i=0;i<queue.length;i++) {
    const from=queue[i]!,path=paths.get(key(from))!;
    for(const e of graph.get(key(from))??[]) {
      if(paths.has(key(e.to)))continue;
      paths.set(key(e.to),append(path,e));queue.push(e.to);
    }
  }
  const direct=missing.map(m=>m.sessionId).sort(ascii);
  const directSet=new Set<SessionId>(direct);
  const groups=s.groups.filter(g=>paths.has(key({kind:'group',id:g.id}))).map(g=>g.id).sort(ascii);
  const tasks=s.taskReferences.filter(t=>paths.has(key({kind:'task',id:t.id}))).map(t=>t.id).sort(ascii);
  const directTasks=[...new Set(s.relationships.flatMap(r=>r.kind==='task_session_link'&&directSet.has(r.sessionId)?[r.taskId]:[]))].sort(ascii);
  const directTaskSet=new Set<TaskId>(directTasks);
  const transitive=tasks.filter(id=>!directTaskSet.has(id));
  const context=new Map<string,Path>();
  function addContext(from:ImpactNode,to:ImpactNode,relationship:WitnessRelation):void {
    const source=paths.get(key(from));if(!source)return;
    const candidate=append(source,{to,relationship}),old=context.get(key(to));
    if(!old||better(candidate,old))context.set(key(to),candidate);
  }
  // Context is evaluated after causal closure and is never enqueued.
  for(const r of s.relationships) {
    if(r.kind==='group_club_contribution')addContext({kind:'group',id:r.groupId},{kind:'club',id:r.clubId},'group_club_contribution');
    if(r.kind==='session_zone_allocation')addContext({kind:'session',id:r.sessionId},{kind:'zone',id:r.zoneId},'session_zone_allocation');
    if(r.kind==='equipment_reservation')addContext({kind:'session',id:r.sessionId},{kind:'pool',id:r.poolId},'equipment_reservation');
  }
  const clubs=s.clubs.filter(x=>context.has(key({kind:'club',id:x.id}))).map(x=>x.id).sort(ascii);
  const zones=s.zones.filter(x=>context.has(key({kind:'zone',id:x.id}))).map(x=>x.id).sort(ascii);
  const pools=s.equipmentPools.filter(x=>context.has(key({kind:'pool',id:x.id}))).map(x=>x.id).sort(ascii);
  const entries:{index:WitnessIndexEntry;path:Path}[]=[];
  for(const [map,purpose] of [[paths,'causal'],[context,'context_only']] as const)for(const [k,path] of map) {
    if(k===key(root))continue;
    const n=path.nodes.length;
    entries.push({index:{target:path.nodes[n-1]!,predecessor:path.nodes[n-2]!,relationship:path.relationships[n-2]!,purpose,fullNodeCount:n},path});
  }
  entries.sort((a,b)=>ascii(key(a.index.target),key(b.index.target)));
  const totalPages=Math.ceil(entries.length/50);
  if(pageIndex!==0&&pageIndex>=totalPages)return {ok:false,scope:'instructor-unavailability-impact-only',outcome:'invalid_input',error:{stage:'request',code:'INVALID_PAGE',path:'$.pageIndex'}};
  const selected=entries.slice(pageIndex*50,pageIndex*50+50);
  const witnesses:DetailedWitness[]=selected.map(({index,path})=>({target:index.target,purpose:index.purpose,nodes:path.nodes.slice(0,50),relationships:path.relationships.slice(0,49),fullNodeCount:path.nodes.length,omittedNodeCount:Math.max(0,path.nodes.length-50),pathTruncated:path.nodes.length>50}));
  const unaffectedSessions=s.sessions.filter(x=>!directSet.has(x.id)).map(x=>x.id).sort(ascii);
  const unaffectedTasks=s.taskReferences.filter(x=>!tasks.includes(x.id)).map(x=>x.id).sort(ascii);
  const overlong=entries.filter(e=>e.path.nodes.length>50).length;
  return {ok:true,scope:'instructor-unavailability-impact-only',outcome:direct.length?'pending_resolution':'no_causal_disruption',rootChange:c,provenance,
    scenario:{kind:'read-only-explicit-unavailability-overlay',sourceSnapshotUnchanged:true,createsRevision:false,overridesHistoricalFacts:false},
    directSessionIds:direct,affectedGroupIds:groups,directReviewTaskIds:directTasks,transitiveReviewTaskIds:transitive,reviewTaskIds:tasks,
    contextOnly:{clubIds:clubs,zoneIds:zones,equipmentPoolIds:pools,propagation:'terminal_informational_only'},
    unaffected:{sessionIds:unaffectedSessions,groupIds:s.groups.filter(x=>!groups.includes(x.id)).map(x=>x.id).sort(ascii),taskIds:unaffectedTasks,otherInstructorIds:s.instructors.filter(x=>x.id!==c.instructorId).map(x=>x.id).sort(ascii),clubsOutsideContext:s.clubs.filter(x=>!clubs.includes(x.id)).map(x=>x.id).sort(ascii),zonesOutsideContext:s.zones.filter(x=>!zones.includes(x.id)).map(x=>x.id).sort(ascii),poolsOutsideContext:s.equipmentPools.filter(x=>!pools.includes(x.id)).map(x=>x.id).sort(ascii),meaning:'outside this change projection; not proof of operational validity'},
    counts:{disruptedSessions:direct.length,affectedGroups:groups.length,directReviewTasks:directTasks.length,transitiveReviewTasks:transitive.length,reviewTasks:tasks.length,contextClubs:clubs.length,contextZones:zones.length,contextPools:pools.length,unaffectedSessions:unaffectedSessions.length,unaffectedTasks:unaffectedTasks.length,participantCount:'not_computed'},
    missingRequiredAssignments:missing.sort((a,b)=>ascii(a.sessionId,b.sessionId)),
    taskReviewProjection:tasks.map(id=>({taskId:id,category:directTaskSet.has(id)?'direct':'transitive',originalStatus:s.taskReferences.find(t=>t.id===id)!.status,requiresReview:true})),
    witnessIndex:entries.map(e=>e.index),witnesses,
    detail:{pageIndex,pageSize:50,maxPathNodes:50,totalWitnesses:entries.length,totalPages,returnedWitnesses:witnesses.length,witnessesOmittedOnThisPage:entries.length-witnesses.length,totalOverlongPaths:overlong,pathsTruncatedOnThisPage:witnesses.filter(w=>w.pathTruncated).length,hasNextPage:pageIndex+1<totalPages,detailsTruncated:entries.length>witnesses.length||overlong>0,exactIdsAndCountsPreserved:true},
    validation:{basis:'unchanged_input_snapshot',program:evaluateAdmittedProgram(s),explicitChangeAssessment:'R12 missingRequiredAssignments is separate and authoritative for this declared unavailability'},humanEventApproval:'not_evaluated'};
}
