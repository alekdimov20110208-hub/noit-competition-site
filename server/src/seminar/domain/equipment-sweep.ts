// SPDX-License-Identifier: GPL-3.0-only
import type { SessionId } from './types.ts';
import { exact, ascii } from './program-arithmetic.ts';
export interface Reservation { readonly sessionId: SessionId; readonly start: number; readonly end: number; readonly quantity: number }
export interface Overload { readonly start: number; readonly end: number; readonly totalDemand: number; readonly availableSupply: number; readonly deficit: number; readonly sessionIds: readonly SessionId[] }
// Internal admitted-input kernel. Public untrusted input must use evaluateProgram.
export function sweepEquipment(reservations: readonly Reservation[], supply: number): readonly Overload[] {
  const events = reservations.filter(r=>r.quantity>0).flatMap((r,key)=>[
    {time:r.start,delta:1,key,r}, {time:r.end,delta:-1,key,r},
  ]).sort((a,b)=>a.time-b.time || a.delta-b.delta || ascii(a.r.sessionId,b.r.sessionId) || a.key-b.key);
  const active = new Map<number,Reservation>();
  let demand = 0n;
  const output: Overload[] = [];
  for (let i=0;i<events.length;) {
    const time = events[i]!.time;
    // Releases precede acquisitions; evaluate only after every event at this timestamp.
    while (i<events.length && events[i]!.time===time) {
      const e=events[i++]!;
      if (e.delta===-1) { active.delete(e.key); demand-=BigInt(e.r.quantity); }
      else { active.set(e.key,e.r); demand+=BigInt(e.r.quantity); }
    }
    const end=events[i]?.time;
    if (end===undefined || end<=time) continue;
    const ids=[...new Set([...active.values()].map(r=>r.sessionId))].sort(ascii);
    const total=exact(demand,'R08',ids);
    if (total<=supply) continue;
    const deficit=exact(demand-BigInt(supply),'R08',ids);
    const previous=output.at(-1);
    if (previous && previous.end===time && previous.totalDemand===total && JSON.stringify(previous.sessionIds)===JSON.stringify(ids)) {
      output[output.length-1]={...previous,end};
    } else output.push({start:time,end,totalDemand:total,availableSupply:supply,deficit,sessionIds:ids});
  }
  return output;
}
