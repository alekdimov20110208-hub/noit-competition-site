// SPDX-License-Identifier: GPL-3.0-only
import type { FastifyInstance,FastifyRequest,FastifyReply } from "fastify";
import type { AuthIntegration } from "./auth.ts";
import { getAuthenticatedUser,requireAuthenticatedUser } from "../auth/session.ts";
import type { ParticipantPortalService } from "../participant-portal/service.ts";
import { PortalError,ReviewNotAppliedError,record,operationKind,businessId } from "../participant-portal/contracts.ts";
import { participantCookie,sessionCookie,clearSessionCookie } from "../participant-portal/access.ts";

export interface ParticipantPortalIntegration {service:ParticipantPortalService;origin:string}
export function registerParticipantPortal(app:FastifyInstance,portal:ParticipantPortalIntegration,auth?:AuthIntegration){
 const base="/api/events/:eventId/participant-portal",origin=new URL(portal.origin).origin,service=portal.service;
 type Params={eventId:string;requestId:string;key:string};
 type Request=FastifyRequest<{Params:Params}>;
 const secret=(r:Request)=>participantCookie(r.headers.cookie);
 const user=(r:Request)=>{if(!auth)throw new PortalError(401,"ACCESS_UNAVAILABLE");return requireAuthenticatedUser(auth.auth,r);};
 const organizer=async(r:Request)=>{
  if(!auth)throw new PortalError(401,"ACCESS_UNAVAILABLE");
  const actor=await getAuthenticatedUser(auth.auth,r,true);
  if(!actor)throw new PortalError(401,"ACCESS_UNAVAILABLE");
  return actor;
 };
 const query=(r:Request)=>{if(Object.keys(r.query as object).length)throw new PortalError(400,"INVALID_INPUT");};
 const csrf=(r:Request)=>{
  query(r);
  if(r.headers.origin!==origin||r.headers["sec-fetch-site"]==="cross-site")throw new PortalError(403,"UNTRUSTED_ORIGIN");
  if(r.headers["x-budograph-portal"]!=="1"||!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(r.headers["content-type"]??""))throw new PortalError(400,"INVALID_INPUT");
 };
 const route=(method:"GET"|"POST"|"PUT",suffix:string,limit:number,work:(r:Request,p:FastifyReply)=>Promise<unknown>,managementQuery=false)=>app.route<{Params:Params}>({
  method,url:base+suffix,bodyLimit:limit,
  async handler(r,p){
   if(suffix.startsWith("/admin/publication-")||suffix==="/self/schedule"){
    p.header("cache-control","private, no-store");p.header("referrer-policy","no-referrer");
    if(method==="GET" && (r.headers["transfer-encoding"] || Number(r.headers["content-length"]??0)!==0))
      throw new PortalError(400,"INVALID_INPUT");
   }
   businessId(r.params.eventId);
   if(method!=="GET")csrf(r);else if(!suffix.startsWith("/operations/")&&!managementQuery)query(r);
    if(suffix.startsWith("/admin/requests")||suffix.startsWith("/admin/review-")||suffix.startsWith("/admin/participation-")){p.header("cache-control","no-store");p.header("referrer-policy","no-referrer");}
   return work(r,p);
  },
 });
 route("GET","",1024,r=>service.publicInformation(r.params.eventId));
 route("GET","/admin/config",1024,async r=>service.adminConfiguration(await user(r),r.params.eventId));
 route("PUT","/admin/config",8192,async r=>service.configure(await user(r),r.params.eventId,r.body));
 route("POST","/admin/availability",1024,async r=>service.setAvailability(await user(r),r.params.eventId,r.body));
 for(const action of ["start","exchange"] as const)route("POST","/access/"+action,1024,async(r,p)=>{
  const result=await service[action](r.params.eventId,r.body,r.ip);
  p.header("set-cookie",sessionCookie(result.sessionSecret,(new Date(result.cookieExpiresAt).getTime()-Date.now())/1000));
  return p.code(action==="start"?201:200).send(result.body);
 });
 route("POST","/access/session",1024,r=>service.refresh(r.params.eventId,secret(r),r.body));
 route("POST","/access/logout",1024,async(r,p)=>{const result=await service.logout(r.params.eventId,secret(r),r.body);p.header("set-cookie",clearSessionCookie());return result;});
 route("POST","/requests",8192,async(r,p)=>{const result=await service.submit(r.params.eventId,secret(r),r.body);return p.code(result.replayed?200:201).send(result);});
 route("POST","/changes",8192,async(r,p)=>{const result=await service.change(r.params.eventId,secret(r),r.body);return p.code(result.replayed?200:201).send(result);});
 route("GET","/self",1024,r=>service.self(r.params.eventId,secret(r)));
 route("GET","/operations/:key",1024,async(r,p)=>{
  const q=record({...r.query as Record<string,unknown>},["kind"]),kind=operationKind(q.kind);
  const actor=["CONFIGURE","AVAILABILITY","REVOKE_ACCESS"].includes(kind)?await user(r):null;
  const result=await service.operation(r.params.eventId,secret(r),actor,kind,r.params.key);
  return p.code(result.outcome==="UNKNOWN"?202:200).send(result);
 });
 route("POST","/admin/requests/:requestId/access/revoke",1024,async r=>service.revoke(await user(r),r.params.eventId,r.params.requestId,r.body));
 route("GET","/admin/requests",1024,async r=>service.management.queue(await user(r),r.params.eventId,{...r.query as Record<string,unknown>}),true);
 route("GET","/admin/requests/:requestId",1024,async r=>service.management.detail(await user(r),r.params.eventId,r.params.requestId,{...r.query as Record<string,unknown>}),true);
 route("POST","/admin/review-previews",65536,async r=>service.management.preview(await user(r),r.params.eventId,r.body));
  route("POST","/admin/review-batches",65536,async(r,p)=>{
   try{const result=await service.management.review(await user(r),r.params.eventId,r.body);return p.code(result.outcome==="UNKNOWN"?202:200).send(result);}
   catch(error){if(error instanceof ReviewNotAppliedError)return p.code(409).send({code:error.code,review:error.review});throw error;}
  });
 route("GET","/admin/review-batches/:key",1024,async(r,p)=>{const result=await service.management.receipt(await user(r),r.params.eventId,r.params.key);return p.code(result.outcome==="UNKNOWN"?202:200).send(result);});
  route("POST","/admin/participation-previews",1024,async r=>service.participation.preview(await user(r),r.params.eventId,r.body));
  route("POST","/admin/participation-cutovers",8192,async(r,p)=>{
    const result=await service.participation.cutover(await user(r),r.params.eventId,r.body);
    return p.code(result.outcome==="UNKNOWN"?202:200).send(result);
  });
  route("GET","/admin/participation-cutovers/:key",1024,async(r,p)=>{
    const result=await service.participation.receipt(await user(r),r.params.eventId,r.params.key);
    return p.code(result.outcome==="UNKNOWN"?202:200).send(result);
  });
  route("GET","/admin/lifecycle-state",1024,async r=>service.lifecycle.state(await user(r),r.params.eventId));
  route("POST","/admin/lifecycle-previews",4096,async r=>service.lifecycle.preview(await user(r),r.params.eventId,r.body));
  route("POST","/admin/lifecycle-commands",12288,async(r,p)=>{const result=await service.lifecycle.commit(await user(r),r.params.eventId,r.body);return p.code(result.outcome==="UNKNOWN"?202:200).send(result);});
  route("GET","/admin/lifecycle-commands/:key",1024,async(r,p)=>{const result=await service.lifecycle.receipt(await user(r),r.params.eventId,r.params.key);return p.code(result.outcome==="UNKNOWN"?202:200).send(result);});

 route("GET","/self/schedule",1024,r=>service.publication.schedule(r.params.eventId,secret(r)));
 route("GET","/admin/publication-state",1024,async r=>service.publication.state(await organizer(r),r.params.eventId));
 route("POST","/admin/publication-previews",1024,async r=>service.publication.preview(await organizer(r),r.params.eventId,r.body));
 route("POST","/admin/publication-commands",8192,async(r,p)=>{
  const result=await service.publication.command(await organizer(r),r.params.eventId,r.body);
  return p.code(result.outcome==="UNKNOWN"?202:200).send(result);
 });
 route("GET","/admin/publication-commands/:key",1024,async(r,p)=>{
  const result=await service.publication.receipt(await organizer(r),r.params.eventId,r.params.key);
  return p.code(result.outcome==="UNKNOWN"?202:200).send(result);
 });
}
