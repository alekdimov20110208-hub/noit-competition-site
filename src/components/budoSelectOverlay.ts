import { getPopupGeometry } from "./budoSelectState.ts";

export interface SelectViewport {
  left: number;
  top: number;
  width: number;
  height: number;
}

export function supportsSelectTopLayer(): boolean {
  return (
    typeof HTMLElement !== "undefined" &&
    typeof HTMLElement.prototype.showPopover === "function" &&
    typeof HTMLElement.prototype.hidePopover === "function"
  );
}

export function getSelectViewport(): SelectViewport {
  const viewport = window.visualViewport;
  return {
    left: viewport?.offsetLeft ?? 0,
    top: viewport?.offsetTop ?? 0,
    width: viewport?.width ?? document.documentElement.clientWidth,
    height: viewport?.height ?? document.documentElement.clientHeight,
  };
}

export function captureSelectOverlayAnchor(trigger: HTMLElement) {
  const bounds = trigger.getBoundingClientRect();
  const owners: { element: HTMLElement; left: number; top: number }[] = [];
  for (
    let element = trigger.parentElement;
    element;
    element = element.parentElement
  )
    owners.push({ element, left: element.scrollLeft, top: element.scrollTop });
  return {
    left: bounds.left,
    top: bounds.top,
    width: bounds.width,
    height: bounds.height,
    windowX: window.scrollX,
    windowY: window.scrollY,
    viewport: getSelectViewport(),
    owners,
  };
}

export function isSelectOverlayAnchorUnchanged(
  trigger: HTMLElement | null,
  snapshot: ReturnType<typeof captureSelectOverlayAnchor>,
): boolean {
  if (!trigger?.isConnected) return false;
  const current = captureSelectOverlayAnchor(trigger);
  return (
    current.left === snapshot.left &&
    current.top === snapshot.top &&
    current.width === snapshot.width &&
    current.height === snapshot.height &&
    current.windowX === snapshot.windowX &&
    current.windowY === snapshot.windowY &&
    current.viewport.left === snapshot.viewport.left &&
    current.viewport.top === snapshot.viewport.top &&
    current.viewport.width === snapshot.viewport.width &&
    current.viewport.height === snapshot.viewport.height &&
    snapshot.owners.every(
      ({ element, left, top }) =>
        element.isConnected &&
        element.scrollLeft === left &&
        element.scrollTop === top,
    )
  );
}

export function getTopLayerSelectGeometry({
  trigger,
  viewport,
  popupMinWidth,
  contentHeight,
}: {
  trigger: Pick<DOMRect, "left" | "top" | "bottom" | "width">;
  viewport: SelectViewport;
  popupMinWidth: number;
  contentHeight: number;
}) {
  const geometry = getPopupGeometry({
    triggerLeft: trigger.left - viewport.left,
    triggerTop: trigger.top - viewport.top,
    triggerBottom: trigger.bottom - viewport.top,
    triggerWidth: trigger.width,
    viewportWidth: viewport.width,
    viewportHeight: viewport.height,
    popupMinWidth,
    contentHeight,
  });
  // A surface too small for an option is not a usable open listbox.
  if (geometry.maxHeight < 54 || geometry.width < 44) return null;
  return {
    ...geometry,
    left: trigger.left + geometry.offsetX,
    top: geometry.placement === "below" ? trigger.bottom + 6 : trigger.top - 6,
    transform: geometry.placement === "above" ? "translateY(-100%)" : "none",
  };
}

// Top-layer painting escapes ancestor clipping, but its reference must still
// belong to the visible, interactive owner. Do not promote an inert reference
// through a different modal or keep a popup attached to a hidden responsive mount.
export function isSelectAnchorVisible(trigger: HTMLElement): boolean {
  if (!trigger.isConnected || trigger.closest("[inert], [hidden]"))
    return false;
  const rect = trigger.getBoundingClientRect();
  if (!rect.width || !rect.height) return false;
  const viewport = getSelectViewport();
  let left = viewport.left;
  let top = viewport.top;
  let right = left + viewport.width;
  let bottom = top + viewport.height;
  for (let owner = trigger.parentElement; owner; owner = owner.parentElement) {
    const style = getComputedStyle(owner);
    if (style.visibility === "hidden" || style.display === "none") return false;
    const bounds = owner.getBoundingClientRect();
    if (/auto|scroll|hidden|clip/.test(style.overflowX)) {
      left = Math.max(left, bounds.left + owner.clientLeft);
      right = Math.min(
        right,
        bounds.left + owner.clientLeft + owner.clientWidth,
      );
    }
    if (/auto|scroll|hidden|clip/.test(style.overflowY)) {
      top = Math.max(top, bounds.top + owner.clientTop);
      bottom = Math.min(
        bottom,
        bounds.top + owner.clientTop + owner.clientHeight,
      );
    }
  }
  for (const modal of document.querySelectorAll(
    'dialog:modal, [aria-modal="true"]',
  )) {
    if (modal.getClientRects().length && !modal.contains(trigger)) return false;
  }
  return (
    rect.left >= left - 1 &&
    rect.right <= right + 1 &&
    rect.top >= top - 1 &&
    rect.bottom <= bottom + 1
  );
}
