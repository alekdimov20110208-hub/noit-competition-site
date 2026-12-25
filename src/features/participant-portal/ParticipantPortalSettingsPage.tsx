// SPDX-License-Identifier: GPL-3.0-only
import {useCallback,useEffect,useMemo,useRef,useState,type FormEvent} from "react";
import {CalendarDays,Globe,LockKeyhole,Play,Pause,Square,Copy,ExternalLink,Settings2,Users,SlidersHorizontal,Eye,Save} from "lucide-react";
import {PageHeader} from "../../components/PageHeader.tsx";
import {AppLink} from "../../components/AppLink.tsx";
import {eventHref} from "../../routes.ts";
import {useI18n,type MessageKey} from "../../i18n/index.ts";
import {portalApi,PortalClientError,type AdminConfiguration,type PortalConfiguration,type PortalAvailability,type FieldPolicy} from "../../services/participantPortal.ts";
import {pendingOperation,rememberOperation,forgetOperation,eventLocal,instantFromLocal,type PendingOperation} from "./state.ts";
import "./portal.css";

import { SportSettings, SportPreview } from "./SportFields.tsx";
import { resolveProfile } from "../../../server/src/events/domain-profiles.ts";
type Command={kind:"CONFIGURE";intent:PortalConfiguration}|{kind:"AVAILABILITY";intent:{expectedConfigVersion:number;availability:PortalAvailability;operationKey:string;noticeApproved?:boolean}};
function storage(){try{return window.sessionStorage;}catch{return undefined;}}
export function ParticipantPortalSettingsPage({eventId,onNavigate}:{eventId:string;onNavigate:(href:string)=>void}){
 const {t}=useI18n(),api=useMemo(()=>portalApi(eventId),[eventId]),[data,setData]=useState<AdminConfiguration|null>(null),[busy,setBusy]=useState(false),[message,setMessage]=useState<MessageKey|null>(null),[pending,setPending]=useState<PendingOperation|null>(()=>pendingOperation(eventId,storage())),[copy,setCopy]=useState("");
 const [approved,setApproved]=useState(false),[loading,setLoading]=useState(true);
 const operationalDiscipline=resolveProfile(data?.profile)?.key??"aikido";
 const command=useRef<Command|null>(null),epoch=useRef(0),working=useRef(false),alert=useRef<HTMLDivElement>(null);
 const invalidate=useCallback(()=>{epoch.current++;},[]);
 const load=useCallback(async()=>{const n=++epoch.current;setData(null);setApproved(false);setLoading(true);try{const d=await api.admin();if(n===epoch.current){setData(d);setMessage(null);}}catch(e){if(n===epoch.current)setMessage(e instanceof PortalClientError&&e.status===403?"portal.permission":"portal.serverFailure");}finally{if(n===epoch.current)setLoading(false);}},[api]);
 useEffect(()=>{void load();const resume=()=>{if(document.visibilityState==="visible")void load();else{invalidate();setData(null);}};document.addEventListener("visibilitychange",resume);window.addEventListener("pageshow",resume);return()=>{invalidate();document.removeEventListener("visibilitychange",resume);window.removeEventListener("pageshow",resume);};},[load,invalidate]);
 async function run(value:Command){if(working.current)return;working.current=true;setBusy(true);setMessage(null);command.current=value;const pointer={eventId,kind:value.kind,key:value.intent.operationKey};rememberOperation(pointer,storage());setPending(pointer);const n=epoch.current;
  try{if(value.kind==="CONFIGURE")await api.configure(value.intent);else await api.availability(value.intent);if(n!==epoch.current)return;forgetOperation(storage());setPending(null);command.current=null;await load();}
  catch(e){if(n!==epoch.current)return;if(e instanceof PortalClientError&&!e.uncertain){forgetOperation(storage());setPending(null);command.current=null;}setMessage(e instanceof PortalClientError&&e.uncertain?"portal.unknown":e instanceof PortalClientError&&e.code==="SUSPEND_BEFORE_REOPEN"?"portal.suspend":e instanceof PortalClientError&&e.code==="NATIVE_INPUT_UNAVAILABLE"?"portal.program":e instanceof PortalClientError&&["STALE_CONFIG","CONFIG_REFRESH_REQUIRED"].includes(e.code)?"portal.stale":e instanceof PortalClientError&&e.code==="CONTRACT_LOCKED"?"portal.locked":e instanceof PortalClientError&&e.code==="UNSUPPORTED_CONFIGURATION"?"portal.unsupported":"portal.error");requestAnimationFrame(()=>alert.current?.focus());}
  finally{working.current=false;setBusy(false);}
 }
 async function resolve(){if(!pending||working.current)return;working.current=true;setBusy(true);try{const r=await api.operation(pending.kind,pending.key);if(r.outcome==="UNKNOWN"){setMessage("portal.unknown");return;}forgetOperation(storage());setPending(null);command.current=null;await load();setMessage("portal.operationDone");}catch{setMessage("portal.unavailable");}finally{working.current=false;setBusy(false);}}
 async function copyLink(){if(!data)return;try{await navigator.clipboard.writeText(data.publicUrl);setCopy(t("portal.copied"));}catch{setCopy(t("portal.copyFallback"));const input=document.getElementById("portal-public-link") as HTMLInputElement|null;input?.focus();input?.select();}}
 return <div className="portal portal-settings">
  <PageHeader eyebrow={t("portal.configuration")} title={t("portal.settings")} description={t("portal.settingsHelp")} actions={<AppLink className="button button--secondary" href={eventHref(eventId,"/participant-management")} onNavigate={onNavigate}>{t("nav.participants.return")}</AppLink>}/>
  <p className="portal-local"><LockKeyhole size={15} aria-hidden="true"/>{t(data?.historical?"portal.historical":data?.permanent?"portal.organizerPolicy":data?"portal.local":"portal.settings")}</p>
  {message?<div ref={alert} tabIndex={-1} role="alert" className="portal-alert">{t(message)}</div>:null}
  {pending?<section className="portal-card portal-state portal-state--unknown"><h2>{t("portal.unknown")}</h2><div className="portal-actions"><button className="button button--primary" disabled={busy} onClick={()=>void resolve()}>{t("portal.resolve")}</button>{command.current?<button className="button button--secondary" disabled={busy} onClick={()=>void run(command.current!)}>{t("portal.retryOriginal")}</button>:null}</div></section>:null}
  {!data?<section className="portal-card portal-state"><p role="status">{loading||busy?t("portal.loading"):t("portal.unavailable")}</p><button className="button button--secondary" disabled={busy||loading} onClick={()=>void load()}>{t("portal.retry")}</button></section>:<>
   <section className="portal-card portal-management-overview" aria-label={t("portal.overview")}>
    <div className="portal-overview-heading"><div><p className="portal-eyebrow">{t("portal.overview")}</p><h2>{data.eventName}</h2><p className="portal-meta"><CalendarDays size={16} aria-hidden="true"/>{data.startDate} – {data.endDate}<span>· {data.timeZone}</span></p></div><div className="portal-status-stack"><p role="status" className={"portal-status-badge portal-status-badge--"+(data.state?.config.availability.toLowerCase()??"closed")}>{data.state?(data.state.config.availability==="OPEN"?t("portal.opened"):data.state.config.availability==="PAUSED"?t("portal.paused"):t("portal.closed")):t("portal.noConfig")}</p><span className="portal-publication"><Globe size={14} aria-hidden="true"/>{t(data.state?.publicEntryEnabled&&(!data.permanent||data.state.config.availability!=="CLOSED")?"portal.published":"portal.unpublished")}</span></div></div>
    {data.state && data.state.config.disciplineKey !== operationalDiscipline && <p role="alert" className="portal-alert">{t("portal.disciplineRequired")}</p>}
    {!data.historical && data.openingBlocker && data.state?.config.disciplineKey===operationalDiscipline && <p role="alert" className="portal-alert">{t(data.openingBlocker==="CONFIG_REFRESH_REQUIRED"?"portal.openStale":"portal.program")}</p>}
    {data.permanent && data.state && !data.historical && <>
      <p>{t("portal.stopHelp")}</p>
      {data.state.config.availability!=="OPEN" && !data.openingBlocker && <div className="portal-information">
        <h3>{t("portal.notice")} · v{data.state.config.version}</h3>
        <p className="portal-prewrap">{data.state.publicInfo?.noticeText}</p>
        <label className="portal-check"><input className="budo-checkbox" id="portal-notice-approved" type="checkbox" checked={approved}
           disabled={busy||!!pending} onChange={e=>setApproved(e.target.checked)}/><span>{t("portal.approveOpening")}</span></label>
      </div>}
    </>}
    {data.state&&!data.historical?<div className="portal-actions portal-availability-actions">{(["OPEN","PAUSED","CLOSED"] as const).map(availability=><button type="button" className={"button "+(availability==="OPEN"?"button--primary":availability==="CLOSED"?"portal-button--danger":"button--secondary")} disabled={busy||!!pending||(availability==="OPEN" && (data.state?.config.disciplineKey!==operationalDiscipline||!!data.openingBlocker||(data.permanent&&!approved)))||
       ((availability===data.state?.config.availability || (availability==="PAUSED"&&data.state?.config.availability==="CLOSED")))} key={availability} onClick={()=>void run({kind:"AVAILABILITY",intent:{expectedConfigVersion:data.state!.config.version,availability,operationKey:crypto.randomUUID(),...(data.permanent&&availability==="OPEN"?{noticeApproved:approved}:{})}})}>{availability==="OPEN"?<Play size={16} aria-hidden="true"/>:availability==="PAUSED"?<Pause size={16} aria-hidden="true"/>:<Square size={15} aria-hidden="true"/>}{t(availability==="OPEN"?"portal.open":availability==="PAUSED"?"portal.pause":"portal.close")}</button>)}</div>:null}
    {data.state?.publicEntryEnabled&&(!data.permanent||data.state.config.availability!=="CLOSED")?<div className="portal-publication-panel"><label htmlFor="portal-public-link">{t("portal.link")}</label><div className="portal-copy-field"><input id="portal-public-link" readOnly value={data.publicUrl} onFocus={e=>e.currentTarget.select()}/><button className="button button--secondary" onClick={()=>void copyLink()}><Copy size={17} aria-hidden="true"/>{t("portal.copy")}</button></div><div className="portal-link-footer"><p role="status">{copy||t("portal.noAutomaticShare")}</p><a href={data.publicUrl} target="_blank" rel="noreferrer">{t("portal.preview")}<ExternalLink size={14} aria-hidden="true"/></a></div></div>:null}
   </section>
   {!data.historical && <SettingsEditor key={`${data.eventVersion}:${data.programRevision}:${data.state?.config.version??0}`} data={data} busy={busy||!!pending} onSave={intent=>void run({kind:"CONFIGURE",intent})}/>}
  </>}
 </div>;
}
function SettingsEditor({data,busy,onSave}:{data:AdminConfiguration;busy:boolean;onSave:(intent:PortalConfiguration)=>void}){
 const {t,language}=useI18n(),profile=resolveProfile(data.profile),operationalDiscipline=profile?.key??"aikido";
 const [label,setLabel]=useState(data.state?.config.block.label??""),[start,setStart]=useState(data.state?eventLocal(data.state.config.block.startAt,data.timeZone):data.startDate+"T08:00"),[end,setEnd]=useState(data.state?eventLocal(data.state.config.block.endAt,data.timeZone):data.endDate+"T18:00"),[place,setPlace]=useState(data.state?.publicInfo?.place??""),[discipline,setDiscipline]=useState(data.state?.publicInfo?.disciplineLabel??""),disciplineKey=operationalDiscipline,[notice,setNotice]=useState(data.state?.publicInfo?.noticeText??""),[groups,setGroups]=useState(()=>data.groups.map(g=>data.state?.groupDisplay?.find(d=>d.groupId===g.id)??{groupId:g.id,publicName:"",description:null,eligibilityText:null})),[policy,setPolicy]=useState<FieldPolicy>(()=>data.state?.config.fieldPolicy??{contactEmail:false,experienceText:false,preferredGroupId:data.groups.length>1,personalEquipment:false,...(data.defaults?{sport:data.defaults}:{})}),[invalid,setInvalid]=useState(false);
 const alert=useRef<HTMLDivElement>(null),blockId=useRef(data.state?.config.block.id??crypto.randomUUID());
 const supported=data.ready!==false&&data.groups.length>=1&&data.groups.length<=2&&data.groups.every(g=>g.clubId&&g.compositionConfirmed&&g.clubConfirmed);
 function save(e:FormEvent){e.preventDefault();if(busy||!supported)return;try{
  const startAt=instantFromLocal(start,data.timeZone),endAt=instantFromLocal(end,data.timeZone);
  if(disciplineKey!==operationalDiscipline||!label.trim()||!notice.trim()||groups.some(g=>!g.publicName.trim())||startAt>=endAt)throw Error();
  setInvalid(false);onSave({expectedConfigVersion:data.state?.config.version??null,expectedEventVersion:data.eventVersion,expectedProgramRevision:data.programRevision,
   config:{block:{id:blockId.current,startAt,endAt,label:label.trim()},allowedGroupIds:data.groups.map(g=>g.id),disciplineKey,fieldPolicy:policy},groupDisplay:groups,
   publicInfo:{place:place.trim()||null,disciplineLabel:discipline.trim()||null,noticeText:notice.trim()},operationKey:crypto.randomUUID()});
 }catch{setInvalid(true);requestAnimationFrame(()=>alert.current?.focus());}}
 return <form className="portal-form portal-settings-editor" onSubmit={save} aria-busy={busy}>
  {!supported?<p role="alert" className="portal-alert">{t("portal.unsupported")}</p>:null}{invalid?<div ref={alert} role="alert" tabIndex={-1} className="portal-alert portal-alert--error">{t("portal.validation")} {t("portal.error")}</div>:null}
  {data.locked&&<p role="status" className="portal-information">{t("portal.locked")}</p>}
  <fieldset className="portal-editor-layout" disabled={busy||!supported||data.locked}><legend className="sr-only">{t("portal.settings")}</legend>
   <div className="portal-editor-main">
    <section className="portal-card" aria-labelledby="portal-details-title"><div className="portal-section-heading"><span className="portal-icon-badge"><Settings2 size={20} aria-hidden="true"/></span><div><h2 id="portal-details-title">{t("portal.detailsTitle")}</h2><p className="portal-secondary">{t("portal.detailsHelp")}</p></div></div>
     <div className="portal-field"><label htmlFor="portal-block-label">{t("portal.blockLabel")}</label><input id="portal-block-label" value={label} onChange={e=>setLabel(e.target.value)} maxLength={120} required/></div>
     <div className="portal-form-grid"><label>{t("portal.blockStart")}<input type="datetime-local" value={start} onChange={e=>setStart(e.target.value)} required/></label><label>{t("portal.blockEnd")}<input type="datetime-local" value={end} onChange={e=>setEnd(e.target.value)} required/></label></div>
     <div className="portal-form-grid"><label>{t("portal.place")}<input value={place} onChange={e=>setPlace(e.target.value)} maxLength={240}/></label><label>{t("portal.discipline")}<input value={discipline} onChange={e=>setDiscipline(e.target.value)} maxLength={120}/></label></div>
     <p className="portal-readonly">{t("portal.disciplineKey")} · {profile?profile.name[language]+" v"+profile.version:"Aikido · PH04"}</p>
    </section>
    <section className="portal-card" aria-labelledby="portal-groups-title"><div className="portal-section-heading"><span className="portal-icon-badge"><Users size={20} aria-hidden="true"/></span><div><h2 id="portal-groups-title">{t("portal.groupsTitle")}</h2><p className="portal-secondary">{t("portal.groupsHelp")}</p></div></div>
     <div className="portal-group-grid">{groups.map((g,index)=><fieldset className="portal-group-editor" key={g.groupId}><legend>{data.groups[index]?.clubLabel}</legend><p className="portal-internal-name"><span>{t("portal.internalLabel")}</span>{data.groups[index]?.label}</p><p className="portal-eyebrow">{t("portal.publicFields")}</p>{(["publicName","description","eligibilityText"] as const).map(k=><label key={k}>{t(k==="publicName"?"portal.publicName":k==="description"?"portal.description":"portal.eligibility")}<input value={g[k]??""} maxLength={k==="publicName"?120:240} required={k==="publicName"} onChange={e=>setGroups(old=>old.map((v,i)=>i===index?{...v,[k]:e.target.value||null}:v))}/></label>)}</fieldset>)}</div>
    </section>
    <section className="portal-card" aria-labelledby="portal-fields-title"><div className="portal-section-heading"><span className="portal-icon-badge"><SlidersHorizontal size={20} aria-hidden="true"/></span><div><h2 id="portal-fields-title">{t("portal.fieldsTitle")}</h2><p className="portal-secondary">{t("portal.fieldsHelp")}</p></div></div>
     <div className="portal-policy-grid">{(["preferredGroupId","contactEmail","experienceText","personalEquipment"] as const).filter(k=>(!data.permanent&&!profile)||k==="preferredGroupId").map(k=><label key={k} className="portal-check portal-policy-option"><input className="budo-checkbox" type="checkbox" checked={policy[k]} onChange={e=>setPolicy(p=>({...p,[k]:e.target.checked}))}/><span>{t(("portal.policy."+k) as MessageKey)}</span></label>)}</div>
     {policy.sport&&profile&&<SportSettings discipline={profile.key} modeGroups={!!data.modeGroups} value={policy.sport} change={sport=>setPolicy({...policy,sport})}/>}
     <label htmlFor="portal-notice-input">{t("portal.notice")}</label><p className="portal-field-help" id="portal-notice-help">{t(data.permanent?"portal.noticeChecklist":"portal.noticeHelp")}</p><textarea id="portal-notice-input" aria-describedby="portal-notice-help" value={notice} onChange={e=>setNotice(e.target.value)} maxLength={data.permanent?1970:2000} rows={4} required/>
    </section>
    <div className="portal-save-bar"><p><LockKeyhole size={17} aria-hidden="true"/>{t("portal.saveBoundary")}</p><button type="submit" className="button button--primary" disabled={busy||!supported}><Save size={17} aria-hidden="true"/>{t("portal.save")}</button></div>
   </div>
   <aside className="portal-card portal-preview" aria-labelledby="portal-preview"><div className="portal-section-heading"><span className="portal-icon-badge"><Eye size={20} aria-hidden="true"/></span><div><p className="portal-eyebrow">{t("portal.publicFields")}</p><h2 id="portal-preview">{t("portal.preview")}</h2></div></div><p className="portal-secondary">{t("portal.previewHelp")}</p><div className="portal-preview-event"><h3>{data.eventName}</h3><p>{data.startDate} – {data.endDate}</p><p className="portal-secondary">{data.timeZone}</p><p>{place}{place&&discipline?" · ":""}{discipline}</p><p>{label}</p><p className="portal-secondary">{start} – {end}</p></div><div className="portal-preview-groups">{groups.map(g=><article key={g.groupId}><h3>{g.publicName||t("portal.publicName")}</h3><p>{g.description}</p><p>{g.eligibilityText}</p></article>)}</div><div className="portal-information"><p>{t("portal.name")} · {t("portal.club")}</p>{policy.preferredGroupId&&groups.length>1&&<p>{t("portal.preference")}</p>}{policy.sport&&<SportPreview key={JSON.stringify(policy.sport)} policy={policy.sport}/>}<h3>{t("portal.notice")}</h3><p className="portal-prewrap">{notice}</p></div></aside>
  </fieldset>
 </form>;
}
