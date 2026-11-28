import { describe, expect, it } from "vite-plus/test";

import {
  cameraDestination,
  cameraMoving,
  dragCancel,
  dragEnd,
  dragStart,
  dragTo,
  sameZoom,
  stepCamera,
  STILL,
  stopCamera,
  wheelFactor,
  WHOLE,
  zoomAbout,
  zoomTowards,
  type Camera,
} from "./viewCamera";

const limits = { half: { width: 400, height: 300 }, minScale: 1, maxScale: 64 };
const frame = 1 / 60;
/** Frames until it stops, at most `most`. */
function run(camera: Camera, dt = frame, most = 600, room = limits) {
  let next = camera;
  let frames = 0;
  while (cameraMoving(next) && frames < most) {
    next = stepCamera(next, dt, room);
    frames++;
  }
  return { camera: next, frames };
}
/** The world point (in the zoom's own units) under a point of the panel. */
const under = (camera: Camera, at: { x: number; y: number }) => ({
  x: (at.x - camera.shown.x) / camera.shown.scale,
  y: (at.y - camera.shown.y) / camera.shown.scale,
});

describe("the previews' camera", () => {
  it("zooms a notch by the game's step, easing there with the point under the pointer kept", () => {
    expect(wheelFactor({ deltaY: -100, deltaMode: 0, ctrlKey: false })).toBeCloseTo(1.075);
    expect(wheelFactor({ deltaY: 100, deltaMode: 0, ctrlKey: false })).toBeCloseTo(0.925);
    expect(wheelFactor({ deltaY: -3, deltaMode: 1, ctrlKey: false })).toBeCloseTo(1.075);
    expect(wheelFactor({ deltaY: -10, deltaMode: 0, ctrlKey: true })).toBeCloseTo(Math.exp(0.1));
    const at = { x: 120, y: -80 };
    let camera = STILL;
    for (let notch = 0; notch < 10; notch++)
      camera = zoomTowards(
        camera,
        at,
        wheelFactor({ deltaY: -100, deltaMode: 0, ctrlKey: false }),
        limits,
      );
    expect(camera.target).toBeCloseTo(1.075 ** 10);
    expect(camera.shown.scale).toBe(1);
    // One frame: the zoom keeps 0.723 of its way to go, the pointer's point still under it.
    const before = under(camera, at);
    const one = stepCamera(camera, frame, limits);
    expect(one.shown.scale).toBeCloseTo(camera.target - (camera.target - 1) * 0.723);
    expect(under(one, at).x).toBeCloseTo(before.x);
    expect(under(one, at).y).toBeCloseTo(before.y);
    // At 60 Hz it is there in about a third of a second, at 120 Hz the same in time.
    const sixty = run(camera);
    const twice = run(camera, frame / 2);
    expect(sixty.frames * frame).toBeLessThan(0.6);
    expect(sixty.camera.shown.scale).toBe(camera.target);
    expect(twice.camera.shown.scale).toBe(camera.target);
    expect(under(sixty.camera, at).x).toBeCloseTo(before.x);
    expect(sameZoom(sixty.camera.shown, twice.camera.shown)).toBe(true);
    expect(sameZoom(cameraDestination(camera, limits), sixty.camera.shown)).toBe(true);
  });

  it("keeps the zoom between the view's farthest and closest", () => {
    let camera = STILL;
    for (let notch = 0; notch < 200; notch++)
      camera = zoomTowards(camera, { x: 0, y: 0 }, 1.075, limits);
    expect(camera.target).toBe(64);
    for (let notch = 0; notch < 400; notch++)
      camera = zoomTowards(camera, { x: 0, y: 0 }, 0.925, limits);
    expect(camera.target).toBe(1);
    // The mesh preview's room: out to half the fit, and its pinch held the same.
    const mesh = { ...limits, minScale: 0.5, maxScale: 20 };
    for (let notch = 0; notch < 400; notch++)
      camera = zoomTowards(camera, { x: 0, y: 0 }, 0.925, mesh);
    expect(camera.target).toBe(0.5);
    expect(zoomAbout(WHOLE, { x: 10, y: 0 }, 100, mesh).scale).toBe(20);
    expect(zoomAbout(WHOLE, { x: 10, y: 0 }, 0.01, mesh).scale).toBe(0.5);
  });

  it("follows a drag through the game's filter and glides on after the release", () => {
    const zoomed = run(zoomTowards(STILL, { x: 0, y: 0 }, 8, limits)).camera;
    let camera = dragStart(zoomed, { x: 0, y: 0 });
    camera = dragTo(camera, { x: 30, y: 10 });
    // The first sample takes 0.4 of the move, the next frames the rest while the pointer holds.
    camera = stepCamera(camera, frame, limits);
    expect(camera.shown.x - zoomed.shown.x).toBeCloseTo(12);
    expect(camera.shown.y - zoomed.shown.y).toBeCloseTo(4);
    for (let i = 0; i < 60; i++) camera = stepCamera(camera, frame, limits);
    expect(camera.shown.x - zoomed.shown.x).toBeCloseTo(30, 1);
    // A flick: moved and let go in the same frame, it glides past, each frame 0.9 of the last.
    camera = dragTo(camera, { x: 50, y: 10 });
    camera = dragEnd(camera, limits);
    expect(camera.drag).toBeNull();
    const released = camera;
    const glide = stepCamera(released, frame, limits);
    expect(glide.speed.x).toBeCloseTo(released.speed.x * 0.9);
    // A frame of no time (a display's first) moves nothing and stops nothing.
    expect(stepCamera(released, 0, limits)).toEqual(released);
    const rest = run(released);
    expect(rest.camera.shown.x).toBeGreaterThan(released.shown.x + 50);
    // It ends where it was foreseen to, at any frame rate.
    expect(rest.camera.shown.x).toBeCloseTo(cameraDestination(released, limits).x, 6);
    expect(run(released, frame / 2).camera.shown.x).toBeCloseTo(rest.camera.shown.x, 6);
    expect(run(released, frame * 3).camera.shown.x).toBeCloseTo(rest.camera.shown.x, 6);
    expect(cameraMoving(rest.camera)).toBe(false);
  });

  it("pans no further than the panel's middle past the plant's edge", () => {
    let camera = dragStart(run(zoomTowards(STILL, { x: 0, y: 0 }, 2, limits)).camera, {
      x: 0,
      y: 0,
    });
    camera = dragTo(camera, { x: 5000, y: -5000 });
    camera = run(dragEnd(stepCamera(camera, frame, limits), limits)).camera;
    expect(camera.shown.x).toBe(400 * 2);
    expect(camera.shown.y).toBe(-300 * 2);
  });

  it("eases to the closest still held when the limits close in, and stops", () => {
    const easing = stepCamera(zoomTowards(STILL, { x: 0, y: 0 }, 4, limits), frame, limits);
    expect(easing.target).toBe(4);
    // A new frame of the plant: now 2 at the closest. The camera stops there, not at 4.
    const closer = { ...limits, maxScale: 2 };
    const { camera, frames } = run(easing, frame, 600, closer);
    expect(frames).toBeLessThan(600);
    expect(camera.shown.scale).toBe(2);
    expect(camera.target).toBe(2);
    expect(cameraDestination(easing, closer).scale).toBe(2);
  });

  it("lets a cancelled drag go where it is, and holds still for an edit", () => {
    let camera = stepCamera(
      dragTo(dragStart(STILL, { x: 0, y: 0 }), { x: 30, y: 0 }),
      frame,
      limits,
    );
    const moved = camera.shown.x;
    camera = dragCancel(dragTo(camera, { x: 90, y: 0 }));
    expect(cameraMoving(camera)).toBe(false);
    expect(camera.shown.x).toBe(moved);
    const zooming = zoomTowards(STILL, { x: 10, y: 0 }, 3, limits);
    const held = stopCamera(stepCamera(zooming, frame, limits));
    expect(cameraMoving(held)).toBe(false);
    expect(held.target).toBe(held.shown.scale);
  });
});
