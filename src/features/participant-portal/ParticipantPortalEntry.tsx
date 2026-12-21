// SPDX-License-Identifier: GPL-3.0-only
import {lazy,Suspense,useEffect,useState} from "react";
import {registrationLocation} from "./routing.ts";
import {ParticipantRegistrationPage} from "./ParticipantRegistrationPage.tsx";
import {BrandWordmark} from "../../components/BrandWordmark.tsx";
import {PreferencesControls} from "../../components/PreferencesControls.tsx";
import {LockKeyhole} from "lucide-react";
import {useI18n} from "../../i18n/index.ts";
const Workspace=lazy(async()=>{const [{AuthBoundary},{default:App}]=await Promise.all([import("../../auth/AuthBoundary.tsx"),import("../../App.tsx")]);return {default:()=> <AuthBoundary><App/></AuthBoundary>};});
/** Public routing is decided before any global authentication/workspace mounts. */
export function ParticipantPortalEntry(){
 const {t}=useI18n(),[location,setLocation]=useState(()=>registrationLocation(window.location.pathname,window.location.search,window.location.hash));
 useEffect(()=>{const update=()=>setLocation(registrationLocation(window.location.pathname,window.location.search,window.location.hash));window.addEventListener("popstate",update);return()=>window.removeEventListener("popstate",update);},[]);
 if(location?.kind==="public")return <ParticipantRegistrationPage key={location.eventId} eventId={location.eventId}/>;
 if(location)return <main className="portal portal-public"><header className="portal-top"><BrandWordmark compact/><PreferencesControls/></header><section className="portal-card portal-state"><LockKeyhole size={29} aria-hidden="true"/><h1>{t("portal.title")}</h1><p role="alert">{t("portal.unavailable")}</p></section></main>;
 return <Suspense fallback={<p role="status">{t("portal.loading")}</p>}><Workspace/></Suspense>;
}
