// SPDX-License-Identifier: GPL-3.0-only
import type { Rule, ComputedInterval } from './program-types.ts';
import type { SessionId } from './types.ts';
export class ArithmeticBounds extends Error {
  readonly rule: Rule;
  readonly sessionIds: readonly SessionId[];
  constructor(rule: Rule, sessionIds: readonly SessionId[] = []) {
    super('Configured arithmetic exceeds the supported exact range.');
    this.rule = rule; this.sessionIds = sessionIds;
  }
}
export function exact(value: bigint, rule: Rule, ids: readonly SessionId[] = []): number {
  if (value < 0n || value > BigInt(Number.MAX_SAFE_INTEGER)) throw new ArithmeticBounds(rule, ids);
  return Number(value);
}
export interface Span { readonly start: number; readonly end: number }
// Four-digit UTC years, inside Date TimeClip; arithmetic never passes through an unsafe Number.
const MIN = -62135596800000n, MAX = 253402300799999n;
export function expand(span: Span, before: number, after: number, rule: Rule, ids: readonly SessionId[]): Span {
  const start = BigInt(span.start) - BigInt(before) * 60000n;
  const end = BigInt(span.end) + BigInt(after) * 60000n;
  if (start < MIN || end > MAX || start >= end) throw new ArithmeticBounds(rule, ids);
  return { start: Number(start), end: Number(end) };
}
export function intersection(a: Span, b: Span): Span | undefined {
  const start = Math.max(a.start,b.start), end = Math.min(a.end,b.end);
  return start < end ? {start,end} : undefined;
}
export function interval(s: Span): ComputedInterval {
  return {startAt:new Date(s.start).toISOString(),endAt:new Date(s.end).toISOString()};
}
export function ascii(a: string,b: string): number { return a < b ? -1 : a > b ? 1 : 0; }
