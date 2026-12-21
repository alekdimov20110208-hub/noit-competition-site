// SPDX-License-Identifier: GPL-3.0-only
import {useCallback,useEffect,useRef,useState} from "react";
import {CalendarCheck,Clock3,PauseCircle,RefreshCw,ShieldCheck} from "lucide-react";
import {BudoSelect} from "../../components/BudoSelect.tsx";
import {supportsSelectTopLayer} from "../../components/budoSelectOverlay.ts";
import {useI18n,type MessageKey} from "../../i18n/index.ts";
import {eventTime,PortalClientError} from "../../services/participantPortal.ts";
import {expectedPublication,publicationPointer,sameHead,suspensionReasons,
 type participantManagementApi,type OperationalState,type PublicationCommand,type PublicationEffect,
 type PublicationPointer,type PublicationState,type SignedPreview,type SuspensionReason} from "../../services/participantManagement.ts";
import "./publication.css";

type Props={
 api:ReturnType<typeof participantManagementApi>;eventId:string;actorId:string;source?:OperationalState;
 locked:boolean;reload:()=>Promise<void>;deny:()=>void;
};
function issue(e:unknown):MessageKey{
 if(!(e instanceof PortalClientError))return "pub.unavailable";
 if(e.status===401||e.status===403)return "pub.denied";
 if(e.status===429)return "pub.rate";
 if(e.status===0)return "pub.connection";
 if(e.code==="PREVIEW_EXPIRED")return "pub.expired";
 if(e.code==="IDEMPOTENCY_CONFLICT")return "pub.conflict";
 if(e.code==="INPUT_LIMIT_EXCEEDED"||e.code.includes("TOO_LARGE")||e.status===413)return "pub.large";
 if(e.code==="PENDING_WITHDRAWAL")return "pub.withdraw";
 if(e.code==="PENDING_MATERIAL_CORRECTION")return "pub.correction";
 if(e.code.startsWith("NATIVE_")||["PUBLICATION_BLOCKED","SOURCE_INCOMPLETE"].includes(e.code))return "pub.blocked";
 return e.status===409?"pub.stale":"pub.unavailable";
}

export function PublicationReview({api,eventId,actorId,source,locked,reload,deny}:Props){
 const {language,t}=useI18n();
 const storageKey="budograph:publication:v1:"+eventId+":"+actorId;
 // Each completed roster read supplies a new snapshot, even when its counts are identical.
 const [checked,setCurrent]=useState<{source:OperationalState;value:PublicationState}|null>(null);
 const current=source&&checked?.source===source?checked.value:null;
 const [preview,setPreview]=useState<SignedPreview|null>(null);
 const [pending,setPending]=useState<PublicationPointer|null>(null);
 const [effect,setEffect]=useState<PublicationEffect|null>(null);
 const [error,setError]=useState<MessageKey|null>(null);
 const [busy,setBusy]=useState(true),[storageError,setStorageError]=useState(false);
 const [stop,setStop]=useState(false),[confirmed,setConfirmed]=useState(false);
 const [reason,setReason]=useState<SuspensionReason|"">("");
 const [time,setTime]=useState(Date.now),[retry,setRetry]=useState(0);
 const retryUntil=useRef(0),serial=useRef(0),working=useRef(false),decision=useRef<HTMLHeadingElement>(null);
 const reset=useCallback(()=>{
  setPreview(null);setConfirmed(false);setStop(false);setReason("");
 },[]);
 const failure=useCallback((e:unknown)=>{
  const key=issue(e);setError(key);reset();
  if(key==="pub.denied"){setCurrent(null);setEffect(null);deny();}
  if(e instanceof PortalClientError&&e.status===429){
   const now=Date.now();retryUntil.current=now+Math.max(1,e.retryAfter??30)*1000;setTime(now);setRetry(retryUntil.current);
  }
 },[deny,reset]);
 const run=useCallback(async(fn:(g:number)=>Promise<void>)=>{
  if(working.current)return;
  working.current=true;const g=++serial.current;
  setBusy(true);setError(null);
  try{await fn(g);}catch(e){if(serial.current===g)failure(e);}
  finally{if(serial.current===g){working.current=false;setBusy(false);}}
 },[failure]);
 const refresh=useCallback(()=>run(async g=>{
  reset();setCurrent(null);
  try{setPending(publicationPointer(sessionStorage.getItem(storageKey)));setStorageError(false);}
  catch{setStorageError(true);return;}
  if(!source)return;
  if(Date.now()<retryUntil.current){setError("pub.rate");return;}
  const value=await api.publicationState();
  if(serial.current===g)setCurrent({source,value});
 }),[api,reset,run,storageKey,source]);
 const invalidateRun=useCallback(()=>{serial.current++;working.current=false;},[]);
 useEffect(()=>{
  // A denial clears the roster. Do not start a new run that would erase
  // its error, or lose an outstanding receipt while the roster is absent.
  if(source)void refresh();
  else{reset();setCurrent(null);setBusy(false);}
  return invalidateRun;
 },[invalidateRun,refresh,reset,source]);
 useEffect(()=>{
  if(!preview&&Date.now()>=retry){if(retry)setRetry(0);return;}
  const tick=()=>{
   const now=Date.now();setTime(now);
   if(retry&&now>=retry)setRetry(0);
   if(preview&&Date.parse(preview.expiresAt)<=now){reset();setError("pub.expired");}
  };
  const id=window.setInterval(tick,500);
  return()=>clearInterval(id);
 },[preview,reset,retry]);
 useEffect(()=>{if(preview||stop)decision.current?.focus();},[preview,stop]);
 const eligible=source?.state==="VALID"&&!source.publicationHolds.length;
 const matches=!!preview&&!!current&&sameHead(current.head,preview.head)&&eligible&&
  source?.programRevision===preview.programRevision&&source.attendanceEpoch===preview.attendanceEpoch&&
  source.active===preview.participants&&!locked;
 useEffect(()=>{
  if(preview&&!matches){reset();setError("pub.stale");}
 },[preview,matches,reset]);
 const head=current?.head,disabled=busy||storageError||time<retry;
 const start=()=>void run(async g=>{
  reset();setEffect(null);
  const p=await api.publicationPreview();
  if(g!==serial.current)return;
  if(!head||!sameHead(head,p.head)){
   setCurrent(null);throw new PortalClientError(409,"STALE_SOURCE");
  }
  const now=Date.now();setTime(now);
  if(Date.parse(p.expiresAt)<=now||Date.parse(p.expiresAt)>now+300000)
   throw new PortalClientError(409,"PREVIEW_EXPIRED");
  setPreview(p);
 });
 function chooseReason(value:string){
  const next=suspensionReasons.find(r=>r===value)??"";
  if(next!==reason){setConfirmed(false);setReason(next);}
 }
 function submit(recover?:PublicationPointer){
  if(disabled||(!recover&&(pending||!confirmed||!head)))return;
  void run(async g=>{
   let cmd:PublicationCommand|undefined;
   let pointer=recover;
   if(!pointer&&head){
    const operationKey=crypto.randomUUID();
    if(stop&&head.state==="ACTIVE"&&reason&&suspensionReasons.includes(reason)){
     cmd={action:"SUSPEND",confirmed:true,operationKey,reason,revision:head.revision,epoch:head.epoch,versionId:head.versionId};
    }else if(!stop&&preview&&matches){
     if(Date.parse(preview.expiresAt)<=Date.now())throw new PortalClientError(409,"PREVIEW_EXPIRED");
     cmd={action:"PUBLISH",confirmed:true,operationKey,token:preview.token};
    }else return;
    pointer=expectedPublication(operationKey,cmd.action,head);
    try{
     if(sessionStorage.getItem(storageKey)!==null)throw Error();
     sessionStorage.setItem(storageKey,JSON.stringify(pointer));
    }catch{reset();setStorageError(true);return;}
   }
   if(!pointer)return;
   setPending(pointer);setEffect(null);reset();setCurrent(null);
   function clearPointer(){
    try{
     if(publicationPointer(sessionStorage.getItem(storageKey))?.operationKey!==pointer?.operationKey)throw Error();
     sessionStorage.removeItem(storageKey);setPending(null);
    }catch{setStorageError(true);}
   }
   let receipt;
   try{receipt=cmd?await api.publicationCommand(cmd,pointer):await api.publicationReceipt(pointer);}
   catch(e){
    if(g===serial.current&&cmd&&e instanceof PortalClientError&&!e.uncertain&&
      [400,401,403,404,409,413,422,429].includes(e.status))clearPointer();
    throw e;
   }
   if(g!==serial.current||receipt.outcome==="UNKNOWN")return;
   clearPointer();setEffect(receipt.effect);
   // The new roster snapshot initiates exactly one authoritative head read.
   await reload();
  });
 }
 const seconds=preview?Math.max(0,Math.ceil((Date.parse(preview.expiresAt)-time)/1000)):0;
 const changed=effect&&head&&(head.state==="NONE"||head.versionId!==effect.versionId||head.epoch!==effect.epoch||head.state!==effect.state);
 const proposal=matches&&preview&&seconds>0?preview:null;
 const stamp=(value:string,zone:string)=>eventTime(value,zone,language,"stamp");
 return <section className="pub-panel" aria-labelledby="publication-title"
  onFocus={e=>{
   if(e.target.matches(":focus-visible")&&window.matchMedia("(max-width: 960px)").matches)
    e.target.scrollIntoView({block:"nearest",behavior:"instant"});
  }}>
  <div className="pub-heading">
   <h2 id="publication-title"><CalendarCheck aria-hidden="true" size={21}/>{t("pub.title")}</h2>
   <button className="button button--secondary" type="button" disabled={!source||busy||time<retry} onClick={()=>void refresh()}><RefreshCw size={16} aria-hidden="true"/>{t("pub.refresh")}</button>
  </div>
  <p className="pub-note">{t("pub.scope")}</p>
  <div role="status" aria-live="polite">
   {!source&&!locked&&!busy&&!error&&!storageError&&<p className="pub-notice pub-warn">{t("pub.unavailable")}</p>}
   {((!source&&locked)||busy)&&!error&&<p>{t(pending||current?"pub.working":"pub.loading")}</p>}
   {effect&&<p className={head&&!changed&&current?.status!=="STALE"?"pub-notice pub-ok":"pub-note"}>{t(effect.action==="PUBLISH"?"pub.saved":"pub.stopped")} · v{effect.revision}{changed?" · "+t("pub.changed"):""}</p>}
   {current&&head&&<p className={"pub-notice "+(current.status==="ACTIVE"?"pub-ok":current.status==="NONE"?"":"pub-warn")}>
    {head.state!=="NONE"&&<strong>{t("pub.current")} v{head.revision} · </strong>}{t(`pub.${current.status}`)}
   </p>}
  </div>
  {(error||storageError)&&<p role="alert" className="pub-notice pub-warn">{t(storageError?"pub.storage":error!)}</p>}
  {pending&&!busy&&!storageError&&error!=="pub.denied"&&<div className="pub-notice pub-warn" role="status">
   <p>{t("pub.uncertain")}</p>
   <button type="button" className="button button--secondary" disabled={disabled} onClick={()=>submit(pending)}>{t("pub.receipt")}</button>
  </div>}
  {head&&!pending&&!storageError&&<>
   {source?.publicationHolds.map(hold=><p className="pub-note" key={hold}>{t(hold==="PENDING_WITHDRAWAL"?"pub.withdraw":hold==="PENDING_MATERIAL_CORRECTION"?"pub.correction":"pub.blocked")}</p>)}
   {!stop&&<div className="pub-actions">
    {!proposal&&<button type="button" className="button button--primary" disabled={disabled||locked||!eligible} onClick={start}>{t("pub.preview")}</button>}
    {head.state==="ACTIVE"&&<button type="button" className="button button--secondary pub-stop" disabled={disabled} onClick={()=>{reset();setStop(true);setError(null);setEffect(null);}}><PauseCircle size={17} aria-hidden="true"/>{t("pub.suspend")}</button>}
   </div>}
   {proposal&&<div className="pub-review">
    <h3 ref={decision} tabIndex={-1}>{t("pub.proposed")} v{proposal.nextRevision}</h3>
    <p className="pub-validation"><ShieldCheck size={18} aria-hidden="true"/> {proposal.nativeValidation} · {t("pub.valid")}</p>
    <dl className="pub-stats">
     <div><dt>{t("pub.participants")}</dt><dd>{proposal.participants}</dd></div>
     <div><dt>{t("pub.edges")}</dt><dd>{proposal.edges}</dd></div>
     <div><dt>{t("pub.sessions")}</dt><dd>{proposal.sessions.length}</dd></div>
    </dl>
    <p className="pub-note">{t("pub.source")} v{proposal.programRevision} · {t("pub.epoch")} {proposal.attendanceEpoch} · {proposal.timeZone}</p>
    <ol className="pub-list">{proposal.sessions.map(s=><li key={s.id}>
     <span><strong>{s.title}</strong> · {s.practiceType}<br/>{stamp(s.startAt,proposal.timeZone)} – {stamp(s.endAt,proposal.timeZone)}
      <br/>{s.room} · {s.instructor}</span>
     <strong className="pub-tag">{s.count} {t("pub.count")}</strong>
    </li>)}</ol>
    <p className="pub-clock"><Clock3 size={16} aria-hidden="true"/>{t("pub.expires")} <time dateTime={proposal.expiresAt}>{Math.floor(seconds/60)}:{String(seconds%60).padStart(2,"0")}</time></p>
   </div>}
   {stop&&<div className="pub-review">
    <h3 ref={decision} tabIndex={-1}>{t("pub.suspend")} · v{head.revision}</h3>
    <p>{t("pub.stopHelp")}</p>
    {supportsSelectTopLayer()?<BudoSelect id="publication-suspend-reason" className="pub-reason"
     label={t("pub.reason")} popupLayer="top-layer" value={reason} disabled={disabled}
     options={[{value:"",label:t("pub.choose")},...suspensionReasons.map(value=>({value,label:t(`pub.${value}`)}))]}
     onChange={chooseReason}/>:<label className="pub-reason">{t("pub.reason")}
     <select value={reason} disabled={disabled} onChange={e=>chooseReason(e.target.value)}>
      <option value="">{t("pub.choose")}</option>
      {suspensionReasons.map(r=><option value={r} key={r}>{t(`pub.${r}`)}</option>)}
     </select>
    </label>}
   </div>}
   {(proposal||stop)&&<>
    <label className="pub-check"><input type="checkbox" checked={confirmed} disabled={disabled||stop&&!reason} onChange={e=>setConfirmed(e.target.checked)}/>
     {t(stop?"pub.confirmStop":"pub.approve")} v{proposal?.nextRevision??head.revision}</label>
    <div className="pub-actions">
     <button type="button" className={"button "+(stop?"button--danger":"button--primary")} disabled={!confirmed||disabled||stop&&!reason} onClick={()=>submit()}>{t(stop?"pub.suspendNow":"pub.publish")} v{proposal?.nextRevision??head.revision}</button>
     <button type="button" className="button button--secondary" onClick={reset}>{t("pub.cancel")}</button>
    </div>
   </>}
  </>}
 </section>;
}
