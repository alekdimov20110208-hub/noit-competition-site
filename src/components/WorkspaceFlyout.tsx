import { useLayoutEffect, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";
import "./workspace-flyout.css";

/** Desktop navigation only. Native top layer; fixed portal fallback when absent. */
export function WorkspaceFlyout({
  anchor,
  label,
  onClose,
  children,
}: {
  anchor: HTMLButtonElement;
  label: string;
  onClose: (restoreFocus?: boolean) => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const native = typeof HTMLElement.prototype.showPopover === "function";
  useLayoutEffect(() => {
    const panel = ref.current!;
    if (native) panel.showPopover();
    let positionedAnchor = anchor.getBoundingClientRect();
    const position = () => {
      if (innerWidth <= 960 || !anchor.isConnected) {
        onClose();
        return;
      }
      const boundary = anchor.closest(".sidebar")!.getBoundingClientRect();
      const trigger = anchor.getBoundingClientRect();
      positionedAnchor = trigger;
      panel.style.maxHeight = `${Math.max(0, innerHeight - 16)}px`;
      const box = panel.getBoundingClientRect();
      panel.style.left = `${Math.max(8, Math.min(boundary.right + 8, innerWidth - box.width - 8))}px`;
      panel.style.top = `${Math.max(8, Math.min(trigger.top, innerHeight - box.height - 8))}px`;
    };
    const outside = (event: Event) => {
      if (
        event.target instanceof Node &&
        !panel.contains(event.target) &&
        !anchor.contains(event.target)
      )
        onClose();
    };
    const scroll = (event: Event) => {
      if (event.target instanceof Node && panel.contains(event.target)) return;
      const current = anchor.getBoundingClientRect();
      // A queued scroll from revealing the trigger may arrive after opening.
      // Dismiss only when a subsequent scroll actually moves its anchor.
      if (
        Math.abs(current.x - positionedAnchor.x) > 0.5 ||
        Math.abs(current.y - positionedAnchor.y) > 0.5
      )
        onClose();
    };
    const toggle = (event: Event) => {
      if ((event as ToggleEvent).newState === "closed") onClose();
    };
    position();
    (
      panel.querySelector<HTMLElement>('[aria-current="page"]') ??
      panel.querySelector<HTMLElement>("a")
    )?.focus({ preventScroll: true });
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("focusin", outside);
    document.addEventListener("scroll", scroll, true);
    window.addEventListener("resize", position);
    panel.addEventListener("toggle", toggle);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("focusin", outside);
      document.removeEventListener("scroll", scroll, true);
      window.removeEventListener("resize", position);
      panel.removeEventListener("toggle", toggle);
      if (native && panel.matches(":popover-open")) panel.hidePopover();
    };
  }, [anchor, native, onClose]);
  return createPortal(
    <div
      ref={ref}
      className="workspace-flyout"
      popover={native ? "auto" : undefined}
      role="dialog"
      aria-label={label}
      onKeyDown={(event) => {
        if (event.key === "Tab") {
          onClose(true);
          return;
        }
        if (event.key === "Escape" || event.key === "ArrowLeft") {
          event.preventDefault();
          event.stopPropagation();
          onClose(true);
          return;
        }
        const links = Array.from(
          ref.current!.querySelectorAll<HTMLAnchorElement>("a"),
        );
        const current = links.indexOf(
          document.activeElement as HTMLAnchorElement,
        );
        const next =
          event.key === "Home"
            ? 0
            : event.key === "End"
              ? links.length - 1
              : event.key === "ArrowDown"
                ? (current + 1) % links.length
                : event.key === "ArrowUp"
                  ? (current + links.length - 1) % links.length
                  : -1;
        if (next >= 0) {
          event.preventDefault();
          links[next]?.focus();
        }
      }}
    >
      <nav aria-label={label}>{children}</nav>
    </div>,
    document.body,
  );
}
