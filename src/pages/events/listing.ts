import { resolveProfile } from "../../../server/src/events/domain-profiles.ts";
import type { I18nApi } from "../../i18n/index.ts";
import type { TaskEvent } from "../../services/RemoteWorkspaceService.ts";

export function eventProfileLabel(
  event: Pick<TaskEvent, "profile" | "seminarEnabled">,
  { language, t }: Pick<I18nApi, "language" | "t">,
): string {
  if (!event.profile)
    return t(event.seminarEnabled ? "events.profile.legacy" : "events.profile.general");
  const definition = resolveProfile(event.profile);
  const { key, version } = event.profile;
  return definition
    ? t("events.profile.version", { name: definition.name[language], version })
    : t("events.profile.unknown", { key, version });
}

export function filterEvents(
  events: readonly TaskEvent[],
  archived: boolean,
  query: string,
): TaskEvent[] {
  const search = query.trim().normalize("NFC").toLocaleLowerCase();
  return events.filter(
    (event) =>
      event.archived === archived &&
      event.name.normalize("NFC").toLocaleLowerCase().includes(search),
  );
}

export function canEditEvent(event: TaskEvent): boolean {
  return !event.archived && event.membership.accessRole === "ORGANIZER";
}

export function canDuplicateEvent(event: TaskEvent): boolean {
  return event.membership.accessRole === "ORGANIZER" &&
    (!event.profile || Boolean(resolveProfile(event.profile)));
}
