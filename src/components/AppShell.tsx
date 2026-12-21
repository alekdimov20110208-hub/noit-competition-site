import {
  ChevronDown,
  CalendarDays,
  MapPin,
  PanelLeftClose,
  PanelLeftOpen,
} from "lucide-react";
import { useRef, useState, type ReactNode } from "react";
import { DEMO_REFERENCE_DATE } from "../data/demoTime.ts";
import type { Event } from "../domain/types.ts";
import { useI18n, type MessageKey } from "../i18n/index.ts";
import { usePreferences } from "../preferences/index.ts";
import { APP_ROUTES, PARTICIPANT_PAGE_TITLES, eventHref, type AppPath } from "../routes.ts";
import type { TaskEvent } from "../services/RemoteWorkspaceService.ts";
import { EventSwitcher } from "./EventSwitcher.tsx";
import { AppLink } from "./AppLink.tsx";
import { BrandWordmark } from "./BrandWordmark.tsx";
import { PreferencesControls } from "./PreferencesControls.tsx";
import { AccountControl } from "../auth/AccountControl.tsx";
import { NotificationCenter } from "./NotificationCenter.tsx";
import "./member-shell.css";
import "./shell-experience.css";
import {
  WorkspaceNavigation,
  NavigationDialog,
} from "./WorkspaceNavigation.tsx";
import "./workspace-navigation.css";
import "./sidebar-restoration.css";

type PersistenceError = "read" | "write" | null;

const WORKSPACE_ERROR_KEYS: Record<
  Exclude<PersistenceError, null>,
  MessageKey
> = {
  read: "shell.storage.read",
  write: "shell.storage.write",
};

const PREFERENCE_ERROR_KEYS = {
  read: "preferences.storage.read",
  write: "preferences.storage.write",
} as const satisfies Record<"read" | "write", MessageKey>;

interface AppShellProps {
  seminarPreviewAvailable?: boolean;
  participantsAvailable?: boolean;
  currentPath: AppPath;
  event:
    | (Pick<Event, "name" | "startDate" | "endDate"> & {
        location?: string;
        id?: string;
        archived?: boolean;
        membership?: TaskEvent["membership"];
      })
    | null;
  persistenceError: PersistenceError;
  onNavigate: (path: string) => void;
  children: ReactNode;
  dataMode?: "demo" | "remote-tasks" | "remote-workspace";
  events?: readonly TaskEvent[];
  onSwitchEvent?: (eventId: string) => void;
  eventsStatus?: "loading" | "ready" | "error";
  notificationContext?: {
    eventId: string;
    userId: string;
    timeZone: string;
    refreshToken: unknown;
    onOpenTask: (id: string) => void;
  };
}

export function AppShell({
  seminarPreviewAvailable = false,
  participantsAvailable = false,
  currentPath,
  event,
  persistenceError,
  onNavigate,
  children,
  dataMode = "demo",
  events = [],
  onSwitchEvent,
  eventsStatus,
  notificationContext,
}: AppShellProps) {
  const { t, formatDate, formatDateRange } = useI18n();
  const { storageError: preferenceStorageError } = usePreferences();
  const isMember = event?.membership?.accessRole === "MEMBER";
  const [collapsed, setCollapsed] = useState(false),
    [eventOpen, setEventOpen] = useState(false);
  const eventTrigger = useRef<HTMLButtonElement>(null);
  const dashboardHref = event?.id ? eventHref(event.id) : "/events";

  return (
    <div
      data-seminar-available={seminarPreviewAvailable}
      data-sidebar-collapsed={collapsed}
      className={`app-shell app-shell--experience${isMember ? " app-shell--member" : ""}`}
    >
      <a className="skip-link" href="#main-content">
        {t("shell.skipToContent")}
      </a>

      <aside
        id="workspace-sidebar"
        className="sidebar"
        aria-label={t("nav.primary")}
      >
        <div className="sidebar__brand">
          <AppLink
            href={dashboardHref}
            onNavigate={onNavigate}
            className="workspace-brand-link"
            aria-label={t("nav.dashboard")}
            title={t("nav.dashboard")}
          >
            <BrandWordmark
              tagline={isMember ? t("member.workspace") : undefined}
            />
          </AppLink>
          <button
            type="button"
            className="sidebar-toggle"
            aria-label={t(
              collapsed ? "nav.expandSidebar" : "nav.collapseSidebar",
            )}
            title={t(collapsed ? "nav.expandSidebar" : "nav.collapseSidebar")}
            aria-controls="workspace-sidebar"
            aria-expanded={!collapsed}
            onClick={() => setCollapsed((x) => !x)}
          >
            {collapsed ? (
              <PanelLeftOpen size={19} />
            ) : (
              <PanelLeftClose size={19} />
            )}
          </button>
        </div>
        <button
          type="button"
          ref={eventTrigger}
          className="sidebar-event-trigger"
          onClick={() => setEventOpen(true)}
          aria-label={`${t("shell.currentEvent")}: ${event?.name ?? t("events.choose")}`}
          title={event?.name ?? t("events.choose")}
        >
          <CalendarDays size={21} aria-hidden="true" />
          <span className="sidebar-event-trigger__name">
            {event?.name ?? t("events.choose")}
          </span>
          <ChevronDown
            className="sidebar-event-trigger__chevron"
            size={15}
            aria-hidden="true"
          />
        </button>

        <div className="sidebar__event" aria-label={t("shell.currentEvent")}>
          <div className="sidebar__event-label">{t("shell.currentEvent")}</div>
          {onSwitchEvent ? (
            <EventSwitcher
              events={events}
              currentEventId={event?.id}
              onSwitch={onSwitchEvent}
              onNavigate={onNavigate}
              status={eventsStatus}
            />
          ) : (
            <strong>{event?.name ?? t("tasks.remote.context")}</strong>
          )}
          {event && (
            <span className="sidebar__event-date">
              {formatDateRange(event.startDate, event.endDate)}
            </span>
          )}
          {event?.location && (
            <span>
              <MapPin size={13} aria-hidden="true" /> {event.location}
            </span>
          )}
        </div>

        <WorkspaceNavigation
          collapsed={collapsed}
          roleLabel={t(isMember ? "events.role.member" : "shell.organizer")}
          currentPath={currentPath}
          eventId={event?.id}
          seminarAvailable={seminarPreviewAvailable}
          participantsAvailable={participantsAvailable}
          onNavigate={onNavigate}
        />

        <AccountControl onNavigate={onNavigate} />
        <div
          className="sidebar__footer"
          data-source-state={
            eventsStatus === "error" || persistenceError === "read"
              ? "error"
              : eventsStatus === "loading"
                ? "loading"
                : dataMode === "demo"
                  ? "demo"
                  : "ready"
          }
        >
          <span className="demo-dot" aria-hidden="true" />
          {t(
            eventsStatus === "error" || persistenceError === "read"
              ? "workspace.error"
              : eventsStatus === "loading"
                ? "events.loading"
                : dataMode === "demo"
                  ? "shell.demoNotice"
                  : "workspace.notice",
          )}
        </div>
      </aside>

      <header className="app-header">
        <div className="app-header__orientation">
          <span>{t(isMember ? "events.role.member" : "shell.organizer")}</span>
          <strong>
            {t(
              PARTICIPANT_PAGE_TITLES[currentPath] ?? APP_ROUTES.find((route) => route.path === currentPath)
                ?.labelKey ??
                (currentPath === "/account"
                  ? "profile.title"
                  : "shell.currentEvent"),
            )}
          </strong>
        </div>
        <div className="app-header__mobile-context">
          <AppLink
            href={dashboardHref}
            onNavigate={onNavigate}
            className="workspace-mobile-brand"
            aria-label={t("nav.dashboard")}
            title={t("nav.dashboard")}
          >
            <BrandWordmark compact />
          </AppLink>
          <div className="app-header__event">
            <CalendarDays size={15} aria-hidden="true" />
            <span>{event?.name ?? t("tasks.remote.context")}</span>
          </div>
        </div>
        {notificationContext && (
          <NotificationCenter
            key={`${notificationContext.userId}:${notificationContext.eventId}`}
            {...notificationContext}
          />
        )}
        <PreferencesControls />
        {onSwitchEvent && (
          <EventSwitcher
            events={events}
            currentEventId={event?.id}
            onSwitch={onSwitchEvent}
            onNavigate={onNavigate}
            status={eventsStatus}
            mobile
          />
        )}
      </header>

      <main className="app-main" id="main-content" tabIndex={-1}>
        <p className="demo-snapshot">
          {dataMode === "demo" ? (
            <>
              {t("shell.demoSnapshot", {
                date: formatDate(DEMO_REFERENCE_DATE),
              })}
              <span className="sr-only">
                {" "}
                {t("shell.demoSnapshotExplanation")}
              </span>
            </>
          ) : (
            t("workspace.source")
          )}
        </p>
        {persistenceError && (
          <div className="notice notice--warning" role="status">
            <strong>{t("shell.storage.summary")}</strong>
            <span>{t(WORKSPACE_ERROR_KEYS[persistenceError])}</span>
          </div>
        )}
        {preferenceStorageError && (
          <div className="notice notice--warning" role="status">
            <strong>{t(PREFERENCE_ERROR_KEYS[preferenceStorageError])}</strong>
          </div>
        )}
        {dataMode === "remote-workspace" && event?.archived && (
          <p className="notice" role="status">
            {t("events.archive.historical")}
          </p>
        )}
        {children}
      </main>

      <WorkspaceNavigation
        mobile
        currentPath={currentPath}
        eventId={event?.id}
        seminarAvailable={seminarPreviewAvailable}
        participantsAvailable={participantsAvailable}
        onNavigate={onNavigate}
      />
      {eventOpen && (
        <NavigationDialog
          context
          title={t("shell.currentEvent")}
          onClose={() => setEventOpen(false)}
          returnFocus={eventTrigger.current}
        >
          {event && (
            <p className="secondary-copy">
              {formatDateRange(event.startDate, event.endDate)}
              {event.location ? ` · ${event.location}` : ""}
            </p>
          )}
          {onSwitchEvent ? (
            <EventSwitcher
              controlId="rail-event-switcher"
              events={events}
              currentEventId={event?.id}
              onSwitch={(id) => {
                setEventOpen(false);
                onSwitchEvent(id);
              }}
              onNavigate={(href) => {
                setEventOpen(false);
                onNavigate(href);
              }}
              status={eventsStatus}
            />
          ) : (
            <p>{event?.name ?? t("events.choose")}</p>
          )}
        </NavigationDialog>
      )}
    </div>
  );
}
