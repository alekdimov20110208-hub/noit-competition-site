import { useId, useLayoutEffect, useRef, useState } from "react";
import { CircleHelp, X } from "lucide-react";
import { useI18n } from "../i18n/index.ts";
import { HELP_CONTENT, type HelpTopic } from "./helpContent.ts";
import "./context-help.css";

/** Inline DOM ownership keeps help inside a modal's focus scope; native popover
 * places it above clipping ancestors without a portal outside that scope. */
export function ContextHelp({ topic }: { topic: HelpTopic }) {
  const { language } = useI18n();
  const copy = HELP_CONTENT[topic][language];
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLSpanElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  useLayoutEffect(() => {
    if (!open) return;
    const anchor = trigger.current!,
      popup = panel.current!;
    const native = typeof popup.showPopover === "function";
    if (native) popup.showPopover();
    const close = (restore: boolean) => {
      setOpen(false);
      if (restore && anchor.isConnected) anchor.focus({ preventScroll: true });
    };
    const position = () => {
      const viewport = window.visualViewport;
      const left = viewport?.offsetLeft ?? 0,
        top = viewport?.offsetTop ?? 0;
      const width = viewport?.width ?? innerWidth,
        height = viewport?.height ?? innerHeight;
      const rect = anchor.getBoundingClientRect();
      if (!anchor.isConnected || rect.bottom < top || rect.top > top + height) {
        close(false);
        return;
      }
      popup.style.maxWidth = `${Math.max(0, width - 24)}px`;
      popup.style.maxHeight = `${Math.max(0, height - 24)}px`;
      const box = popup.getBoundingClientRect();
      popup.style.left = `${Math.max(left + 12, Math.min(rect.left, left + width - box.width - 12))}px`;
      const y =
        rect.bottom + 6 + box.height <= top + height - 12
          ? rect.bottom + 6
          : rect.top - box.height - 6;
      popup.style.top = `${Math.max(top + 12, Math.min(y, top + height - box.height - 12))}px`;
    };
    const outside = (event: Event) => {
      if (
        event.target instanceof Node &&
        !popup.contains(event.target) &&
        !anchor.contains(event.target)
      )
        close(event.type === "pointerdown");
    };
    const key = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        close(true);
      }
    };
    position();
    closeButton.current?.focus({ preventScroll: true });
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("focusin", outside);
    document.addEventListener("keydown", key, true);
    document.addEventListener("scroll", position, true);
    window.addEventListener("resize", position);
    window.visualViewport?.addEventListener("resize", position);
    window.visualViewport?.addEventListener("scroll", position);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("focusin", outside);
      document.removeEventListener("keydown", key, true);
      document.removeEventListener("scroll", position, true);
      window.removeEventListener("resize", position);
      window.visualViewport?.removeEventListener("resize", position);
      window.visualViewport?.removeEventListener("scroll", position);
      if (native && popup.matches(":popover-open")) popup.hidePopover();
    };
  }, [open]);
  return (
    <span className="context-help" data-help-topic={topic}>
      <button
        ref={trigger}
        type="button"
        className="context-help__trigger"
        aria-label={`${language === "bg" ? "Помощ" : "Help"}: ${copy[0]}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={() => setOpen((value) => !value)}
      >
        <CircleHelp size={17} aria-hidden="true" />
      </button>
      {open && (
        <span
          ref={panel}
          id={id}
          className="context-help__panel"
          popover="manual"
          role="dialog"
          aria-modal="false"
          aria-labelledby={id + "-title"}
        >
          <span className="context-help__top">
            <strong id={id + "-title"}>{copy[0]}</strong>
            <button
              ref={closeButton}
              type="button"
              className="context-help__close"
              aria-label={language === "bg" ? "Затвори помощта" : "Close help"}
              onClick={() => {
                setOpen(false);
                trigger.current?.focus({ preventScroll: true });
              }}
            >
              <X size={18} aria-hidden="true" />
            </button>
          </span>
          <span className="context-help__text">{copy[1]}</span>
          <span className="context-help__example">
            <strong>{language === "bg" ? "Пример: " : "Example: "}</strong>
            {copy[2]}
          </span>
        </span>
      )}
    </span>
  );
}
