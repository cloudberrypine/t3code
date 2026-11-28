/**
 * Polyzonia: the L-system view's picture geometry. Each generation is drawn alone, framed on
 * itself, so the view lays them in one window of the world, in cm from the plant's base, to keep
 * the plant's scale as the slider steps.
 */
import type { PolyzoniaPlantPicture } from "@t3tools/contracts";

type Framed = Pick<PolyzoniaPlantPicture, "width" | "height" | "pxPerCm" | "baseX" | "baseY"> & {
  readonly view?: PolyzoniaPlantPicture["view"];
};

/** A window of the world, cm from the plant's base, y down. */
export interface Extent {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

/** Sizes step by this, so a panel being resized asks again only once it has grown a step. */
const STEP = 64;
/**
 * The longest side the view asks for. The engine's drawing time grows with the pixels (about
 * 45 ms at 1536 for Cecropia at generation 60, 245 ms at 3072), and past this a picture would
 * miss the view's 200 ms.
 */
export const MAX_DRAW_SIZE = 2048;

/** The part of the world a picture shows, or null for one with no scale. */
export function extentOf(picture: Framed): Extent | null {
  const view = picture.view;
  // A window drawn says where it is, to the engine's precision.
  if (view && view.width > 0 && view.height > 0)
    return {
      left: view.x - view.width / 2,
      top: view.y - view.height / 2,
      right: view.x + view.width / 2,
      bottom: view.y + view.height / 2,
    };
  if (picture.pxPerCm <= 0 || picture.width <= 0 || picture.height <= 0) return null;
  const cm = (px: number) => px / picture.pxPerCm;
  return {
    left: -cm(picture.baseX),
    top: -cm(picture.baseY),
    right: cm(picture.width - picture.baseX),
    bottom: cm(picture.height - picture.baseY),
  };
}

export function unionExtent(a: Extent | null, b: Extent | null): Extent | null {
  if (!a || !b) return a ?? b;
  return {
    left: Math.min(a.left, b.left),
    top: Math.min(a.top, b.top),
    right: Math.max(a.right, b.right),
    bottom: Math.max(a.bottom, b.bottom),
  };
}

/** The window as large as the panel holds it, its shape kept, in CSS pixels. */
export function fitExtent(
  area: { readonly width: number; readonly height: number },
  extent: Extent,
): { width: number; height: number } | null {
  const width = extent.right - extent.left;
  const height = extent.bottom - extent.top;
  if (width <= 0 || height <= 0 || area.width <= 0 || area.height <= 0) return null;
  const scale = Math.min(area.width / width, area.height / height);
  return { width: width * scale, height: height * scale };
}

/**
 * The longer side to draw a generation at: the window as the panel shows it, in device pixels. A
 * generation lies within the window, so it gets at least a device pixel for each the panel shows
 * of it. With no window yet, the panel's own longer side.
 */
export function drawSize(
  area: { readonly width: number; readonly height: number },
  extent: Extent | null,
  devicePixelRatio: number,
): number | null {
  const fit = extent ? fitExtent(area, extent) : area;
  if (!fit || fit.width <= 0 || fit.height <= 0) return null;
  const wanted = Math.ceil((Math.max(fit.width, fit.height) * devicePixelRatio) / STEP) * STEP;
  return Math.min(Math.max(wanted, STEP), MAX_DRAW_SIZE);
}

/**
 * The zoom over the whole plant: its scale (1 shows the window the panel fits) and how far the
 * zoomed picture moved, CSS pixels. A gesture changes it at once, with no engine call.
 */
export interface Zoom {
  readonly scale: number;
  readonly x: number;
  readonly y: number;
}

export const WHOLE: Zoom = { scale: 1, x: 0, y: 0 };
/** The closest zoom: a window of a few cm across the panel. */
export const MAX_SCALE = 512;

/**
 * `zoom` scaled by `factor` about `at` (CSS pixels from the panel's middle), the point there
 * kept still, and kept so the panel's middle stays on the zoomed window.
 */
export function zoomAbout(
  zoom: Zoom,
  at: { readonly x: number; readonly y: number },
  factor: number,
  half: { readonly width: number; readonly height: number },
): Zoom {
  const scale = Math.min(Math.max(zoom.scale * factor, 1), MAX_SCALE);
  const f = scale / zoom.scale;
  return held({ scale, x: at.x - (at.x - zoom.x) * f, y: at.y - (at.y - zoom.y) * f }, half);
}

/** `zoom` moved by a drag, CSS pixels. */
export function panBy(
  zoom: Zoom,
  dx: number,
  dy: number,
  half: { readonly width: number; readonly height: number },
): Zoom {
  return held({ ...zoom, x: zoom.x + dx, y: zoom.y + dy }, half);
}

function held(zoom: Zoom, half: { readonly width: number; readonly height: number }): Zoom {
  const clamp = (value: number, limit: number) => Math.min(Math.max(value, -limit), limit);
  return {
    scale: zoom.scale,
    x: clamp(zoom.x, half.width * zoom.scale),
    y: clamp(zoom.y, half.height * zoom.scale),
  };
}

/** The panel's room, the world's window it fits and the zoom over it. */
export interface Layout {
  readonly area: { readonly width: number; readonly height: number };
  readonly frame: Extent;
  readonly zoom: Zoom;
}

/** The CSS pixels a cm at no zoom: the window as large as the panel holds it. */
function fitScale(layout: Layout) {
  const width = layout.frame.right - layout.frame.left;
  const height = layout.frame.bottom - layout.frame.top;
  if (width <= 0 || height <= 0 || layout.area.width <= 0 || layout.area.height <= 0) return 0;
  return Math.min(layout.area.width / width, layout.area.height / height);
}

/** Where a part of the world shows in the panel, CSS pixels from its top left. */
export function screenRect(layout: Layout, extent: Extent) {
  const s = fitScale(layout) * layout.zoom.scale;
  if (s <= 0) return null;
  const middleX = (layout.frame.left + layout.frame.right) / 2;
  const middleY = (layout.frame.top + layout.frame.bottom) / 2;
  return {
    left: layout.area.width / 2 + layout.zoom.x + (extent.left - middleX) * s,
    top: layout.area.height / 2 + layout.zoom.y + (extent.top - middleY) * s,
    width: (extent.right - extent.left) * s,
    height: (extent.bottom - extent.top) * s,
  };
}

/** The part of the world the panel shows, cm from the plant's base. */
export function visibleWindow(layout: Layout): Extent | null {
  const s = fitScale(layout) * layout.zoom.scale;
  if (s <= 0) return null;
  const x = (layout.frame.left + layout.frame.right) / 2 - layout.zoom.x / s;
  const y = (layout.frame.top + layout.frame.bottom) / 2 - layout.zoom.y / s;
  const halfWidth = layout.area.width / 2 / s;
  const halfHeight = layout.area.height / 2 / s;
  return { left: x - halfWidth, top: y - halfHeight, right: x + halfWidth, bottom: y + halfHeight };
}

/**
 * What to ask the engine for the panel's window, sharp: the window's middle and width (the
 * engine's window takes its shape, `aspect` as width over height, from the whole plant's frame,
 * so it is widened to cover the panel's), and its picture's longer side at the panel's device
 * pixels. Null when the window is the whole plant's.
 */
export function viewRequest(
  layout: Layout,
  aspect: number,
  devicePixelRatio: number,
): { readonly view: { x: number; y: number; width: number }; readonly size: number } | null {
  const visible = visibleWindow(layout);
  const s = fitScale(layout) * layout.zoom.scale;
  if (!visible || s <= 0 || aspect <= 0 || layout.zoom.scale <= 1) return null;
  const round = (value: number) => Math.round(value * 1000) / 1000;
  const width = Math.min(
    Math.max(visible.right - visible.left, (visible.bottom - visible.top) * aspect, 1),
    10_000,
  );
  const wide = width * s * devicePixelRatio;
  const wanted = Math.ceil(Math.max(wide, wide / aspect) / STEP) * STEP;
  return {
    view: {
      x: round((visible.left + visible.right) / 2),
      y: round((visible.top + visible.bottom) / 2),
      width: round(width),
    },
    size: Math.min(Math.max(wanted, STEP), MAX_DRAW_SIZE),
  };
}
