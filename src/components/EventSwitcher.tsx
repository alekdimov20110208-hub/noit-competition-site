import type { TaskEvent } from "../services/RemoteWorkspaceService.ts";
import { useI18n } from "../i18n/index.ts";
import { AppLink } from "./AppLink.tsx";
import { BudoSelect } from "./BudoSelect.tsx";
import { supportsSelectTopLayer } from "./budoSelectOverlay.ts";
import "./eventSwitcher.css";

export function EventSwitcher({
  events,
  currentEventId,
  onSwitch,
  onNavigate,
  status = "ready",
  mobile = false,
  controlId,
}: {
  events: readonly TaskEvent[];
  currentEventId?: string;
  onSwitch: (eventId: string) => void;
  onNavigate: (href: string) => void;
  status?: "loading" | "ready" | "error";
  mobile?: boolean;
  controlId?: string;
}) {
  const { t } = useI18n();
  const id = controlId ?? (mobile ? "mobile-event-switcher" : "event-switcher");
  const disabled = !events.some((event) => !event.archived);
  const options = [
    ...(!currentEventId
      ? [
          {
            value: "",
            disabled: true,
            label: t(
              !events.length && status === "loading"
                ? "events.loading"
                : events.length || status === "error"
                  ? "events.choose"
                  : "events.none",
            ),
          },
        ]
      : []),
    ...events
      .filter((event) => !event.archived || event.id === currentEventId)
      .map((event) => ({
        value: event.id,
        label: event.name,
        disabled: event.archived,
      })),
  ];
  return (
    <div className={`event-switcher${mobile ? " event-switcher--mobile" : ""}`}>
      {supportsSelectTopLayer() ? (
        <BudoSelect
          id={id}
          label={t("events.switch")}
          labelMode="sr-only"
          value={currentEventId ?? ""}
          options={options}
          onChange={(eventId) => {
            if (eventId !== currentEventId) onSwitch(eventId);
          }}
          disabled={disabled}
          popupLayer="top-layer"
          popupMinWidth={360}
        />
      ) : (
        <select
          id={id}
          aria-label={t("events.switch")}
          value={currentEventId ?? ""}
          onChange={(event) => onSwitch(event.target.value)}
          disabled={disabled}
        >
          {options.map((option) => (
            <option
              key={option.value}
              value={option.value}
              disabled={option.disabled}
            >
              {option.label}
            </option>
          ))}
        </select>
      )}
      <div className="event-switcher__actions">
        <AppLink href="/events" onNavigate={onNavigate}>
          {t("events.manage")}
        </AppLink>
      </div>
    </div>
  );
}
