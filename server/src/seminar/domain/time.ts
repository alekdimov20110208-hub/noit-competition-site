// SPDX-License-Identifier: GPL-3.0-only
// Explicit-offset instants and Event-local boundaries; no system clock or overlaps.
export function validDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(value)) return false;
  const [year, month, day] = value.split('-').map(Number) as [number, number, number];
  if (year < 1) return false;
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}
export function validClock(value: unknown): value is string {
  return typeof value === 'string' && /^(?:[01][0-9]|2[0-3]):[0-5][0-9]$/.test(value);
}
export function localStamp(epoch: number, timeZone='Europe/Sofia'): string {
  const formatter = new Intl.DateTimeFormat('en-CA', {timeZone,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'});
  const p = Object.fromEntries(formatter.formatToParts(epoch).map(part => [part.type, part.value]));
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}`;
}
export function instantEpoch(value: unknown, timeZone?:string): number | undefined {
  if (typeof value !== 'string') return undefined;
  const m = /^(\d{4}-\d{2}-\d{2})T([01]\d|2[0-3]):([0-5]\d):([0-5]\d)(?:\.(\d{3}))?(Z|[+-](?:0\d|1[0-4]):[0-5]\d)$/.exec(value);
  if (!m || !validDate(m[1]) || m[6] === '-00:00' || /^[+-]14:(?!00)/.test(m[6]!)) return undefined;
  const epoch = Date.parse(value);
  if (!Number.isFinite(epoch)) return undefined;
  if(timeZone===undefined)return epoch;
  const wall = `${m[1]}T${m[2]}:${m[3]}:${m[4]}`;
  // The local prototype accepts Event-local spelling, not an arbitrary UTC alias.
  if (localStamp(epoch,timeZone) !== wall) return undefined;
  // Europe/Sofia repeated autumn hour is ambiguous even if an offset is supplied.
  if (localStamp(epoch - 3_600_000,timeZone) === wall || localStamp(epoch + 3_600_000,timeZone) === wall) return undefined;
  return epoch;
}
