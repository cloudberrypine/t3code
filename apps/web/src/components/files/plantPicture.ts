/**
 * Polyzonia: the L-system view's picture geometry. A sweep's small picture fitted to the panel,
 * the size its generation's sharp picture is asked at, and where that one lies over the sweep's.
 */
import type { PolyzoniaPlantPicture } from "@t3tools/contracts";

type Framed = Pick<PolyzoniaPlantPicture, "width" | "height" | "pxPerCm" | "baseX" | "baseY">;

/** Sizes step by this, so a panel being resized asks again only once it has grown a step. */
const STEP = 64;
/** The tool's largest picture side. */
const MAX_SIZE = 8192;

/** The picture as large as the panel holds it, its shape kept, in CSS pixels. */
export function fitPicture(
  area: { readonly width: number; readonly height: number },
  picture: Pick<PolyzoniaPlantPicture, "width" | "height">,
) {
  if (picture.width <= 0 || picture.height <= 0 || area.width <= 0 || area.height <= 0) return null;
  const scale = Math.min(area.width / picture.width, area.height / picture.height);
  return { width: picture.width * scale, height: picture.height * scale, scale };
}

/**
 * The longer side to draw the generation shown alone at: the sweep's frame as the panel shows
 * it, in device pixels. A picture framed on itself lies within that frame, so it has at least a
 * device pixel for each the panel shows of it. Null when the sweep's picture is as sharp already.
 */
export function sharpSize(
  picture: Pick<PolyzoniaPlantPicture, "pxPerCm">,
  fit: { readonly width: number; readonly height: number; readonly scale: number },
  devicePixelRatio: number,
): number | null {
  if (picture.pxPerCm <= 0 || fit.scale * devicePixelRatio <= 1.05) return null;
  return panelSize(fit, devicePixelRatio);
}

/**
 * The longer side to draw a generation alone at before its sweep is grown, framed on itself and
 * shown as large as the panel holds it: the panel's longer side in device pixels.
 */
export function panelSize(
  area: { readonly width: number; readonly height: number },
  devicePixelRatio: number,
): number | null {
  if (area.width <= 0 || area.height <= 0) return null;
  const wanted = Math.ceil((Math.max(area.width, area.height) * devicePixelRatio) / STEP) * STEP;
  return Math.max(16, Math.min(wanted, MAX_SIZE));
}

/**
 * Where a picture of the same plant framed on itself lies over the sweep's, in percent of the
 * sweep's picture: both are placed by the plant's base and their pixels a cm.
 */
export function overlayRect(sweep: Framed, sharp: Framed) {
  if (sweep.pxPerCm <= 0 || sharp.pxPerCm <= 0 || sweep.width <= 0 || sweep.height <= 0)
    return null;
  const r = sweep.pxPerCm / sharp.pxPerCm;
  const percent = (value: number, of: number) => `${(value / of) * 100}%`;
  return {
    left: percent(sweep.baseX - sharp.baseX * r, sweep.width),
    top: percent(sweep.baseY - sharp.baseY * r, sweep.height),
    width: percent(sharp.width * r, sweep.width),
    height: percent(sharp.height * r, sweep.height),
  };
}
