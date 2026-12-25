// SPDX-License-Identifier: GPL-3.0-only
import {useEffect,useRef,useState,type FormEvent} from "react";
import {useI18n,type MessageKey} from "../../i18n/index.ts";
import {UserRound,Users,Backpack,ShieldCheck,ChevronDown,Send} from "lucide-react";
import {BudoSelect} from "../../components/BudoSelect.tsx";
import type {Declaration,PublicPortal} from "../../services/participantPortal.ts";
import { SportFields } from "./SportFields.tsx";
import { resolveProfile } from "../../../server/src/events/domain-profiles.ts";
import type { Answers } from "../../../server/src/events/registration-fields.ts";
import {compatibleGroups,validateDeclaration} from "./state.ts";

export function RegistrationForm({info,busy,onSubmit,correction=false}:{correction?:boolean;info:PublicPortal;busy:boolean;onSubmit:(declaration:Declaration)=>void}){
 const {t,language}=useI18n(),[name,setName]=useState(""),[club,setClub]=useState(info.clubs[0]?.id??""),[adult,setAdult]=useState(false),[email,setEmail]=useState(""),[experience,setExperience]=useState(""),[preference,setPreference]=useState(""),[jo,setJo]=useState(0),[bokken,setBokken]=useState(0),[other,setOther]=useState(""),[otherQuantity,setOtherQuantity]=useState(0),[errors,setErrors]=useState<string[]>([]),summary=useRef<HTMLDivElement>(null);
 const [answers,setAnswers]=useState<Answers>({});
 const groups=compatibleGroups(info,club),policy=info.fieldPolicy;
 const nameInput=useRef<HTMLInputElement>(null);
 useEffect(()=>{nameInput.current?.focus();},[]);
 function submit(e:FormEvent){e.preventDefault();if(busy)return;
  const personalEquipment:Declaration["personalEquipment"]=policy.personalEquipment?[...(jo?[{kind:"jo" as const,quantity:jo,otherLabel:null}]:[]),...(bokken?[{kind:"bokken" as const,quantity:bokken,otherLabel:null}]:[]),...(other.trim()&&otherQuantity?[{kind:"other" as const,quantity:otherQuantity,otherLabel:other.trim().normalize("NFC")}]:[])]:[];
  const d={...(policy.sport?{answers:{...answers,...(answers.rank?{rank:answers.rank.trim().normalize("NFC")}:{})}}:{}),displayName:name.trim().normalize("NFC"),clubId:club,blockId:info.block.id,adultAttestation:adult,noticeVersion:info.noticeVersion,
   contactEmail:policy.contactEmail&&email.trim()?email.trim().toLowerCase():null,experienceText:policy.experienceText&&experience.trim()?experience.trim().normalize("NFC"):null,
   preferredGroupId:policy.preferredGroupId&&groups.length>1&&preference?preference:null,personalEquipment};
  const problems=validateDeclaration(d,info);setErrors(problems);
  if(problems.length){requestAnimationFrame(()=>{summary.current?.focus({preventScroll:true});summary.current?.scrollIntoView({block:"center",behavior:"instant"});});return;}
  onSubmit({...d,adultAttestation:true});
 }
 const err=(field:string)=>errors.includes(field)?"portal-error-"+field:undefined;
 return <form className="portal-card portal-form portal-registration-form" onSubmit={submit} noValidate aria-busy={busy}>
  <div className="portal-section-heading"><span className="portal-eyebrow">{resolveProfile(info.profile)?.name[language] ?? t("portal.formEyebrow")}</span><h2>{correction?(language==="bg"?"Корекция на данни":"Correct your details"):t("portal.title")}</h2>
   {correction?<p>{language==="bg"?"Попълнете всички данни отново. Само одобрена корекция ще замени действащите данни.":"Enter all details again. Only an approved correction replaces your current details."}</p>:null}</div>
  {errors.length>0?<div ref={summary} tabIndex={-1} role="alert" className="portal-alert portal-alert--error"><p>{t("portal.validation")}</p><ul>{errors.map(k=><li id={"portal-error-"+k} key={k}><a href={"#portal-"+k}>{t(("portal.validation."+k) as MessageKey)}</a></li>)}</ul></div>:null}
  <fieldset disabled={busy}><legend className="sr-only">{t("portal.title")}</legend>
   <section className="portal-form-section" aria-labelledby="portal-personal-title">
    <h3 id="portal-personal-title"><UserRound size={18} aria-hidden="true"/>{t("portal.personalDetails")}</h3>
    <div className="portal-form-grid">
     <div className="portal-field"><label htmlFor="portal-name">{t("portal.name")}</label><input id="portal-name" ref={nameInput} value={name} onChange={e=>setName(e.target.value)} maxLength={120} required autoComplete="off" aria-invalid={errors.includes("name")} aria-describedby={err("name")}/></div>
     {info.clubs.length>1?<BudoSelect id="portal-club" label={t("portal.club")} value={club} options={info.clubs.map(c=>({value:c.id,label:c.label}))} onChange={value=>{setClub(value);setPreference("");}} invalid={errors.includes("club")} describedBy={err("club")}/>:<div className="portal-field"><span className="portal-field-label">{t("portal.club")}</span><p className="portal-readonly">{info.clubs[0]?.label}</p></div>}
    </div>
   </section>
   <section className="portal-group-summary" aria-labelledby="portal-compatible-title">
    <h3 id="portal-compatible-title"><Users size={18} aria-hidden="true"/>{t("portal.group")}</h3>
    {policy.preferredGroupId&&groups.length>1?<BudoSelect id="portal-preference" label={t("portal.preference")} value={preference} options={[{value:"",label:t("portal.noPreference")},...groups.map(g=>({value:g.groupId,label:g.publicName}))]} onChange={setPreference} invalid={errors.includes("preference")} describedBy={err("preference")}/>:<p className="portal-group-name">{groups.map(g=>g.publicName).join(", ")}</p>}
    <p className="portal-secondary">{info.block.label} · {new Intl.DateTimeFormat(undefined,{timeZone:info.timeZone,dateStyle:"medium",timeStyle:"short"}).format(new Date(info.block.startAt))} – {new Intl.DateTimeFormat(undefined,{timeZone:info.timeZone,timeStyle:"short"}).format(new Date(info.block.endAt))} ({info.timeZone})</p>
    {groups.map(g=><div key={g.groupId}><p>{g.description}</p><p>{g.eligibilityText}</p></div>)}
   </section>
   {policy.sport&&<SportFields policy={policy.sport} answers={answers} change={setAnswers} invalid={errors.includes("sport")}/>}
   {policy.contactEmail||policy.experienceText?<section className="portal-form-section" aria-labelledby="portal-optional-title"><h3 id="portal-optional-title">{t("portal.optionalDetails")}</h3><div className="portal-form-grid">
    {policy.contactEmail?<div className="portal-field"><label htmlFor="portal-email">{t("portal.email")}</label><input id="portal-email" type="email" value={email} onChange={e=>setEmail(e.target.value)} maxLength={254} autoComplete="off" aria-invalid={errors.includes("email")} aria-describedby={err("email")}/></div>:null}
    {policy.experienceText?<div className="portal-field"><label htmlFor="portal-experience">{t("portal.experience")}</label><input id="portal-experience" value={experience} onChange={e=>setExperience(e.target.value)} maxLength={64} autoComplete="off"/></div>:null}
   </div></section>:null}
   {policy.personalEquipment?<details className="portal-disclosure"><summary><Backpack size={18} aria-hidden="true"/><span>{t("portal.equipment")}</span><ChevronDown size={18} aria-hidden="true"/></summary><div className="portal-disclosure-body"><fieldset><legend className="sr-only">{t("portal.equipment")}</legend><div className="portal-equipment-grid">{([{id:"jo",value:jo,set:setJo},{id:"bokken",value:bokken,set:setBokken},{id:"otherQuantity",value:otherQuantity,set:setOtherQuantity}] as const).map(f=><label key={f.id}>{t(("portal."+f.id) as MessageKey)}<input type="number" min={0} max={99} step={1} value={f.value} onChange={e=>f.set(Math.max(0,Math.min(99,Math.floor(Number(e.target.value)||0))))}/></label>)}</div><label htmlFor="portal-other">{t("portal.other")}</label><input id="portal-other" value={other} maxLength={32} onChange={e=>setOther(e.target.value)} autoComplete="off"/></fieldset></div></details>:null}
   <section className="portal-information" aria-labelledby="portal-notice"><h3 id="portal-notice"><ShieldCheck size={18} aria-hidden="true"/>{t("portal.notice")} · v{info.noticeVersion}</h3><p className="portal-prewrap">{info.noticeText}</p></section>
   <label className="portal-check portal-attestation"><input id="portal-adult" className="budo-checkbox" type="checkbox" checked={adult} onChange={e=>setAdult(e.target.checked)} required aria-invalid={errors.includes("adult")} aria-describedby={err("adult")}/><span>{t("portal.adult")}</span></label>
   <div className="portal-submit-row"><button className="button button--primary" type="submit" disabled={busy||!info.canStart||!groups.length}><Send size={17} aria-hidden="true"/>{busy?t("portal.loading"):correction?(language==="bg"?"Изпрати корекция":"Send correction"):t("portal.submit")}</button><p className="portal-secondary">{t("portal.privacyNote")}</p></div>
  </fieldset>
 </form>;
}
