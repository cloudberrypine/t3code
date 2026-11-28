import { describe, expect, it } from "vite-plus/test";

import { fitPicture, overlayRect, panelSize, sharpSize } from "./plantPicture";

// Cecropia at seed 1000, generation 30, as the engine drew it: in a 0..30 sweep and alone at 768.
const sweep = { width: 298, height: 384, pxPerCm: 0.3976, baseX: 172.1, baseY: 363.5 };
const alone = { width: 595, height: 768, pxPerCm: 0.7952, baseX: 343.6, baseY: 727.1 };

describe("the L-system view's picture", () => {
  it("fills the panel, its shape kept", () => {
    const fit = fitPicture({ width: 600, height: 800 }, sweep)!;
    expect(fit.width).toBeCloseTo(600, 9);
    expect(fit.height).toBeCloseTo((384 * 600) / 298, 9);
    expect(fit.scale).toBeCloseTo(600 / 298, 9);
    expect(fitPicture({ width: 0, height: 800 }, sweep)).toBeNull();
  });

  it("is drawn sharp at the sweep's frame in device pixels, never past the tool's 8192", () => {
    const fit = fitPicture({ width: 600, height: 800 }, sweep)!;
    // The frame shows 600 by 773 CSS pixels: 1546 device pixels on its longer side at 2, a
    // step of 64 up. A plant framed on itself lies within it, so it is never drawn coarser.
    expect(sharpSize(sweep, fit, 2)).toBe(1600);
    expect(sharpSize(sweep, { width: 9000, height: 9000, scale: 30 }, 4)).toBe(8192);
    // As sharp already as it is shown, or from a tool that gives no scale: none asked.
    expect(sharpSize(sweep, { width: 298, height: 384, scale: 1 }, 1)).toBeNull();
    expect(sharpSize({ ...sweep, pxPerCm: 0 }, fit, 2)).toBeNull();
    expect(panelSize({ width: 384, height: 200 }, 1)).toBe(384);
    expect(panelSize({ width: 0, height: 200 }, 1)).toBeNull();
  });

  it("lies over the sweep's picture by the plant's base and its pixels a cm", () => {
    const rect = overlayRect(sweep, alone)!;
    const value = (text: string) => Number.parseFloat(text);
    // The largest generation fills the sweep's frame, as the engine framed both on it.
    expect(value(rect.left)).toBeCloseTo(0.1, 1);
    expect(value(rect.top)).toBeCloseTo(0, 1);
    expect(value(rect.width)).toBeCloseTo(99.8, 1);
    expect(value(rect.height)).toBeCloseTo(100, 1);
    // A young plant, framed tight on itself, lies small at its base.
    const young = overlayRect(sweep, {
      width: 406,
      height: 768,
      pxPerCm: 5.2372,
      baseX: 71.5,
      baseY: 727.8,
    })!;
    expect(value(young.width)).toBeCloseTo((406 * (0.3976 / 5.2372) * 100) / 298, 3);
    expect(overlayRect(sweep, { ...alone, pxPerCm: 0 })).toBeNull();
  });
});
