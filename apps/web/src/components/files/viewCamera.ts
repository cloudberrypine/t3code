/**
 * Polyzonia: the previews' camera, the game's feel (src/app/app_ui.h, app_zoom and
 * app_sample_mouse_pan in app_ui.c, app_camera_ease in app_owner.c), shared by the L-system view
 * and the mesh preview. CSS pixels, from the panel's middle.
 */

/** Each wheel notch multiplies the target zoom by 1 plus or minus this (APP_WHEEL_ZOOM_STEP). */
const WHEEL_ZOOM_STEP = 0.075;
/** The zoom keeps this of its distance to the target every 1/60 s (APP_ZOOM_KEEP). */
const ZOOM_KEEP = 0.723;
/** Each drag sample keeps this of the last speed (APP_MOUSE_SPEED_KEEP). */
const MOUSE_SPEED_KEEP = 0.6;
/** After the release the pan keeps this of its speed every 1/60 s (APP_MOUSE_SETTLE_KEEP). */
const MOUSE_SETTLE_KEEP = 0.9;
/** A glide this slow, CSS pixels a 1/60 s, has stopped (the game's 0.1). */
const STOPPED = 0.1;

/**
 * The zoom over the subject framed whole: its scale (1 shows the subject as the panel fits it) and
 * how far the zoomed picture moved, CSS pixels. A gesture changes it at once.
 */
export interface Zoom {
  readonly scale: number;
  readonly x: number;
  readonly y: number;
}

export const WHOLE: Zoom = { scale: 1, x: 0, y: 0 };

/** The camera's room: half the panel, CSS pixels, and its farthest and closest scale. */
export interface CameraLimits {
  readonly half: { readonly width: number; readonly height: number };
  readonly minScale: number;
  readonly maxScale: number;
}

const clampScale = (scale: number, limits: CameraLimits) =>
  Math.min(Math.max(scale, limits.minScale), Math.max(limits.maxScale, limits.minScale));

/**
 * `zoom` scaled by `factor` about `at` (CSS pixels from the panel's middle), the point there
 * kept still, and kept so the panel's middle stays on the zoomed subject.
 */
export function zoomAbout(
  zoom: Zoom,
  at: { readonly x: number; readonly y: number },
  factor: number,
  limits: CameraLimits,
): Zoom {
  const scale = clampScale(zoom.scale * factor, limits);
  const f = scale / zoom.scale;
  return held({ scale, x: at.x - (at.x - zoom.x) * f, y: at.y - (at.y - zoom.y) * f }, limits);
}

/** `zoom` moved by a drag, CSS pixels. */
export function panBy(zoom: Zoom, dx: number, dy: number, limits: CameraLimits): Zoom {
  return held({ ...zoom, x: zoom.x + dx, y: zoom.y + dy }, limits);
}

function held(zoom: Zoom, { half }: CameraLimits): Zoom {
  const clamp = (value: number, limit: number) => Math.min(Math.max(value, -limit), limit);
  return {
    scale: zoom.scale,
    x: clamp(zoom.x, half.width * zoom.scale),
    y: clamp(zoom.y, half.height * zoom.scale),
  };
}

type Point = { readonly x: number; readonly y: number };

export interface Camera {
  /** The zoom on screen. */
  readonly shown: Zoom;
  /** The scale the zoom eases to. */
  readonly target: number;
  /** The point the zoom keeps still, CSS pixels from the panel's middle. */
  readonly anchor: Point;
  /** The pan's speed, CSS pixels a 1/60 s. */
  readonly speed: Point;
  /** While a drag holds: the pointer now and where the last sample took it, client pixels. */
  readonly drag: { readonly pointer: Point; readonly sampled: Point } | null;
}

export const STILL: Camera = {
  shown: WHOLE,
  target: 1,
  anchor: { x: 0, y: 0 },
  speed: { x: 0, y: 0 },
  drag: null,
};

const mix = (a: number, b: number, t: number) => a + (b - a) * t;

/** A wheel's turn at `at`: the target zoom times `factor`, eased to about that point. */
export function zoomTowards(
  camera: Camera,
  at: Point,
  factor: number,
  limits: CameraLimits,
): Camera {
  return { ...camera, target: clampScale(camera.target * factor, limits), anchor: at };
}

/**
 * The factor a wheel event asks: a notch (100 pixels, 3 lines) is 1 plus or minus
 * WHEEL_ZOOM_STEP, as the game's. A trackpad's pinch (a wheel with Ctrl held) is the browser's own
 * scale for its delta, e^(-delta/100), eased the same way.
 */
export function wheelFactor(event: {
  readonly deltaY: number;
  readonly deltaMode: number;
  readonly ctrlKey: boolean;
}) {
  if (event.ctrlKey) return Math.exp(-event.deltaY / 100);
  const notches = -event.deltaY / (event.deltaMode === 1 ? 3 : event.deltaMode === 2 ? 1 : 100);
  return Math.min(Math.max(1 + notches * WHEEL_ZOOM_STEP, 0.25), 4);
}

export const dragStart = (camera: Camera, pointer: Point): Camera => ({
  ...camera,
  speed: { x: 0, y: 0 },
  drag: { pointer, sampled: pointer },
});

/** The pointer moved: the next frame's sample takes it. */
export const dragTo = (camera: Camera, pointer: Point): Camera =>
  camera.drag ? { ...camera, drag: { ...camera.drag, pointer } } : camera;

/** One drag sample: the speed filtered toward the pointer's move, and the picture panned by it. */
function sample(camera: Camera, limits: CameraLimits): Camera {
  if (!camera.drag) return camera;
  const { pointer, sampled } = camera.drag;
  const speed = {
    x: mix(pointer.x - sampled.x, camera.speed.x, MOUSE_SPEED_KEEP),
    y: mix(pointer.y - sampled.y, camera.speed.y, MOUSE_SPEED_KEEP),
  };
  return {
    ...camera,
    shown: panBy(camera.shown, speed.x, speed.y, limits),
    speed,
    drag: { pointer, sampled: pointer },
  };
}

/** The release: a last sample, then the glide. */
export const dragEnd = (camera: Camera, limits: CameraLimits): Camera =>
  camera.drag ? { ...sample(camera, limits), drag: null } : camera;

/** The gesture was cancelled: the drag lets go where it is, with no glide. */
export const dragCancel = (camera: Camera): Camera => ({
  ...camera,
  speed: { x: 0, y: 0 },
  drag: null,
});

/** Everything stops where it is shown: the view holds still while something in it is edited. */
export const stopCamera = (camera: Camera): Camera => ({
  ...camera,
  target: camera.shown.scale,
  speed: { x: 0, y: 0 },
  drag: null,
});

/** Two fingers moved: the zoom and the pan follow them at once, nothing left to ease. */
export const pinchTo = (camera: Camera, shown: Zoom): Camera => ({
  ...camera,
  shown,
  target: shown.scale,
  speed: { x: 0, y: 0 },
  drag: null,
});

const gliding = (speed: Point) => Math.max(Math.abs(speed.x), Math.abs(speed.y)) > STOPPED;

/** Whether a frame would change it: a drag, a glide or a zoom not yet at its target. */
export const cameraMoving = (camera: Camera) =>
  camera.drag !== null || gliding(camera.speed) || camera.shown.scale !== camera.target;

/** The camera `dt` seconds on: the drag sampled or the glide decayed, then the zoom eased. */
export function stepCamera(camera: Camera, dt: number, limits: CameraLimits): Camera {
  // The limits may have closed in on the target (a new frame): it eases to the nearest held one.
  let next = { ...camera, target: clampScale(camera.target, limits) };
  if (next.drag) next = sample(next, limits);
  else if (gliding(next.speed)) {
    const keep = MOUSE_SETTLE_KEEP ** (dt * 60);
    const distance = (1 - keep) / (1 - MOUSE_SETTLE_KEEP);
    const speed = { x: next.speed.x * keep, y: next.speed.y * keep };
    // Stopped, the glide's last pixel or so goes at once: it ends where cameraDestination said.
    const tail = gliding(speed) ? 0 : 1 / (1 - MOUSE_SETTLE_KEEP);
    next = {
      ...next,
      shown: panBy(
        next.shown,
        next.speed.x * distance + speed.x * tail,
        next.speed.y * distance + speed.y * tail,
        limits,
      ),
      speed: gliding(speed) ? speed : { x: 0, y: 0 },
    };
  }
  if (next.shown.scale !== next.target) {
    const eased = mix(next.target, next.shown.scale, ZOOM_KEEP ** (dt * 60));
    // Close enough is there: within a thousandth of a pixel's change across the panel.
    const scale = Math.abs(eased - next.target) <= next.target * 1e-5 ? next.target : eased;
    next = {
      ...next,
      shown: zoomAbout(next.shown, next.anchor, scale / next.shown.scale, limits),
    };
  }
  return next;
}

/** Where the camera comes to rest once nothing more is done: its glide out, then its zoom. */
export function cameraDestination(camera: Camera, limits: CameraLimits): Zoom {
  let shown = camera.shown;
  if (!camera.drag && gliding(camera.speed))
    shown = panBy(
      shown,
      camera.speed.x / (1 - MOUSE_SETTLE_KEEP),
      camera.speed.y / (1 - MOUSE_SETTLE_KEEP),
      limits,
    );
  const target = clampScale(camera.target, limits);
  return shown.scale === target
    ? shown
    : zoomAbout(shown, camera.anchor, target / shown.scale, limits);
}

/** Two zooms that show the same to the eye: within half a pixel and a thousandth of scale. */
export const sameZoom = (a: Zoom, b: Zoom) =>
  Math.abs(a.x - b.x) < 0.5 && Math.abs(a.y - b.y) < 0.5 && Math.abs(a.scale / b.scale - 1) < 1e-3;
