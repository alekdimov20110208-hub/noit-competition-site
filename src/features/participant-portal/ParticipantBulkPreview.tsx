// SPDX-License-Identifier: GPL-3.0-only
import { useEffect,useRef,useState } from "react";
import { X,ClipboardCheck } from "lucide-react";
import { useI18n } from "../../i18n/index.ts";
import type { Preview } from "../../services/participantManagement.ts";
import { ReadinessReasons } from "./ParticipantReviewPanel.tsx";
export function ParticipantBulkPreview({preview,busy,onApprove,onClose,returnFocus}:{preview:Preview;busy:boolean;onApprove:()=>void;onClose:()=>void;returnFocus:HTMLElement|null}){
 const {t,language}=useI18n(),dialog=useRef<HTMLDialogElement>(null),[approved,setApproved]=useState(false),[now,setNow]=useState(Date.now);
 useEffect(()=>{
  const previous=returnFocus??document.activeElement,el=dialog.current;if(!el)return;
  el.showModal();el.querySelector<HTMLButtonElement>("button")?.focus();
  const containTab=(event:KeyboardEvent)=>{
   if(event.key!=="Tab"||!el.matches(":modal"))return;
   const controls=[...el.querySelectorAll<HTMLElement>("button,input,select,textarea,a[href],summary,[tabindex]")].filter(e=>e.tabIndex>=0&&!e.matches(":disabled")&&e.getClientRects().length&&getComputedStyle(e).visibility!=="hidden");
   const first=controls[0],last=controls.at(-1),active=document.activeElement;
   if(!first||!last){event.preventDefault();el.focus();return;}
   if(!el.contains(active)||active===el||event.shiftKey&&active===first||!event.shiftKey&&active===last){event.preventDefault();(event.shiftKey?last:first).focus();}
  };
  document.addEventListener("keydown",containTab,true);
  const timer=window.setInterval(()=>setNow(Date.now()),1000);
  return()=>{window.clearInterval(timer);document.removeEventListener("keydown",containTab,true);el.close();if(previous instanceof HTMLElement&&previous.isConnected&&!previous.matches(":disabled"))previous.focus();};
 },[returnFocus]);
 const expired=now>=Date.parse(preview.expiresAt),club=(id:string)=>preview.clubs.find(c=>c.id===id)?.label,group=(id:string|null)=>preview.groups.find(g=>g.id===id)?.label??"—";
 return <dialog ref={dialog} className="management-dialog" tabIndex={-1} aria-labelledby="management-preview-title" aria-describedby="management-preview-help" aria-busy={busy} onCancel={e=>{e.preventDefault();if(!busy)onClose();}}>
  <div className="management-panel-heading"><div><p className="eyebrow"><ClipboardCheck size={16} aria-hidden="true"/>{t("management.preview")}</p><h2 id="management-preview-title">{t("management.previewTitle")}</h2></div><button className="button button--secondary" disabled={busy} onClick={onClose} aria-label={t("management.close")}><X size={18}/></button></div>
  <p id="management-preview-help">{t("management.previewHelp")}</p><p className="management-boundary">{t("management.boundary")}</p>
  <div className="management-preview-summary"><strong>{t(preview.selectionMode==="FILTERED"?"management.filtered":"management.explicit")}</strong><span>{t("management.selection",{count:preview.selectedCount})}</span><span>{t("management.expires")}: {new Intl.DateTimeFormat(language,{timeStyle:"medium"}).format(new Date(preview.expiresAt))}</span></div>
  <details><summary>{t("management.source")}</summary><p>{Object.values(preview.source).join(" / ")}</p></details>
  {preview.totals.length?<section><h3>{t("management.totals")}</h3><ul className="management-totals">{preview.totals.map(x=><li key={x.clubId+":"+x.groupId}><span>{club(x.clubId)} · {group(x.groupId)}</span><strong>{x.count}</strong></li>)}</ul></section>:null}
  <section><h3>{t("management.included")} ({preview.included.length})</h3><div className="management-preview-list" tabIndex={0} role="region" aria-label={t("management.included")}>{preview.included.map(row=><article key={row.id}><div><strong className="management-private">{row.name}</strong><span>{club(row.clubId)} · {group(row.groupId)}</span><span className="management-reference management-private">{row.id} · {row.revision}/{row.version}</span></div>{row.distinctPersonAcknowledged?<span className="management-badge">{t("management.duplicates")}: ✓</span>:null}</article>)}</div></section>
  {preview.excluded.length?<section><h3>{t("management.excluded")} ({preview.excluded.length})</h3><div className="management-preview-list" tabIndex={0} role="region" aria-label={t("management.excluded")}>{preview.excluded.map(row=><article key={row.id}><div><strong className="management-private">{row.name??row.id}</strong><span className="management-reference management-private">{row.id}</span><ReadinessReasons reasons={row.reasons}/></div></article>)}</div></section>:null}
  <footer className="management-preview-footer">{expired?<p role="alert" className="management-warning">{t("management.expired")}</p>:null}{!preview.included.length?<p role="alert">{t("management.noEligible")}</p>:null}<label className="management-check"><input type="checkbox" checked={approved} disabled={busy||expired||!preview.included.length} onChange={e=>setApproved(e.target.checked)}/><span>{t("management.approval")}</span></label><div className="management-actions"><button className="button button--primary" disabled={!approved||busy||expired||!preview.included.length} onClick={onApprove}>{t(preview.action==="PREPARE"?"management.prepareExact":"management.rejectExact",{count:preview.included.length,excluded:preview.excluded.length})}</button><button className="button button--secondary" disabled={busy} onClick={onClose}>{t("management.cancel")}</button></div></footer>
 </dialog>;
}
