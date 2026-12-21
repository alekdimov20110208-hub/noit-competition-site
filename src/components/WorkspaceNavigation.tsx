import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { ChevronDown, Ellipsis, Settings2, X } from "lucide-react";
import { eventHref, type AppPath, type AppRoute } from "../routes.ts";
import { useI18n } from "../i18n/index.ts";
import { AccountControl } from "../auth/AccountControl.tsx";
import { AppLink } from "./AppLink.tsx";
import { WorkspaceFlyout } from "./WorkspaceFlyout.tsx";
import { workspaceDestinations } from "./workspaceDestinations.ts";
export function WorkspaceNavigation({
  currentPath,
  eventId,
  seminarAvailable,
  participantsAvailable = false,
  onNavigate,
  mobile = false,
  collapsed = false,
  roleLabel,
}: {
  currentPath: AppPath;
  eventId?: string;
  seminarAvailable: boolean;
  participantsAvailable?: boolean;
  onNavigate: (href: string) => void;
  mobile?: boolean;
  collapsed?: boolean;
  roleLabel?: string;
}) {
  const { t } = useI18n(),
    destinations = workspaceDestinations(seminarAvailable, participantsAvailable),
    participantsActive = currentPath === "/participant-management" || currentPath === "/participant-portal",
    primary = mobile ? destinations.primary.filter((r) => r.path !== "/participant-management") : destinations.primary,
    management = mobile ? [...destinations.primary.filter((r) => r.path === "/participant-management"), ...destinations.management] : destinations.management,
    secondaryActive = management.some((r) => r.path === currentPath || r.path === "/participant-management" && participantsActive);
  const [moreOpen, setMoreOpen] = useState(false),
    [groupOpen, setGroupOpen] = useState(false);
  const groupTrigger = useRef<HTMLButtonElement>(null);
  const moreTrigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    setMoreOpen(false);
    setGroupOpen(false);
  }, [currentPath, eventId, secondaryActive, collapsed]);
  const closeGroup = useCallback((restoreFocus = false) => {
    setGroupOpen(false);
    if (restoreFocus) groupTrigger.current?.focus({ preventScroll: true });
  }, []);
  function link(route: AppRoute, secondary = false) {
    const Icon = route.icon,
      label = t(route.labelKey);
    return (
      <AppLink
        key={route.path}
        href={eventId ? eventHref(eventId, route.path) : route.path}
        onNavigate={(href) => {
          setMoreOpen(false);
          setGroupOpen(false);
          onNavigate(href);
        }}
        className={mobile && !secondary ? "mobile-nav__link" : "sidebar__link"}
        aria-current={currentPath === route.path || route.path === "/participant-management" && participantsActive ? "page" : undefined}
        aria-label={label}
        title={label}
      >
        <Icon size={19} strokeWidth={1.9} aria-hidden="true" />
        <span>
          {t(mobile && !secondary ? route.mobileLabelKey : route.labelKey)}
        </span>
      </AppLink>
    );
  }
  if (mobile)
    return (
      <>
        <nav
          className="mobile-nav workspace-mobile-nav"
          aria-label={t("nav.primary")}
          style={{
            gridTemplateColumns: `repeat(${primary.length + 1},minmax(0,1fr))`,
          }}
        >
          {primary.map((r) => link(r))}
          <button
            ref={moreTrigger}
            type="button"
            className="mobile-nav__link"
            aria-label={
              secondaryActive
                ? `${t("nav.more")}: ${t(management.find((r) => r.path === currentPath || r.path === "/participant-management" && participantsActive)!.labelKey)}`
                : t("nav.more")
            }
            aria-haspopup="dialog"
            aria-expanded={moreOpen}
            aria-current={secondaryActive ? "page" : undefined}
            onClick={() => setMoreOpen(true)}
          >
            <Ellipsis size={21} />
            <span>{t("nav.more")}</span>
          </button>
        </nav>
        {moreOpen && (
          <NavigationDialog
            title={t("nav.more")}
            onClose={() => setMoreOpen(false)}
            returnFocus={moreTrigger.current}
          >
            <nav
              aria-label={t("nav.management")}
              className="workspace-more-links"
            >
              {management.map((r) => link(r, true))}
            </nav>
            <AccountControl
              onNavigate={(href) => {
                setMoreOpen(false);
                onNavigate(href);
              }}
            />
          </NavigationDialog>
        )}
      </>
    );
  return (
    <nav
      className="sidebar__nav workspace-desktop-nav"
      aria-label={t("nav.primary")}
    >
      {roleLabel && <p>{roleLabel}</p>}
      {primary.map((r) => link(r))}
      <button
        ref={groupTrigger}
        type="button"
        className="sidebar__link workspace-group-trigger"
        aria-haspopup="dialog"
        aria-expanded={groupOpen}
        data-current={secondaryActive || undefined}
        aria-label={
          secondaryActive
            ? `${t("nav.organization")}: ${t(management.find((r) => r.path === currentPath)!.labelKey)}`
            : t("nav.organization")
        }
        title={t("nav.organization")}
        onClick={() => setGroupOpen((open) => !open)}
        onKeyDown={(event) => {
          if (event.key === "ArrowRight" || event.key === "ArrowDown") {
            event.preventDefault();
            setGroupOpen(true);
          }
        }}
      >
        <Settings2 size={19} aria-hidden="true" />
        <span>{t("nav.organization")}</span>
        <ChevronDown
          size={collapsed ? 10 : 15}
          className="workspace-group-indicator"
          aria-hidden="true"
        />
      </button>
      {groupOpen && groupTrigger.current && (
        <WorkspaceFlyout
          anchor={groupTrigger.current}
          label={t("nav.organization")}
          onClose={closeGroup}
        >
          {management.map((r) => link(r, true))}
        </WorkspaceFlyout>
      )}
    </nav>
  );
}
export function NavigationDialog({
  title,
  children,
  onClose,
  returnFocus,
  context = false,
  sidebar = false,
}: {
  title: string;
  children: ReactNode;
  onClose: () => void;
  returnFocus: HTMLElement | null;
  context?: boolean;
  sidebar?: boolean;
}) {
  const { t } = useI18n(),
    ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => {
      dialog.close();
      if (returnFocus?.isConnected) returnFocus.focus({ preventScroll: true });
    };
  }, [returnFocus]);
  useEffect(() => {
    if (!sidebar) return;
    const query = window.matchMedia("(max-width: 960px)");
    const close = () => {
      if (query.matches) onClose();
    };
    query.addEventListener("change", close);
    return () => query.removeEventListener("change", close);
  }, [sidebar, onClose]);
  return (
    <dialog
      ref={ref}
      className={`task-drawer workspace-navigation-dialog${context ? " workspace-context-dialog" : sidebar ? " workspace-group-dialog" : ""}`}
      aria-label={title}
      onCancel={onClose}
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          const r = e.currentTarget.getBoundingClientRect();
          if (
            e.clientX < r.left ||
            e.clientX > r.right ||
            e.clientY < r.top ||
            e.clientY > r.bottom
          )
            onClose();
        }
      }}
    >
      <div className="task-drawer__topbar">
        <h2>{title}</h2>
        <button
          type="button"
          className="button button--quiet"
          onClick={onClose}
          aria-label={t("nav.close")}
        >
          <X size={20} />
        </button>
      </div>
      <div className="task-drawer__content">{children}</div>
    </dialog>
  );
}
