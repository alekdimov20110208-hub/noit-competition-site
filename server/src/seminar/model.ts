import { randomUUID } from "node:crypto";
import { EventCommandError } from "../events/model.ts";
import {
  instantEpoch,
  localStamp,
  validDate,
  validClock,
} from "./domain/time.ts";
export { EventCommandError as SeminarError };
export const fail = (
  code: string,
  status: 400 | 403 | 404 | 409 = 400,
): never => {
  throw new EventCommandError(status, code);
};
export const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
export type Availability = {
  startLocal: string;
  endLocal: string;
  state: "available" | "unavailable" | "unknown";
};
export type Instructor = {
  id: string;
  label: string;
  practiceTypes: string[];
  groupIds: string[];
  capabilityConfirmed: boolean;
  availability: Availability[];
};
export type Club = {
  id: string;
  label: string;
  confirmation: "pending" | "confirmed" | "declined";
};
export type Group = {
  id: string;
  label: string;
  expectedHeadcount: number;
  clubId: string | null;
  compositionConfirmed: boolean;
};
export type Zone = {
  id: string;
  label: string;
  configuredCapacity: number;
  availability: Availability[];
};
export type Pool = {
  id: string;
  label: string;
  equipmentType: "jo" | "bokken";
  totalUnits: number;
  unavailableUnits: number;
};
export type Session = {
  id: string;
  title: string;
  practiceType: "tai-jutsu" | "jo" | "bokken";
  startLocal: string;
  endLocal: string;
  instructorId: string | null;
  groupIds: string[];
  zoneId: string | null;
  equipment: { poolId: string; quantity: number }[];
  assignmentConfirmed: boolean;
};
export type Program = {
  instructors: Instructor[];
  clubs: Club[];
  groups: Group[];
  zones: Zone[];
  equipmentPools: Pool[];
  sessions: Session[];
  taskEdges: { prerequisiteTaskId: string; dependentTaskId: string }[];
  policy: {
    setupMinutes: number;
    instructorBreakMinutes: number;
    groupBreakMinutes: number;
    zoneTurnaroundMinutes: number;
    equipmentTurnaroundMinutes: number;
  };
};
export const collections = [
  "instructors",
  "clubs",
  "groups",
  "zones",
  "equipmentPools",
  "sessions",
] as const;
export type Collection = (typeof collections)[number];
export function emptyProgram(): Program {
  return {
    instructors: [],
    clubs: [],
    groups: [],
    zones: [],
    equipmentPools: [],
    sessions: [],
    taskEdges: [],
    policy: {
      setupMinutes: 0,
      instructorBreakMinutes: 0,
      groupBreakMinutes: 0,
      zoneTurnaroundMinutes: 0,
      equipmentTurnaroundMinutes: 0,
    },
  };
}
export function object(
  input: unknown,
  keys: readonly string[],
): Record<string, unknown> {
  if (
    !input ||
    typeof input !== "object" ||
    Array.isArray(input) ||
    Object.keys(input).some((k) => !keys.includes(k))
  )
    return fail("INVALID_INPUT");
  return input as Record<string, unknown>;
}
export function text(input: unknown): string {
  if (
    typeof input !== "string" ||
    !input.trim() ||
    input.length > 200 ||
    input.includes("\0") ||
    /[\uD800-\uDFFF]/u.test(input)
  )
    return fail("INVALID_TEXT");
  return input.trim();
}
export function integer(input: unknown, max = 100000): number {
  if (
    !Number.isSafeInteger(input) ||
    (input as number) < 0 ||
    (input as number) > max
  )
    return fail("INVALID_NUMBER");
  return input as number;
}
export function version(input: unknown): number {
  const n = integer(input, 2147483645);
  return n > 0 ? n : fail("INVALID_VERSION");
}
export function id(input: unknown): string {
  return typeof input === "string" && uuid.test(input)
    ? input.toLowerCase()
    : fail("INVALID_ID");
}
export function ids(input: unknown): string[] {
  if (!Array.isArray(input) || input.length > 100) return fail("INVALID_IDS");
  const out = input.map(id);
  return new Set(out).size === out.length ? out : fail("DUPLICATE_ID");
}
export function bool(input: unknown): boolean {
  return typeof input === "boolean" ? input : fail("INVALID_BOOLEAN");
}
export function choice<T extends string>(
  input: unknown,
  allowed: readonly T[],
): T {
  return allowed.includes(input as T) ? (input as T) : fail("INVALID_CHOICE");
}
export function list(input: unknown, max: number): unknown[] {
  return Array.isArray(input) && input.length <= max
    ? input
    : fail("INPUT_LIMIT_EXCEEDED");
}
// Resolve wall time in the actual event IANA zone. Ambiguous/nonexistent local
// times fail closed. No assumption about the computer timezone or fixed offset.
export function localInstant(input: unknown, timeZone: string): string {
  if (
    typeof input !== "string" ||
    input.length !== 16 ||
    !validDate(input.slice(0, 10)) ||
    !validClock(input.slice(11)) ||
    input[10] !== "T"
  )
    return fail("INVALID_INTERVAL");
  const wall = input + ":00",
    naive = Date.parse(wall + "Z"),
    offsets = new Set<number>();
  for (const delta of [-86400000, 0, 86400000]) {
    const t = naive + delta;
    const equivalent = Date.parse(localStamp(t, timeZone) + "Z");
    if (Number.isFinite(equivalent)) offsets.add(equivalent - t);
  }
  const matches = [...offsets]
    .map((o) => naive - o)
    .filter((t) => localStamp(t, timeZone) === wall);
  if (matches.length !== 1) return fail("AMBIGUOUS_OR_INVALID_LOCAL_TIME");
  const epoch = matches[0]!,
    offset = naive - epoch,
    minutes = Math.abs(offset / 60000);
  const value =
    wall +
    (offset >= 0 ? "+" : "-") +
    String(Math.floor(minutes / 60)).padStart(2, "0") +
    ":" +
    String(minutes % 60).padStart(2, "0");
  return instantEpoch(value, timeZone) !== undefined
    ? value
    : fail("INVALID_INTERVAL");
}
export function window(
  input: unknown,
  timeZone: string,
  startDate: string,
  endDate: string,
): Availability {
  const r = object(input, ["startLocal", "endLocal", "state"]);
  const startLocal = String(r.startLocal),
    endLocal = String(r.endLocal);
  const start = localInstant(r.startLocal, timeZone),
    end = localInstant(r.endLocal, timeZone);
  if (
    Date.parse(end) <= Date.parse(start) ||
    startLocal.slice(0, 10) < startDate ||
    localStamp(Date.parse(end) - 1, timeZone).slice(0, 10) > endDate
  )
    return fail("OUTSIDE_EVENT");
  return {
    startLocal,
    endLocal,
    state: choice(r.state, ["available", "unavailable", "unknown"]),
  };
}
export function parseEntity(
  kind: Collection,
  input: unknown,
  entityId: string = randomUUID(),
): Program[Collection][number] {
  const common = ["label"];
  const allowed: Record<Collection, string[]> = {
    instructors: [
      ...common,
      "practiceTypes",
      "groupIds",
      "capabilityConfirmed",
      "availability",
    ],
    clubs: [...common, "confirmation"],
    groups: [...common, "expectedHeadcount", "clubId", "compositionConfirmed"],
    zones: [...common, "configuredCapacity", "availability"],
    equipmentPools: [
      ...common,
      "equipmentType",
      "totalUnits",
      "unavailableUnits",
    ],
    sessions: [
      "title",
      "practiceType",
      "startLocal",
      "endLocal",
      "instructorId",
      "groupIds",
      "zoneId",
      "equipment",
      "assignmentConfirmed",
    ],
  };
  const r = object(input, allowed[kind]);
  const base = {
    id: entityId,
    ...(kind === "sessions" ? {} : { label: text(r.label) }),
  };
  if (kind === "clubs")
    return {
      ...base,
      label: text(r.label),
      confirmation: choice(r.confirmation, [
        "pending",
        "confirmed",
        "declined",
      ]),
    };
  if (kind === "groups")
    return {
      ...base,
      label: text(r.label),
      expectedHeadcount: integer(r.expectedHeadcount),
      clubId: r.clubId === null ? null : id(r.clubId),
      compositionConfirmed: bool(r.compositionConfirmed),
    };
  if (kind === "equipmentPools") {
    const totalUnits = integer(r.totalUnits);
    return {
      ...base,
      label: text(r.label),
      totalUnits,
      unavailableUnits: integer(r.unavailableUnits, totalUnits),
      equipmentType: choice(r.equipmentType, ["jo", "bokken"]),
    };
  }
  if (kind === "zones")
    return {
      ...base,
      label: text(r.label),
      configuredCapacity: integer(r.configuredCapacity),
      availability: list(r.availability, 100) as Availability[],
    };
  if (kind === "instructors")
    return {
      ...base,
      label: text(r.label),
      practiceTypes: list(r.practiceTypes, 3).map((v) =>
        choice(v, ["tai-jutsu", "jo", "bokken"]),
      ),
      groupIds: ids(r.groupIds),
      capabilityConfirmed: bool(r.capabilityConfirmed),
      availability: list(r.availability, 100) as Availability[],
    };
  return {
    id: entityId,
    title: text(r.title),
    practiceType: choice(r.practiceType, ["tai-jutsu", "jo", "bokken"]),
    startLocal:
      typeof r.startLocal === "string"
        ? r.startLocal
        : fail("INVALID_INTERVAL"),
    endLocal:
      typeof r.endLocal === "string" ? r.endLocal : fail("INVALID_INTERVAL"),
    instructorId: r.instructorId === null ? null : id(r.instructorId),
    groupIds: ids(r.groupIds),
    zoneId: r.zoneId === null ? null : id(r.zoneId),
    equipment: list(r.equipment, 50).map((v) => {
      const e = object(v, ["poolId", "quantity"]);
      return { poolId: id(e.poolId), quantity: integer(e.quantity) };
    }),
    assignmentConfirmed: bool(r.assignmentConfirmed),
  };
}
