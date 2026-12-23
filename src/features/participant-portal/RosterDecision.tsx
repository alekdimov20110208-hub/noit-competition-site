// SPDX-License-Identifier: GPL-3.0-only
import {PilotAccess} from "./PilotAccess.tsx";
import {useEffect,useRef,useState,type ReactNode} from "react";
import {X} from "lucide-react";
import {useI18n} from "../../i18n/index.ts";
import type {Choice,Decision,Detail,Finding,ManagementRow,Projection,Queue} from "../../services/participantManagement.ts";
import {correctionNames,selection,useLabelsFor} from "./lifecycle.ts";

export function Findings({items}:{items:Finding[]}){
 const {language}=useI18n(),l=useLabelsFor(language);
 return items.length?<ul className="management-reasons">{items.map((f,i)=>
  <li key={i}><strong>{f.rule}</strong> · {f.rule==="R08"?l("Недостатъчна наличност за резервациите","Insufficient stock for reservations"):
   f.rule==="R09"?l("Оборудването не покрива нуждите на групата","Equipment below group requirements"):f.code}
   {f.deficit!=null&&<> · {l("недостиг","shortfall")} {f.deficit}</>}
   {f.actual!=null&&f.required!=null&&<> · {f.actual} / {f.required}</>}</li>)}</ul>:null;
}
export function Sheet({title,children,close,busy}:{title:string;children:ReactNode;close:()=>void;busy:boolean}){
 const ref=useRef<HTMLDialogElement>(null),{language}=useI18n();
 useEffect(()=>{const dialog=ref.current!;dialog.showModal();return()=>dialog.close();},[]);
 return <dialog className="management-dialog roster-dialog" ref={ref} aria-labelledby="roster-title"
  onCancel={e=>{e.preventDefault();if(!busy)close();}}>
  <header className="management-panel-heading"><h2 id="roster-title">{title}</h2>
   <button className="button button--secondary" type="button" disabled={busy} onClick={close} aria-label={language==="bg"?"Затвори":"Close"}><X size={18}/></button>
  </header>{children}
 </dialog>;
}
export type Review={row:ManagementRow;detail:Detail|null};
export type Plan={projection:Projection;choice:Choice|null};
export function RosterDecision({rows,queue,review,plan,busy,valid,preview,approve,close,error,pilotEvent}:{
 pilotEvent?:string|undefined;
 rows:ManagementRow[];queue:Queue;review:Review|null;plan:Plan|null;busy:boolean;valid:boolean;
 preview:(c:Choice)=>void;approve:()=>void;close:()=>void;error:string;
}){
 const {language}=useI18n(),l=useLabelsFor(language);
 const row=review?.row,d=review?.detail?.item.declaration;
 const correction=row?.pendingKind==="CORRECTION";
 const names=row&&review?.detail?correctionNames(row,review.detail):null;
 const groupLabel=(id?:string|null)=>queue.groups.find(g=>g.id===id)?.label??"—";
 const displayName=(r:ManagementRow)=>r.pendingKind==="CORRECTION"?l("Предложено име","Proposed name")+" · "+r.name:r.name;
 const comparison=names&&row&&<dl className="management-facts management-private">
  <div><dt>{l("Потвърдени данни","Confirmed details")} · {l("Ревизия","Revision")} {row.acceptedRevision??"—"}</dt>
   <dd><strong>{names.accepted??l("Името не е достъпно","Name unavailable")}</strong> · {l("Група","Group")} {groupLabel(row.acceptedGroupId)}</dd></div>
  <div><dt>{l("Предложена корекция","Proposed correction")} · {l("Ревизия","Revision")} {row.revision} · v{row.version}</dt>
   <dd><strong>{names.proposed}</strong> · {queue.clubs.find(c=>c.id===row.clubId)?.label}</dd>
   <dd>{l("Предпочитана група","Preferred group")} · {d?.preferredGroupId?groupLabel(d.preferredGroupId):l("Без предпочитание","No preference")}</dd></div>
 </dl>;
 const groups=queue.groups.filter(g=>g.clubId===row?.clubId);
 const [group,setGroup]=useState(groups.find(g=>g.id===(d?.preferredGroupId??row?.groupId))?.id??groups[0]?.id??"");
 const [distinct,setDistinct]=useState(false),[target,setTarget]=useState(""),[accepted,setAccepted]=useState(false),[extra,setExtra]=useState(false);
 const active=row?.participationStatus==="ACTIVE",withdraw=row?.pendingKind==="WITHDRAWAL";
 const labels={CONFIRM:l("Потвърждаване","Confirm"),REJECT:l("Отказ на заявка","Decline request"),
  DUPLICATE:l("Свързване на дубликат","Link duplicate"),REMOVE:l("Окончателно премахване","Final removal"),CUTOVER:l("Преминаване към потвърден списък","Switch to confirmed roster")};
 function choose(action:Decision){if(row)preview(selection(row,action,group,distinct,target));}
 const footer=<>{busy&&<p role="status">{l("Обработване…","Working…")}</p>}{error&&<p className="management-alert" role="alert">{error}</p>}</>;
 if(plan){
  const {projection:p,choice:c}=plan,kind=c?.action??"CUTOVER",extraRequired=!c||p.conflictedRemovalApprovalRequired;
  const linked=rows.find(r=>r.id===c?.targetRequestId);
  return <Sheet key="preview" title={labels[kind]} busy={busy} close={close}>
   {comparison}
   {row&&!correction&&<p><strong className="management-private">{row.name}</strong> · {l("Ревизия","Revision")} {c?.reviewedRevision} · v{row.version}</p>}
   {c?.groupId&&<p>{correction?l("Група при одобрение","Group if approved"):l("Група","Group")} · {groupLabel(c.groupId)}</p>}
   {c?.distinctPersonAcknowledged&&<p>{l("Самостоятелен участник","Distinct participant")}</p>}
   {c?.targetRequestId&&<p className="management-private">→ {linked&&displayName(linked)} · {c.targetRequestId}</p>}
   {kind==="REMOVE"&&<p>{withdraw?l("По искане на участника.","Requested by the participant."):l("По решение на организатора.","Organizer decision.")} {l("Личният достъп ще бъде прекратен.","Private access will end.")}</p>}
   {kind==="REJECT"&&active&&<p>{l("Потвърденото участие остава в сила.","The confirmed place remains active.")}</p>}
   <div className="management-preview-summary"><strong>{l("Потвърдени","Confirmed")} {p.beforeActive!=null?String(p.beforeActive)+" → ":""}{p.active}</strong>
    <span>{l("Участия в сесии","Session places")} · {p.uniqueEdges}</span></div>
   <ul className="management-totals">{p.counts.map(g=><li key={g.groupId}><span>{queue.groups.find(x=>x.id===g.groupId)?.label}</span><strong>{g.previous??"—"} → {g.proposed}</strong></li>)}</ul>
   <p>{l("Резервациите остават непроменени.","Reservations stay unchanged.")}</p>
   <Findings items={p.blockers}/>
   {!p.acceptable?<p role="alert" className="management-alert">{l("Промяната е блокирана. Проверете данните и ресурсите.","Change blocked. Review details and resources.")}</p>:
    <div className="management-preview-footer">
     <label className="management-check"><input type="checkbox" checked={accepted} onChange={e=>setAccepted(e.target.checked)}/>
      {c?l("Одобрявам точно това решение и показаните бройки.","I approve this exact decision and these counts."):l("Прегледах целия списък и потвърждавам, че е пълен.","I reviewed the entire roster and confirm it is complete.")}</label>
     {extraRequired&&<label className="management-check management-warning"><input type="checkbox" checked={extra} onChange={e=>setExtra(e.target.checked)}/>
      {!c?l("Приемам замяната на ръчните бройки с показаните стойности.","I approve replacing manual counts with these values."):
       l("Одобрявам премахването с конфликт. Новите потвърждения и бъдещото публикуване се блокират.","I approve removal with a conflict. New confirmations and future publication will be blocked.")}</label>}
     <div className="management-actions"><button className="button button--primary" disabled={busy||!accepted||!!extraRequired&&!extra||!!error} onClick={approve}>{l("Приложи решението","Apply decision")}</button>
      <button className="button button--secondary" disabled={busy} onClick={close}>{l("Отказ","Cancel")}</button></div>
    </div>}{footer}
  </Sheet>;
 }
 if(!row)return null;
 return <Sheet key="review" title={correction?l("Преглед на корекция","Review correction"):row.name} busy={busy} close={close}>
  {comparison??<p>{queue.clubs.find(c=>c.id===row.clubId)?.label} · {l("Ревизия","Revision")} {row.revision} · v{row.version}</p>}
  {!correction&&row.acceptedRevision&&<p>{l("Приета версия","Accepted revision")} {row.acceptedRevision} · {queue.groups.find(g=>g.id===row.acceptedGroupId)?.label}</p>}
  {withdraw&&<p className="management-warning">{l("Поискано оттегляне. Участникът все още е в списъка.","Withdrawal requested. The participant is still on the roster.")}</p>}
  {d&&<div className="management-private">
   {(d.experienceText||(!correction&&d.preferredGroupId))&&<p>{d.experienceText} {!correction&&d.preferredGroupId&&groupLabel(d.preferredGroupId)}</p>}
   {d.personalEquipment?.map((e,i)=><span className="management-badge" key={i}>{e.otherLabel??e.kind} × {e.quantity}</span>)}
   <details><summary>{l("Декларация и условия","Declaration and terms")}</summary><p>{d.displayName} · {d.contactEmail}</p><p>{review?.detail?.item.admittedNotice}</p></details>
  </div>}
  {row.pendingKind&&!withdraw&&<div className="management-review-section">
   <label className="management-field">{l("Потвърди в група","Confirm in group")}
    <select value={group} onChange={e=>setGroup(e.target.value)}>{groups.map(g=><option key={g.id} value={g.id}>{g.label}</option>)}</select></label>
   {row.duplicateCount>0&&<label className="management-check management-warning"><input type="checkbox" checked={distinct} onChange={e=>setDistinct(e.target.checked)}/>{l("Проверих съвпаденията. Това е различен човек.","I reviewed the matches. This is a distinct person.")}</label>}
   {!valid&&<p role="status">{l("Потвърждаването изисква успешна проверка на програмата.","Confirmation requires a valid program.")}</p>}
   <div className="management-actions">
    <button className="button button--primary" disabled={busy||!group||!valid||!d||row.duplicateCount>0&&!distinct} onClick={()=>choose("CONFIRM")}>{l("Преглед за потвърждение","Preview confirmation")}</button>
    <button className="button button--secondary" disabled={busy} onClick={()=>choose("REJECT")}>{l("Преглед за отказ","Preview decline")}</button>
   </div>
   {row.pendingKind==="INITIAL"&&<details><summary>{labels.DUPLICATE}</summary>
    <label className="management-field">{l("Изберете само проверено съвпадение","Only choose a verified match")}
     <select value={target} onChange={e=>setTarget(e.target.value)}><option value="">—</option>{rows.filter(r=>r.participationStatus==="ACTIVE").map(r=><option key={r.id} value={r.id}>{displayName(r)} · {r.id.slice(-8)}</option>)}</select></label>
    <button className="button button--secondary" disabled={!target||busy} onClick={()=>choose("DUPLICATE")}>{l("Преглед на връзката","Preview link")}</button></details>}
  </div>}
  {active&&pilotEvent&&<PilotAccess key={row.id} eventId={pilotEvent} requestId={row.id} kind="return"/>}
  {active&&<div className="management-review-section"><button className="button button--secondary management-danger" disabled={busy} onClick={()=>choose("REMOVE")}>{l("Преглед за премахване","Preview removal")}</button></div>}
  {footer}
 </Sheet>;
}
