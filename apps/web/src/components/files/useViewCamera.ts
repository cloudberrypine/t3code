/**
 * Polyzonia: the previews' camera in a panel (viewCamera.ts): it eases on the display's frames,
 * the panel's wheel and a trackpad's pinch zoom about the pointer, a drag pans with the game's
 * glide and two fingers pinch. The view says which presses are the camera's, so a press on
 * something it edits stays its own.
 */
import { useEffect, useRef, useState } from "react";

import {
  cameraMoving,
  dragCancel,
  dragEnd,
  dragStart,
  dragTo,
  panBy,
  pinchTo,
  stepCamera,
  STILL,
  stopCamera,
  wheelFactor,
  zoomAbout,
  zoomTowards,
  type Camera,
  type CameraLimits,
} from "./viewCamera";

type Point = { readonly x: number; readonly y: number };
type PointerAt = { readonly pointerId: number; readonly clientX: number; readonly clientY: number };

/** A point of the client, CSS pixels from the element's middle. */
function fromMiddle(element: Element, clientX: number, clientY: number): Point {
  const box = element.getBoundingClientRect();
  return { x: clientX - box.left - box.width / 2, y: clientY - box.top - box.height / 2 };
}

/**
 * The camera of `element`'s panel within `limits`. `wheel` off leaves the wheel to the page. Each
 * input counts in `inputs`, for a view that waits for the gesture to rest.
 */
export function useViewCamera(element: HTMLElement | null, limits: CameraLimits, wheel = true) {
  const [camera, setCamera] = useState<Camera>(STILL);
  const [inputs, setInputs] = useState(0);
  // While the view edits something under a pointer, its wheel zooms nothing.
  const [held, setHeld] = useState(false);
  const moving = cameraMoving(camera);
  // What the DOM's handlers and the frames read, as of the last render.
  const latest = useRef({ camera, limits });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the DOM's handlers and the frames run outside render; they read the camera and the limits of the last one.
  useEffect(() => {
    latest.current = { camera, limits };
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the camera eases on the display's frames, outside React; each frame sets it.
  useEffect(() => {
    if (!moving) return;
    let last = performance.now();
    let frameId = requestAnimationFrame(function tick(now) {
      const dt = Math.min(Math.max((now - last) / 1000, 0), 0.1);
      last = now;
      setCamera((then) => stepCamera(then, dt, latest.current.limits));
      frameId = requestAnimationFrame(tick);
    });
    return () => cancelAnimationFrame(frameId);
  }, [moving, latest]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the panel's wheel is the DOM's; a listener follows it while the panel is shown.
  useEffect(() => {
    if (!element || !wheel) return;
    // Something in the view held: its grab and its moves see one transform.
    if (held) {
      const still = (event: WheelEvent) => event.preventDefault();
      element.addEventListener("wheel", still, { passive: false });
      return () => element.removeEventListener("wheel", still);
    }
    // Not passive: a wheel over the panel zooms it and scrolls nothing else.
    const zoomed = (event: WheelEvent) => {
      event.preventDefault();
      // A trackpad's pinch comes as a wheel with Ctrl held, in smaller steps.
      const factor = wheelFactor(event);
      const at = fromMiddle(element, event.clientX, event.clientY);
      const now = latest.current.limits;
      setCamera((then) => zoomTowards(then, at, factor, now));
      setInputs((count) => count + 1);
    };
    element.addEventListener("wheel", zoomed, { passive: false });
    return () => element.removeEventListener("wheel", zoomed);
  }, [element, wheel, held, latest]);

  // The camera's pointers, client pixels: one drags, two pinch.
  const pointers = useRef(new Map<number, Point>());
  const input = (change: (then: Camera) => Camera) => {
    setCamera(change);
    setInputs((count) => count + 1);
  };

  return {
    camera,
    moving,
    inputs,
    /** Whether the camera holds this pointer. */
    holds: (pointerId: number) => pointers.current.has(pointerId),
    /** How many pointers the camera holds. */
    held: () => pointers.current.size,
    /** A press the camera takes: the first drags, a second pinches with no glide. */
    press(event: PointerAt) {
      pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
      const at = { x: event.clientX, y: event.clientY };
      const first = pointers.current.size === 1;
      input((then) => (first ? dragStart(then, at) : pinchTo(then, then.shown)));
    },
    /** A move of a pointer the camera holds, false for any other. */
    move(event: PointerAt) {
      const was = pointers.current.get(event.pointerId);
      if (!was) return false;
      const other = [...pointers.current].find(([id]) => id !== event.pointerId)?.[1];
      pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
      if (!other) {
        const at = { x: event.clientX, y: event.clientY };
        setCamera((then) => dragTo(then, at));
        return true;
      }
      if (!element) return true;
      // Two fingers: the pinch's spread zooms about their middle as it was, and the middle's
      // move pans, so the point that was between them stays between them.
      const before = Math.hypot(was.x - other.x, was.y - other.y);
      const after = Math.hypot(event.clientX - other.x, event.clientY - other.y);
      const middle = fromMiddle(element, (was.x + other.x) / 2, (was.y + other.y) / 2);
      const now = latest.current.limits;
      const dx = (event.clientX - was.x) / 2;
      const dy = (event.clientY - was.y) / 2;
      input((then) =>
        pinchTo(
          then,
          panBy(zoomAbout(then.shown, middle, before > 0 ? after / before : 1, now), dx, dy, now),
        ),
      );
      return true;
    },
    /**
     * A release of a pointer the camera holds, false for any other. A `still` one is a click,
     * let go where the camera last took it, so it moves nothing. A `cancel` one glides nowhere.
     */
    release(event: PointerAt, how: "move" | "still" | "cancel" = "move") {
      const was = pointers.current.get(event.pointerId);
      if (!was || !pointers.current.delete(event.pointerId)) return false;
      const left = [...pointers.current.values()][0];
      const at = how === "still" ? was : { x: event.clientX, y: event.clientY };
      const now = latest.current.limits;
      // The last pointer let go glides on. One left of a pinch drags from where it is.
      input((then) =>
        left
          ? dragStart(then, left)
          : how === "cancel"
            ? dragCancel(then)
            : dragEnd(dragTo(then, at), now),
      );
      return true;
    },
    /**
     * Holds the view still, its zoom and glide stopped where they are shown, while something in
     * it is dragged. `hold(false)` lets the wheel zoom again.
     */
    hold(still = true) {
      setHeld(still);
      if (!still) return;
      pointers.current.clear();
      setCamera(stopCamera);
    },
    /** The zoom's target times `factor` about the panel's middle, eased, as a button asks. */
    zoomBy(factor: number) {
      const now = latest.current.limits;
      input((then) => zoomTowards(then, { x: 0, y: 0 }, factor, now));
    },
    /** The subject whole again, at once. */
    reset() {
      pointers.current.clear();
      setCamera(STILL);
    },
  };
}
