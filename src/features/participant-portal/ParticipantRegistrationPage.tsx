// SPDX-License-Identifier: GPL-3.0-only
import {useCallback,useEffect,useMemo,useRef,useState} from "react";
import {flushSync} from "react-dom";
import {BrandWordmark} from "../../components/BrandWordmark.tsx";
import {PageHeader} from "../../components/PageHeader.tsx";
import {PreferencesControls} from "../../components/PreferencesControls.tsx";
import {CalendarDays,MapPin,Clock3,ArrowRight,KeyRound,LockKeyhole,AlertCircle,LoaderCircle,Check} from "lucide-react";
import {useI18n,type MessageKey} from "../../i18n/index.ts";
import {portalTab,portalApi,PortalClientError,type PublicPortal,type OwnAccess,type Declaration,type InitialIntent} from "../../services/participantPortal.ts";
import {CodeSaveStep} from "./CodeSaveStep.tsx";
import {RegistrationForm} from "./RegistrationForm.tsx";
import {OwnRequestStatus} from "./OwnRequestStatus.tsx";
import {pendingOperation,rememberOperation,forgetOperation,type PendingOperation,safePanel} from "./state.ts";
import {PersonalSchedule} from "./PersonalSchedule.tsx";
import "./portal.css";

type View="correct"|"loading"|"entry"|"code"|"form"|"status"|"unknown"|"unavailable";
function tabStorage(){try{return window.sessionStorage;}catch{return undefined;}}
export function ParticipantRegistrationPage({eventId}:{eventId:string}){
 const {t,language}=useI18n(),api=useMemo(()=>portalApi(eventId),[eventId]);
 const [info,setInfo]=useState<PublicPortal|null>(null),[access,setAccess]=useState<OwnAccess|null>(null),[view,setView]=useState<View>("loading"),[busy,setBusy]=useState(false),[code,setCode]=useState(""),[exchange,setExchange]=useState(false),[enteredCode,setEnteredCode]=useState(""),[message,setMessage]=useState<{key:MessageKey;params?:{seconds:number}}|null>(null),[lostStart,setLostStart]=useState(false),[pending,setPending]=useState<PendingOperation|null>(()=>pendingOperation(eventId,tabStorage(),true));
 // Keep the schedule retry available without presenting a disputed status as confirmed.
 const [restricted,setRestricted]=useState<{availability:"CLOSED"|"UNAVAILABLE";configVersion?:number}|null>(null);
 const [unverified,setUnverified]=useState(false);
 const [submitted,setSubmitted]=useState<{request:string;revision:number;kind:"CORRECTION"|"WITHDRAWAL"}|null>(null);
 const attempt=useRef<InitialIntent|null>(null),epoch=useRef(0),errorRef=useRef<HTMLDivElement>(null),busyRef=useRef(false);
 const invalidate=useCallback(()=>{epoch.current++;},[]);
 const error=useCallback((e:unknown)=>{
  if(e instanceof PortalClientError && e.status===404){
    setInfo(null);setAccess(null);setCode("");setEnteredCode("");setExchange(false);attempt.current=null;
    setRestricted(null);setView("unavailable");return;
  }
  if(e instanceof PortalClientError&&e.status===401){setAccess(null);setCode("");setView("entry");attempt.current=null;}setMessage(e instanceof PortalClientError&&e.code==="INCOMPATIBLE_GROUP"?{key:"portal.modeMismatch"}:e instanceof PortalClientError&&e.code==="ALREADY_STARTED"?{key:"portal.unknown"}:e instanceof PortalClientError&&e.status===429?{key:"portal.rate",params:{seconds:e.retryAfter??60}}:e instanceof PortalClientError&&["STALE_CONFIG","STALE_REQUEST","CONFIG_REFRESH_REQUIRED"].includes(e.code)?{key:"portal.stale"}:e instanceof PortalClientError&&e.status===401?{key:"portal.unavailable"}:{key:"portal.error"});requestAnimationFrame(()=>errorRef.current?.focus());},[]);
 const blank=useCallback(()=>{epoch.current++;setSubmitted(null);attempt.current=null;setCode("");setEnteredCode("");setAccess(null);setView("loading");setBusy(false);busyRef.current=false;},[]);
 const load=useCallback(async()=>{
  const generation=++epoch.current;setView("loading");setAccess(null);setCode("");setRestricted(null);setInfo(null);setMessage(null);
  const [publicResult,privateResult]=await Promise.allSettled([api.information(),api.self()]);if(generation!==epoch.current)return;
  const publicInfo=publicResult.status==="fulfilled"&&"eventId" in publicResult.value?publicResult.value:null;
  const limited=publicResult.status==="fulfilled"&&!("eventId" in publicResult.value)?publicResult.value:null;
  // An interrupted private read is not proof of an empty browser session.
  // Never offer a fresh draft while the previous request is indeterminate.
  if(privateResult.status==="rejected" && !(privateResult.reason instanceof PortalClientError&&privateResult.reason.status===401)){
    setView("unavailable");setExchange(false);setEnteredCode("");
    const failure=privateResult.reason;
    if(failure instanceof PortalClientError && failure.status===429)
      setMessage({key:"portal.rate",params:{seconds:failure.retryAfter??60}});
    return;
  }
  setRestricted(limited);
  if(publicResult.status==="rejected" && publicResult.reason instanceof PortalClientError && publicResult.reason.status===429){
    setMessage({key:"portal.rate",params:{seconds:publicResult.reason.retryAfter??60}});
  }
  setInfo(publicInfo);const current=privateResult.status==="fulfilled"?privateResult.value:null;
  setUnverified(false);setAccess(current);const pointer=pendingOperation(eventId,tabStorage(),true);setPending(pointer);
  if(pointer){setView("unknown");return;}
  const panel=safePanel(current);setView(panel==="status"?"status":publicInfo||limited?.configVersion||current?"entry":"unavailable");
 },[api,eventId]);
 useEffect(()=>{
   function hide(){flushSync(()=>{blank();setExchange(false);setMessage(null);setInfo(null);});}
   function show(){if(document.visibilityState==="visible"){hide();void load();}}
   function restore(e:PageTransitionEvent){if(e.persisted)show();}
   function visibility(){if(document.visibilityState==="hidden")hide();else show();}
   function offline(){hide();setView("unavailable");}
   const channel=typeof BroadcastChannel==="function"?new BroadcastChannel("budograph:private-session"):null;
   if(channel)channel.onmessage=e=>{if(e.data?.from!==portalTab){hide();setView("unavailable");}};
   if(document.visibilityState==="visible")void load();
   window.addEventListener("pagehide",hide);window.addEventListener("pageshow",restore);
   window.addEventListener("offline",offline);window.addEventListener("online",show);
   window.addEventListener("popstate",show);document.addEventListener("visibilitychange",visibility);
   return()=>{invalidate();channel?.close();window.removeEventListener("pagehide",hide);window.removeEventListener("pageshow",restore);
     window.removeEventListener("offline",offline);window.removeEventListener("online",show);
     window.removeEventListener("popstate",show);document.removeEventListener("visibilitychange",visibility);};
 },[blank,load,invalidate]);
 useEffect(()=>{
   // The schedule checks itself. In all other active views, revalidate the
   // exact root without renewing its session or replaying a command.
   if(!access || (view==="status" && access.participationStatus==="ACTIVE"))return;
   const requestId=access.requestId;
   let active=true;
   const timer=window.setInterval(async()=>{
     if(document.visibilityState!=="visible" || busyRef.current)return;
     const generation=epoch.current;
     const own=await api.self().catch(()=>null);
     if(active && generation===epoch.current && !busyRef.current && own?.requestId!==requestId){
       blank();setView("unavailable");setMessage({key:"portal.unavailable"});
     }
   },30000);
   return()=>{active=false;window.clearInterval(timer);};
 },[view,access,api,blank]);
 useEffect(()=>{if(!access)return;const timeout=window.setTimeout(()=>{blank();setView("entry");setMessage({key:"portal.unavailable"});},Math.max(0,new Date(access.expiresAt).getTime()-Date.now()));return()=>window.clearTimeout(timeout);},[access,blank]);
 async function work(fn:(generation:number)=>Promise<void>){if(busyRef.current)return;busyRef.current=true;setBusy(true);setMessage(null);const generation=epoch.current;try{await fn(generation);}catch(e){if(generation===epoch.current)error(e);}finally{if(generation===epoch.current){busyRef.current=false;setBusy(false);}}}
 const current=(generation:number)=>generation===epoch.current;
 async function start(){if(!info)return;await work(async generation=>{try{const {privateCode,...fact}=await api.start(info.configVersion,info.permanent);if(!current(generation))return;setAccess(fact);setCode(privateCode);setView("code");setLostStart(false);}catch(e){if(current(generation)&&e instanceof PortalClientError&&e.uncertain){setLostStart(true);setView("entry");}throw e;}});}
 async function exchangeCode(){const value=enteredCode;setEnteredCode("");await work(async generation=>{const fact=await api.exchange(value);if(!current(generation))return;const result=await api.self();if(!current(generation))return;if(result.requestId!==fact.requestId)throw new PortalClientError(401,"ACCESS_UNAVAILABLE");setUnverified(false);setAccess(result);setExchange(false);const pointer=pendingOperation(eventId,tabStorage(),true);setPending(pointer);setView(pointer?"unknown":result.workflow==="DRAFT"&&info?.canStart?"form":"status");});}
 async function submit(declaration:Declaration){if(!info||!access||pending)return;const intent:InitialIntent={expectedRequestVersion:access.requestVersion,expectedConfigVersion:info.configVersion,privateCodeSaved:true,declaration,operationKey:crypto.randomUUID()};attempt.current=intent;await sendInitial(intent);}
 async function sendInitial(intent:InitialIntent){await work(async generation=>{
  const pointer={eventId,kind:"INITIAL" as const,key:intent.operationKey};rememberOperation(pointer,tabStorage());setPending(pointer);
  try{
   const sent=await api.submit(intent);if(!current(generation))return;
   if(!sent?.requestId||sent.requestId!==access?.requestId||!Number.isSafeInteger(sent.revision))throw new PortalClientError(503,"OUTCOME_UNKNOWN",true);
   const own=await api.self();if(!current(generation))return;
   if(own.requestId!==sent.requestId)throw new PortalClientError(401,"ACCESS_UNAVAILABLE");
   forgetOperation(tabStorage(),eventId);setPending(null);attempt.current=null;setAccess(own);setView("status");
  }
  catch(e){if(current(generation)){if(e instanceof PortalClientError&&!e.uncertain&&e.status>=400&&e.status<500){forgetOperation(tabStorage(),eventId);setPending(null);}else setView("unknown");}throw e;}
 });}
 async function change(declaration?:Declaration){
  const configVersion=info?.configVersion??restricted?.configVersion;
  if(!configVersion||!access?.participationVersion||access.participationStatus!=="ACTIVE"||pending)return;
  const version=access.participationVersion;
  await work(async generation=>{
   const kind=declaration?"CORRECTION":"WITHDRAWAL";
   const pointer:PendingOperation={eventId,kind,key:crypto.randomUUID()};
   rememberOperation(pointer,tabStorage());setPending(pointer);
   try{
    const reply=await api.change({kind,expectedParticipationVersion:version,expectedConfigVersion:configVersion,
     expectedRequestVersion:access.requestVersion,operationKey:pointer.key,declaration});
    if(!current(generation))return;
    if(reply.requestId!==access.requestId||!Number.isSafeInteger(reply.revision))throw new PortalClientError(503,"OUTCOME_UNKNOWN",true);
    const own=await api.self();
    if(!current(generation))return;
    if(own.requestId!==access.requestId)throw new PortalClientError(401,"ACCESS_UNAVAILABLE");
    setSubmitted({request:reply.requestId,revision:reply.revision,kind});
    forgetOperation(tabStorage(),eventId);setPending(null);setAccess(own);setView("status");
   }catch(e){
    if(current(generation)){
     if(e instanceof PortalClientError&&!e.uncertain&&e.status>=400&&e.status<500){
      forgetOperation(tabStorage(),eventId);setPending(null);setView("status");
     }else setView("unknown");
    }
    throw e;
   }
  });
 }
 async function resolve(){if(!pending)return;await work(async generation=>{const receipt=await api.operation(pending.kind,pending.key);if(!current(generation))return;if(receipt.outcome!=="COMMITTED"){setMessage({key:"portal.unknown"});return;}forgetOperation(tabStorage(),eventId);setPending(null);attempt.current=null;const a=await api.self();if(!current(generation))return;setAccess(a);setView(a.workflow==="DRAFT"?"entry":"status");setMessage({key:"portal.operationDone"});});}
 async function refresh(){if(!access||document.visibilityState!=="visible")return;await work(async generation=>{const pointer={eventId,kind:"REFRESH" as const,key:crypto.randomUUID()};rememberOperation(pointer,tabStorage());setPending(pointer);try{const result=await api.refresh({action:"REFRESH",expectedSessionVersion:access.sessionVersion,operationKey:pointer.key});if(!current(generation))return;forgetOperation(tabStorage(),eventId);setPending(null);setAccess({...access,...result});}catch(e){if(current(generation)){if(e instanceof PortalClientError&&!e.uncertain&&e.status>=400&&e.status<500){forgetOperation(tabStorage(),eventId);setPending(null);}else setView("unknown");}throw e;}});}
 async function logout(){setSubmitted(null);setAccess(null);setCode("");attempt.current=null;setView(info||restricted?"entry":"unavailable");setExchange(false);await work(async generation=>{await api.logout(crypto.randomUUID());if(!current(generation))return;forgetOperation(tabStorage(),eventId);setPending(null);});}
 return <main className="portal portal-public" aria-busy={busy||view==="loading"}>
  <header className="portal-top"><BrandWordmark compact/><PreferencesControls/></header>
  <p className="portal-local"><LockKeyhole size={15} aria-hidden="true"/>{t(info&&!info.permanent?"portal.local":"portal.privateEntry")}</p>
  <PageHeader title={info?.eventName??t("portal.title")} description={view==="status"?(language==="bg"?"Личен статус на заявката":"Your request status"):view==="correct"?(language==="bg"?"Промяна на потвърдени данни":"Change confirmed details"):t("portal.intro")}/>
  {info&&["entry","form","code"].includes(view)?<section className={"portal-card portal-overview "+(view==="entry"?"":"portal-overview--compact")} aria-label={t("portal.eventDetails")}>
   <div className="portal-event-facts"><p><CalendarDays size={18} aria-hidden="true"/><span>{info.startDate} – {info.endDate}</span></p><p><Clock3 size={18} aria-hidden="true"/><span>{info.timeZone}</span></p>{info.place?<p><MapPin size={18} aria-hidden="true"/><span>{info.place}</span></p>:null}{info.disciplineLabel?<p className="portal-discipline">{info.disciplineLabel}</p>:null}</div>
   <p className="portal-block-label">{info.block.label}</p>
   {view==="entry"?<div className="portal-public-groups"><h2>{t("portal.publicGroups")}</h2><div className="portal-group-grid">{info.groups.map(g=><article className="portal-public-group" key={g.groupId}><h3>{g.publicName}</h3>{g.description?<p>{g.description}</p>:null}{g.eligibilityText?<p className="portal-secondary">{g.eligibilityText}</p>:null}</article>)}</div></div>:null}
   {!info.canStart?<p role="status" className={"portal-status-badge portal-status-badge--"+info.availability.toLowerCase()}>{t(info.availability==="PAUSED"?"portal.paused":"portal.closed")}</p>:null}
  </section>:null}
  {view==="code"||view==="form"||view==="status"&&access?.workflow==="PENDING"&&access.participationStatus!=="ACTIVE"?<PortalProgress step={view==="code"?0:view==="form"?1:2}/>:null}
  {message?<div ref={errorRef} tabIndex={-1} className="portal-alert" role="alert"><AlertCircle size={19} aria-hidden="true"/><span>{t(message.key,message.params)}</span></div>:null}
  {view==="entry"&&restricted&&<p role="status" className="portal-card">{t(restricted.availability==="CLOSED"?"portal.closed":"portal.unavailable")} {t("portal.returnOnly")}</p>}
  {view==="entry"&&info?.permanent&&<section className="portal-card portal-information">
    <h2>{t("portal.notice")} · v{info.noticeVersion}</h2><p className="portal-prewrap">{info.noticeText}</p>
    <p>{t("portal.retention")}</p>
  </section>}
  {view==="loading"?<section className="portal-card portal-state"><LoaderCircle className="portal-loading-icon" size={27} aria-hidden="true"/><p role="status">{t("portal.loading")}</p></section>:null}
  {view==="entry"?<section className="portal-card portal-entry-actions">{access?.workflow==="DRAFT"?<p>{t("portal.draft")}</p>:null}{lostStart?<p role="alert" className="portal-alert">{t("portal.lostStart")}</p>:null}<div className="portal-actions">{info?.canStart?<button className="button button--primary" disabled={busy||!!pending} onClick={()=>void start()}>{t(lostStart||access?.workflow==="DRAFT"?"portal.replace":"portal.start")}<ArrowRight size={17} aria-hidden="true"/></button>:null}<button className="button button--secondary" disabled={busy} onClick={()=>setExchange(true)}><KeyRound size={17} aria-hidden="true"/>{t("portal.exchange")}</button></div><p className="portal-secondary">{t("portal.privacyNote")}</p></section>:null}
  {view==="code"&&code?<CodeSaveStep code={code} onContinue={()=>{setCode("");setView("form");}}/>:null}
  {view==="form"&&info&&access?<><RegistrationForm key={info.configVersion} info={info} busy={busy||!!pending} onSubmit={d=>void submit(d)}/><div className="portal-form-exit"><button className="button portal-button--danger" disabled={busy} onClick={()=>void logout()}>{t("portal.logout")}</button></div></>:null}
  {view==="correct"&&info&&access?<><RegistrationForm correction info={info} busy={busy||!!pending} onSubmit={d=>void change(d)}/>
   <button className="button button--secondary" disabled={busy} onClick={()=>setView("status")}>{language==="bg"?"Отказ":"Cancel"}</button></>:null}
  {view==="status"&&access?.accessState==="ACTIVE"&&access.participationStatus==="ACTIVE"&&!busy&&!pending&&
   <PersonalSchedule key={[eventId,access.requestId,access.requestVersion,access.sessionVersion,access.acceptedRevision].join(":")}
    eventId={eventId} access={access} api={api} onUnverified={setUnverified}/>}
  {view==="status"&&access&&unverified&&<div className="portal-actions">
   <button className="button button--secondary" onClick={()=>{blank();setView(info||restricted?"entry":"unavailable");setExchange(true);}}><KeyRound size={17} aria-hidden="true"/>{t("portal.exchange")}</button>
  </div>}
  {view==="status"&&access&&!unverified?<OwnRequestStatus access={access}
   intent={submitted?.request===access.requestId&&submitted.revision===access.pendingRevision?submitted.kind:null} busy={busy||!!pending}
   onReload={()=>{setMessage(null);void load();}} onCorrection={info?.canStart?()=>setView("correct"):undefined}
   onWithdrawal={info||restricted?.configVersion?()=>void change():undefined} onRefresh={()=>void refresh()} onLogout={()=>void logout()} onResubmit={()=>{if(access.canResubmit&&info?.canStart&&!pending){attempt.current=null;setView("form");}}}/>:null}
  {view==="unknown"?<section className="portal-card portal-state portal-state--unknown"><AlertCircle size={27} aria-hidden="true"/><p role="status">{t("portal.unknown")}</p><div className="portal-actions"><button className="button button--primary" disabled={busy||!access} onClick={()=>void resolve()}>{t("portal.resolve")}</button>{attempt.current?<button className="button button--secondary" disabled={busy||!access} onClick={()=>void sendInitial(attempt.current!)}>{t("portal.retryOriginal")}</button>:null}<button className="button button--secondary" disabled={busy} onClick={()=>setExchange(true)}><KeyRound size={17} aria-hidden="true"/>{t("portal.exchange")}</button></div></section>:null}
  {view==="unavailable"?<section className="portal-card portal-state"><LockKeyhole size={29} aria-hidden="true"/><p role="alert">{t("portal.unavailable")}</p><div className="portal-actions"><button className="button button--primary" onClick={()=>void load()}>{t("portal.retry")}</button>{(info||restricted)&&<button className="button button--secondary" onClick={()=>setExchange(true)}><KeyRound size={17} aria-hidden="true"/>{t("portal.exchange")}</button>}</div></section>:null}
  {exchange&&view!=="loading"?<form className="portal-card portal-recovery" onSubmit={e=>{e.preventDefault();void exchangeCode();}}><div className="portal-section-heading"><span className="portal-icon-badge"><KeyRound size={21} aria-hidden="true"/></span><h2>{t("portal.exchange")}</h2></div><label htmlFor="portal-enter-code">{t("portal.code")}</label><div className="portal-copy-field"><input id="portal-enter-code" type="password" autoComplete="off" spellCheck={false} value={enteredCode} onChange={e=>setEnteredCode(e.target.value)} maxLength={43} required pattern="[A-Za-z0-9_-]{43}"/><button className="button button--primary" disabled={busy} type="submit">{t("portal.enterCode")}<ArrowRight size={17} aria-hidden="true"/></button></div></form>:null}
 </main>;
}
function PortalProgress({step}:{step:0|1|2}){
 const {t}=useI18n();
 return <ol className="portal-progress" aria-label={t("portal.flow")}>{(["portal.stepCode","portal.stepDetails","portal.stepReview"] as const).map((label,index)=><li key={label} aria-current={index===step?"step":undefined} data-complete={index<step}><span className="portal-progress-number" aria-hidden="true">{index<step?<Check size={16}/>:index+1}</span><span>{t(label)}</span></li>)}</ol>;
}
