// Transport/presentation orchestration only. Every domain operation is delegated.
import type {SeminarSnapshot,InstructorUnavailableChange,StructuralResult,ResponseDraft} from '../generated-domain/types.ts';
import type {ProgramEvaluation} from '../generated-domain/program-types.ts';
import type {ImpactResult} from '../generated-domain/impact-types.ts';
import type {ResponseSession,WorkflowResult,LocalStateView,ResponsePreview,ApprovalRecord,HistoryEntry} from '../generated-domain/response-types.ts';
export interface DomainPorts {
  validateSeminarSnapshot:(s:unknown)=>StructuralResult<SeminarSnapshot>;
  validateChangeRepresentation:(c:unknown,s:unknown)=>StructuralResult<InstructorUnavailableChange>;
  validateResponseDraft:(d:unknown,s:unknown,c:unknown)=>StructuralResult<ResponseDraft>;
  evaluateProgram:(s:unknown)=>ProgramEvaluation;
  analyzeInstructorChange:(s:unknown,c:unknown,page?:number)=>ImpactResult;
  createResponseSession:(s:unknown,c:unknown,p:unknown)=>WorkflowResult<ResponseSession>;
}
export interface DemoSeed {snapshot:unknown;change:unknown;reviewPolicy:unknown;now:number}
export interface BrowserView {
  state:LocalStateView;validation:ProgramEvaluation;impact:ImpactResult|null;
  draft:ResponsePreview|null;approval:ApprovalRecord|null;changeRecorded:boolean;
  now:number;lastResult:unknown;lastAction:string;canReplay:boolean;
  preChangeHistory:readonly HistoryEntry[];
}
export type WirePayload={kind:'view';view:BrowserView}|{kind:'domain';result:unknown}|{kind:'transport-error';code:string};
export function createWireDispatcher(ports:DomainPorts,seed:DemoSeed){
  let session:ResponseSession|null=null,recorded=false,draftId:string|null=null,approval:ApprovalRecord|null=null,pageIndex=0,now=seed.now;
  let lastResult:unknown=null,lastAction='init',lastApplyRequest:unknown=null;
  let preChangeHistory:readonly HistoryEntry[]=[];
  function view():WirePayload {
    if(!session)return {kind:'transport-error',code:'NOT_INITIALIZED'};
    const state=session.getState();const readTime=Math.max(now,state.lastAcceptedTime);
    const d=draftId?session.getDraft(draftId,readTime):null;
    return {kind:'view',view:{state,validation:ports.evaluateProgram(state.source),impact:recorded?ports.analyzeInstructorChange(state.source,state.rootChange,pageIndex):null,draft:d?.ok?d.value:null,approval,changeRecorded:recorded,now:readTime,lastResult,lastAction,canReplay:lastApplyRequest!==null,preChangeHistory}};
  }
  return {execute(input:unknown):WirePayload {
    if(typeof input!=='string')return {kind:'transport-error',code:'WIRE_TEXT_REQUIRED'};
    if(new TextEncoder().encode(input).length>1048576)return {kind:'transport-error',code:'WIRE_LIMIT'};
    let parsed:unknown;try{parsed=JSON.parse(input);}catch{return {kind:'transport-error',code:'WIRE_JSON_INVALID'};}
    if(parsed===null||typeof parsed!=='object'||Array.isArray(parsed))return {kind:'transport-error',code:'WIRE_COMMAND_INVALID'};
    const c=parsed as Record<string,unknown>;
    if(c.op==='validate')return {kind:'domain',result:ports.validateSeminarSnapshot(c.snapshot)};
    if(c.op==='program')return {kind:'domain',result:ports.evaluateProgram(c.snapshot)};
    if(c.op==='impact')return {kind:'domain',result:ports.analyzeInstructorChange(c.snapshot,c.change,c.pageIndex as number|undefined)};
    if(c.op==='validateDraft')return {kind:'domain',result:ports.validateResponseDraft(c.draft,c.snapshot,c.change)};
    if(c.op==='init'){
      const created=ports.createResponseSession(c.snapshot??seed.snapshot,c.change??seed.change,c.reviewPolicy??seed.reviewPolicy);
      if(!created.ok)return {kind:'domain',result:created};
      session=created.value;recorded=c.recorded===true;draftId=null;approval=null;lastApplyRequest=null;preChangeHistory=[];pageIndex=0;now=typeof c.now==='number'?c.now:seed.now;lastResult=created.ok?{ok:true}:created;lastAction='init';return view();
    }
    if(!session)return {kind:'transport-error',code:'NOT_INITIALIZED'};
    if(typeof c.now==='number'&&Number.isSafeInteger(c.now)&&c.now>=0)now=c.now;
    if(c.op==='inspect')return view();
    if(c.op==='page'){pageIndex=c.pageIndex as number;lastAction='page';return view();}
    if(c.op==='setChange'){
      const previous=session.getState();
      if(previous.draftIds.length||previous.receipts.length)return {kind:'transport-error',code:'SCENARIO_LOCKED'};
      if(preChangeHistory.length+previous.history.length>32)return {kind:'transport-error',code:'SCENARIO_HISTORY_LIMIT'};
      const created=ports.createResponseSession(session.getState().source,c.change,session.getState().reviewPolicy);
      lastAction='setChange';lastResult=created.ok?{ok:true}:created;
      if(created.ok){preChangeHistory=[...preChangeHistory,...previous.history];session=created.value;recorded=true;pageIndex=0;}return view();
    }
    if(c.op==='edit'){
      const admitted=ports.validateSeminarSnapshot(c.snapshot);lastAction='edit';
      if(!admitted.ok){lastResult=admitted;return view();}
      const validation=ports.evaluateProgram(admitted.value);
      if(validation.outcome==='invalid_input'){lastResult={ok:false,code:'INVALID_INPUT',reasons:validation.findings.map(f=>f.code)};return view();}
      lastResult=session.refreshSource(admitted.value,now);return view();
    }
    if(c.op==='replay'){
      if(lastApplyRequest===null)return {kind:'transport-error',code:'NO_ACCEPTED_OPERATION'};
      lastAction='replay';lastResult=session.apply(lastApplyRequest,now);return view();
    }
    if(c.op!=='workflow')return {kind:'transport-error',code:'WIRE_COMMAND_INVALID'};
    const method=c.method;const at=c.now as number;lastAction=String(method);
    switch(method){
      case 'createDraft':{
        if(!recorded)return {kind:'transport-error',code:'CHANGE_REQUIRED'};
        const r=session.createDraft(c.request,at);lastResult=r;if(r.ok){draftId=r.value.representation.id;approval=null;}break;
      }
      case 'recordConsent':lastResult=session.recordConsent(c.request,at);break;
      case 'reviseDraft':lastResult=session.reviseDraft(c.request,c.operations,at);break;
      case 'approve':{const r=session.approve(c.request,at);lastResult=r;if(r.ok)approval=r.value;break;}
      case 'reject':lastResult=session.reject(c.request,at);break;
      case 'apply':{const r=session.apply(c.request,at);lastResult=r;if(r.ok)lastApplyRequest=c.request;break;}
      case 'refreshSource':lastResult=session.refreshSource(c.snapshot,at);break;
      case 'refreshReviewPolicy':lastResult=session.refreshReviewPolicy(c.reviewPolicy,at);break;
      default:return {kind:'transport-error',code:'WIRE_COMMAND_INVALID'};
    }
    return view();
  }};
}
