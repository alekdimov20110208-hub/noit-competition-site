import type {BrowserView} from '../bridge/dispatch.ts';
import {RuntimeContext} from './runtime-port.ts';
import {useCallback,useEffect,useRef,useState,type ReactNode} from 'react';
import {BrowserEngineClient,StaleAsyncResult} from '../bridge/client.ts';
import configuration from '../fixtures/response-scenario.json';
export function RuntimeProvider({children,authorize}:{children:ReactNode;authorize?:()=>Promise<void>}){
  const [view,setView]=useState<BrowserView|null>(null),[busy,setBusy]=useState(true),[error,setError]=useState<string|null>(null),[fatal,setFatal]=useState(false);
  const [programDay,setProgramDay]=useState(0);
  const client=useRef<BrowserEngineClient|null>(null),version=useRef(0),clock=useRef(Date.parse(configuration.reviewTimeISO));
  const send=useCallback(async(command:Record<string,unknown>)=>{
    const generation=++version.current;setBusy(true);setError(null);
    const owner=client.current;
    const at=typeof command.now==='number'?command.now:clock.current+1000;clock.current=Math.max(clock.current,at);
    try{
      if(authorize)await authorize();
      if(generation!==version.current||owner!==client.current)return;
      const wire=JSON.stringify({...command,now:at},(_key,value:unknown)=>{if(typeof value==='number'&&(!Number.isFinite(value)||Object.is(value,-0)))throw new Error('WIRE_NON_JSON_NUMBER');return value;});
      const reply=await client.current!.execWire(wire);
      if(authorize)await authorize();
      if(owner!==client.current)return;
      if(generation!==version.current)return;
      if(reply.payload.kind==='view'){setView(reply.payload.view);setFatal(false);}
      else if(reply.payload.kind==='transport-error'){setError(reply.payload.code);if(reply.payload.code.startsWith('CRYPTO_'))setFatal(true);}
    }catch(e){if(generation===version.current&&!(e instanceof StaleAsyncResult)){const code=e instanceof Error?e.message:'WORKER_FAILED';setError(code);setFatal(code!=='WIRE_NON_JSON_NUMBER');}}
    finally{if(generation===version.current)setBusy(false);}
  },[authorize]);
  const reset=useCallback(async(snapshot?:unknown,recorded=false)=>{
    ++version.current;setProgramDay(0);client.current?.reset();clock.current=Date.parse(configuration.reviewTimeISO);setView(null);setFatal(false);
    await send({op:'init',...(snapshot?{snapshot}:{}),recorded,now:clock.current});
  },[send]);
  const dispose=useCallback(()=>{++version.current;client.current?.dispose();},[]);
  useEffect(()=>{client.current=new BrowserEngineClient();void send({op:'init',now:clock.current});return dispose;},[send,dispose]);
  return <RuntimeContext.Provider value={{view,busy,error,fatal,programDay,setProgramDay,send,reset}}>{children}</RuntimeContext.Provider>;
}
