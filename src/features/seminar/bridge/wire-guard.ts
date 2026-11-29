// Private Worker platform capability, not an arbitrary-object browser isProxy API.
// Public input is JSON text only. Parsed JSON + internal domain constructors are
// the only value origins. The original descriptor/prototype/schema guards remain.
let depth=0;
export function jsonDomainScope<T>(action:()=>T):T{depth++;try{return action();}finally{depth--;}}
export const types={isProxy(_value:unknown):boolean{void _value;if(depth===0)throw new Error('JSON_WIRE_CAPABILITY_REQUIRED');return false;}};
