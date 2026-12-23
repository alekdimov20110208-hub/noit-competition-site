// SPDX-License-Identifier: GPL-3.0-only
import {useCallback,useEffect,useMemo,useRef,useState} from "react";
import {ChevronRight,RefreshCw,ShieldCheck,TriangleAlert,Wrench} from "lucide-react";
import {useI18n} from "../../i18n/index.ts";
import {PortalClientError} from "../../services/participantPortal.ts";
import {participantManagementApi,type Choice,type CommandKind,type ManagementRow,type OperationalState,type Queue,type Repair,type Resources} from "../../services/participantManagement.ts";
import {initialFilter} from "./management-state.ts";
import {acceptedDetailRevision,committed,recoverPointer,useLabelsFor,type Pointer} from "./lifecycle.ts";
import {Findings,RosterDecision,type Review,type Plan} from "./RosterDecision.tsx";
import {ResourceRepair} from "./ResourceRepair.tsx";
import {PublicationReview} from "./PublicationReview.tsx";
import "./lifecycle.css";

type Snapshot={state:OperationalState;rows:ManagementRow[]};
type Result=NonNullable<ReturnType<typeof committed>>;
export function OperationalRoster({queue,eventId,actorId,syntheticOnly=false}:{queue:Queue;eventId:string;actorId:string;syntheticOnly?:boolean}){
 const {language,t}=useI18n(),l=useLabelsFor(language);
 const api=useMemo(()=>participantManagementApi(eventId),[eventId]);
 const key="budograph:roster:v1:"+eventId+":"+actorId,derived=queue.attendanceMode==="DERIVED";
 const [data,setData]=useState<Snapshot|null>(null),[busy,setBusy]=useState(false);
 const [pending,setPending]=useState<Pointer|null>(null),[failure,setFailure]=useState(""),[blocked,setBlocked]=useState(false);
 const [result,setResult]=useState<Result|null>(null),[review,setReview]=useState<Review|null>(null);
 const [plan,setPlan]=useState<Plan|null>(null),[resources,setResources]=useState<Resources|null>(null);
 const [filter,setFilter]=useState("ALL"),[query,setQuery]=useState("");
 const generation=useRef(0),working=useRef(false);
 const close=useCallback(()=>{setReview(null);setPlan(null);setResources(null);setFailure("");},[]);
 const deny=useCallback(()=>{
  generation.current++;working.current=false;setBusy(false);close();setData(null);setResult(null);setBlocked(true);setFailure("denied");
 },[close]);
 const load=useCallback(async(g:number)=>{
  if(!derived)return;
  const rows:ManagementRow[]=[];
  let cursor:string|null=null;
  do{
   const page:Queue=await api.queue({...initialFilter,workflow:"ALL",direction:"desc"},50,cursor);
   if(g!==generation.current)return;
   if(page.eventId!==eventId||page.attendanceMode!=="DERIVED"||page.start!==rows.length||page.total>200)throw Error("STALE");
   rows.push(...page.rows);cursor=page.nextCursor;
   if(cursor&&!page.rows.length||!cursor&&rows.length!==page.total)throw Error("STALE");
  }while(cursor);
  const state=await api.state();
  if(g!==generation.current)return;
  if(!["VALID","CONFLICTED","STALE"].includes(state.state)||new Set(rows.map(r=>r.id)).size!==rows.length)throw Error("STALE");
  setData({state,rows});
 },[api,eventId,derived]);
 const work=useCallback(async(fn:(g:number)=>Promise<void>)=>{
  if(working.current)return;
  const g=++generation.current;working.current=true;setBusy(true);setFailure("");
  try{await fn(g);}
  catch(e){
   if(g!==generation.current)return;
   if(e instanceof PortalClientError&&[401,403].includes(e.status)){
    close();setData(null);setResult(null);setBlocked(true);setFailure("denied");
   }else setFailure(e instanceof PortalClientError&&e.status===429?"rate":e instanceof PortalClientError&&e.code==="NATIVE_CONFLICT"?"native":"stale");
  }finally{if(g===generation.current){working.current=false;setBusy(false);}}
 },[close]);
 const reload=useCallback(()=>work(async g=>{
  setData(null);
  try{setPending(recoverPointer(sessionStorage.getItem(key)));setBlocked(false);}
  catch{setBlocked(true);setFailure("storage");return;}
  await load(g);
 }),[key,load,work]);
 const invalidateRun=useCallback(()=>{generation.current++;working.current=false;},[]);
 useEffect(()=>{
  void reload();
  return invalidateRun;
 },[invalidateRun,reload]);
 const rows=data?.rows??[],state=data?.state;
 const group=(id:string|null|undefined)=>queue.groups.find(g=>g.id===id)?.label??"—";
 function open(row:ManagementRow){void work(async g=>{
  const detail=row.pendingKind&&row.pendingKind!=="WITHDRAWAL"?await api.detail(row.id,acceptedDetailRevision(row)):null;
  if(detail&&(detail.item.version!==row.version||detail.item.revision!==row.revision||detail.item.id!==row.id))throw Error("STALE");
  if(g===generation.current)setReview({row,detail});
 });}
 function preview(choice:Choice|null){void work(async g=>{
  const projection=await api.project(choice);
  if(choice&&choice.action!==projection.action||!projection.token||!Array.isArray(projection.counts))throw Error("STALE");
  if(g===generation.current)setPlan({choice,projection});
 });}
 function execute(kind:CommandKind,repair?:Repair,recover?:Pointer){
  if(blocked||(!recover&&pending)||(!recover&&!repair&&!plan))return;
  void work(async g=>{
   const pointer=recover??{key:crypto.randomUUID(),kind};
   if(!recover){
    try{
     if(sessionStorage.getItem(key)!==null)throw Error("PENDING");
     sessionStorage.setItem(key,JSON.stringify(pointer));
    }catch{setFailure("storage");return;}
   }
   setPending(pointer);setResult(null);
   let outcome;
   try{
    outcome=recover?await api.recover(pointer.key,kind==="CUTOVER"):repair?await api.restore(repair,pointer.key):
     await api.decide(pointer.key,plan!.projection.token,kind==="CUTOVER",kind==="REMOVE"&&plan!.projection.conflictedRemovalApprovalRequired===true);
   }catch(e){
    if(g!==generation.current)return;
    if(!recover&&e instanceof PortalClientError&&!e.uncertain&&[400,401,403,404,409,422,429].includes(e.status)){
     sessionStorage.removeItem(key);setPending(null);
    }else close();
    throw e;
   }
   if(g!==generation.current)return;
   close();
   const effect=committed(outcome,pointer);
   if(!effect)return;
   sessionStorage.removeItem(key);setPending(null);setResult(effect);setData(null);
   if(!derived||kind==="CUTOVER"){window.location.reload();return;}
   await load(g);
  });
 }
 const error=failure==="denied"?l("Достъпът до събитието е отказан.","Event access denied."):
  failure==="storage"?l("Не може да се запази ключ за възстановяване. Проверете настройките на раздела.","Cannot retain the recovery key. Check tab storage."):
  failure==="rate"?l("Изчакайте преди следващата проверка.","Please wait before checking again."):
  failure==="native"?l("Промяната не решава конфликта.","This change does not resolve the conflict."):
  failure?l("Данните може да са променени. Обновете списъка и прегледайте отново.","Details may have changed. Refresh and review again."):"";
 const lock=busy||!!pending||blocked;
 const tabs=[["ALL",l("Всички","All")],["INITIAL",l("Нови","New")],["CORRECTION",l("Корекции","Corrections")],["WITHDRAWAL",l("Оттегляния","Withdrawals")],["ACTIVE",l("Потвърдени","Confirmed")],["REVIEWED",l("Решени","Reviewed")]] as const;
 const visible=rows.filter(r=>(filter==="ALL"||filter===r.pendingKind||filter===r.participationStatus||filter==="REVIEWED"&&!r.pendingKind)&&r.name.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
 const valid=state?.state==="VALID";
 const status=(r:ManagementRow)=>r.pendingKind==="INITIAL"?l("Нова заявка","New request"):r.pendingKind==="CORRECTION"?l("Чакаща корекция","Pending correction"):r.pendingKind==="WITHDRAWAL"?l("Оттегляне","Withdrawal"):
  r.lastDecision==="REJECTED"?l("Отказ","Declined"):r.lastDecision==="DUPLICATE"?l("Дубликат","Duplicate"):r.participationStatus==="REMOVED"?l("Премахнат","Removed"):l("Прегледана","Reviewed");
 return <section className="roster" aria-busy={busy} aria-label={l("Списък на участниците","Participant roster")}>
  {pending&&!blocked&&<div className="management-warning" role="status">{l("Резултатът не е потвърден. Проверете разписката преди ново действие.","Outcome unknown. Check the receipt before any new action.")}
   <button className="button button--secondary" disabled={busy} onClick={()=>execute(pending.kind,undefined,pending)}>{l("Провери разписката","Check receipt")}</button></div>}
  {result&&<div className="management-result" role="status">{l("Записано","Recorded")} · {result.action} · {result.active} {l("потвърдени","confirmed")} · {result.uniqueEdges} {l("участия в сесии","session places")} · v{result.programRevision}</div>}
  {error&&!plan&&!review&&!resources&&<div role="alert" className="management-alert">{error}</div>}
  {busy&&!data&&<p role="status">{derived?t("management.loading"):l("Обработване…","Working…")}</p>}
  {!derived?<div className="management-actions">
   <button className="button button--secondary" disabled={lock||!queue.overview.reviewed} onClick={()=>preview(null)}>{l("Преглед на целия списък за потвърждение","Preview roster cutover")}</button>
   <span className="management-muted">{l("След подготовка на всички заявки","After preparing all requests")}</span>
  </div>:<>
   <div className="roster-top"><strong>{l("Организатор","Organizer")}</strong><button className="button button--secondary" disabled={busy} onClick={()=>void reload()}><RefreshCw size={16}/>{l("Обнови списъка","Refresh roster")}</button></div>
   {state&&<>
    <dl className="management-overview">
     <div><dt>{l("Потвърдени","Confirmed")}</dt><dd>{state.active}</dd></div>
     <div><dt>{l("Чакат решение","Awaiting review")}</dt><dd>{rows.filter(r=>r.pendingKind).length}</dd></div>
     {state.counts.map(c=><div key={c.groupId}><dt>{group(c.groupId)}</dt><dd>{c.count}</dd></div>)}
    </dl>
    <div className={valid?"roster-gate":"roster-gate management-warning"}>
     <div className="roster-top"><strong>{valid?<ShieldCheck size={18}/>:<TriangleAlert size={18}/>}{state.state} · v{state.programRevision}</strong>
      {!valid&&<button className="button button--secondary" disabled={lock} onClick={()=>void work(async g=>{
       const next=await api.resources();if(next.revision!==state.programRevision)throw Error("STALE");if(g===generation.current)setResources(next);
      })}><Wrench size={16}/>{l("Провери ресурсите","Review resources")}</button>}
     </div>
     <p>{valid?l("Програмата е проверена. Бройките са за потвърдено участие, без отчитане на присъствие.","Program checked. Counts show confirmed places, not attendance."):
      l("Нови потвърждения и бъдещо публикуване са блокирани. Нужна е успешна проверка.","New confirmations and future publication are blocked until a successful check.")}</p>
     {state.state==="STALE"&&<strong>{l("Изчаква проверка. Последни известни причини","Recheck pending. Last known findings")}</strong>}
     <Findings items={state.blockers}/>
    </div>
   </>}
   <PublicationReview key={eventId+":"+actorId} {...{api,eventId,actorId,reload,deny}} locked={lock} source={state}/>
   {state&&<>
    <div className="roster-tools"><div className="roster-tabs" role="group" aria-label={l("Статус","Status")}>{tabs.map(([id,label])=>
     <button key={id} type="button" aria-pressed={id===filter} onClick={()=>setFilter(id)}>{label}</button>)}</div>
     <input type="search" aria-label={l("Търси по име","Search by name")} placeholder={l("Търси по име","Search by name")} value={query} onChange={e=>setQuery(e.target.value)}/></div>
    <div className="management-queue">{visible.length?visible.map(r=>
     <button className="roster-row" key={r.id} disabled={lock} onClick={()=>open(r)}>
      <span className="management-private">
       {r.pendingKind==="CORRECTION"&&<small>{l("Предложено име","Proposed name")}</small>}
       <strong>{r.name}</strong><small>{queue.clubs.find(c=>c.id===r.clubId)?.label} · v{r.version}</small>
      </span>
      <span>{r.pendingKind==="CORRECTION"?<><small>{l("Потвърдена група","Confirmed group")}</small>{group(r.acceptedGroupId)}</>:group(r.acceptedGroupId??r.groupId)}</span>
      <span>{r.participationStatus==="ACTIVE"&&<span className="management-badge management-badge--ready">ACTIVE</span>}
       <span className={"management-badge"+(r.pendingKind?" management-badge--warning":"")}>{status(r)}</span></span>
      <ChevronRight size={17} aria-hidden="true"/>
     </button>):<p className="management-empty" role="status">{l("Няма видими заявки в тази категория.","No visible requests in this category.")}</p>}</div>
   </>}
  </>}
  {(review||plan)&&<RosterDecision pilotEvent={syntheticOnly?eventId:undefined} {...{queue,rows,review,plan,close,busy,preview,valid,error}} approve={()=>execute(plan?.choice?.action??"CUTOVER")}/>}
  {resources&&<ResourceRepair {...{close,busy,error}} data={resources} submit={repair=>execute(repair.action,repair)}/>}
 </section>;
}
