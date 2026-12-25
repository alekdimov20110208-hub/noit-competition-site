import type {FastifyInstance} from 'fastify';
import type {AuthIntegration} from './auth.ts';
import type {EventService} from '../events/service.ts';
import {permitsAikido} from '../events/domain-profiles.ts';
import {requireAuthenticatedUser} from '../auth/session.ts';
// Explicit server-owned designation. This contains no event activation endpoint,
// URL/storage switch, synthetic actor grant or production data capability.
export const SEMINAR_DEMONSTRATION_EVENT_IDS:readonly string[]=Object.freeze(['00000000-0000-4000-8000-000000000001']);
export function registerSeminarPreview(app:FastifyInstance,authentication:AuthIntegration,events:EventService){
 app.get<{Params:{eventId:string}}>('/api/events/:eventId/seminar-preview',async(request,reply)=>{
  const user=await requireAuthenticatedUser(authentication.auth,request);
  const eventId=request.params.eventId;
  if(Object.keys(request.query as object).length)return reply.code(400).send({status:'invalid_input'});
  if(!SEMINAR_DEMONSTRATION_EVENT_IDS.includes(eventId))return {preview:null};
  // Existing authoritative event service checks current active membership/user.
  // No role, actor or allowlist value from a request body/storage is trusted.
  const event=(await events.list(user)).find(event=>event.id===eventId);
  if(!event||event.archived||!permitsAikido(event.profile))return {preview:null};
  if(event.membership.accessRole!=='ORGANIZER')return {preview:null};
  return {preview:{userId:user.id,eventId:event.id,membershipId:event.membership.id,scope:'synthetic-memory-only',version:1}};
 });
}
