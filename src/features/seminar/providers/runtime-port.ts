import {createContext,useContext} from 'react';
import type {BrowserView} from '../bridge/dispatch.ts';
import type {SeminarSnapshot} from '../generated-domain/types.ts';
export interface RuntimePort {
  view:BrowserView|null;busy:boolean;error:string|null;fatal:boolean;
  programDay:number;setProgramDay:(day:number)=>void;
  send:(command:Record<string,unknown>)=>Promise<void>;
  reset:(snapshot?:unknown,recorded?:boolean)=>Promise<void>;
}
export const RuntimeContext=createContext<RuntimePort|null>(null);
export function useRuntime(){const v=useContext(RuntimeContext);if(!v)throw new Error('Runtime provider required');return v;}
// Replaceable Event and actor seams. They describe synthetic local inputs only.
export interface EventPort{source:SeminarSnapshot;eventId:string;actorId:string}
export function useEventPort():EventPort{const {view}=useRuntime();if(!view)throw new Error('Event not loaded');return {source:view.state.source,eventId:view.state.source.event.id,actorId:view.state.source.event.organizerRefId};}
export function operationBinding(view:BrowserView){const d=view.draft;if(!d)throw new Error('Draft required');return {eventId:view.state.source.event.id,actorId:view.state.source.event.organizerRefId,draftId:d.representation.id,draftRevision:d.representation.draftRevision,draftDigest:d.digest};}
