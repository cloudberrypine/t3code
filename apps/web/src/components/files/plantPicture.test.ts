import { describe, expect, it } from "vite-plus/test";

import {
  drawSize,
  extentOf,
  fitExtent,
  MAX_DRAW_SIZE,
  MAX_SCALE,
  screenRect,
  unionExtent,
  viewRequest,
  visibleWindow,
} from "./plantPicture";
import { panBy, WHOLE, zoomAbout } from "./viewCamera";

// Cecropia at seed 1000, generation 30, as the engine drew it alone at 768, and a smaller
// generation drawn alone at 768 too: each framed on itself.
const grown = { width: 595, height: 768, pxPerCm: 0.7952, baseX: 343.6, baseY: 727.1 };
const young = { width: 300, height: 768, pxPerCm: 4, baseX: 150, baseY: 700 };

describe("the L-system view's pictures", () => {
  it("each show a window of the world, in cm from the plant's base", () => {
    const extent = extentOf(grown)!;
    expect(extent.left).toBeCloseTo(-343.6 / 0.7952, 9);
    expect(extent.right).toBeCloseTo((595 - 343.6) / 0.7952, 9);
    expect(extent.top).toBeCloseTo(-727.1 / 0.7952, 9);
    expect(extent.bottom).toBeCloseTo((768 - 727.1) / 0.7952, 9);
    // A picture with no scale shows no window.
    expect(extentOf({ ...grown, pxPerCm: 0 })).toBeNull();
    const both = unionExtent(extentOf(young), extent)!;
    expect(both).toEqual(extent);
    expect(unionExtent(null, extent)).toBe(extent);
  });

  it("lie in one window by their base and scale, so the plant keeps its scale", () => {
    const frame = extentOf(grown)!;
    const layout = { area: { width: 600, height: 800 }, frame, zoom: WHOLE };
    const width = frame.right - frame.left;
    const height = frame.bottom - frame.top;
    const s = Math.min(600 / width, 800 / height);
    // The window fills the panel's width, in its middle.
    const whole = screenRect(layout, frame)!;
    expect(whole.left).toBeCloseTo(0, 9);
    expect(whole.width).toBeCloseTo(600, 9);
    expect(whole.top).toBeCloseTo(400 - (height * s) / 2, 9);
    // 300 px at 4 a cm is 75 cm wide, from 37.5 cm left of the base and 175 cm above it.
    const placed = screenRect(layout, extentOf(young)!)!;
    expect(placed.width).toBeCloseTo(75 * s, 9);
    expect(placed.left).toBeCloseTo(300 + (-37.5 - (frame.left + frame.right) / 2) * s, 9);
    expect(placed.top).toBeCloseTo(400 + (-175 - (frame.top + frame.bottom) / 2) * s, 9);
    // A window the engine drew says where it is.
    const view = { ...young, view: { x: 10, y: -100, width: 40, height: 80 } };
    expect(extentOf(view)).toEqual({ left: -10, top: -140, right: 30, bottom: -60 });
  });

  it("zoom about the pointer and pan at once, and say the window to draw sharp", () => {
    const frame = extentOf(grown)!;
    const area = { width: 600, height: 800 };
    const half = { half: { width: 300, height: 400 }, minScale: 1, maxScale: MAX_SCALE };
    // The world point under the pointer stays under it.
    const at = { x: 120, y: -200 };
    const point = (zoom: typeof WHOLE) => {
      const shown = visibleWindow({ area, frame, zoom })!;
      const s = 600 / (shown.right - shown.left);
      return { x: shown.left + (at.x + 300) / s, y: shown.top + (at.y + 400) / s };
    };
    const zoomed = zoomAbout(WHOLE, at, 4, half);
    expect(zoomed.scale).toBe(4);
    expect(point(zoomed).x).toBeCloseTo(point(WHOLE).x, 9);
    expect(point(zoomed).y).toBeCloseTo(point(WHOLE).y, 9);
    // Never out past the whole plant, and a drag moves it by the drag.
    expect(zoomAbout(WHOLE, at, 0.5, half)).toEqual(WHOLE);
    expect(panBy(zoomed, 10, -5, half)).toEqual({ ...zoomed, x: zoomed.x + 10, y: zoomed.y - 5 });
    // A drag never takes the panel's middle off the zoomed window.
    expect(panBy(zoomed, 1e6, 0, half).x).toBe(300 * 4);
    // The whole plant asks no window. Zoomed, the panel's window, widened to the frame's shape.
    expect(viewRequest({ area, frame, zoom: WHOLE }, 595 / 768, 2)).toBeNull();
    const middle = zoomAbout(WHOLE, { x: 0, y: 0 }, 4, half);
    const asked = viewRequest({ area, frame, zoom: middle }, 595 / 768, 2)!;
    const shown = visibleWindow({ area, frame, zoom: middle })!;
    expect(asked.view.x).toBeCloseTo((frame.left + frame.right) / 2, 3);
    expect(asked.view.y).toBeCloseTo((frame.top + frame.bottom) / 2, 3);
    const wide = Math.max(shown.right - shown.left, ((shown.bottom - shown.top) * 595) / 768);
    expect(asked.view.width).toBeCloseTo(wide, 3);
    // At the panel's device pixels: 4 times the fit, twice for the display, a step of 64 up.
    const s = 600 / (frame.right - frame.left);
    const longer = Math.max(wide, (wide * 768) / 595) * s * 4 * 2;
    expect(asked.size).toBe(Math.min(Math.ceil(longer / 64) * 64, MAX_DRAW_SIZE));
  });

  it("are drawn at the window's device pixels as the panel shows it, a step of 64 up", () => {
    const window = extentOf(grown)!;
    const fit = fitExtent({ width: 600, height: 800 }, window)!;
    // The window is 595 by 768 in shape: 600 by 774 CSS pixels in this panel.
    expect(fit.width).toBeCloseTo(600, 9);
    expect(fit.height).toBeCloseTo((768 * 600) / 595, 9);
    expect(drawSize({ width: 600, height: 800 }, window, 2)).toBe(1600);
    // With no window yet, the panel's own longer side.
    expect(drawSize({ width: 384, height: 200 }, null, 1)).toBe(384);
    // Never past what draws in the view's time, and a step at least.
    expect(drawSize({ width: 9000, height: 9000 }, window, 4)).toBe(MAX_DRAW_SIZE);
    expect(drawSize({ width: 4, height: 4 }, null, 1)).toBe(64);
    expect(drawSize({ width: 0, height: 200 }, null, 1)).toBeNull();
  });
});
