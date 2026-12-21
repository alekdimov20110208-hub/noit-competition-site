// SPDX-License-Identifier: GPL-3.0-only
import {useState} from "react";
import {useI18n} from "../../i18n/index.ts";
import type {Resources,Repair} from "../../services/participantManagement.ts";
import {Sheet} from "./RosterDecision.tsx";
import {useLabelsFor} from "./lifecycle.ts";

export function ResourceRepair({data,close,submit,error,busy}:{data:Resources;close:()=>void;submit:(value:Repair)=>void;error:string;busy:boolean}){
 const {language}=useI18n(),l=useLabelsFor(language);
 const {equipmentPools:pools,sessions}=data.program;
 const slots=sessions.filter(s=>s.equipment.length);
 const [id,setId]=useState(pools[0]?.id??slots[0]?.id??"");
 const stock=pools.find(p=>p.id===id),slot=slots.find(s=>s.id===id),item=stock??slot;
 return <Sheet title={l("Проверка на ресурсите","Resource review")} busy={busy} close={close}>
  <p>{l("Програма","Program")} · v{data.revision}</p>
  <p>{l("R08 сравнява едновременните резервации с наличността. R09 проверява нуждите на групата за всяка сесия. Намаляването на групата не освобождава резервация.","R08 checks simultaneous reservations against stock. R09 checks group needs per session. Reducing a group does not release reservations.")}</p>
  <label className="management-field">{l("Наличност или резервация","Stock or reservation")}
   <select value={id} disabled={busy} onChange={e=>setId(e.target.value)}>
    {pools.map(p=><option key={p.id} value={p.id}>{p.label} · {p.equipmentType}</option>)}
    {slots.map(s=><option key={s.id} value={s.id}>{s.title} · {s.startLocal}</option>)}
   </select>
  </label>
  {item?<form key={id} onSubmit={e=>{
    e.preventDefault();const f=new FormData(e.currentTarget);
    const updated=stock?{...stock,totalUnits:Number(f.get("total")),unavailableUnits:Number(f.get("unavailable"))}:
     {...slot!,equipment:slot!.equipment.map((v,i)=>({...v,quantity:Number(f.get("q"+i))}))};
    if(JSON.stringify(item)!==JSON.stringify(updated))submit({revision:data.revision,item:updated,action:"RESOURCE_EDIT"});
   }}>
   {stock?<div className="roster-pair">
    <label className="management-field">{l("Общо","Total stock")}<input name="total" type="number" min={0} max={100000} required defaultValue={stock.totalUnits}/></label>
    <label className="management-field">{l("Неизползваеми","Unavailable")}<input name="unavailable" type="number" min={0} max={100000} required defaultValue={stock.unavailableUnits}/></label>
   </div>:slot?.equipment.map((v,i)=><label className="management-field" key={i}>{l("Резервирани","Reserved")} · {pools.find(p=>p.id===v.poolId)?.label}
    <input type="number" name={"q"+i} required min={0} max={100000} defaultValue={v.quantity}/></label>)}
   <p className="management-muted">{l("След запис остава блокировка до нова проверка. Проверката използва записаните стойности.","Saving keeps the block until another check. Recheck uses saved values.")}</p>
   <div className="management-actions">
    <button className="button button--primary" disabled={busy}>{l("Запази промяната","Save resource change")}</button>
    <button className="button button--secondary" type="button" disabled={busy} onClick={()=>submit({action:"RESOURCE_RECHECK",revision:data.revision,item})}>{l("Провери записаното","Recheck saved values")}</button>
   </div>
  </form>:<p>{l("Няма ресурс за корекция.","No resource available.")}</p>}
  {error&&<p role="alert" className="management-alert">{error}</p>}
 </Sheet>;
}
