// SPDX-License-Identifier: GPL-3.0-only
import type { PortalConfig, ProgramFacts, RegistrationDeclaration } from "./model.ts";
import { readAnswers, readSport, practiceKeys, parsePortalConfig, text, array, instant, integer, choice } from "./validation.ts";
import { intakePolicy } from "./policy.ts";
import { admit, record, businessId, revision, boundedDto, PortalError } from "./contracts.ts";
import { localInstant, type Program } from "../seminar/model.ts";

export interface EventSource {
  id: string; name: string; startDate: string; endDate: string; timeZone: string;
  version: number; archived: boolean; registrationAvailable: boolean; programRevision: number; program: Program;
}
export interface GroupDisplay {
  groupId: string; publicName: string; description: string | null; eligibilityText: string | null;
}
export interface PublicInfo {
  eventName: string; startDate: string; endDate: string; timeZone: string;
  place: string | null; disciplineLabel: string | null;
  clubs: { id: string; label: string }[]; noticeText: string;
}
const nullableText = (v: unknown, max: number) => v === null || v === undefined || v === "" ? null : admit(() => text(v, max, "$"));

/** Shape normalization only: current policy/reference checks happen on fresh writes. */
export function normalizeDeclaration(input: unknown): RegistrationDeclaration {
  const d = record(input, ["displayName", "clubId", "blockId", "adultAttestation", "noticeVersion", "preferredGroupId", "contactEmail", "experienceText", "personalEquipment","answers"],
    ["displayName", "clubId", "blockId", "adultAttestation", "noticeVersion"]);
  if (d.adultAttestation !== true) throw new PortalError(400, "INVALID_INPUT");
  const email = nullableText(d.contactEmail, 254)?.toLowerCase() ?? null;
  if (email !== null && !/^[a-z0-9_+'.-]+@[a-z0-9.-]+\.[a-z]{2,}$/.test(email)) throw new PortalError(400, "INVALID_INPUT");
  const personalEquipment = admit(() => array(d.personalEquipment ?? [], 8, "$equipment")).map(value => {
    const item = record(value, ["kind", "quantity", "otherLabel"], ["kind", "quantity"]);
    return { kind: admit(() => choice(item.kind, ["jo", "bokken", "other"] as const, "$kind")),
      quantity: admit(() => integer(item.quantity, 0, 99, "$quantity")), otherLabel: nullableText(item.otherLabel, 32) };
  });
  return { ...("answers" in d ? {answers:admit(()=>readAnswers(d.answers))}:{}), displayName: admit(() => text(d.displayName, 120, "$name", 480)), clubId: businessId(d.clubId), blockId: businessId(d.blockId),
    adultAttestation: true, noticeVersion: revision(d.noticeVersion), preferredGroupId: d.preferredGroupId == null ? null : businessId(d.preferredGroupId),
    contactEmail: email, experienceText: nullableText(d.experienceText, 64), personalEquipment };
}

export function normalizeConfiguration(configInput: unknown, displayInput: unknown, publicInput: unknown) {
  const c = record(configInput, ["block", "allowedGroupIds", "fieldPolicy", "disciplineKey"]);
  const b = record(c.block, ["id", "startAt", "endAt", "label"]);
  const required=["contactEmail","experienceText","preferredGroupId","personalEquipment"];
  const f = record(c.fieldPolicy,[...required,"sport"],required);
  const flag=(k:string)=>{const value=f[k];if(typeof value!=="boolean") throw new PortalError(400,"INVALID_INPUT");return value;};

  const allowedGroupIds = admit(() => array(c.allowedGroupIds, 2, "$groups")).map(businessId).sort();
  if (!allowedGroupIds.length || new Set(allowedGroupIds).size !== allowedGroupIds.length) throw new PortalError(400, "INVALID_INPUT");
  const disciplineKey = nullableText(c.disciplineKey, 64);
  if (disciplineKey !== null && !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(disciplineKey)) throw new PortalError(400, "INVALID_INPUT");
  const config = { block: { id: businessId(b.id), startAt: admit(() => instant(b.startAt, "$start")),
    endAt: admit(() => instant(b.endAt, "$end")), label: admit(() => text(b.label, 120, "$label")) },
    allowedGroupIds, fieldPolicy: {contactEmail:flag("contactEmail"),experienceText:flag("experienceText"),preferredGroupId:flag("preferredGroupId"),personalEquipment:flag("personalEquipment"),
      ...("sport" in f?{sport:admit(()=>readSport(f.sport))}:{})}, disciplineKey };
  const groupDisplay: GroupDisplay[] = admit(() => array(displayInput, 2, "$display")).map(value => {
    const g = record(value, ["groupId", "publicName", "description", "eligibilityText"]);
    return { groupId: businessId(g.groupId), publicName: admit(() => text(g.publicName, 120, "$name")),
      description: nullableText(g.description, 240), eligibilityText: nullableText(g.eligibilityText, 240) };
  }).sort((a,b) => a.groupId.localeCompare(b.groupId));
  if (groupDisplay.length !== allowedGroupIds.length || new Set(groupDisplay.map(g => g.groupId)).size !== groupDisplay.length ||
    groupDisplay.some(g => !allowedGroupIds.includes(g.groupId))) throw new PortalError(400, "INVALID_INPUT");
  const p = record(publicInput, ["place", "disciplineLabel", "noticeText"]);
  return { config, groupDisplay, publicInput: { place: nullableText(p.place, 240), disciplineLabel: nullableText(p.disciplineLabel, 120),
    noticeText: admit(() => text(p.noticeText, 2000, "$notice")) } };
}

export function programFacts(source: EventSource): ProgramFacts {
  return {
    event: { id: source.id, version: source.version, startDate: source.startDate, endDate: source.endDate, timeZone: source.timeZone },
    revision: source.programRevision,
    groups: source.program.groups, clubs: source.program.clubs,
    sessions: source.program.sessions.map(s => ({ id: s.id, groupIds: s.groupIds,
      practiceType: admit(()=>choice(s.practiceType,practiceKeys,"$practice")),
      startAt: new Date(localInstant(s.startLocal, source.timeZone)).toISOString(),
      endAt: new Date(localInstant(s.endLocal, source.timeZone)).toISOString() })),
    equipmentRules: [
      { practiceType: "jo", equipmentType: "jo", unitsPerParticipant: 1 },
      { practiceType: "bokken", equipmentType: "bokken", unitsPerParticipant: 1 },
    ],
  };
}

export function configuredPreview(source: EventSource, configInput: unknown, displayInput: unknown, publicInput: unknown,
  nextVersion: number): { config: PortalConfig; groupDisplay: GroupDisplay[]; publicInfo: PublicInfo } {
  const c = record(configInput, ["block", "allowedGroupIds", "fieldPolicy", "disciplineKey"]);
  const parsed = parsePortalConfig({ ...c, eventId: source.id, version: revision(nextVersion),
    availability: "CLOSED", attendanceMode: "MANUAL" }, intakePolicy, programFacts(source));
  if (!parsed.ok) throw new PortalError(400, "UNSUPPORTED_CONFIGURATION");
  const config = parsed.value;
  if (source.archived) throw new PortalError(404, "NOT_FOUND");
  if (source.program.groups.some(g => !g.compositionConfirmed)) throw new PortalError(400, "UNSUPPORTED_CONFIGURATION");
  const groupDisplay = admit(() => array(displayInput, 2, "$groups")).map(input => {
    const g = record(input, ["groupId", "publicName", "description", "eligibilityText"]);
    return { groupId: businessId(g.groupId), publicName: admit(() => text(g.publicName, 120, "$name")),
      description: nullableText(g.description, 240), eligibilityText: nullableText(g.eligibilityText, 240) };
  });
  if (groupDisplay.length !== config.allowedGroupIds.length || new Set(groupDisplay.map(g => g.groupId)).size !== groupDisplay.length ||
    groupDisplay.some(g => !config.allowedGroupIds.includes(g.groupId))) throw new PortalError(400, "INVALID_INPUT");
  const p = record(publicInput, ["place", "disciplineLabel", "noticeText"]);
  const publicInfo: PublicInfo = {
    eventName: source.name, startDate: source.startDate, endDate: source.endDate, timeZone: source.timeZone,
    place: nullableText(p.place, 240), disciplineLabel: nullableText(p.disciplineLabel, 120),
    clubs: source.program.clubs.filter(c => source.program.groups.some(g => g.clubId === c.id)).map(c => ({ id: c.id, label: c.label })),
    noticeText: admit(() => text(p.noticeText, 2000, "$notice")),
  };
  boundedDto({ config, groupDisplay, publicInfo });
  return { config, groupDisplay, publicInfo };
}
