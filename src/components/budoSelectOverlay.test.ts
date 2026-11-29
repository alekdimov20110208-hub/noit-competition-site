import assert from "node:assert/strict";
import test from "node:test";
import { getTopLayerSelectGeometry } from "./budoSelectOverlay.ts";

test("top-layer geometry escapes a narrow owner but stays inside viewport gutters", () => {
  const result = getTopLayerSelectGeometry({
    trigger: { left: 36, top: 139, bottom: 183, width: 180 },
    viewport: { left: 0, top: 0, width: 1440, height: 480 },
    popupMinWidth: 360,
    contentHeight: 900,
  });
  assert.ok(result);
  assert.equal(result.left, 36);
  assert.equal(result.width, 360);
  assert.equal(result.top, 189);
  assert.equal(result.placement, "below");
  assert.equal(result.maxHeight, 260);
});

test("visual viewport offsets and right/bottom collisions constrain the surface", () => {
  const result = getTopLayerSelectGeometry({
    trigger: { left: 380, top: 550, bottom: 598, width: 80 },
    viewport: { left: 150, top: 200, width: 320, height: 450 },
    popupMinWidth: 360,
    contentHeight: 900,
  });
  assert.ok(result);
  assert.equal(result.left, 162);
  assert.equal(result.width, 296);
  assert.equal(result.top, 544);
  assert.equal(result.placement, "above");
  assert.equal(result.transform, "translateY(-100%)");
  assert.ok(result.top - result.maxHeight >= 212);
});

test("unusable viewport space is rejected instead of showing a zero-height popup", () => {
  assert.equal(
    getTopLayerSelectGeometry({
      trigger: { left: 12, top: 12, bottom: 60, width: 100 },
      viewport: { left: 0, top: 0, width: 320, height: 80 },
      popupMinWidth: 180,
      contentHeight: 100,
    }),
    null,
  );
});
