/**
 * Polyzonia: the L-system view's picture geometry. A sweep's small picture fitted to the panel,
 * the size its generation's sharp picture is asked at, and where that one lies over the sweep's.
 */
import type { PolyzoniaPlantPicture } from "@t3tools/contracts";

type Framed = Pick<PolyzoniaPlantPicture, "width" | "height" | "pxPerCm" | "baseX" | "baseY">;

/** The engine's margin round what a picture frames, each side of its longest extent. */
const FRAME_MARGIN = 0.04;
/** Room over the estimate, as a sharp picture's frame is known only once drawn. */
const HEADROOM = 1.1;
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
 * The longer side to draw the generation alone at, so it has a device pixel for each the panel
 * shows of it: its frame from its bounds, as the engine frames one picture. Null when the sweep's
 * picture is already as sharp as the panel shows it.
 */
export function sharpSize(
  picture: Framed & Pick<PolyzoniaPlantPicture, "bounds">,
  fit: { readonly width: number; readonly height: number; readonly scale: number },
  devicePixelRatio: number,
): number | null {
  const devicePerPixel = fit.scale * devicePixelRatio;
  if (picture.pxPerCm <= 0 || devicePerPixel <= 1.05) return null;
  const { left, right, height } = picture.bounds;
  const frameCm = Math.max(right - left, height, 10) * (1 + 2 * FRAME_MARGIN) * HEADROOM;
  const panel = Math.ceil(Math.max(fit.width, fit.height) * devicePixelRatio);
  const wanted = Math.ceil((devicePerPixel * picture.pxPerCm * frameCm) / STEP) * STEP;
  return Math.max(16, Math.min(wanted, Math.ceil(panel / STEP) * STEP, MAX_SIZE));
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
