import { useEffect, useLayoutEffect, useRef, type RefObject } from "react";

function usable(element: HTMLElement | null): element is HTMLElement {
  return !!(
    element?.isConnected &&
    !element.matches(":disabled") &&
    !element.closest('[inert], [aria-hidden="true"]') &&
    element.getClientRects().length &&
    getComputedStyle(element).visibility === "visible"
  );
}

function meaningful(element: Element | null): element is HTMLElement {
  return (
    element instanceof HTMLElement &&
    element !== document.body &&
    element !== document.documentElement
  );
}

/** Owns only TaskDrawer's existing modal lifecycle; callers still own navigation. */
export function useTaskDrawerFocus(
  open: boolean,
  scope: string | undefined,
  drawerRef: RefObject<HTMLElement | null>,
  closeButtonRef: RefObject<HTMLButtonElement | null>,
  onClose: () => void,
) {
  const closeHandler = useRef(onClose);
  const owned = useRef<{
    element: HTMLElement;
    target: HTMLElement;
  } | null>(null);
  const recovery = useRef<HTMLElement | null>(null);
  const movingFocus = useRef(false);
  const previousScope = useRef(scope);

  useLayoutEffect(() => {
    closeHandler.current = onClose;
    const drawer = drawerRef.current;
    const fallback = closeButtonRef.current;
    if (!open || !drawer || !fallback) return;
    if (previousScope.current !== scope) recovery.current = null;
    previousScope.current = scope;

    const active = document.activeElement;
    function inView(element: HTMLElement) {
      const rect = element.getBoundingClientRect();
      const topbar = fallback!
        .closest(".task-drawer__topbar")
        ?.getBoundingClientRect();
      const bounds = drawer!.getBoundingClientRect();
      return (
        rect.top >= (topbar?.bottom ?? bounds.top) &&
        rect.bottom <= bounds.bottom
      );
    }
    const target = recovery.current;
    if (
      target &&
      active === fallback &&
      usable(target) &&
      drawer.contains(target)
    ) {
      // Do not scroll a long drawer to a control that moved out of view on refresh.
      recovery.current = null;
      if (inView(target)) {
        target.focus({ preventScroll: true });
      }
      return;
    }

    const last = owned.current;
    if (
      !meaningful(active) &&
      last &&
      (!usable(last.element) || !drawer.contains(last.element))
    ) {
      // A normal BudoSelect commit can remove its option without disabling its
      // trigger. Hand back immediately; no later drawer commit may occur.
      const next =
        usable(last.target) &&
        drawer.contains(last.target) &&
        inView(last.target)
          ? last.target
          : fallback;
      recovery.current =
        next === fallback && drawer.contains(last.target) ? last.target : null;
      movingFocus.current = true;
      next.focus({ preventScroll: true });
      movingFocus.current = false;
      owned.current = { element: next, target: next };
    }
  });

  useEffect(() => {
    const drawer = drawerRef.current;
    if (!open || !drawer) return;
    const invoker = meaningful(document.activeElement)
      ? document.activeElement
      : null;
    const invokerId = invoker?.id;
    const invokerKey = invoker?.getAttribute("data-task-focus-key");
    owned.current = null;
    recovery.current = null;

    function rememberFocus(event: FocusEvent) {
      const element = event.target;
      if (!(element instanceof HTMLElement)) return;
      if (!movingFocus.current) recovery.current = null;
      // A status option is transient; its existing trigger is the return target.
      const trigger = element
        .closest(".budo-select")
        ?.querySelector<HTMLElement>(".budo-select__trigger");
      owned.current = { element, target: trigger ?? element };
    }
    function releaseFocus(event: FocusEvent) {
      if (
        meaningful(event.relatedTarget as Element | null) &&
        !drawer!.contains(event.relatedTarget as Node)
      ) {
        owned.current = null;
        recovery.current = null;
      }
    }
    function userInteraction() {
      // A Tab, pointer press or other key gives subsequent focus back to the user.
      recovery.current = null;
    }
    function handleKeyDown(event: KeyboardEvent) {
      if (event.defaultPrevented) return;
      if (event.key === "Escape") {
        closeHandler.current();
        return;
      }
      if (event.key !== "Tab") return;
      const elements = Array.from(
        drawer!.querySelectorAll<HTMLElement>(
          'a[href], button, select, input, textarea, [tabindex]:not([tabindex="-1"])',
        ),
      ).filter((element) => element.tabIndex >= 0 && usable(element));
      const first = elements[0];
      const last = elements.at(-1);
      const active = document.activeElement;
      if (!first) {
        event.preventDefault();
        return;
      }
      if (
        event.shiftKey
          ? active === first || !drawer!.contains(active)
          : active === last || !drawer!.contains(active)
      ) {
        event.preventDefault();
        (event.shiftKey ? last : first)?.focus();
      }
    }
    drawer.addEventListener("focusin", rememberFocus);
    drawer.addEventListener("focusout", releaseFocus);
    document.addEventListener("pointerdown", userInteraction, true);
    document.addEventListener("keydown", userInteraction, true);
    document.addEventListener("keydown", handleKeyDown);
    document.body.classList.add("drawer-open");
    closeButtonRef.current?.focus({ preventScroll: true });

    return () => {
      drawer.removeEventListener("focusin", rememberFocus);
      drawer.removeEventListener("focusout", releaseFocus);
      document.removeEventListener("pointerdown", userInteraction, true);
      document.removeEventListener("keydown", userInteraction, true);
      document.removeEventListener("keydown", handleKeyDown);
      document.body.classList.remove("drawer-open");
      owned.current = null;
      recovery.current = null;
      // Respect an existing route/other dialog owner that already moved focus.
      const active = document.activeElement;
      if (meaningful(active) && !drawer.contains(active) && usable(active))
        return;
      const remounted = invokerKey
        ? (Array.from(
            document.querySelectorAll<HTMLElement>("[data-task-focus-key]"),
          ).find(
            (element) =>
              element.getAttribute("data-task-focus-key") === invokerKey,
          ) ?? null)
        : invokerId
          ? document.getElementById(invokerId)
          : null;
      const target = usable(invoker)
        ? invoker
        : usable(remounted)
          ? remounted
          : document.getElementById("main-content");
      if (usable(target)) target.focus({ preventScroll: true });
    };
  }, [open, drawerRef, closeButtonRef]);
}
