import {validateSeminarSnapshot,validateChangeRepresentation,validateResponseDraft} from '../generated-domain/validation.ts';
import {evaluateProgram} from '../generated-domain/program.ts';
import {analyzeInstructorChange} from '../generated-domain/impact.ts';
import {createResponseSession} from '../generated-domain/response-session.ts';
import snapshot from '../fixtures/canonical-seminar.json';
import change from '../fixtures/instructor-cancellation.json';
import configuration from '../fixtures/response-scenario.json';
import {createWireDispatcher} from './dispatch.ts';
import {jsonDomainScope} from './wire-guard.ts';
import {beginDigestProof,digestProofs} from './browser-crypto.ts';
interface WorkerSurface{onmessage:((event:MessageEvent<unknown>)=>void)|null;postMessage:(value:unknown)=>void}
const surface=self as unknown as WorkerSurface;
let dispatcher:ReturnType<typeof createWireDispatcher>|null=createWireDispatcher({validateSeminarSnapshot,validateChangeRepresentation,validateResponseDraft,evaluateProgram,analyzeInstructorChange,createResponseSession},{snapshot,change,reviewPolicy:configuration.reviewPolicy,now:Date.parse(configuration.reviewTimeISO)});
let queue=Promise.resolve();let failed=false;
let verification:{id:number;resolve:()=>void;reject:(e:Error)=>void}|null=null;
function verify(id:number):Promise<number>{
  const proofs=digestProofs();
  return new Promise<void>((resolve,reject)=>{
    const timer=setTimeout(()=>{verification=null;reject(new Error('NATIVE_DIGEST_TIMEOUT'));},10000);
    verification={id,resolve:()=>{clearTimeout(timer);verification=null;resolve();},reject:e=>{clearTimeout(timer);verification=null;reject(e);}};
    surface.postMessage({kind:'native-digests',id,proofs});
  }).then(()=>proofs.length);
}
surface.onmessage=event=>{
  if(event.data&&typeof event.data==='object'){
    const ack=event.data as {kind?:unknown;id?:unknown;ok?:unknown};
    if(ack.kind==='digest-verification'&&verification&&verification.id===ack.id){
      if(ack.ok===true)verification.resolve();else verification.reject(new Error('NATIVE_DIGEST_FAILURE'));
    }
    return;
  }
  queue=queue.then(async()=>{
    if(typeof event.data!=='string'){surface.postMessage(JSON.stringify({id:null,payload:{kind:'transport-error',code:'WIRE_TEXT_REQUIRED'}}));return;}
    let packet:unknown;try{packet=JSON.parse(event.data);}catch{surface.postMessage(JSON.stringify({id:null,payload:{kind:'transport-error',code:'WIRE_JSON_INVALID'}}));return;}
    if(!packet||typeof packet!=='object'||Array.isArray(packet))return;
    const p=packet as {id?:unknown;wire?:unknown};if(!Number.isSafeInteger(p.id))return;
    if(failed){surface.postMessage(JSON.stringify({id:p.id,payload:{kind:'transport-error',code:'CRYPTO_CONTEXT_QUARANTINED'}}));return;}
    try{
      beginDigestProof();const payload=jsonDomainScope(()=>dispatcher!.execute(p.wire));
      const verifiedDigests=await verify(p.id as number);
      surface.postMessage(JSON.stringify({id:p.id,payload,cryptoProof:{algorithm:'SHA-256',synchronous:'@noble/hashes 2.4.0 SHA-256 in private worker',native:'asynchronous WebCrypto independent verification before publication',verifiedDigests,nativeVerified:true}}));
    }catch(error){dispatcher=null;failed=true;surface.postMessage(JSON.stringify({id:p.id,payload:{kind:'transport-error',code:'CRYPTO_OR_WORKER_FAILURE'},diagnostic:error instanceof Error?error.message:'UNKNOWN'}));}
  });
};
