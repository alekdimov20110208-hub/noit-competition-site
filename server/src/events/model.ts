import { legacySeminarDayLimit, permitsSeminar, resolveProfile, type ProfileBinding } from "./domain-profiles.ts";
import type { AccessRole } from "../authorization/events.ts";

export interface EventFields {
  eventType?: "general" | "seminar";
  profile?: ProfileBinding;
  name: string;
  startDate: string;
  endDate: string;
  timezone: string;
}

export interface AccessibleEvent extends EventFields {
  seminarEnabled?: boolean;
  id: string;
  archived: boolean;
  version: number;
  createdAt: string;
  updatedAt: string;
  membership: { id: string; accessRole: AccessRole };
}

export interface EventRow {
  profile?: ProfileBinding | null;
  seminar_enabled?: boolean;
  id: string;
  name: string;
  start_date: string;
  end_date: string;
  timezone: string;
  archived_at: Date | null;
  version: number;
  created_at: Date | string;
  updated_at: Date | string;
}

export type EventFieldErrors = Partial<
  Record<keyof EventFields | "expectedVersion" | "confirmationName", string>
>;

export class EventCommandError extends Error {
  readonly statusCode: 400 | 403 | 404 | 409;
  readonly code: string;
  readonly fields?: EventFieldErrors;

  constructor(
    statusCode: 400 | 403 | 404 | 409,
    code: string,
    fields?: EventFieldErrors,
  ) {
    super(code);
    this.name = "EventCommandError";
    this.statusCode = statusCode;
    this.code = code;
    this.fields = fields;
  }
}

// Calendar dates stay as strings throughout the command. No local/UTC instant
// conversion, rollover normalization, or implementation-defined Date parsing.
export function validEventDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value))
    return false;
  const year = Number(value.slice(0, 4));
  const month = Number(value.slice(5, 7));
  const day = Number(value.slice(8, 10));
  if (year < 1 || month < 1 || month > 12 || day < 1) return false;
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return day <= days[month - 1]!;
}

export function validEventTimezone(value: unknown): value is string {
  if (
    typeof value !== "string" ||
    value.length > 100 ||
    !/^[A-Za-z][A-Za-z0-9._+-]*(?:\/[A-Za-z0-9._+-]+)*$/.test(value) ||
    /^(posix\/|right\/)/.test(value) ||
    ["localtime", "posixrules"].includes(value)
  )
    return false;
  try {
    new Intl.DateTimeFormat("en", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

export function parseEventCommand(
  input: unknown,
  editing: boolean | "duplicate" = false,
): EventFields & { expectedVersion?: number } {
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw new EventCommandError(400, "INVALID_EVENT_COMMAND");
  const body = input as Record<string, unknown>;
  const allowed = [
    "name",
    "startDate",
    "endDate",
    "timezone",
    ...(!editing ? ["eventType", "profile"] : []),
    ...(editing ? ["expectedVersion"] : []),
  ];
  if (Object.keys(body).some((key) => !allowed.includes(key)))
    throw new EventCommandError(400, "INVALID_EVENT_COMMAND");
  const fields: EventFieldErrors = {};
  if (body.eventType !== undefined && body.eventType !== "general" && body.eventType !== "seminar")
    fields.eventType = "INVALID_EVENT_TYPE";
  const profile = resolveProfile(body.profile);
  if (Object.hasOwn(body, "profile") && (!profile || body.eventType !== "seminar"))
    fields.profile = "INVALID_PROFILE";
  const name = typeof body.name === "string" ? body.name.trim() : "";
  // In Unicode mode valid surrogate pairs are single astral code points; this
  // range matches only malformed lone surrogates that PostgreSQL JSONB rejects.
  if (
    !name ||
    name.length > 200 ||
    name.includes("\u0000") ||
    /[\uD800-\uDFFF]/u.test(name)
  )
    fields.name = "INVALID_NAME";
  if (!validEventDate(body.startDate)) fields.startDate = "INVALID_DATE";
  if (!validEventDate(body.endDate)) fields.endDate = "INVALID_DATE";
  if (
    !fields.startDate &&
    !fields.endDate &&
    (body.endDate as string) < (body.startDate as string)
  )
    fields.endDate = "END_BEFORE_START";
  if (!validEventTimezone(body.timezone)) fields.timezone = "INVALID_TIMEZONE";
  if (
    editing &&
    (!Number.isSafeInteger(body.expectedVersion) ||
      (body.expectedVersion as number) < 1 ||
      // Duplicate never increments the source, so its terminal INTEGER version
      // is valid. Existing Edit retains the prior increment-safe upper bound.
      (body.expectedVersion as number) >=
        (editing === "duplicate" ? 2147483648 : 2147483647))
  )
    fields.expectedVersion = "INVALID_VERSION";
  const dayLimit = profile ? profile.configuration?.maxSeminarDays : legacySeminarDayLimit;
  if (body.eventType === "seminar" && dayLimit && !fields.startDate && !fields.endDate &&
    (Date.parse(String(body.endDate)) - Date.parse(String(body.startDate))) / 86400000 >= dayLimit)
    fields.endDate = "SEMINAR_DATE_LIMIT";
  if (Object.keys(fields).length)
    throw new EventCommandError(400, "INVALID_EVENT_COMMAND", fields);
  return {
    ...(body.eventType === "general" || body.eventType === "seminar" ? { eventType: body.eventType } : {}),
    ...(profile ? { profile: { key: profile.key, version: profile.version } } : {}),
    name,
    startDate: body.startDate as string,
    endDate: body.endDate as string,
    timezone: body.timezone as string,
    ...(editing ? { expectedVersion: body.expectedVersion as number } : {}),
  };
}

// The same indexed projection is used by list, locked reads and RETURNING.
export const eventProfileColumns = `
  (SELECT jsonb_build_object('key', dp.discipline_key, 'version', dp.profile_version)
     FROM public.event_domain_profile dp WHERE dp.event_id=event.id) AS profile,
  EXISTS (SELECT 1 FROM public.seminar_program sp WHERE sp.event_id=event.id) AS seminar_enabled`;

export const eventColumns = `id, name, to_char(start_date, 'YYYY-MM-DD') AS start_date,
  to_char(end_date, 'YYYY-MM-DD') AS end_date, timezone, archived_at, version, created_at, updated_at, ${eventProfileColumns}`;

export function eventDto(
  row: EventRow,
  membership: AccessibleEvent["membership"],
): AccessibleEvent {
  return {
    id: row.id,
    ...(row.profile ? { profile: row.profile } : {}),
    ...(row.seminar_enabled && permitsSeminar(row.profile) ? { seminarEnabled: true } : {}),
    name: row.name,
    startDate: row.start_date,
    endDate: row.end_date,
    timezone: row.timezone,
    archived: row.archived_at !== null,
    version: row.version,
    createdAt:
      typeof row.created_at === "string"
        ? row.created_at
        : row.created_at.toISOString(),
    updatedAt:
      typeof row.updated_at === "string"
        ? row.updated_at
        : row.updated_at.toISOString(),
    membership,
  };
}
