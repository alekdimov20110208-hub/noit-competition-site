import type {WirePayload} from './dispatch.ts';
export interface BrowserReply{payload:WirePayload;cryptoProof?:{algorithm:string;synchronous:string;native:string;verifiedDigests:number;nativeVerified:boolean}}
export class StaleAsyncResult extends Error{constructor(){super('STALE_ASYNC_RESULT');this.name='StaleAsyncResult';}}
export class BrowserEngineClient {
  #worker:Worker;#epoch=0;#counter=0;
  #pending=new Map<number,{resolve:(value:BrowserReply)=>void;reject:(error:Error)=>void;epoch:number}>();
  constructor(){this.#worker=this.#newWorker();}
  #newWorker(){
    const worker=new Worker(new URL('./domain.worker.ts',import.meta.url),{type:'module'});
    worker.onmessage=(event:MessageEvent<unknown>)=>{
      if(event.data&&typeof event.data==='object'){
        const request=event.data as {kind?:unknown;id?:unknown;proofs?:unknown};
        if(request.kind==='native-digests'&&Number.isSafeInteger(request.id)&&Array.isArray(request.proofs)){
          const epoch=this.#epoch;
          // Capture immutable proof bytes and bind the acknowledgement to this worker,
          // epoch and command. A reset never lets old completions reach its successor.
          void Promise.resolve().then(async()=>{
            if(!isSecureContext||!globalThis.crypto?.subtle)throw new Error('WEBCRYPTO_UNAVAILABLE');
            await Promise.all((request.proofs as unknown[]).map(async value=>{
              const proof=value as {text?:unknown;hex?:unknown};
              if(typeof proof.text!=='string'||typeof proof.hex!=='string'||!/^[a-f0-9]{64}$/.test(proof.hex))throw new Error('DIGEST_PROOF_INVALID');
              const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(proof.text));
              const hex=Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('');
              if(hex!==proof.hex)throw new Error('DIGEST_MISMATCH');
            }));
          }).then(()=>{if(epoch===this.#epoch&&worker===this.#worker)worker.postMessage({kind:'digest-verification',id:request.id,ok:true});},()=>{if(epoch===this.#epoch&&worker===this.#worker)worker.postMessage({kind:'digest-verification',id:request.id,ok:false});});
        }
        return;
      }
      if(typeof event.data!=='string')return;
      const data=JSON.parse(event.data) as BrowserReply&{id:number};const pending=this.#pending.get(data.id);if(!pending)return;
      this.#pending.delete(data.id);if(pending.epoch!==this.#epoch){pending.reject(new StaleAsyncResult());return;}pending.resolve(data);
    };
    worker.onerror=()=>{for(const p of this.#pending.values())p.reject(new Error('WORKER_FAILED'));this.#pending.clear();};return worker;
  }
  execWire(input:unknown):Promise<BrowserReply>{
    if(typeof input!=='string')return Promise.resolve({payload:{kind:'transport-error',code:'WIRE_TEXT_REQUIRED'}});
    if(new TextEncoder().encode(input).length>1048576)return Promise.resolve({payload:{kind:'transport-error',code:'WIRE_LIMIT'}});
    const id=++this.#counter;return new Promise((resolve,reject)=>{this.#pending.set(id,{resolve,reject,epoch:this.#epoch});this.#worker.postMessage(JSON.stringify({id,wire:input}));});
  }
  reset():void{this.#epoch++;this.#worker.terminate();for(const p of this.#pending.values())p.reject(new StaleAsyncResult());this.#pending.clear();this.#worker=this.#newWorker();}
  dispose():void{this.#epoch++;this.#worker.terminate();for(const p of this.#pending.values())p.reject(new StaleAsyncResult());this.#pending.clear();}
}
