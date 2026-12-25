import { resolveProfile } from "../../../server/src/events/domain-profiles.ts";
import type { EventFields } from "../../services/RemoteWorkspaceService.ts";
import { getCalendarDayNumber } from "../../domain/taskTiming.ts";

export type EventFormFields = EventFields;
export type EventFieldError =
  | "name" | "date" | "dateOrder" | "timezone" | "profile" | "seminarLimit";
export type EventFormErrors = Partial<
  Record<keyof EventFormFields, EventFieldError>
>;

export function isEventTimezone(value: string): boolean {
  if (!value || /^[+-]/.test(value) || value.length > 100) return false;
  try {
    new Intl.DateTimeFormat("en", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

export function browserEventTimezone(): string {
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return isEventTimezone(timezone) ? timezone : "UTC";
}

export function validateEventForm(fields: EventFormFields): EventFormErrors {
  const errors: EventFormErrors = {};
  if (
    !fields.name.trim() ||
    fields.name.trim().length > 200 ||
    fields.name.includes("\u0000") ||
    /[\uD800-\uDFFF]/u.test(fields.name)
  )
    errors.name = "name";
  for (const field of ["startDate", "endDate"] as const) {
    if (
      fields[field].startsWith("0000-") ||
      getCalendarDayNumber(fields[field]) === null
    )
      errors[field] = "date";
  }
  if (!errors.startDate && !errors.endDate && fields.endDate < fields.startDate)
    errors.endDate = "dateOrder";
  const profile = resolveProfile(fields.profile);
  if (fields.profile && (!profile || fields.eventType !== "seminar"))
    errors.profile = "profile";
  const limit = profile?.configuration?.maxSeminarDays;
  if (limit && !errors.startDate && !errors.endDate &&
    getCalendarDayNumber(fields.endDate)! - getCalendarDayNumber(fields.startDate)! >= limit)
    errors.endDate = "seminarLimit";
  if (!isEventTimezone(fields.timezone)) errors.timezone = "timezone";
  return errors;
}

export function eventTimezoneOptions(current: string): string[] {
  const intl = Intl as typeof Intl & {
    supportedValuesOf?: (key: string) => string[];
  };
  const supported = intl.supportedValuesOf?.("timeZone") ?? [
    "Europe/Sofia",
    "Europe/Kyiv",
    "America/New_York",
    "Asia/Tokyo",
  ];
  return [
    ...new Set([
      "UTC",
      ...supported,
      ...(isEventTimezone(current) ? [current] : []),
    ]),
  ].sort();
}
