// SPDX-License-Identifier: GPL-3.0-only
import {practices} from "../../../server/src/events/training-catalog.ts";
import {useEffect,useRef,useState} from "react";
import {flushSync} from "react-dom";
import {CalendarDays,Clock3,MapPin,RefreshCw,UserRound} from "lucide-react";
import {useI18n,type MessageKey} from "../../i18n/index.ts";
import {eventTime,PortalClientError,type OwnAccess,type portalApi,type ScheduleResult} from "../../services/participantPortal.ts";
import "./publication.css";

// Preserve only a retry deadline across a visibility-driven remount, never a personal DTO.
const backoff=new Map<string,number>();
type Props={eventId:string;access:OwnAccess;api:ReturnType<typeof portalApi>;onUnverified:(value:boolean)=>void};
type View={result:ScheduleResult}|{message:MessageKey};

const stopsPolling=(result:ScheduleResult)=>["REVOKED","REMOVED","EXPIRED","IDENTITY_MISMATCH"].includes(result.state);

function problem(error:unknown):MessageKey{
 if(!(error instanceof PortalClientError))return "pub.unavailable";
 if(error.code==="RESPONSE_TOO_LARGE")return "pub.RESPONSE_TOO_LARGE";
 if(error.status===401||error.status===403)return "pub.access";
 if(error.status===409)return "pub.hiddenSTALE";
 if(error.status===429)return "pub.rate";
 if(!error.status)return "pub.connection";
 return "pub.unavailable";
}

export function PersonalSchedule({eventId,access,api,onUnverified}:Props){
 const {language,t}=useI18n();
 const [view,setView]=useState<View>({message:"pub.checking"});
 const refresh=useRef<()=>void>(()=>{});
 useEffect(()=>{
  let generation=0,timer=0,controller:AbortController|undefined,disposed=false,lastStart=0;
  let disputed=false;
  function invalidate(){
   disputed=true;onUnverified(true);
  }
  function cancel(){
   generation++;clearTimeout(timer);controller?.abort();controller=undefined;
  }
  function hide(){
   cancel();
   flushSync(()=>{
    if(!navigator.onLine)invalidate();
    setView({message:navigator.onLine?"pub.checking":"pub.offline"});
   });
  }
  function later(ms:number){timer=window.setTimeout(()=>void check(),Math.min(ms,2147483647));}
  async function check(){
   if(disposed)return;
   cancel();
   if(document.visibilityState!=="visible"||!navigator.onLine){
    if(!navigator.onLine)invalidate();
    setView({message:navigator.onLine?"pub.checking":"pub.offline"});return;
   }
   const now=Date.now();
   if(!(Date.parse(access.expiresAt)>now&&Date.parse(access.absoluteExpiresAt)>now)){
    invalidate();setView({message:"pub.EXPIRED"});return;
   }
   const delay=(backoff.get(eventId)??0)-now;
   if(delay>0){setView({message:"pub.rate"});later(delay);return;}
   backoff.delete(eventId);
   setView({message:"pub.checking"});
   if(now-lastStart<800){later(800-(now-lastStart));return;}
   lastStart=now;
   const g=generation;
   controller=new AbortController();
   const signal=controller.signal;
   const current=()=>!disposed&&g===generation&&!signal.aborted&&document.visibilityState==="visible"&&navigator.onLine;
   try{
    const result=await api.schedule(signal);
    if(!current())return;
    const terminal=stopsPolling(result);
    if(terminal)invalidate();
    else if("sessions" in result||disputed){
     // A shared HttpOnly cookie may have been replaced in another tab.
     const own=await api.self(signal);
     if(!current())return;
     if(own.requestId!==access.requestId||own.accessState!=="ACTIVE"||own.participationStatus!=="ACTIVE"||
       own.acceptedRevision!==access.acceptedRevision||own.requestVersion!==access.requestVersion||
       own.sessionVersion!==access.sessionVersion||own.codeVersion!==access.codeVersion||
       own.participationVersion!==access.participationVersion||own.pendingRevision!==access.pendingRevision||
       !(Date.parse(own.expiresAt)>Date.now())||
       !(Date.parse(own.absoluteExpiresAt)>Date.now()))throw new PortalClientError(401,"ACCESS_UNAVAILABLE");
     disputed=false;onUnverified(false);
    }
    setView({result});
    if(!terminal)
     later(Math.max(1000,30000-(Date.now()-now)));
   }catch(error){
    if(!current())return;
    invalidate();const message=problem(error);setView({message});
    if(message==="pub.access")return;
    const wait=error instanceof PortalClientError&&error.status===429?Math.max(1,error.retryAfter??30)*1000:30000;
    if(message==="pub.rate")backoff.set(eventId,Date.now()+wait);
    later(wait);
   }
  }
  function resume(){if(document.visibilityState==="visible"){hide();void check();}}
  function visibility(){if(document.visibilityState==="visible")resume();else hide();}
  refresh.current=()=>void check();
  const channel=typeof BroadcastChannel==="function"?new BroadcastChannel("budograph:private-session"):null;
  if(channel)channel.onmessage=()=>{if(!disposed){cancel();invalidate();setView({message:"pub.access"});}};
  window.addEventListener("offline",hide);window.addEventListener("online",resume);
  window.addEventListener("focus",resume);window.addEventListener("pagehide",hide);
  document.addEventListener("visibilitychange",visibility);
  void check();
  return()=>{
   disposed=true;cancel();channel?.close();
   window.removeEventListener("offline",hide);window.removeEventListener("online",resume);
   window.removeEventListener("focus",resume);window.removeEventListener("pagehide",hide);
   document.removeEventListener("visibilitychange",visibility);
  };
 },[api,eventId,access,onUnverified]);
 const result="result" in view?view.result:null;
 const schedule=result&&"sessions" in result?result:null;
 const checking="message" in view&&view.message==="pub.checking";
 const fmt=(at:string,part:"day"|"time"|"stamp"="time")=>eventTime(at,schedule!.timeZone,language,part);
 return <section className="portal-card pub-panel pub-personal" aria-labelledby="schedule-title">
  <div className="pub-heading">
   <h2 id="schedule-title"><CalendarDays size={22} aria-hidden="true"/>{t("pub.mine")}</h2>
   <button type="button" className="button button--secondary" disabled={checking||("message" in view&&["pub.rate","pub.offline"].includes(view.message))}
    onClick={()=>refresh.current()}><RefreshCw aria-hidden="true" size={16}/>{t("pub.refreshMine")}</button>
  </div>
  <div role="status" aria-live="polite" aria-atomic="true">
   {"message" in view&&<p className={checking?"pub-note":"pub-notice pub-warn"}>{t(view.message)}</p>}
   {result&&!("sessions" in result)&&<p className="pub-notice pub-warn">
    {t(result.state==="STALE"?"pub.hiddenSTALE":result.state==="SUSPENDED"?"pub.hiddenSUSPENDED":`pub.${result.state}`)}
    {result.action&&result.action!=="NONE"&&" "+t(`pub.${result.action}`)}
   </p>}
   {schedule&&<>
    <p className="pub-note"><strong>v{schedule.revision}</strong> · {t("pub.published")} {fmt(schedule.publishedAt,"stamp")} · {schedule.timeZone}</p>
    <p className={"pub-notice "+(schedule.state==="UNAFFECTED"||schedule.change==="UNKNOWN"?"pub-warn":"pub-ok")}>
     {schedule.state==="UNAFFECTED"&&t("pub.UNAFFECTED")+" "}{t(`pub.${schedule.change}`)}
    </p>
   </>}
  </div>
  {schedule&&<>
   <dl className="pub-stats pub-upcoming">{(["currentId","nextId"] as const).map(k=>{
    const row=schedule.sessions.find(s=>s.id===schedule[k]);
    return <div key={k}><dt>{t(k==="currentId"?"pub.now":"pub.next")}</dt>
     <dd>{row?<>{row.title}<small>{fmt(row.startAt,"stamp")} · {row.room}</small></>:t("pub.none")}</dd></div>;
   })}</dl>
   {schedule.sessions.map((session,i)=>{
    const day=fmt(session.startAt,"day");
    if(i>0&&day===fmt(schedule.sessions[i-1].startAt,"day"))return null;
    return <div key={day} className="pub-day"><h3>{day}</h3>
     <ol className="pub-list">{schedule.sessions.filter(s=>fmt(s.startAt,"day")===day).map(s=>
      <li key={s.id} aria-current={s.id===schedule.currentId?"time":undefined}>
       <span className="pub-hour"><time dateTime={s.startAt}>{fmt(s.startAt)}</time> – <time dateTime={s.endAt}>{fmt(s.endAt,fmt(s.endAt,"day")===day?"time":"stamp")}</time></span>
       <div><strong>{s.title}</strong> · {Object.hasOwn(practices,s.practiceType)?practices[s.practiceType as keyof typeof practices][language==="bg"?0:1]:s.practiceType}
        <div className="pub-details"><span><MapPin size={15} aria-hidden="true"/><span className="sr-only">{t("pub.room")}</span>{s.room}</span>
         <span><UserRound size={15} aria-hidden="true"/><span className="sr-only">{t("pub.coach")}</span>{s.instructor}</span></div>
       </div>
      </li>)}</ol>
    </div>;
   })}
   <p className="pub-clock"><Clock3 size={16} aria-hidden="true"/>{t("pub.checked")} <time dateTime={schedule.checkedAt}>{fmt(schedule.checkedAt,"stamp")}</time></p>
  </>}
  {result&&!stopsPolling(result)&&<p className="pub-note">{t("pub.online")}</p>}
 </section>;
}
