// SPDX-License-Identifier: GPL-3.0-only
import {useEffect,useRef,useState} from "react";
import {KeyRound,Copy,ArrowRight,ShieldCheck} from "lucide-react";
import {useI18n} from "../../i18n/index.ts";
export function CodeSaveStep({code,onContinue}:{code:string;onContinue:()=>void}){
 const {t}=useI18n(),[saved,setSaved]=useState(false),[copied,setCopied]=useState<""|"copied"|"fallback">("");
 const title=useRef<HTMLHeadingElement>(null);
 useEffect(()=>{title.current?.focus();},[]);
 async function copy(){try{await navigator.clipboard.writeText(code);setCopied("copied");}catch{setCopied("fallback");document.getElementById("portal-private-code")?.focus();}}
 return <section className="portal-card portal-code-step" aria-labelledby="code-save-title">
  <div className="portal-section-heading"><span className="portal-icon-badge"><KeyRound size={23} aria-hidden="true"/></span><div><p className="portal-eyebrow">{t("portal.codeEyebrow")}</p><h2 id="code-save-title" tabIndex={-1} ref={title}>{t("portal.saveTitle")}</h2></div></div>
  <p className="portal-secondary">{t("portal.saveHelp")}</p>
  <div className="portal-code-box"><div className="portal-code-label"><label htmlFor="portal-private-code">{t("portal.code")}</label><button type="button" className="button button--secondary" onClick={()=>void copy()}><Copy size={17} aria-hidden="true"/>{t("portal.copy")}</button></div><textarea id="portal-private-code" className="portal-code" value={code} readOnly autoComplete="off" spellCheck={false} rows={2} onFocus={e=>e.currentTarget.select()}/><p className="portal-copy-feedback" role="status">{copied?t(copied==="copied"?"portal.copied":"portal.copyFallback"):""}</p></div>
  <label className="portal-check portal-attestation"><input className="budo-checkbox" type="checkbox" checked={saved} onChange={e=>setSaved(e.target.checked)}/><span>{t("portal.saved")}</span><ShieldCheck size={19} aria-hidden="true"/></label>
  <button type="button" className="button button--primary portal-continue" disabled={!saved} onClick={onContinue}>{t("portal.continue")}<ArrowRight size={17} aria-hidden="true"/></button>
 </section>;
}
