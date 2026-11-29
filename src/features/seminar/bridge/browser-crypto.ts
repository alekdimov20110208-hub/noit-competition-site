// Portable SHA-256 preserves synchronous domain calls. Native WebCrypto must
// independently verify every distinct digest before the worker releases a result.
import {sha256} from '@noble/hashes/sha2.js';
let proofs=new Map<string,string>();
export function beginDigestProof():void{proofs=new Map();}
export function createHash(algorithm:string){
  if(algorithm!=='sha256')throw new Error('UNSUPPORTED_DIGEST');let text='';
  return {update(value:string){if(typeof value!=='string')throw new Error('DIGEST_STRING_REQUIRED');text+=value;return this;},digest(format:string){
    if(format!=='hex')throw new Error('UNSUPPORTED_DIGEST_FORMAT');
    const cached=proofs.get(text);if(cached!==undefined)return cached;
    const hex=Array.from(sha256(new TextEncoder().encode(text)),b=>b.toString(16).padStart(2,'0')).join('');proofs.set(text,hex);return hex;
  }};
}
export function digestProofs():readonly {text:string;hex:string}[]{return Array.from(proofs,([text,hex])=>({text,hex}));}
