export type ListboxNavigation = "first" | "last" | "next" | "previous";
export type ListboxDismissal = "cancel" | "commit";

export interface SelectOptionValue {
  value: string;
  disabled?: boolean;
}

export interface PopupGeometryInput {
  triggerLeft: number;
  triggerTop: number;
  triggerBottom: number;
  triggerWidth: number;
  viewportWidth: number;
  viewportHeight: number;
  popupMinWidth: number;
  contentHeight: number;
  gutter?: number;
  gap?: number;
  maxPopupHeight?: number;
}

export interface PopupGeometry {
  placement: "above" | "below";
  width: number;
  maxHeight: number;
  offsetX: number;
}

export function getSelectedOptionIndex(
  options: readonly SelectOptionValue[],
  selectedValue: string,
): number {
  const selectedIndex = options.findIndex(
    (option) => option.value === selectedValue,
  );

  return selectedIndex >= 0 ? selectedIndex : options.length > 0 ? 0 : -1;
}

export function getNavigatedOptionIndex(
  optionCount: number,
  currentIndex: number,
  navigation: ListboxNavigation,
  disabledIndices: readonly number[] = [],
): number {
  if (optionCount <= 0) return -1;

  const enabled = Array.from(
    { length: optionCount },
    (_, index) => index,
  ).filter((index) => !disabledIndices.includes(index));
  if (!enabled.length) return -1;
  const safeIndex = Math.min(Math.max(currentIndex, 0), optionCount - 1);

  switch (navigation) {
    case "first":
      return enabled[0];
    case "last":
      return enabled[enabled.length - 1];
    case "next":
      return (
        enabled.find((index) => index > safeIndex) ??
        enabled[enabled.length - 1]
      );
    case "previous":
      return (
        [...enabled].reverse().find((index) => index < safeIndex) ?? enabled[0]
      );
  }
}

// Initial keyboard focus is not selection. In particular, a missing controlled
// value must never acquire the first option's label or emit its value on open.
export function getEnabledOptionIndex(
  options: readonly SelectOptionValue[],
  preferredValue: string | null,
): number {
  const matched = options.findIndex(
    (option) => option.value === preferredValue && !option.disabled,
  );
  return matched >= 0
    ? matched
    : options.findIndex((option) => !option.disabled);
}

export function getTypeaheadOptionIndex(
  options: readonly (SelectOptionValue & { label: string })[],
  currentIndex: number,
  query: string,
  locale?: string,
): number {
  const normalized = query.toLocaleLowerCase(locale);
  if (!normalized) return currentIndex;
  const repeated = [...normalized].every(
    (character) => character === normalized[0],
  );
  const prefix = repeated ? normalized[0] : normalized;
  const start = repeated ? currentIndex + 1 : Math.max(0, currentIndex);
  for (let offset = 0; offset < options.length; offset++) {
    const index = (start + offset) % options.length;
    const option = options[index];
    if (
      !option.disabled &&
      option.label.trimStart().toLocaleLowerCase(locale).startsWith(prefix)
    )
      return index;
  }
  return currentIndex;
}

export function resolveListboxValue<Value extends string>(
  options: readonly { value: Value; disabled?: boolean }[],
  selectedValue: Value,
  activeIndex: number,
  dismissal: ListboxDismissal,
): Value {
  if (dismissal === "cancel" || options[activeIndex]?.disabled)
    return selectedValue;

  return options[activeIndex]?.value ?? selectedValue;
}

export function getPopupGeometry({
  triggerLeft,
  triggerTop,
  triggerBottom,
  triggerWidth,
  viewportWidth,
  viewportHeight,
  popupMinWidth,
  contentHeight,
  gutter = 12,
  gap = 6,
  maxPopupHeight = 260,
}: PopupGeometryInput): PopupGeometry {
  const availableViewportWidth = Math.max(0, viewportWidth - gutter * 2);
  const width = Math.min(
    Math.max(triggerWidth, popupMinWidth),
    availableViewportWidth,
  );
  const left = Math.min(
    Math.max(triggerLeft, gutter),
    Math.max(gutter, viewportWidth - gutter - width),
  );
  const spaceBelow = Math.max(0, viewportHeight - triggerBottom - gap - gutter);
  const spaceAbove = Math.max(0, triggerTop - gap - gutter);
  const idealHeight = Math.min(contentHeight, maxPopupHeight);
  const placement =
    spaceBelow >= idealHeight
      ? "below"
      : spaceAbove >= idealHeight
        ? "above"
        : spaceAbove > spaceBelow
          ? "above"
          : "below";
  const availableHeight = placement === "above" ? spaceAbove : spaceBelow;

  return {
    placement,
    width,
    maxHeight: Math.max(0, Math.min(maxPopupHeight, availableHeight)),
    offsetX: left - triggerLeft,
  };
}
