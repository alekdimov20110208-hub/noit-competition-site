// SPDX-License-Identifier: GPL-3.0-only
import {useState} from "react";
import {CheckCircle2,Clock3,RotateCw,LogOut,LockKeyhole} from "lucide-react";
import {useI18n} from "../../i18n/index.ts";
import type {OwnAccess} from "../../services/participantPortal.ts";
export function OwnRequestStatus({access,busy,onRefresh,onLogout,onResubmit,onReload,onCorrection,onWithdrawal,intent}:{intent:"CORRECTION"|"WITHDRAWAL"|null;onReload:()=>void;onCorrection?:(()=>void)|undefined;onWithdrawal?:(()=>void)|undefined;access:OwnAccess;busy:boolean;onRefresh:()=>void;onLogout:()=>void;onResubmit:()=>void}){
 const {t,language}=useI18n();
 const [confirm,setConfirm]=useState(false);
 const active=access.participationStatus==="ACTIVE",bg=language==="bg";
 const reviewed=access.workflow==="READY_FOR_CUTOVER",declined=!active&&access.workflow==="CLOSED"&&access.lastDecision==="REJECTED";
 return <section className="portal-card portal-status-card" aria-busy={busy} aria-labelledby="portal-status-title">
  <span className={"portal-status-mark "+(active||access.workflow==="PENDING"?"portal-status-mark--received":"")}>{active||access.workflow==="PENDING"?<CheckCircle2 size={30} aria-hidden="true"/>:<LockKeyhole size={30} aria-hidden="true"/>}</span>
  {active?<><p className="portal-eyebrow">ACTIVE · {bg?"Версия":"Revision"} {access.acceptedRevision}</p>
   <h2 id="portal-status-title">{bg?"Участието е потвърдено":"Participation confirmed"}</h2>
   <p role="status">{access.pendingRevision?
    intent==="WITHDRAWAL"?(bg?"Изпратена е промяна за оттегляне. Участието остава в сила до решение.":"Withdrawal requested. You remain confirmed until a decision."):
    intent==="CORRECTION"?(bg?"Чакаща промяна на данните. Одобрената версия остава в сила.":"Correction pending. The approved details remain in effect."):
    (bg?"Има промяна за преглед. Участието остава в сила до решение на организатора.":"A change awaits review. You remain confirmed until the organizer decides."):
    access.lastDecision==="REJECTED"?(bg?"Корекцията е отказана. Приетите данни остават в сила.":"Correction declined. The accepted details remain in effect."):
    (bg?"Това е потвърдено място. Присъствие не е отчетено.":"Your place is confirmed. Attendance has not been recorded.")}</p>
   {confirm?<div className="portal-group-summary">
    <p>{access.pendingRevision&&intent==="CORRECTION"&&(bg?"Оттеглянето ще замени чакащата корекция. ":"Withdrawal will replace your pending correction. ")}
     {bg?"Само организаторът може да приключи участието.":"Only an organizer can end participation."}</p>
    <div className="portal-actions">
     <button className="button portal-button--danger" disabled={busy} onClick={()=>{setConfirm(false);onWithdrawal?.();}}>{bg?"Изпрати оттегляне":"Send withdrawal"}</button>
     <button className="button button--secondary" disabled={busy} onClick={()=>setConfirm(false)}>{bg?"Отказ":"Cancel"}</button>
    </div></div>:<div className="portal-actions">
    {onCorrection&&!access.pendingRevision&&(access.latestRevision??0)<32?<button className="button button--primary" disabled={busy} onClick={onCorrection}>{bg?"Предложи корекция":"Request correction"}</button>:null}
    {onWithdrawal&&intent!=="WITHDRAWAL"&&(access.latestRevision??0)<33?<button className="button button--secondary" disabled={busy} onClick={()=>setConfirm(true)}>{bg?"Заяви оттегляне":"Request withdrawal"}</button>:null}
    </div>}
  </>:<>
  {access.workflow==="PENDING"?<p className="portal-eyebrow">{t("portal.received")}</p>:null}
  <h2 id="portal-status-title">{t(reviewed?"portal.reviewed":declined?"portal.declined":access.workflow==="PENDING"?"portal.pending":"portal.statusClosed")}</h2><p className="portal-secondary">{t(reviewed?"portal.reviewedHelp":declined?"portal.declinedHelp":"portal.pendingHelp")}</p>
  {access.workflow==="PENDING"?<p className="portal-status-badge portal-status-badge--paused"><Clock3 size={16} aria-hidden="true"/>{t("portal.reviewBadge")}</p>:null}
  </>}
  <div className="portal-actions"><button className="button button--secondary" disabled={busy} onClick={onReload}>{bg?"Провери статуса":"Check status"}</button></div>
  <dl className="portal-access-facts"><div><dt>{t("portal.reference")}</dt><dd className="portal-reference">{access.requestId}</dd></div><div><dt>{t("portal.expires")}</dt><dd><time dateTime={access.expiresAt}>{new Intl.DateTimeFormat(language,{dateStyle:"medium",timeStyle:"short"}).format(new Date(access.expiresAt))}</time></dd></div></dl>
  <p className="portal-access-help">{t("portal.accessHelp")}</p>
  {declined&&access.canResubmit?<div className="portal-group-summary"><p>{t("portal.resubmitHelp")}</p><button className="button button--primary" disabled={busy} onClick={onResubmit}>{t("portal.resubmit")}</button></div>:null}
  <div className="portal-actions"><button className="button button--secondary" disabled={busy} onClick={onRefresh}><RotateCw size={17} aria-hidden="true"/>{t("portal.refresh")}</button><button className="button portal-button--danger" disabled={busy} onClick={onLogout}><LogOut size={17} aria-hidden="true"/>{t("portal.logout")}</button></div>
 </section>;
}
