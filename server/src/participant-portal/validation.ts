// SPDX-License-Identifier: GPL-3.0-only
import { fieldIds, fields, levels, modes, states, visibleFields, validAnswers, registrationKey, modeMatches, type Answers, type SportPolicy } from "../events/registration-fields.ts";
import { contracts, practices, type PracticeType } from "../events/training-catalog.ts";
import { createHash } from "node:crypto";
import { evaluate, reject, type PortalPolicy, type DomainResult, type DomainCode,
  type ProgramFacts, type PortalConfig, type RegistrationDeclaration, type SourceStamp,
  type RegistrationState, type PersonParticipation, type PortalData, type PortalSnapshot,
  type ReviewSelection, type PreparedReview, type PortalCommand, type TransitionContext,
  type PrincipalFact, type ReceiptFact, type RequestRevision } from "./model.ts";

const ceilings: PortalPolicy = Object.freeze({
  maxActiveParticipants: 60, maxRequestRoots: 200, maxGroups: 2, maxSessions: 6,
  maxNonWithdrawalRevisions: 32, maxNameCodePoints: 120, maxNameBytes: 480,
  maxEmailChars: 254, maxExperienceCodePoints: 64, maxEquipmentItems: 8,
  maxEquipmentQuantity: 99, maxOtherLabelCodePoints: 32, maxInputBytes: 8192,
  maxBlockLabelCodePoints: 120, maxDisciplineKeyChars: 64, maxRevision: 2147483646,
});
const bytes = (value: string) => new TextEncoder().encode(value).length;
export function object(value: unknown, keys: readonly string[], path: string,
  required: readonly string[] = keys): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value) ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(value)) ||
      Object.getOwnPropertySymbols(value).length) reject("INVALID_INPUT", path);
  const descriptors = Object.getOwnPropertyDescriptors(value);
  if (Object.keys(descriptors).some(k => !keys.includes(k) ||
      !Object.hasOwn(descriptors[k]!, "value") || !descriptors[k]!.enumerable) ||
      required.some(k => !Object.hasOwn(descriptors, k))) reject("INVALID_INPUT", path);
  return Object.fromEntries(Object.entries(descriptors).map(([k, v]) => [k, v.value]));
}
export function array(value: unknown, max: number, path: string): unknown[] {
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype ||
      Object.getOwnPropertySymbols(value).length || value.length > max)
    reject("INPUT_LIMIT_EXCEEDED", path);
  if (Object.getOwnPropertyNames(value).length !== value.length + 1) reject("INVALID_INPUT", path);
  return Array.from({ length: value.length }, (_, i) => {
    const d = Object.getOwnPropertyDescriptor(value, String(i));
    if (!d || !Object.hasOwn(d, "value") || !d.enumerable) reject("INVALID_INPUT", path);
    return d.value as unknown;
  });
}
export function integer(value: unknown, min: number, max: number, path: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || Object.is(value, -0) ||
      value < min || value > max) reject("INVALID_INPUT", path);
  return value;
}
export function version(value: unknown, p: PortalPolicy, path: string): number {
  return integer(value, 1, p.maxRevision, path);
}
export function choice<T extends string>(value: unknown, allowed: readonly T[], path: string): T {
  if (typeof value !== "string" || !allowed.includes(value as T)) reject("INVALID_INPUT", path);
  return value as T;
}
export function boolean(value: unknown, path: string): boolean {
  if (typeof value !== "boolean") reject("INVALID_INPUT", path);
  return value;
}
export function uuid(value: unknown, path: string): string {
  if (typeof value !== "string" ||
      !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value))
    reject("INVALID_INPUT", path);
  return value.toLowerCase();
}
function nullableId(value: unknown, path: string) { return value === null ? null : uuid(value, path); }
export function text(value: unknown, max: number, path: string, byteMax = max * 4): string {
  if (typeof value !== "string" || bytes(value) > 8192) reject("INVALID_INPUT", path);
  for (let i = 0; i < value.length; i++) {
    const unit = value.charCodeAt(i);
    if (unit <= 31 || (unit >= 127 && unit <= 159)) reject("INVALID_INPUT", path);
    if (unit >= 0xd800 && unit <= 0xdbff) {
      const next = value.charCodeAt(++i);
      if (!(next >= 0xdc00 && next <= 0xdfff)) reject("INVALID_INPUT", path);
    } else if (unit >= 0xdc00 && unit <= 0xdfff) reject("INVALID_INPUT", path);
  }
  const normalized = value.trim().normalize("NFC");
  if (!normalized || [...normalized].length > max || bytes(normalized) > byteMax)
    reject("INVALID_INPUT", path);
  return normalized;
}
function optionalText(value: unknown, max: number, path: string): string | null {
  if (value === undefined || value === null || value === "") return null;
  return text(value, max, path);
}
export function instant(value: unknown, path: string): string {
  if (typeof value !== "string" || !/^(?!0000)\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(value))
    reject("INVALID_TIME", path);
  const time = Date.parse(value);
  if (!Number.isFinite(time)) reject("INVALID_TIME", path);
  const canonical = new Date(time).toISOString();
  if (canonical !== (value.includes(".") ? value : value.replace("Z", ".000Z")))
    reject("INVALID_TIME", path);
  return canonical;
}
function date(value: unknown, path: string): string {
  if (typeof value !== "string" || !/^(?!0000)\d{4}-\d{2}-\d{2}$/.test(value) ||
      new Date(instant(value + "T12:00:00Z", path)).toISOString().slice(0, 10) !== value)
    reject("INVALID_TIME", path);
  return value;
}
function localDate(at: string, zone: string): string {
  const parts = new Intl.DateTimeFormat("en", { timeZone: zone, year: "numeric",
    month: "2-digit", day: "2-digit" }).formatToParts(new Date(at));
  return ["year", "month", "day"].map(k => parts.find(x => x.type === k)!.value).join("-");
}
function withinEvent(start: string, end: string, p: ProgramFacts, path: string) {
  if (start >= end || localDate(start, p.event.timeZone) < p.event.startDate ||
      localDate(new Date(Date.parse(end) - 1).toISOString(), p.event.timeZone) > p.event.endDate)
    reject("UNREPRESENTABLE", path);
}
function inputBound(value: unknown, p: PortalPolicy, path: string) {
  if (bytes(JSON.stringify(value)) > p.maxInputBytes) reject("INPUT_LIMIT_EXCEEDED", path);
}
export function unique<T>(values: readonly T[], code: DomainCode, path: string): void {
  if (new Set(values).size !== values.length) reject(code, path);
}
export function readPolicy(input: PortalPolicy): PortalPolicy {
  const r = object(input, Object.keys(ceilings), "$policy");
  const parsed = Object.fromEntries(Object.entries(ceilings).map(([k, ceiling]) => {
    const n = r[k];
    if (typeof n !== "number" || !Number.isSafeInteger(n) || Object.is(n, -0) ||
        n < (k === "maxEquipmentQuantity" ? 0 : 1) || n > ceiling)
      reject("INVALID_POLICY", "$policy." + k);
    return [k, n];
  }));
  return parsed as unknown as PortalPolicy;
}
const keys = <T extends string>(labels: Record<T, unknown>) => Object.keys(labels) as T[];
export const practiceKeys = keys(practices);

export function readSport(value: unknown): SportPolicy {
  const x = object(value, [...fieldIds, "version", "profileVersion", "options"], "$sport");
  if (x.version !== 1 || x.profileVersion !== 1) reject("INVALID_INPUT", "$sport.version");
  const options = array(x.options, 6, "$options").map(k=>choice(k, practiceKeys, "$practice"));
  unique(options, "INVALID_INPUT", "$options");
  const status = (k: keyof typeof fields) => choice(x[k], keys(states), "$sport."+k);
  return {version:1,profileVersion:1,options,experience:status("experience"),rank:status("rank"),mode:status("mode"),interests:status("interests")};
}
export function readAnswers(value: unknown): Answers {
  const r = object(value,fieldIds,"$answers",[]);
  const a: Answers = {};
  if ("rank" in r) a.rank=text(r.rank,fields.rank.max,"$rank");
  if ("experience" in r) a.experience=choice(r.experience,keys(levels),"$experience");
  if ("mode" in r) a.mode=choice(r.mode,keys(modes),"$mode");
  if ("interests" in r) {
    a.interests=array(r.interests,6,"$interests").map(k=>choice(k,practiceKeys,"$practice"));
    unique(a.interests,"INVALID_INPUT","$interests");
    if (!a.interests.length) reject("INVALID_INPUT","$interests");
  }
  return a;
}
function checkFields(config: PortalConfig, program: ProgramFacts) {
  const f=config.fieldPolicy, sport=f.sport;
  const offered: PracticeType[]=[...new Set(program.sessions.map(s=>s.practiceType))].sort();
  if (!sport) {
    if (offered.some(k=>!["tai-jutsu","jo","bokken"].includes(k)) ||
        program.groups.some(g=>g.mode||g.experience||g.weightBand||g.rank))
      reject("UNREPRESENTABLE","$program");
    return;
  }
  const key=registrationKey({key:config.disciplineKey??"",version:sport.profileVersion});
  if (!key || f.personalEquipment || f.experienceText || f.contactEmail || !offered.length ||
      canonicalJson(sport.options)!==canonicalJson(offered) || offered.some(k=>!contracts[key].kinds.includes(k)))
    reject("UNREPRESENTABLE","$sport");
  const allowed=visibleFields(key,program.groups.every(g=>!!g.mode));
  if (fieldIds.some(id=>sport[id]!=="off"&&!allowed.includes(id))) reject("INVALID_INPUT","$sport");
}
export function readProgram(input: unknown, p: PortalPolicy): ProgramFacts {
  const r = object(input, ["event", "revision", "groups", "clubs", "sessions", "equipmentRules"], "$program");
  const e = object(r.event, ["id", "version", "startDate", "endDate", "timeZone"], "$program.event");
  const zone = text(e.timeZone, 100, "$program.event.timeZone");
  if (zone !== "UTC" && (!zone.includes("/") || /^(posix|right)\//i.test(zone)))
    reject("INVALID_INPUT", "$program.event.timeZone");
  new Intl.DateTimeFormat("en", { timeZone: zone });
  const event = { id: uuid(e.id, "$program.event.id"),
    version: version(e.version, p, "$program.event.version"),
    startDate: date(e.startDate, "$program.event.startDate"),
    endDate: date(e.endDate, "$program.event.endDate"), timeZone: zone };
  if (event.startDate > event.endDate) reject("INVALID_TIME", "$program.event");
  const groups = array(r.groups, p.maxGroups, "$program.groups").map((v, i) => {
    const at = "$program.groups[" + i + "]", g = object(v,
      ["id", "label", "expectedHeadcount", "clubId", "compositionConfirmed","experience","mode","weightBand","rank"], at,
      ["id", "label", "expectedHeadcount", "clubId", "compositionConfirmed"]);
    return { id: uuid(g.id, at + ".id"), label: text(g.label, 200, at + ".label"),
      ...("mode" in g ? {mode:choice(g.mode,["gi","no-gi"] as const,at)} : {}),
      ...("rank" in g ? {rank:text(g.rank,200,at)} : {}),
      ...("experience" in g ? {experience:text(g.experience,200,at)} : {}),
      ...("weightBand" in g ? {weightBand:text(g.weightBand,200,at)} : {}),
      expectedHeadcount: integer(g.expectedHeadcount, 0, 100000, at + ".expectedHeadcount"),
      clubId: nullableId(g.clubId, at + ".clubId"),
      compositionConfirmed: boolean(g.compositionConfirmed, at + ".compositionConfirmed") };
  });
  const clubs = array(r.clubs, 100, "$program.clubs").map((v, i) => {
    const at = "$program.clubs[" + i + "]", c = object(v, ["id", "label", "confirmation"], at);
    return { id: uuid(c.id, at + ".id"), label: text(c.label, 200, at + ".label"),
      confirmation: choice(c.confirmation, ["pending", "confirmed", "declined"] as const, at + ".confirmation") };
  });
  const sessions = array(r.sessions, p.maxSessions, "$program.sessions").map((v, i) => {
    const at = "$program.sessions[" + i + "]", s = object(v,
      ["id", "groupIds", "practiceType", "startAt", "endAt"], at);
    const groupIds = array(s.groupIds, p.maxGroups, at + ".groupIds").map(x => uuid(x, at + ".groupIds")).sort();
    unique(groupIds, "INVALID_REFERENCE", at + ".groupIds");
    if (!groupIds.length) reject("UNREPRESENTABLE", at + ".groupIds");
    return { id: uuid(s.id, at + ".id"), groupIds,
      practiceType: choice(s.practiceType, practiceKeys, at + ".practiceType"),
      startAt: instant(s.startAt, at + ".startAt"), endAt: instant(s.endAt, at + ".endAt") };
  });
  const equipmentRules = array(r.equipmentRules, 2, "$program.equipmentRules").map((v, i) => {
    const at = "$program.equipmentRules[" + i + "]", rule = object(v,
      ["practiceType", "equipmentType", "unitsPerParticipant"], at);
    const practiceType = choice(rule.practiceType, ["jo", "bokken"] as const, at + ".practiceType");
    if (rule.equipmentType !== practiceType || rule.unitsPerParticipant !== 1)
      reject("UNREPRESENTABLE", at);
    return { practiceType, equipmentType: practiceType, unitsPerParticipant: 1 as const };
  });
  if (equipmentRules.length !== 2 || new Set(equipmentRules.map(x => x.practiceType)).size !== 2)
    reject("UNREPRESENTABLE", "$program.equipmentRules");
  unique([...groups, ...clubs, ...sessions].map(x => x.id), "SOURCE_INCONSISTENT", "$program.ids");
  for (const g of groups) if (g.clubId !== null && !clubs.some(c => c.id === g.clubId))
    reject("INVALID_REFERENCE", "$program.groups.clubId");
  const result = { event, revision: version(r.revision, p, "$program.revision"), groups, clubs, sessions, equipmentRules };
  for (const s of sessions) {
    withinEvent(s.startAt, s.endAt, result, "$program.sessions.interval");
    if (s.groupIds.some(id => !groups.some(g => g.id === id)))
      reject("INVALID_REFERENCE", "$program.sessions.groupIds");
  }
  return result;
}
export function readConfig(input: unknown, p: PortalPolicy, program: ProgramFacts): PortalConfig {
  const r = object(input, ["eventId", "version", "availability", "attendanceMode", "block",
    "allowedGroupIds", "fieldPolicy", "disciplineKey"], "$config",
    ["eventId", "version", "availability", "attendanceMode", "block", "allowedGroupIds", "fieldPolicy"]);
  const b = object(r.block, ["id", "startAt", "endAt", "label"], "$config.block");
  const f = object(r.fieldPolicy, ["contactEmail", "experienceText", "preferredGroupId", "personalEquipment","sport"], "$config.fieldPolicy",["contactEmail","experienceText","preferredGroupId","personalEquipment"]);
  const ids = array(r.allowedGroupIds, p.maxGroups, "$config.allowedGroupIds").map(x => uuid(x, "$config.allowedGroupIds")).sort();
  unique(ids, "INVALID_REFERENCE", "$config.allowedGroupIds");
  if (!ids.length || ids.length !== program.groups.length ||
      ids.some(id => !program.groups.some(g => g.id === id))) reject("UNREPRESENTABLE", "$config.allowedGroupIds");
  const disciplineKey = r.disciplineKey === undefined || r.disciplineKey === null ? null :
    text(r.disciplineKey, p.maxDisciplineKeyChars, "$config.disciplineKey");
  if (disciplineKey !== null && !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(disciplineKey))
    reject("INVALID_INPUT", "$config.disciplineKey");
  const result: PortalConfig = {
    eventId: uuid(r.eventId, "$config.eventId"), version: version(r.version, p, "$config.version"),
    availability: choice(r.availability, ["CLOSED", "OPEN", "PAUSED"] as const, "$config.availability"),
    attendanceMode: choice(r.attendanceMode, ["MANUAL", "DERIVED"] as const, "$config.attendanceMode"),
    block: { id: uuid(b.id, "$config.block.id"), startAt: instant(b.startAt, "$config.block.startAt"),
      endAt: instant(b.endAt, "$config.block.endAt"), label: text(b.label, p.maxBlockLabelCodePoints, "$config.block.label") },
    allowedGroupIds: ids, disciplineKey, fieldPolicy: {
      ...("sport" in f ? {sport:readSport(f.sport)} : {}),
      contactEmail: boolean(f.contactEmail, "$config.fieldPolicy.contactEmail"),
      experienceText: boolean(f.experienceText, "$config.fieldPolicy.experienceText"),
      preferredGroupId: boolean(f.preferredGroupId, "$config.fieldPolicy.preferredGroupId"),
      personalEquipment: boolean(f.personalEquipment, "$config.fieldPolicy.personalEquipment") },
  };
  if (result.eventId !== program.event.id) reject("SCOPE_MISMATCH", "$config.eventId");
  withinEvent(result.block.startAt, result.block.endAt, program, "$config.block");
  for (const g of program.groups)
    if (!g.clubId || program.clubs.find(c => c.id === g.clubId)?.confirmation !== "confirmed")
      reject("UNREPRESENTABLE", "$program.groups.clubId");
  for (const s of program.sessions)
    if (s.startAt < result.block.startAt || s.endAt > result.block.endAt)
      reject("UNREPRESENTABLE", "$program.sessions.block");
  checkFields(result,program);
  inputBound(r, p, "$config");
  return result;
}
function declarationData(input: unknown, p: PortalPolicy, path: string): RegistrationDeclaration {
  const r = object(input, ["displayName", "clubId", "blockId", "adultAttestation", "noticeVersion",
    "preferredGroupId", "contactEmail", "experienceText", "personalEquipment","answers"], path,
    ["displayName", "clubId", "blockId", "adultAttestation", "noticeVersion"]);
  if (r.adultAttestation !== true) reject("INVALID_INPUT", path + ".adultAttestation");
  const preferredGroupId = r.preferredGroupId === undefined || r.preferredGroupId === null
    ? null : uuid(r.preferredGroupId, path + ".preferredGroupId");
  const contact = optionalText(r.contactEmail, p.maxEmailChars, path + ".contactEmail")?.toLowerCase() ?? null;
  if (contact !== null && !/^(?!\.)(?!.*\.\.)[a-z0-9_'+.-]*[a-z0-9_+-]@(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/i.test(contact))
    reject("INVALID_INPUT", path + ".contactEmail");
  const personalEquipment = r.personalEquipment === undefined ? [] :
    array(r.personalEquipment, p.maxEquipmentItems, path + ".personalEquipment").map((v, i) => {
      const at = path + ".personalEquipment[" + i + "]";
      const e = object(v, ["kind", "quantity", "otherLabel"], at, ["kind", "quantity"]);
      return { kind: choice(e.kind, ["jo", "bokken", "other"] as const, at + ".kind"),
        quantity: integer(e.quantity, 0, p.maxEquipmentQuantity, at + ".quantity"),
        otherLabel: optionalText(e.otherLabel, p.maxOtherLabelCodePoints, at + ".otherLabel") };
    });
  const result: RegistrationDeclaration = {
    displayName: text(r.displayName, p.maxNameCodePoints, path + ".displayName", p.maxNameBytes),
    clubId: uuid(r.clubId, path + ".clubId"), blockId: uuid(r.blockId, path + ".blockId"),
    adultAttestation: true, noticeVersion: version(r.noticeVersion, p, path + ".noticeVersion"),
    ...("answers" in r ? {answers:readAnswers(r.answers)} : {}),
    preferredGroupId, contactEmail: contact,
    experienceText: optionalText(r.experienceText, p.maxExperienceCodePoints, path + ".experienceText"),
    personalEquipment,
  };
  inputBound(r, p, path);
  return result;
}
export function compatibleGroup(groupId: string, clubId: string, config: PortalConfig, program: ProgramFacts): void {
  const group = program.groups.find(g => g.id === groupId);
  if (!config.allowedGroupIds.includes(groupId) || !group) reject("INVALID_REFERENCE", "$groupId");
  if (group.clubId !== clubId) reject("INCOMPATIBLE_GROUP", "$groupId");
  if (program.clubs.find(c => c.id === clubId)?.confirmation !== "confirmed")
    reject("UNREPRESENTABLE", "$clubId");
}
export function readDeclaration(input: unknown, p: PortalPolicy, config: PortalConfig, program: ProgramFacts): RegistrationDeclaration {
  const d = declarationData(input, p, "$declaration");
  if (!validAnswers(config.fieldPolicy.sport,d.answers)) reject("INVALID_INPUT","$answers");
  if (d.answers?.mode && !program.groups.some(g=>g.clubId===d.clubId && (!d.preferredGroupId||g.id===d.preferredGroupId) && modeMatches(d.answers?.mode,g.mode)))
    reject("INCOMPATIBLE_GROUP","$mode");
  if (d.noticeVersion !== config.version) reject("STALE_REQUEST", "$declaration.noticeVersion");
  if (d.blockId !== config.block.id) reject("UNREPRESENTABLE", "$declaration.blockId");
  if (!program.groups.some(g => g.clubId === d.clubId)) reject("INVALID_REFERENCE", "$declaration.clubId");
  if (d.preferredGroupId !== null) compatibleGroup(d.preferredGroupId, d.clubId, config, program);
  for (const key of ["contactEmail", "experienceText", "preferredGroupId", "personalEquipment"] as const) {
    const populated = key === "personalEquipment" ? d[key].length > 0 : d[key] !== null;
    if (!config.fieldPolicy[key] && populated) reject("INVALID_INPUT", "$declaration." + key);
  }
  return d;
}
export function readStamp(input: unknown, p: PortalPolicy): SourceStamp {
  const r = object(input, ["eventId", "eventVersion", "configVersion", "requestEpoch",
    "attendanceEpoch", "programRevision", "completeCollectionDigest"], "$source");
  if (typeof r.completeCollectionDigest !== "string" || !/^[a-f0-9]{64}$/.test(r.completeCollectionDigest))
    reject("INVALID_INPUT", "$source.completeCollectionDigest");
  return { eventId: uuid(r.eventId, "$source.eventId"), eventVersion: version(r.eventVersion, p, "$source.eventVersion"),
    configVersion: version(r.configVersion, p, "$source.configVersion"),
    requestEpoch: version(r.requestEpoch, p, "$source.requestEpoch"),
    attendanceEpoch: version(r.attendanceEpoch, p, "$source.attendanceEpoch"),
    programRevision: version(r.programRevision, p, "$source.programRevision"),
    completeCollectionDigest: r.completeCollectionDigest };
}
function selection(input: unknown, path: string): ReviewSelection {
  const r = object(input, ["personId", "groupId", "resolution", "distinctPersonAcknowledged"], path);
  return { personId: uuid(r.personId, path + ".personId"), groupId: uuid(r.groupId, path + ".groupId"),
    resolution: choice(r.resolution, ["NEW", "EXISTING", "DISTINCT"] as const, path + ".resolution"),
    distinctPersonAcknowledged: boolean(r.distinctPersonAcknowledged, path + ".distinctPersonAcknowledged") };
}
function request(input: unknown, p: PortalPolicy, config: PortalConfig): RegistrationState {
  const r = object(input, ["id", "eventId", "version", "workflow", "revisions", "pendingRevision",
    "canonicalPersonId", "lastDecision", "suspectedDuplicate", "review"], "$request");
  const revisions = array(r.revisions, p.maxNonWithdrawalRevisions + 1, "$request.revisions").map((v, i): RequestRevision => {
    const at = "$request.revisions[" + i + "]", x = object(v, ["revision", "kind", "declaration",
      "baseParticipationVersion", "createdAt", "configVersionSeen"], at);
    const kind = choice(x.kind, ["INITIAL", "CORRECTION", "WITHDRAWAL"] as const, at + ".kind");
    const revision = version(x.revision, p, at + ".revision");
    if (revision !== i + 1) reject("SOURCE_INCONSISTENT", at + ".revision");
    const baseParticipationVersion = x.baseParticipationVersion === null ? null : version(x.baseParticipationVersion, p, at + ".baseParticipationVersion");
    if ((kind === "INITIAL") !== (baseParticipationVersion === null)) reject("SOURCE_INCONSISTENT", at);
    const declaration = kind === "WITHDRAWAL" ? null : declarationData(x.declaration, p, at + ".declaration");
    if (kind === "WITHDRAWAL" && x.declaration !== null) reject("INVALID_INPUT", at + ".declaration");
    const configVersionSeen = version(x.configVersionSeen, p, at + ".configVersionSeen");
    if (configVersionSeen > config.version || (declaration && declaration.noticeVersion !== configVersionSeen))
      reject("SOURCE_INCONSISTENT", at + ".configVersionSeen");
    return { revision, kind, declaration, baseParticipationVersion,
      createdAt: instant(x.createdAt, at + ".createdAt"), configVersionSeen };
  });
  if (revisions.filter(x => x.kind !== "WITHDRAWAL").length > p.maxNonWithdrawalRevisions ||
      revisions.filter(x => x.kind === "WITHDRAWAL").length > 1) reject("REVISION_LIMIT", "$request.revisions");
  if (revisions.some((x, i) => i > 0 && x.createdAt < revisions[i - 1]!.createdAt))
    reject("INVALID_TIME", "$request.revisions");
  const pendingRevision = r.pendingRevision === null ? null : version(r.pendingRevision, p, "$request.pendingRevision");
  const workflow = choice(r.workflow, ["DRAFT", "PENDING", "READY_FOR_CUTOVER", "CLOSED"] as const, "$request.workflow");
  const canonicalPersonId = nullableId(r.canonicalPersonId, "$request.canonicalPersonId");
  const lastDecision = choice(r.lastDecision, ["NONE", "ACCEPTED", "REJECTED", "DUPLICATE", "REMOVED"] as const, "$request.lastDecision");
  let review: PreparedReview | null = null;
  if (r.review !== null) {
    const x = object(r.review, ["personId", "groupId", "resolution", "distinctPersonAcknowledged",
      "requestRevision", "configVersion", "programRevision"], "$request.review");
    review = { ...selection(Object.fromEntries(["personId", "groupId", "resolution", "distinctPersonAcknowledged"].map(k => [k, x[k]])), "$request.review"),
      requestRevision: version(x.requestRevision, p, "$request.review.requestRevision"),
      configVersion: version(x.configVersion, p, "$request.review.configVersion"),
      programRevision: version(x.programRevision, p, "$request.review.programRevision") };
  }
  if ((workflow === "PENDING" || workflow === "READY_FOR_CUTOVER")
      ? pendingRevision === null || pendingRevision !== revisions.length
      : pendingRevision !== null) reject("SOURCE_INCONSISTENT", "$request.pendingRevision");
  if (workflow === "DRAFT" && (revisions.length || canonicalPersonId !== null || lastDecision !== "NONE"))
    reject("SOURCE_INCONSISTENT", "$request");
  if ((workflow === "READY_FOR_CUTOVER") !== (review !== null) ||
      (review && review.requestRevision !== pendingRevision)) reject("SOURCE_INCONSISTENT", "$request.review");
  return { id: uuid(r.id, "$request.id"), eventId: uuid(r.eventId, "$request.eventId"),
    version: version(r.version, p, "$request.version"), workflow, revisions, pendingRevision,
    canonicalPersonId, lastDecision, suspectedDuplicate: boolean(r.suspectedDuplicate, "$request.suspectedDuplicate"), review };
}
function person(input: unknown, p: PortalPolicy): PersonParticipation {
  const keys = ["id", "eventId", "version", "status", "primaryRequestId", "acceptedRequestId",
    "acceptedRevision", "groupId", "clubId", "blockId", "accessEpoch", "confirmedByMemberId",
    "confirmedAt", "removedAt", "removalReason"];
  const r = object(input, keys, "$person"), status = choice(r.status, ["ACTIVE", "REMOVED"] as const, "$person.status");
  const removedAt = r.removedAt === null ? null : instant(r.removedAt, "$person.removedAt");
  const removalReason = r.removalReason === null ? null : choice(r.removalReason,
    ["WITHDRAWAL", "ORGANIZER_REMOVAL", "DUPLICATE_RESOLUTION"] as const, "$person.removalReason");
  const confirmedAt = instant(r.confirmedAt, "$person.confirmedAt");
  if ((status === "REMOVED") !== (removedAt !== null && removalReason !== null) ||
      (status === "ACTIVE" && (removedAt !== null || removalReason !== null)) ||
      (removedAt !== null && removedAt < confirmedAt)) reject("SOURCE_INCONSISTENT", "$person");
  return { id: uuid(r.id, "$person.id"), eventId: uuid(r.eventId, "$person.eventId"),
    version: version(r.version, p, "$person.version"), status,
    primaryRequestId: uuid(r.primaryRequestId, "$person.primaryRequestId"),
    acceptedRequestId: uuid(r.acceptedRequestId, "$person.acceptedRequestId"),
    acceptedRevision: version(r.acceptedRevision, p, "$person.acceptedRevision"),
    groupId: uuid(r.groupId, "$person.groupId"), clubId: uuid(r.clubId, "$person.clubId"),
    blockId: uuid(r.blockId, "$person.blockId"), accessEpoch: version(r.accessEpoch, p, "$person.accessEpoch"),
    confirmedByMemberId: uuid(r.confirmedByMemberId, "$person.confirmedByMemberId"), confirmedAt, removedAt, removalReason };
}
export function readData(input: unknown, p: PortalPolicy, program: ProgramFacts): PortalData {
  const r = object(input, ["config", "requests", "people"], "$data");
  const config = readConfig(r.config, p, program);
  const requests = array(r.requests, p.maxRequestRoots, "$requests").map(x => request(x, p, config));
  const people = array(r.people, p.maxRequestRoots, "$people").map(x => person(x, p));
  unique(requests.map(x => x.id), "SOURCE_INCONSISTENT", "$requests");
  unique(people.map(x => x.id), "DUPLICATE_CANONICAL_PERSON", "$people");
  if (people.filter(x => x.status === "ACTIVE").length > p.maxActiveParticipants)
    reject("INPUT_LIMIT_EXCEEDED", "$people.active");
  for (const x of [...requests, ...people]) if (x.eventId !== config.eventId) reject("SCOPE_MISMATCH", "$data.eventId");
  for (const x of people) {
    const root = requests.find(r => r.id === x.acceptedRequestId);
    const accepted = root?.revisions.find(r => r.revision === x.acceptedRevision);
    if (!root || x.primaryRequestId !== root.id || root.canonicalPersonId !== x.id ||
        !accepted?.declaration || accepted.kind === "WITHDRAWAL")
      reject("INVALID_REFERENCE", "$person.acceptedRevision");
    if (root.pendingRevision === x.acceptedRevision ||
        (x.status === "REMOVED" && (root.pendingRevision !== null || root.lastDecision !== "REMOVED")) ||
        (x.status === "ACTIVE" && root.lastDecision === "REMOVED"))
      reject("SOURCE_INCONSISTENT", "$person.acceptedState");
  }
  for (const r of requests) if (r.canonicalPersonId !== null && !people.some(x => x.id === r.canonicalPersonId))
    reject("INVALID_REFERENCE", "$request.canonicalPersonId");
  return { config, requests, people };
}
export function readSnapshot(input: unknown, p: PortalPolicy): PortalSnapshot {
  const r = object(input, ["source", "completeness", "config", "requests", "people", "program", "admissionContracts"], "$snapshot",
    ["source", "completeness", "config", "requests", "people", "program"]);
  const completeness = choice(r.completeness, ["COMPLETE", "INCOMPLETE", "UNKNOWN"] as const, "$snapshot.completeness");
  if (completeness !== "COMPLETE") reject("SOURCE_INCOMPLETE", "$snapshot.completeness");
  const program = readProgram(r.program, p), source = readStamp(r.source, p);
  const data = readData({ config: r.config, requests: r.requests, people: r.people }, p, program);
  if (source.eventId !== data.config.eventId || source.eventVersion !== program.event.version ||
      source.configVersion !== data.config.version || source.programRevision !== program.revision)
    reject("SOURCE_INCONSISTENT", "$source");
  const admissionContracts = r.admissionContracts === undefined ? undefined :
    array(r.admissionContracts, p.maxRequestRoots * p.maxNonWithdrawalRevisions, "$admissionContracts").map(value => {
      const x = object(value, ["requestId", "revision", "contractId", "currentContractId", "admittedConfig"], "$admissionContract");
      const requestId = uuid(x.requestId, "$admissionContract.requestId"), revision = version(x.revision, p, "$admissionContract.revision");
      const admittedConfig = readConfig(x.admittedConfig, p, program);
      if (!data.requests.some(q => q.id === requestId && q.revisions.some(v => v.revision === revision)) ||
          admittedConfig.eventId !== data.config.eventId || admittedConfig.version > data.config.version)
        reject("SOURCE_INCONSISTENT", "$admissionContract");
      return { requestId, revision, admittedConfig, contractId: uuid(x.contractId, "$admissionContract.contractId"),
        currentContractId: uuid(x.currentContractId, "$admissionContract.currentContractId") };
    });
  if (admissionContracts) unique(admissionContracts.map(x => x.requestId + ":" + x.revision), "SOURCE_INCONSISTENT", "$admissionContracts");
  return { ...data, source, completeness, program, ...(admissionContracts === undefined ? {} : { admissionContracts }) };
}
function principal(input: unknown): PrincipalFact {
  const r = object(input, ["kind", "id"], "$context.principal");
  return { kind: choice(r.kind, ["REQUEST", "ORGANIZER"] as const, "$context.principal.kind"),
    id: uuid(r.id, "$context.principal.id") };
}
export function readContext(input: unknown, p: PortalPolicy): TransitionContext {
  const r = object(input, ["now", "principal", "priorReceipt"], "$context");
  let priorReceipt: ReceiptFact | null = null;
  if (r.priorReceipt !== null) {
    const x = object(r.priorReceipt, ["eventId", "principal", "operationKind", "operationKey", "fingerprint", "effect"], "$receipt");
    const e = object(x.effect, ["requestId", "requestRevision", "personId"], "$receipt.effect");
    if (typeof x.fingerprint !== "string" || !/^[a-f0-9]{64}$/.test(x.fingerprint)) reject("INVALID_INPUT", "$receipt.fingerprint");
    priorReceipt = { eventId: uuid(x.eventId, "$receipt.eventId"), principal: principal(x.principal),
      operationKind: choice(x.operationKind, ["INITIAL", "CORRECTION", "WITHDRAWAL", "PREPARE", "CONFIRM",
        "REJECT", "DUPLICATE", "REMOVE", "CUTOVER"] as const, "$receipt.operationKind"),
      operationKey: uuid(x.operationKey, "$receipt.operationKey"), fingerprint: x.fingerprint,
      effect: { requestId: nullableId(e.requestId, "$receipt.effect.requestId"),
        requestRevision: e.requestRevision === null ? null : version(e.requestRevision, p, "$receipt.effect.requestRevision"),
        personId: nullableId(e.personId, "$receipt.effect.personId") } };
  }
  return { now: instant(r.now, "$context.now"), principal: principal(r.principal), priorReceipt };
}
export function readCommand(input: unknown, p: PortalPolicy): PortalCommand {
  const kindRecord = object(input, ["kind", "operationKey", "expectedSource", "requestId",
    "expectedRequestVersion", "expectedPersonVersion", "declaration", "reviewedRevision",
    "selection", "personId", "reason", "requestIds", "rosterCompleteAcknowledged", "discrepanciesAcknowledged"],
    "$command", ["kind", "operationKey", "expectedSource"]);
  const kind = choice(kindRecord.kind, ["INITIAL", "CORRECTION", "WITHDRAWAL", "PREPARE",
    "CONFIRM", "REJECT", "DUPLICATE", "REMOVE", "CUTOVER"] as const, "$command.kind");
  const baseKeys = ["kind", "operationKey", "expectedSource"];
  const common = { operationKey: uuid(kindRecord.operationKey, "$command.operationKey"),
    expectedSource: readStamp(kindRecord.expectedSource, p) };
  if (kind === "CUTOVER") {
    const r = object(input, [...baseKeys, "requestIds", "rosterCompleteAcknowledged", "discrepanciesAcknowledged"], "$command");
    const requestIds = array(r.requestIds, p.maxRequestRoots, "$command.requestIds").map(x => uuid(x, "$command.requestIds")).sort();
    unique(requestIds, "DUPLICATE_CANONICAL_PERSON", "$command.requestIds");
    return { ...common, kind, requestIds, rosterCompleteAcknowledged: boolean(r.rosterCompleteAcknowledged, "$command.rosterCompleteAcknowledged"),
      discrepanciesAcknowledged: boolean(r.discrepanciesAcknowledged, "$command.discrepanciesAcknowledged") };
  }
  const rootKeys = [...baseKeys, "requestId", "expectedRequestVersion", "expectedPersonVersion"];
  const extra = kind === "INITIAL" || kind === "CORRECTION" ? ["declaration"] :
    kind === "WITHDRAWAL" ? [] : kind === "PREPARE" || kind === "CONFIRM" ? ["reviewedRevision", "selection"] :
    kind === "DUPLICATE" ? ["reviewedRevision", "personId"] : kind === "REMOVE" ? ["reviewedRevision", "reason"] : ["reviewedRevision"];
  const r = object(input, [...rootKeys, ...extra], "$command");
  const base = { ...common, requestId: uuid(r.requestId, "$command.requestId"),
    expectedRequestVersion: version(r.expectedRequestVersion, p, "$command.expectedRequestVersion"),
    expectedPersonVersion: r.expectedPersonVersion === null ? null : version(r.expectedPersonVersion, p, "$command.expectedPersonVersion") };
  if (kind === "INITIAL" || kind === "CORRECTION")
    return { ...base, kind, declaration: declarationData(r.declaration, p, "$declaration") };
  if (kind === "WITHDRAWAL") return { ...base, kind };
  const reviewedRevision = version(r.reviewedRevision, p, "$command.reviewedRevision");
  if (kind === "PREPARE" || kind === "CONFIRM") return { ...base, kind, reviewedRevision, selection: selection(r.selection, "$command.selection") };
  if (kind === "DUPLICATE") return { ...base, kind, reviewedRevision, personId: uuid(r.personId, "$command.personId") };
  if (kind === "REMOVE") return { ...base, kind, reviewedRevision,
    reason: choice(r.reason, ["WITHDRAWAL", "ORGANIZER_REMOVAL", "DUPLICATE_RESOLUTION"] as const, "$command.reason") };
  return { ...base, kind: "REJECT", reviewedRevision };
}
/** Stable identity only, for admitted closed data; never authorization or secret storage. */
export function canonicalJson(value: unknown): string {
  const ordered = (v: unknown): unknown => Array.isArray(v) ? v.map(ordered) :
    v !== null && typeof v === "object" ? Object.fromEntries(Object.entries(v)
      .sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([k, x]) => [k, ordered(x)])) : v;
  return JSON.stringify(ordered(value));
}
export function commandFingerprint(command: PortalCommand, scope: PrincipalFact): string {
  return createHash("sha256").update(canonicalJson({ command, scope })).digest("hex");
}
export function parsePortalConfig(input: unknown, policy: PortalPolicy, program: unknown): DomainResult<PortalConfig> {
  return evaluate(() => { const p = readPolicy(policy); return readConfig(input, p, readProgram(program, p)); });
}
export function parseRegistrationDeclaration(input: unknown, config: unknown, policy: PortalPolicy,
  program: unknown): DomainResult<RegistrationDeclaration> {
  return evaluate(() => { const p = readPolicy(policy), pg = readProgram(program, p);
    return readDeclaration(input, p, readConfig(config, p, pg), pg); });
}

