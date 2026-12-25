// SPDX-License-Identifier: GPL-3.0-only
import { types as nodeTypes } from 'node:util';
import { instantEpoch, localStamp, validClock, validDate } from './time.ts';
import type { InstructorUnavailableChange, ResponseDraft, SeminarSnapshot, StructuralResult, ValidationCode } from './types.ts';

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
type RecordValue = { [key: string]: Json };
export const LIMITS = Object.freeze({ bytes: 1_048_576, nodes: 500, relationships: 1000, depth: 16 });
import {contracts,legacy} from "../../events/training-catalog.ts";
import type {DisciplineKey} from "../../events/domain-profiles.ts";
const confirmations = ['pending', 'confirmed', 'declined'] as const;
const patterns = {
  event: /^EV-SYN-[A-Z0-9][A-Z0-9-]{0,31}$/,
  instructor: /^I[1-9][0-9]{0,8}$/, club: /^C[1-9][0-9]{0,8}$/,
  group: /^G[1-9][0-9]{0,8}$/, zone: /^Z[1-9][0-9]{0,8}$/,
  segment: /^[A-Z][A-Z0-9-]{0,31}$/, pool: /^P-[A-Z][A-Z0-9-]{0,31}$/,
  session: /^S[1-9][0-9]{0,8}$/, task: /^T[1-9][0-9]{0,8}$/,
  member: /^M[1-9][0-9]{0,8}$/, change: /^CH[1-9][0-9]{0,8}$/,
  proposal: /^RP[1-9][0-9]{0,8}$/,
};
type Kind = keyof typeof patterns;
class Invalid extends Error {
  readonly code: ValidationCode;
  readonly path: string;
  constructor(code: ValidationCode, path: string) { super(code); this.code = code; this.path = path; }
}
function fail(code: ValidationCode, path: string): never { throw new Invalid(code, path); }
function object(v: unknown, keys: readonly string[], path: string, optional: readonly string[] = []): RecordValue {
  if (!v || typeof v !== 'object' || Array.isArray(v)) fail('INVALID_SCHEMA', path);
  const r = v as RecordValue;
  if (keys.some(k => !Object.hasOwn(r, k)) || Object.keys(r).some(k => !keys.includes(k) && !optional.includes(k))) fail('INVALID_SCHEMA', path);
  return r;
}
function list(v: unknown, path: string, cap: number = LIMITS.relationships): Json[] {
  if (!Array.isArray(v)) fail('INVALID_SCHEMA', path);
  if (v.length > cap) fail('INPUT_LIMIT_EXCEEDED', path);
  return v as Json[];
}
function text(v: unknown, path: string): string {
  if (typeof v !== 'string' || v.length < 1 || v.length > 200 || !v.trim() || v.includes('\0') || /[\uD800-\uDFFF]/u.test(v)) fail('INVALID_SCHEMA', path);
  return v;
}
function choice(v: unknown, allowed: readonly Json[], path: string): void {
  if (!allowed.includes(v as Json)) fail('INVALID_SCHEMA', path);
}
function number(v: unknown, path: string, min = 0, max = Number.MAX_SAFE_INTEGER): number {
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || Object.is(v, -0) || v < min || v > max) fail('INVALID_NUMBER', path);
  return v;
}
function revision(v: unknown, path: string): void {
  if (typeof v !== 'string' || !/^[1-9][0-9]{0,18}$/.test(v) || (v.length === 19 && v > '9223372036854775807')) fail('INVALID_SCHEMA', path);
}
function id(v: unknown, kind: Kind, path: string): string {
  if (typeof v !== 'string' || !patterns[kind].test(v) && !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(v)) fail('INVALID_ID', path);
  return v;
}
function date(v: unknown, path: string): string {
  if (!validDate(v)) fail('INVALID_DATE', path);
  return v;
}
function clock(v: unknown, path: string): string {
  if (!validClock(v)) fail('INVALID_DATE', path);
  return v;
}

// Detach only plain finite JSON data. Accessors/proxies/custom prototypes are not
// traversed; unsupported object values cannot execute callbacks during validation.
function copyJson(input: unknown): Json {
  let budget = 0;
  const seen = new Set<object>();
  const encoder = new TextEncoder();
  function copy(v: unknown, path: string, depth: number): Json {
    if (depth > LIMITS.depth) fail('INPUT_LIMIT_EXCEEDED', path);
    budget += 4;
    if (typeof v === 'string') {
      budget += encoder.encode(v).length;
      if (budget > LIMITS.bytes) fail('INPUT_LIMIT_EXCEEDED', path);
      return v;
    }
    if (v === null || typeof v === 'boolean') return v;
    if (typeof v === 'number') {
      if (!Number.isFinite(v)) fail('INVALID_NUMBER', path);
      return v;
    }
    if (!v || typeof v !== 'object' || nodeTypes.isProxy(v)) fail('INVALID_SCHEMA', path);
    if (seen.has(v)) fail('INVALID_SCHEMA', path);
    seen.add(v);
    try {
      const proto = Object.getPrototypeOf(v);
      const array = Array.isArray(v);
      if ((array && proto !== Array.prototype) || (!array && proto !== Object.prototype && proto !== null)) fail('INVALID_SCHEMA', path);
      const keys = Reflect.ownKeys(v);
      if (keys.length > 50_000 || budget > LIMITS.bytes) fail('INPUT_LIMIT_EXCEEDED', path);
      const descriptors = Object.getOwnPropertyDescriptors(v);
      if (array) {
        if (v.length > LIMITS.relationships) fail('INPUT_LIMIT_EXCEEDED', path);
        if (keys.length !== v.length + 1) fail('INVALID_SCHEMA', path);
        const out: Json[] = [];
        for (let i = 0; i < v.length; i++) {
          const d = descriptors[String(i)];
          if (!d?.enumerable || !('value' in d)) fail('INVALID_SCHEMA', path);
          out.push(copy(d.value, `${path}[${i}]`, depth + 1));
        }
        return out;
      }
      const entries: [string, Json][] = [];
      for (const key of keys) {
        if (typeof key !== 'string') fail('INVALID_SCHEMA', path);
        const d = descriptors[key]!;
        if (!d.enumerable || !('value' in d)) fail('INVALID_SCHEMA', path);
        budget += encoder.encode(key).length;
        entries.push([key, copy(d.value, `${path}.${key}`, depth + 1)]);
      }
      return Object.fromEntries(entries);
    } finally { seen.delete(v); }
  }
  const value = copy(input, '$', 0);
  if (encoder.encode(JSON.stringify(value)).length > LIMITS.bytes) fail('INPUT_LIMIT_EXCEEDED', '$');
  return value;
}
function compare(a: string, b: string): number { return a < b ? -1 : a > b ? 1 : 0; }
function canonical(v: Json, key = ''): Json {
  if (Array.isArray(v)) {
    const out = v.map(x => canonical(x));
    if (key !== 'operations') out.sort((a, b) => {
      const aid = a && !Array.isArray(a) && typeof a === 'object' && typeof a.id === 'string' ? a.id : JSON.stringify(a);
      const bid = b && !Array.isArray(b) && typeof b === 'object' && typeof b.id === 'string' ? b.id : JSON.stringify(b);
      return compare(aid, bid);
    });
    return out;
  }
  if (v && typeof v === 'object') return Object.fromEntries(Object.keys(v).sort(compare).map(k => [k, canonical(v[k]!, k)]));
  return v;
}
function freeze(v: Json): Json {
  if (v && typeof v === 'object') { for (const x of Object.values(v)) freeze(x); Object.freeze(v); }
  return v;
}
function result<T>(work: () => Json): StructuralResult<T> {
  try {
    // The sole checked boundary cast follows exact-schema and referential checks.
    return { ok: true, scope: 'structural-only', value: freeze(canonical(work())) as unknown as T };
  } catch (error) {
    if (!(error instanceof Invalid)) throw error;
    return { ok: false, error: { code: error.code, path: error.path } };
  }
}
function interval(v: unknown, path: string, startDate: string, endDate: string, timeZone='Europe/Sofia'): void {
  const r = object(v, ['startAt', 'endAt'], path);
  const start = instantEpoch(r.startAt,timeZone), end = instantEpoch(r.endAt,timeZone);
  if (start === undefined || end === undefined || end <= start) fail('INVALID_INTERVAL', path);
  if (localStamp(start,timeZone).slice(0, 10) < startDate || localStamp(end - 1,timeZone).slice(0, 10) > endDate) fail('OUTSIDE_EVENT', path);
}

export function validateSeminarSnapshot(input: unknown): StructuralResult<SeminarSnapshot> {
  return result<SeminarSnapshot>(() => {
    const root = object(copyJson(input), ['schemaVersion', 'synthetic', 'revision', 'event', 'policy',
      'membershipReferences', 'instructors', 'clubs', 'groups', 'physicalSegments', 'zones', 'equipmentPools', 'sessions', 'taskReferences', 'relationships'], '$');
    choice(root.schemaVersion, ['budograph.seminar-foundation.v1'], '$.schemaVersion');
    choice(root.synthetic, [true,false], '$.synthetic'); revision(root.revision, '$.revision');
    const event = object(root.event, ['id', 'label', 'discipline', 'startDate', 'endDate', 'timeZone', 'organizerRefId', 'venueId', 'operatingWindows'], '$.event');
    const eventId = id(event.id, 'event', '$.event.id');
    text(event.label, '$.event.label'); choice(event.discipline, root.synthetic ? ['aikido'] : Object.keys(contracts), '$.event.discipline');
    const discipline = event.discipline as DisciplineKey;
    const catalog = root.synthetic ? legacy : contracts[discipline];
    const practices = catalog.kinds;
    if(root.synthetic)choice(event.timeZone, ['Europe/Sofia'], '$.event.timeZone');
    try{new Intl.DateTimeFormat('en',{timeZone:String(event.timeZone)});}catch{fail('INVALID_SCHEMA','$.event.timeZone');} choice(event.venueId, ['VENUE-SYN-01'], '$.event.venueId');
    id(event.organizerRefId, 'member', '$.event.organizerRefId');
    const startDate = date(event.startDate, '$.event.startDate'), endDate = date(event.endDate, '$.event.endDate');
    if (endDate < startDate) fail('INVALID_INTERVAL', '$.event');
    const days = new Set<string>();
    for (const [i, raw] of list(event.operatingWindows, '$.event.operatingWindows', 100).entries()) {
      const p = `$.event.operatingWindows[${i}]`, r = object(raw, ['date', 'startTime', 'endTime'], p);
      const day = date(r.date, p + '.date');
      if (day < startDate || day > endDate) fail('OUTSIDE_EVENT', p);
      if (days.has(day)) fail('DUPLICATE_RELATIONSHIP', p); days.add(day);
      if (clock(r.endTime, p + '.endTime') <= clock(r.startTime, p + '.startTime')) fail('INVALID_INTERVAL', p);
    }
    if (!days.size) fail('INVALID_CARDINALITY', '$.event.operatingWindows');
    const collectionKinds = { membershipReferences: 'member', instructors: 'instructor', clubs: 'club', groups: 'group',
      physicalSegments: 'segment', zones: 'zone', equipmentPools: 'pool', sessions: 'session', taskReferences: 'task' } as const;
    const caps = { membershipReferences: 500, instructors: 20, clubs: 500, groups: 50, physicalSegments: 500,
      zones: 20, equipmentPools: 50, sessions: 100, taskReferences: 200 } as const;
    const sets = new Map<Kind, Set<string>>();
    const rows: Record<string, RecordValue[]> = {};
    let total = 1;
    for (const [key, kind] of Object.entries(collectionKinds)) {
      const items = list(root[key], '$.' + key, caps[key as keyof typeof caps]);
      total += items.length;
      const known = new Set<string>(); sets.set(kind, known);
      rows[key] = items.map((raw, i) => {
        const path = `$.${key}[${i}]`;
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) fail('INVALID_SCHEMA', path);
        const r = raw as RecordValue, entityId = id(r.id, kind, path + '.id');
        if (known.has(entityId)) fail('DUPLICATE_ID', path + '.id'); known.add(entityId);
        if (id(r.eventId, 'event', path + '.eventId') !== eventId) fail('CROSS_EVENT', path + '.eventId');
        number(r.version, path + '.version', 1, 2_147_483_647);
        return r;
      });
    }
    if (total > LIMITS.nodes) fail('INPUT_LIMIT_EXCEEDED', '$');
    function ref(v: unknown, kind: Kind, path: string): string {
      const target = id(v, kind, path);
      if (!sets.get(kind)?.has(target)) fail('MISSING_REFERENCE', path);
      return target;
    }
    function each(key: string, keys: string[], check: (r: RecordValue, p: string) => void, optional: string[] = []): void {
      rows[key]!.forEach((r, i) => { const p = `$.${key}[${i}]`; object(r, ['id', 'eventId', 'version', ...keys], p, optional); check(r, p); });
    }
    ref(event.organizerRefId, 'member', '$.event.organizerRefId');
    each('membershipReferences', ['label', 'declaredRole'], (r, p) => {
      text(r.label, p + '.label'); choice(r.declaredRole, ['ORGANIZER', 'MEMBER'], p + '.declaredRole');
    });
    if (rows.membershipReferences!.find(r => r.id === event.organizerRefId)?.declaredRole !== 'ORGANIZER') fail('INVALID_SCHEMA', '$.event.organizerRefId');
    each('instructors', ['label', 'discipline', 'capabilities', 'availability'], (r, p) => {
      text(r.label, p + '.label'); choice(r.discipline, [discipline], p + '.discipline');
      const seen = new Set<Json>();
      for (const [i, raw] of list(r.capabilities, p + '.capabilities', practices.length).entries()) {
        const cp = `${p}.capabilities[${i}]`, c = object(raw, ['practiceType', 'allowedGroupIds', 'evidenceState', 'verifiedByMemberRefId'], cp);
        choice(c.practiceType, practices, cp + '.practiceType');
        if (seen.has(c.practiceType!)) fail('DUPLICATE_RELATIONSHIP', cp); seen.add(c.practiceType!);
        const groups = list(c.allowedGroupIds, cp + '.allowedGroupIds', 50).map((g, j) => ref(g, 'group', `${cp}.allowedGroupIds[${j}]`));
        if (new Set(groups).size !== groups.length) fail('DUPLICATE_RELATIONSHIP', cp);
        choice(c.evidenceState, root.synthetic?['synthetic-confirmed','unknown']:['organizer-confirmed','unknown'], cp + '.evidenceState'); ref(c.verifiedByMemberRefId, 'member', cp + '.verifiedByMemberRefId');
      }
      for (const [i, raw] of list(r.availability, p + '.availability', 100).entries()) {
        const ap = `${p}.availability[${i}]`, a = object(raw, ['interval', 'state'], ap);
        interval(a.interval, ap + '.interval', startDate, endDate, String(event.timeZone)); choice(a.state, ['available', 'unavailable', 'unknown'], ap + '.state');
      }
    });
    each('clubs', ['label', 'confirmation'], (r, p) => { text(r.label, p + '.label'); choice(r.confirmation, confirmations, p + '.confirmation'); });
    each('groups', ['label', 'expectedHeadcount', 'discipline', 'rankScope', 'compositionConfirmed'], (r, p) => {
      text(r.label, p + '.label'); number(r.expectedHeadcount, p + '.expectedHeadcount'); text(r.rankScope, p + '.rankScope');
      choice(r.discipline, [discipline], p + '.discipline'); choice(r.compositionConfirmed, [true, false], p + '.compositionConfirmed');
    });
    each('physicalSegments', ['label'], (r, p) => { text(r.label, p + '.label'); });
    each('zones', ['label', 'configuredCapacity', 'availability'], (r, p) => {
      text(r.label, p + '.label'); number(r.configuredCapacity, p + '.configuredCapacity');
      if (Object.hasOwn(r, 'usableAreaM2') && (typeof r.usableAreaM2 !== 'number' || !Number.isFinite(r.usableAreaM2) || r.usableAreaM2 <= 0)) fail('INVALID_NUMBER', p + '.usableAreaM2');
      list(r.availability, p + '.availability', 100).forEach((v, i) => interval(v, `${p}.availability[${i}]`, startDate, endDate, String(event.timeZone)));
    }, ['usableAreaM2']);
    each('equipmentPools', ['label', 'equipmentType', 'totalUnits', 'unavailableUnits', 'venueId'], (r, p) => {
      text(r.label, p + '.label'); choice(r.equipmentType, catalog.resources, p + '.equipmentType');
      number(r.totalUnits, p + '.totalUnits'); number(r.unavailableUnits, p + '.unavailableUnits', 0, r.totalUnits as number);
      if (r.venueId !== event.venueId) fail('MISSING_REFERENCE', p + '.venueId');
    });
    each('sessions', ['title', 'practiceType', 'interval', 'status'], (r, p) => {
      text(r.title, p + '.title'); choice(r.practiceType, practices, p + '.practiceType');
      interval(r.interval, p + '.interval', startDate, endDate, String(event.timeZone)); choice(r.status, ['planned', 'cancelled', 'completed'], p + '.status');
    });
    each('taskReferences', ['title', 'deadline', 'deadlineTime', 'assignedMemberRefId', 'status'], (r, p) => {
      text(r.title, p + '.title'); date(r.deadline, p + '.deadline'); clock(r.deadlineTime, p + '.deadlineTime');
      ref(r.assignedMemberRefId, 'member', p + '.assignedMemberRefId'); choice(r.status, ['not-started', 'in-progress', 'blocked', 'completed'], p + '.status');
    });
    const policy = object(root.policy, ['id', 'version', 'ownerMemberRefId', 'policyOrigin', 'groupMembershipAssumption', 'requiredLeadCount',
      'setupMinutes', 'instructorBreakMinutes', 'groupBreakMinutes', 'zoneTurnaroundMinutes', 'equipmentTurnaroundMinutes', 'equipmentRequirements'], '$.policy');
    choice(policy.id, ['SYN-SEMINAR-OPS'], '$.policy.id'); choice(policy.version, ['1'], '$.policy.version');
    ref(policy.ownerMemberRefId, 'member', '$.policy.ownerMemberRefId');
    choice(policy.policyOrigin, root.synthetic?['synthetic-organizer-configuration']:['organizer-configuration'], '$.policy.policyOrigin');
    choice(policy.groupMembershipAssumption, ['disjoint'], '$.policy.groupMembershipAssumption'); choice(policy.requiredLeadCount, [1], '$.policy.requiredLeadCount');
    for (const key of ['setupMinutes', 'instructorBreakMinutes', 'groupBreakMinutes', 'zoneTurnaroundMinutes', 'equipmentTurnaroundMinutes']) number(policy[key], '$.policy.' + key);
    const requirementKinds = new Set<Json>();
    for (const [i, raw] of list(policy.equipmentRequirements, '$.policy.equipmentRequirements', 2).entries()) {
      const p = `$.policy.equipmentRequirements[${i}]`, r = object(raw, ['practiceType', 'equipmentType', 'unitsPerParticipant'], p);
      choice(r.practiceType, discipline==='aikido'?['jo','bokken']:[], p + '.practiceType'); choice(r.equipmentType, ['jo', 'bokken'], p + '.equipmentType'); number(r.unitsPerParticipant, p + '.unitsPerParticipant');
      if (requirementKinds.has(r.practiceType!)) fail('DUPLICATE_RELATIONSHIP', p); requirementKinds.add(r.practiceType!);
    }
    const links = list(root.relationships, '$.relationships');
    const signatures = new Set<string>(), checked: RecordValue[] = [];
    const endpoints: Record<string, readonly [string, Kind][]> = {
      teaching_assignment: [['sessionId', 'session'], ['instructorId', 'instructor']],
      session_group: [['sessionId', 'session'], ['groupId', 'group']],
      group_club_contribution: [['groupId', 'group'], ['clubId', 'club']],
      zone_segment: [['zoneId', 'zone'], ['segmentId', 'segment']],
      session_zone_allocation: [['sessionId', 'session'], ['zoneId', 'zone']],
      equipment_reservation: [['sessionId', 'session'], ['poolId', 'pool']],
      task_session_link: [['taskId', 'task'], ['sessionId', 'session']],
      task_prerequisite: [['prerequisiteTaskId', 'task'], ['dependentTaskId', 'task']],
    };
    for (const [i, raw] of links.entries()) {
      const p = `$.relationships[${i}]`;
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) fail('INVALID_SCHEMA', p);
      const r = raw as RecordValue;
      if (typeof r.kind !== 'string' || !Object.hasOwn(endpoints, r.kind)) fail('UNSUPPORTED_RELATIONSHIP', p + '.kind');
      const ep = endpoints[r.kind]!, kind = r.kind;
      const extras: Record<string, string[]> = { teaching_assignment: ['role', 'confirmation', 'sourceRevision'], group_club_contribution: ['expectedCount'],
        session_zone_allocation: ['mode'], equipment_reservation: ['quantity'], task_session_link: ['relation', 'version'], task_prerequisite: ['semantics'] };
      object(r, ['kind', 'eventId', ...ep.map(([key]) => key), ...(extras[kind] ?? [])], p);
      if (id(r.eventId, 'event', p + '.eventId') !== eventId) fail('CROSS_EVENT', p + '.eventId');
      const signature = JSON.stringify([kind, ...ep.map(([key, type]) => ref(r[key], type, p + '.' + key))]);
      if (signatures.has(signature)) fail('DUPLICATE_RELATIONSHIP', p); signatures.add(signature);
      if (kind === 'teaching_assignment') { choice(r.role, ['lead', 'assistant'], p + '.role'); choice(r.confirmation, confirmations, p + '.confirmation'); revision(r.sourceRevision, p + '.sourceRevision'); }
      if (kind === 'group_club_contribution') number(r.expectedCount, p + '.expectedCount');
      if (kind === 'session_zone_allocation') choice(r.mode, ['exclusive'], p + '.mode');
      if (kind === 'equipment_reservation') number(r.quantity, p + '.quantity');
      if (kind === 'task_session_link') { choice(r.relation, ['review_on_change'], p + '.relation'); number(r.version, p + '.version', 1, 2_147_483_647); }
      if (kind === 'task_prerequisite') {
        choice(r.semantics, ['finish-to-start'], p + '.semantics');
        if (r.prerequisiteTaskId === r.dependentTaskId) fail('SELF_DEPENDENCY', p);
      }
      checked.push(r);
    }
    for (const s of rows.sessions!) {
      if (checked.filter(l => l.kind === 'teaching_assignment' && l.sessionId === s.id && l.role === 'lead').length !== 1 ||
          checked.filter(l => l.kind === 'session_zone_allocation' && l.sessionId === s.id).length !== 1 ||
          !checked.some(l => l.kind === 'session_group' && l.sessionId === s.id)) fail('INVALID_CARDINALITY', '$.relationships');
    }
    for (const z of rows.zones!) if (!checked.some(l => l.kind === 'zone_segment' && l.zoneId === z.id)) fail('INVALID_CARDINALITY', '$.relationships');
    for (const g of rows.groups!) {
      if (g.compositionConfirmed) {
        let sum = 0;
        for (const l of checked.filter(l => l.kind === 'group_club_contribution' && l.groupId === g.id)) {
          sum += l.expectedCount as number; if (!Number.isSafeInteger(sum)) fail('INVALID_NUMBER', '$.relationships');
        }
        if (sum !== g.expectedHeadcount) fail('INCONSISTENT_COMPOSITION', '$.relationships');
      }
    }
    // Structural DAG integrity only. No reachability, impact, readiness or paths.
    const outgoing = new Map<string, string[]>(), degree = new Map<string, number>();
    for (const task of rows.taskReferences!) { outgoing.set(task.id as string, []); degree.set(task.id as string, 0); }
    for (const l of checked.filter(l => l.kind === 'task_prerequisite')) {
      outgoing.get(l.prerequisiteTaskId as string)!.push(l.dependentTaskId as string);
      degree.set(l.dependentTaskId as string, degree.get(l.dependentTaskId as string)! + 1);
    }
    const queue = [...degree.keys()].filter(k => degree.get(k) === 0);
    for (let i = 0; i < queue.length; i++) for (const next of outgoing.get(queue[i]!)!) {
      degree.set(next, degree.get(next)! - 1); if (degree.get(next) === 0) queue.push(next);
    }
    if (queue.length !== rows.taskReferences!.length) fail('TASK_CYCLE', '$.relationships');
    return root;
  });
}

export function parseSeminarJson(textInput: string): StructuralResult<SeminarSnapshot> {
  if (new TextEncoder().encode(textInput).length > LIMITS.bytes) return { ok: false, error: { code: 'INPUT_LIMIT_EXCEEDED', path: '$' } };
  let value: unknown;
  try { value = JSON.parse(textInput); } catch { return { ok: false, error: { code: 'INVALID_SCHEMA', path: '$' } }; }
  return validateSeminarSnapshot(value);
}
export function canonicalSeminarJson(input: unknown): StructuralResult<string> {
  const parsed = validateSeminarSnapshot(input);
  return parsed.ok ? { ok: true, scope: 'structural-only', value: JSON.stringify(parsed.value) } : parsed;
}
export function validateChangeRepresentation(input: unknown, snapshot: unknown): StructuralResult<InstructorUnavailableChange> {
  const validated = validateSeminarSnapshot(snapshot); if (!validated.ok) return validated;
  const s = validated.value;
  return result<InstructorUnavailableChange>(() => {
    const r = object(copyJson(input), ['id', 'eventId', 'kind', 'instructorId', 'interval', 'recordedRevision'], '$');
    id(r.id, 'change', '$.id'); choice(r.kind, ['instructor_unavailable'], '$.kind'); revision(r.recordedRevision, '$.recordedRevision');
    if (id(r.eventId, 'event', '$.eventId') !== s.event.id) fail('CROSS_EVENT', '$.eventId');
    id(r.instructorId, 'instructor', '$.instructorId');
    if (!s.instructors.some(i => i.id === r.instructorId)) fail('MISSING_REFERENCE', '$.instructorId');
    interval(r.interval, '$.interval', s.event.startDate, s.event.endDate,s.event.timeZone);
    return r;
  });
}
export function validateResponseDraft(input: unknown, snapshot: unknown, change: unknown): StructuralResult<ResponseDraft> {
  const validated = validateSeminarSnapshot(snapshot); if (!validated.ok) return validated;
  const c = validateChangeRepresentation(change, validated.value); if (!c.ok) return c;
  return result<ResponseDraft>(() => {
    const s = validated.value, r = object(copyJson(input), ['id', 'eventId', 'changeId', 'state', 'humanApprovalRequired', 'baseRevision', 'draftRevision', 'operations'], '$');
    id(r.id, 'proposal', '$.id'); id(r.changeId, 'change', '$.changeId');
    if (r.changeId !== c.value.id) fail('MISSING_REFERENCE', '$.changeId');
    if (id(r.eventId, 'event', '$.eventId') !== s.event.id) fail('CROSS_EVENT', '$.eventId');
    choice(r.state, ['draft'], '$.state'); choice(r.humanApprovalRequired, [true], '$.humanApprovalRequired');
    revision(r.baseRevision, '$.baseRevision'); revision(r.draftRevision, '$.draftRevision');
    const seen = new Set<Json>();
    for (const [i, raw] of list(r.operations, '$.operations', 100).entries()) {
      const p = `$.operations[${i}]`, op = object(raw, ['kind', 'sessionId', 'instructorId'], p);
      choice(op.kind, ['replace_lead_instructor'], p + '.kind'); id(op.sessionId, 'session', p + '.sessionId'); id(op.instructorId, 'instructor', p + '.instructorId');
      if (!s.sessions.some(session => session.id === op.sessionId) || !s.instructors.some(ins => ins.id === op.instructorId)) fail('MISSING_REFERENCE', p);
      if (seen.has(op.sessionId!)) fail('DUPLICATE_RELATIONSHIP', p); seen.add(op.sessionId!);
    }
    return r;
  });
}
