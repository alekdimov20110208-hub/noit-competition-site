import { ContextHelp } from "./ContextHelp.tsx";
import { Check, ChevronDown } from "lucide-react";
import {
  type CSSProperties,
  type FocusEvent as ReactFocusEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import {
  getNavigatedOptionIndex,
  getEnabledOptionIndex,
  getPopupGeometry,
  getTypeaheadOptionIndex,
  resolveListboxValue,
  type ListboxNavigation,
  type PopupGeometry,
} from "./budoSelectState.ts";
import {
  captureSelectOverlayAnchor,
  getSelectViewport,
  getTopLayerSelectGeometry,
  isSelectAnchorVisible,
  isSelectOverlayAnchorUnchanged,
  supportsSelectTopLayer,
} from "./budoSelectOverlay.ts";
import "./budoSelectOverlay.css";
import type { HelpTopic } from "./helpContent.ts";

export interface BudoSelectOption<Value extends string = string> {
  value: Value;
  label: string;
  disabled?: boolean;
}

interface BudoSelectProps<Value extends string> {
  id: string;
  testId?: string;
  label: string;
  help?: HelpTopic;
  value: Value;
  options: readonly BudoSelectOption<Value>[];
  onChange: (value: Value) => void;
  className?: string;
  icon?: ReactNode;
  labelMode?: "visible" | "sr-only";
  popupMinWidth?: number;
  /** Opt-in anchored manual popover. Default is the original inline surface.
   * Requires the browser Popover API; an unsupported opt-in control is disabled.
   * External scrolling dismisses without committing or revealing the trigger.
   * Keep native/custom modal ownership in the same DOM tree. */
  popupLayer?: "inline" | "top-layer";
  disabled?: boolean;
  invalid?: boolean;
  describedBy?: string;
}

type PopupStyle = CSSProperties & {
  "--budo-select-popup-width": string;
  "--budo-select-popup-offset": string;
  "--budo-select-popup-height": string;
};

const DEFAULT_LAYOUT: PopupGeometry = {
  placement: "below",
  width: 180,
  maxHeight: 260,
  offsetX: 0,
};

function focusVisibleOption(
  listbox: HTMLUListElement | null,
  option: HTMLLIElement | null | undefined,
) {
  (option ?? listbox)?.focus({ preventScroll: true });
  if (!option || !listbox) return;
  const optionRect = option.getBoundingClientRect();
  const listboxRect = listbox.getBoundingClientRect();
  if (optionRect.top < listboxRect.top) {
    listbox.scrollTop -= listboxRect.top - optionRect.top;
  } else if (optionRect.bottom > listboxRect.bottom) {
    listbox.scrollTop += optionRect.bottom - listboxRect.bottom;
  }
}

export function BudoSelect<Value extends string>({
  id,
  testId,
  label,
  help,
  value,
  options,
  onChange,
  className = "",
  icon,
  labelMode = "visible",
  popupMinWidth = 180,
  popupLayer = "inline",
  disabled = false,
  invalid,
  describedBy,
}: BudoSelectProps<Value>) {
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const listboxRef = useRef<HTMLUListElement>(null);
  const optionRefs = useRef<Array<HTMLLIElement | null>>([]);
  const triggerPointerDownRef = useRef(false);
  const focusFrame = useRef<number | null>(null);
  const pointer = useRef<{
    id: number;
    value: Value;
    target: HTMLLIElement;
    x: number;
    y: number;
    released: boolean;
    cancelled: boolean;
    overlayAnchor?: ReturnType<typeof captureSelectOverlayAnchor>;
  } | null>(null);
  const committed = useRef(false);
  const typeahead = useRef({ query: "", at: 0 });
  const [open, setOpen] = useState(false);
  const [activeValue, setActiveValue] = useState<Value | null>(null);
  const [layout, setLayout] = useState(DEFAULT_LAYOUT);
  const [topLayerStyle, setTopLayerStyle] = useState<CSSProperties>({});
  const topLayer = popupLayer === "top-layer";
  const overlayUnavailable = topLayer && !supportsSelectTopLayer();
  const labelId = `${id}-label`;
  const valueId = `${id}-value`;
  const listboxId = `${id}-listbox`;
  // The legacy helper's first-option fallback is retained for compatibility,
  // but a fallback focus target is not a selected or submitted value.
  const selectedIndex = options.findIndex((option) => option.value === value);
  const activeIndex = getEnabledOptionIndex(options, activeValue ?? value);
  const activeOptionValue = options[activeIndex]?.value ?? null;
  const unavailable = disabled || options.length === 0 || overlayUnavailable;
  const isOpen = open && !unavailable;
  const selectedOption =
    selectedIndex >= 0 ? options[selectedIndex] : undefined;

  function focusOption(index: number) {
    if (unavailable || options[index]?.disabled) return;
    setActiveValue(options[index]?.value ?? null);
    focusVisibleOption(listboxRef.current, optionRefs.current[index]);
  }

  const cancelPendingFocus = useCallback(() => {
    if (focusFrame.current !== null)
      window.cancelAnimationFrame(focusFrame.current);
    focusFrame.current = null;
  }, []);

  const closeAndFocusTrigger = useCallback(() => {
    setOpen(false);
    typeahead.current = { query: "", at: 0 };
    cancelPendingFocus();
    focusFrame.current = window.requestAnimationFrame(() => {
      focusFrame.current = null;
      if (
        document.activeElement !== document.body &&
        !rootRef.current?.contains(document.activeElement)
      )
        return;
      if (triggerRef.current?.isConnected && !triggerRef.current.disabled)
        triggerRef.current.focus({ preventScroll: true });
    });
  }, [cancelPendingFocus]);

  function openListbox() {
    if (unavailable) return;
    if (
      topLayer &&
      (!triggerRef.current || !isSelectAnchorVisible(triggerRef.current))
    )
      return;
    cancelPendingFocus();
    pointer.current = null;
    committed.current = false;
    typeahead.current = { query: "", at: 0 };
    setActiveValue(
      options[getEnabledOptionIndex(options, value)]?.value ?? null,
    );
    setOpen(true);
  }

  const updatePopupLayout = useCallback(() => {
    // A placement refresh must not move an option between down and click.
    if (pointer.current) return;
    const trigger = triggerRef.current;
    if (!trigger) return;

    const rect = trigger.getBoundingClientRect();
    if (topLayer) {
      const next = getTopLayerSelectGeometry({
        trigger: rect,
        viewport: getSelectViewport(),
        popupMinWidth,
        contentHeight: Math.max(
          options.length * 40 + 8,
          listboxRef.current?.scrollHeight ?? 0,
        ),
      });
      if (!next || !isSelectAnchorVisible(trigger)) {
        closeAndFocusTrigger();
        return;
      }
      setLayout(next);
      setTopLayerStyle({
        left: next.left,
        top: next.top,
        bottom: "auto",
        transform: next.transform,
      });
      return;
    }
    const nextLayout = getPopupGeometry({
      triggerLeft: rect.left,
      triggerTop: rect.top,
      triggerBottom: rect.bottom,
      triggerWidth: rect.width,
      viewportWidth: document.documentElement.clientWidth,
      viewportHeight: document.documentElement.clientHeight,
      popupMinWidth,
      contentHeight: Math.max(
        options.length * 40 + 8,
        listboxRef.current?.scrollHeight ?? 0,
      ),
    });

    setLayout((current) =>
      current.placement === nextLayout.placement &&
      current.width === nextLayout.width &&
      current.maxHeight === nextLayout.maxHeight &&
      current.offsetX === nextLayout.offsetX
        ? current
        : nextLayout,
    );
  }, [options.length, popupMinWidth, topLayer, closeAndFocusTrigger]);

  useLayoutEffect(() => {
    if (!isOpen || !topLayer) return;
    const popup = listboxRef.current;
    if (!popup) return;
    function handleToggle(event: Event) {
      if ((event as ToggleEvent).newState === "closed") {
        if (pointer.current) pointer.current.cancelled = true;
        cancelPendingFocus();
        setOpen(false);
      }
    }
    popup.addEventListener("toggle", handleToggle);
    // This is a manual, non-modal surface. Our existing listbox focus and
    // dismissal handlers retain ownership, including ordinary Tab navigation.
    popup.showPopover();
    return () => {
      popup.removeEventListener("toggle", handleToggle);
      // React removes this node on close/unmount, which also removes it from
      // the top layer. Do not invoke browser focus restoration during cleanup.
    };
  }, [isOpen, topLayer, cancelPendingFocus]);

  useLayoutEffect(() => {
    if (!isOpen) return;

    updatePopupLayout();
    function handleViewportChange(event: Event) {
      // Scrolling options does not move the popup anchor. Preserve native touch
      // panning, but invalidate the gesture so it cannot later select an item.
      if (event.type === "scroll" && event.target === listboxRef.current) {
        if (pointer.current) pointer.current.cancelled = true;
        return;
      }
      if (topLayer && event.type === "scroll") {
        if (pointer.current) pointer.current.cancelled = true;
        closeAndFocusTrigger();
        return;
      }
      if (pointer.current) {
        pointer.current.cancelled = true;
        setOpen(false);
      } else updatePopupLayout();
    }
    window.addEventListener("resize", handleViewportChange);
    window.addEventListener("scroll", handleViewportChange, true);
    window.visualViewport?.addEventListener("resize", handleViewportChange);
    window.visualViewport?.addEventListener("scroll", handleViewportChange);

    return () => {
      window.removeEventListener("resize", handleViewportChange);
      window.removeEventListener("scroll", handleViewportChange, true);
      window.visualViewport?.removeEventListener(
        "resize",
        handleViewportChange,
      );
      window.visualViewport?.removeEventListener(
        "scroll",
        handleViewportChange,
      );
    };
  }, [isOpen, updatePopupLayout, topLayer, closeAndFocusTrigger]);

  useLayoutEffect(() => {
    if (!isOpen) return;
    if (pointer.current) {
      const intended = options.find(
        (option) => option.value === pointer.current?.value,
      );
      if (!intended || intended.disabled) pointer.current.cancelled = true;
      return;
    }
    // Track the active value across option reordering/removal. This never emits
    // onChange; selection only happens in the guarded commit handler below.
    setActiveValue(activeOptionValue);
    focusVisibleOption(listboxRef.current, optionRefs.current[activeIndex]);
  }, [activeIndex, activeOptionValue, isOpen, options]);

  useLayoutEffect(() => {
    if (unavailable) {
      if (pointer.current) pointer.current.cancelled = true;
      cancelPendingFocus();
      setOpen(false);
    }
  }, [unavailable, cancelPendingFocus]);

  useEffect(
    () => () => {
      if (focusFrame.current !== null)
        window.cancelAnimationFrame(focusFrame.current);
    },
    [],
  );

  useEffect(() => {
    if (!isOpen) return;

    function handlePointerDown(event: PointerEvent) {
      if (!rootRef.current?.contains(event.target as Node)) {
        cancelPendingFocus();
        setOpen(false);
      }
    }
    function handlePointerMove(event: PointerEvent) {
      const gesture = pointer.current;
      if (!gesture || event.pointerId !== gesture.id) return;
      if (Math.hypot(event.clientX - gesture.x, event.clientY - gesture.y) > 8)
        gesture.cancelled = true;
    }
    function handlePointerEnd(event: PointerEvent) {
      const gesture = pointer.current;
      if (!gesture || event.pointerId !== gesture.id) return;
      gesture.released = true;
      // Scroll/resize notifications can arrive after pointerup/click. Validate
      // the actual owner/anchor synchronously before accepting a fixed popup hit.
      if (
        gesture.overlayAnchor &&
        !isSelectOverlayAnchorUnchanged(
          triggerRef.current,
          gesture.overlayAnchor,
        )
      )
        gesture.cancelled = true;
      if (
        event.type === "pointercancel" ||
        !gesture.target.isConnected ||
        !gesture.target.contains(event.target as Node) ||
        !gesture.target.contains(
          document.elementFromPoint(event.clientX, event.clientY),
        )
      )
        gesture.cancelled = true;
      const touchPan =
        event.pointerType === "touch" &&
        (event.type === "pointercancel" ||
          listboxRef.current?.contains(
            document.elementFromPoint(event.clientX, event.clientY),
          ));
      if (gesture.cancelled && !touchPan) {
        if (topLayer) closeAndFocusTrigger();
        else setOpen(false);
      }
      // Touch compatibility clicks can arrive in a later browser task. Retain
      // identity until click, a new gesture, keyboard input or reopening.
    }

    document.addEventListener("pointerdown", handlePointerDown, true);
    document.addEventListener("pointermove", handlePointerMove, true);
    document.addEventListener("pointerup", handlePointerEnd, true);
    document.addEventListener("pointercancel", handlePointerEnd, true);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown, true);
      document.removeEventListener("pointermove", handlePointerMove, true);
      document.removeEventListener("pointerup", handlePointerEnd, true);
      document.removeEventListener("pointercancel", handlePointerEnd, true);
    };
  }, [isOpen, cancelPendingFocus, topLayer, closeAndFocusTrigger]);

  function handleOptionPointerDown(
    event: ReactPointerEvent<HTMLLIElement>,
    option: BudoSelectOption<Value>,
  ) {
    if (
      !event.isPrimary ||
      event.button !== 0 ||
      unavailable ||
      option.disabled
    )
      return;
    pointer.current = {
      id: event.pointerId,
      value: option.value,
      target: event.currentTarget,
      x: event.clientX,
      y: event.clientY,
      released: false,
      cancelled: false,
      overlayAnchor:
        topLayer && triggerRef.current
          ? captureSelectOverlayAnchor(triggerRef.current)
          : undefined,
    };
  }

  function navigate(navigation: ListboxNavigation) {
    focusOption(
      getNavigatedOptionIndex(
        options.length,
        activeIndex,
        navigation,
        options.flatMap((option, index) => (option.disabled ? [index] : [])),
      ),
    );
  }

  function selectOption(index: number) {
    if (
      unavailable ||
      !isOpen ||
      committed.current ||
      !options[index] ||
      options[index].disabled
    )
      return;
    const nextValue = resolveListboxValue(options, value, index, "commit");
    if (
      topLayer &&
      (!triggerRef.current ||
        !isSelectAnchorVisible(triggerRef.current) ||
        (pointer.current?.overlayAnchor &&
          !isSelectOverlayAnchorUnchanged(
            triggerRef.current,
            pointer.current.overlayAnchor,
          )))
    ) {
      if (pointer.current) pointer.current.cancelled = true;
      closeAndFocusTrigger();
      return;
    }
    if (nextValue === value && !options[index]) return;
    committed.current = true;
    pointer.current = null;
    onChange(nextValue);
    closeAndFocusTrigger();
  }

  function handleTriggerKeyDown(event: ReactKeyboardEvent<HTMLButtonElement>) {
    if (unavailable || event.nativeEvent.isComposing) return;
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      if (open) closeAndFocusTrigger();
      else openListbox();
      return;
    }

    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (open) {
        navigate(event.key === "ArrowDown" ? "next" : "previous");
      } else {
        openListbox();
      }
      return;
    }

    if (event.key === "Escape" && open) {
      event.preventDefault();
      event.stopPropagation();
      closeAndFocusTrigger();
    }
  }

  function handleTriggerPointerDown() {
    triggerPointerDownRef.current = true;
    window.setTimeout(() => {
      triggerPointerDownRef.current = false;
    }, 0);
  }

  function handleTriggerClick() {
    if (unavailable) return;
    triggerPointerDownRef.current = false;
    if (open) closeAndFocusTrigger();
    else openListbox();
  }

  function handleListboxKeyDown(event: ReactKeyboardEvent<HTMLUListElement>) {
    if (unavailable || event.nativeEvent.isComposing) return;
    if (pointer.current?.released) pointer.current = null;
    const navigationByKey: Partial<Record<string, ListboxNavigation>> = {
      ArrowDown: "next",
      ArrowUp: "previous",
      Home: "first",
      End: "last",
    };
    const navigation = navigationByKey[event.key];

    if (navigation) {
      if (pointer.current) pointer.current.cancelled = true;
      event.preventDefault();
      typeahead.current = { query: "", at: 0 };
      navigate(navigation);
      return;
    }

    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      if (pointer.current) return;
      selectOption(activeIndex);
      return;
    }

    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      closeAndFocusTrigger();
      return;
    }

    if (
      event.key.length === 1 &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.altKey
    ) {
      const now = Date.now();
      const query =
        (now - typeahead.current.at < 600 ? typeahead.current.query : "") +
        event.key;
      typeahead.current = { query, at: now };
      event.preventDefault();
      focusOption(
        getTypeaheadOptionIndex(
          options,
          activeIndex,
          query,
          document.documentElement.lang || undefined,
        ),
      );
    }
  }

  function handleRootBlur(event: ReactFocusEvent<HTMLDivElement>) {
    const nextTarget = event.relatedTarget as Node | null;
    if (nextTarget === triggerRef.current && triggerPointerDownRef.current) {
      return;
    }

    if (
      nextTarget === triggerRef.current ||
      !rootRef.current?.contains(nextTarget)
    ) {
      cancelPendingFocus();
      setOpen(false);
    }
  }

  const popupStyle: PopupStyle = {
    "--budo-select-popup-width": `${layout.width}px`,
    "--budo-select-popup-offset": `${layout.offsetX}px`,
    "--budo-select-popup-height": `${layout.maxHeight}px`,
    ...(topLayer ? topLayerStyle : {}),
  };

  return (
    <div
      ref={rootRef}
      className={`budo-select ${className}`.trim()}
      data-open={isOpen || undefined}
      data-empty={options.length === 0 || undefined}
      data-unmatched={selectedIndex < 0 || undefined}
      data-overlay-unavailable={overlayUnavailable || undefined}
      onBlur={handleRootBlur}
    >
      <span className={help ? "help-label" : undefined}>
        <span
          id={labelId}
          className={`budo-select__label ${labelMode === "sr-only" ? "sr-only" : ""}`.trim()}
        >
          {label}
        </span>
        {help && <ContextHelp topic={help} />}
      </span>
      <div className="budo-select__control">
        <button
          data-testid={testId}
          ref={triggerRef}
          disabled={unavailable}
          id={`${id}-trigger`}
          className="budo-select__trigger"
          data-has-icon={Boolean(icon) || undefined}
          type="button"
          aria-haspopup="listbox"
          aria-expanded={isOpen}
          aria-invalid={invalid}
          aria-describedby={describedBy}
          aria-controls={listboxId}
          aria-labelledby={`${labelId} ${valueId}`}
          onPointerDown={handleTriggerPointerDown}
          onClick={handleTriggerClick}
          onKeyDown={handleTriggerKeyDown}
        >
          {icon}
          <span id={valueId} className="budo-select__value">
            {selectedOption?.label ?? value ?? ""}
          </span>
          <ChevronDown
            className="budo-select__chevron"
            size={16}
            aria-hidden="true"
          />
        </button>

        {isOpen && (
          <ul
            ref={listboxRef}
            id={listboxId}
            className="budo-select__listbox"
            role="listbox"
            tabIndex={-1}
            aria-labelledby={labelId}
            data-placement={layout.placement}
            popover={topLayer ? "manual" : undefined}
            style={popupStyle}
            onKeyDown={handleListboxKeyDown}
          >
            {options.map((option, index) => {
              const selected = index === selectedIndex;
              const active = index === activeIndex;

              return (
                <li
                  ref={(element) => {
                    optionRefs.current[index] = element;
                  }}
                  id={`${id}-option-${index}`}
                  key={option.value}
                  className="budo-select__option"
                  role="option"
                  aria-selected={selected}
                  aria-disabled={option.disabled || undefined}
                  data-active={active || undefined}
                  tabIndex={active && !option.disabled ? 0 : -1}
                  onFocus={() => {
                    if (!option.disabled) setActiveValue(option.value);
                  }}
                  onPointerDown={(event) =>
                    handleOptionPointerDown(event, option)
                  }
                  onMouseDown={(event) => {
                    // Local to options: retain existing keyboard focus and avoid
                    // native mouse-focus scrolling. Touch scrolling stays native.
                    if (event.button === 0) event.preventDefault();
                  }}
                  onClick={(event) => {
                    const gesture = pointer.current;
                    if (
                      event.detail !== 0 &&
                      (!gesture ||
                        !gesture.released ||
                        gesture.cancelled ||
                        gesture.value !== option.value)
                    )
                      return;
                    if (gesture?.cancelled) return;
                    selectOption(index);
                  }}
                >
                  <span>{option.label}</span>
                  {selected && <Check size={15} aria-hidden="true" />}
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}
