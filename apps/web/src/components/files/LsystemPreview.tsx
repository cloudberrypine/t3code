/**
 * Polyzonia: the L-system view. A data/lsystems file grown by its checkout's engine as shown,
 * unsaved edits included: the generation the slider is on, drawn alone at the panel's device
 * pixels, again on each edit and slider step. Pictures are kept by text, plant, seed and
 * generation, and the slider's neighbours are drawn behind the one shown. The rules edit in place.
 */
import { useGT } from "gt-react";
import type { PolyzoniaPlantPicture } from "@t3tools/contracts";
import { useEffect, useRef, useState } from "react";
import {
  isLsystemTextProblem,
  lsystemErrorField,
  withLsystemRules,
  withLsystemText,
  lsystemFields,
  lsystemMeshText,
  withLsystemMeshText,
  withLsystemValues,
  type LsystemField,
} from "@t3tools/client-runtime/polyzonia-lsystem";
import { parsePolyzoniaMesh } from "@t3tools/client-runtime/polyzonia-mesh";
import type { MeshSourcePath } from "@t3tools/client-runtime/polyzonia-mesh-source";

import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";

import {
  expectedOnDisk,
  isDirty,
  keepEditing,
  reloadFromDisk,
  saveRefused,
  savedEdit,
  showEdit,
  textToSave,
} from "./editSession";
import type { LsystemInfo, PlantGrowth, PlantGrowthRequest } from "./lsystemFileActions";
import { useLsystemEditSession } from "./lsystemEditSession";
import { MeshConflictBanner } from "./MeshEditControls";
import {
  errorContextFor,
  FieldGrid,
  MeshStrip,
  type FieldActions,
  fieldAt,
  Group,
  LsystemFields,
  samePath,
  type FieldsContext,
} from "./LsystemFields";
import type { MeshSaveOutcome } from "./meshFileActions";
import { PolyzoniaMeshPreview, type MeshEditorBinding } from "./PolyzoniaMeshPreview";
import {
  drawSize,
  extentOf,
  MAX_SCALE,
  panBy,
  screenRect,
  unionExtent,
  viewRequest,
  visibleWindow,
  WHOLE,
  zoomAbout,
  type Zoom,
} from "./plantPicture";
import { observeResize } from "~/lib/observeResize";
import {
  cameraDestination,
  cameraMoving,
  CLOSEST_CM,
  dragEnd,
  dragStart,
  dragTo,
  pinchTo,
  sameZoom,
  stepCamera,
  STILL,
  wheelFactor,
  zoomTowards,
  type Camera,
  type CameraLimits,
} from "./plantCamera";

/** What the file preview hands the L-system view so it can edit, save and grow the file. */
export interface LsystemEditorBinding {
  readonly sessionKey: string;
  readonly path: string;
  /** The file's text as the file view last read it. */
  readonly contents: string;
  readonly canSave: boolean;
  /** Writes the file, only while it still holds `expected`. */
  readonly save: (contents: string, expected: string) => Promise<MeshSaveOutcome>;
  /** The plants that grow the file, from its checkout. */
  readonly info: () => Promise<LsystemInfo>;
  /** Draws one generation of `request.draft`, the file's text with the view's edits. */
  readonly grow: (request: PlantGrowthRequest, signal: AbortSignal) => Promise<PlantGrowth>;
  readonly onDirtyChange?: (dirty: boolean) => void;
  /** Opens a file of the workspace in the Files panel, by its path there. */
  readonly openFile?: (relativePath: string) => void;
}

/** The slider's end when the file names no limit. */
const DEFAULT_GENERATIONS = 30;
/** The engine grows 400 generations at most: 0 to 399. */
const MAX_GENERATIONS = 399;
const NO_HOST = "";
/** Edits this close together grow once, after the last. */
const TYPING_MS = 100;
/** The slider's neighbours drawn behind the generation shown, each side. */
const NEIGHBOURS = 3;
/** Pictures kept, about 250 KB each at 1536 px. */
const KEPT = 96;
/** Zoomed windows kept, so zooming back and forth draws nothing again. */
const KEPT_VIEWS = 16;
/** A zoom or a drag rests this long before its window is drawn sharp. */
const REST_MS = 80;

/** A generation drawn, kept by text, plant, seed and generation. */
interface Drawn {
  readonly draft: string;
  readonly size: number;
  /** The CLI that drew it: pictures of another are let go. */
  readonly engine: string;
  /** From the ask to the answer, in this view. */
  readonly ms: number;
  readonly warning: string | undefined;
  readonly picture: PolyzoniaPlantPicture;
}

/** A growth that did not draw, kept so it is not asked again until the text changes. */
type Refused = Exclude<PlantGrowth, { readonly status: "rendered" }>;

interface Job {
  readonly key: string;
  readonly size: number;
  readonly request: PlantGrowthRequest;
}

/** `ask`'s answer, an error as a growth's, and how long it took. */
async function timed(ask: () => Promise<PlantGrowth>): Promise<readonly [PlantGrowth, number]> {
  const asked = performance.now();
  const result = await ask().catch((cause: unknown): PlantGrowth => ({
    status: "error",
    reason: String(cause),
  }));
  return [result, performance.now() - asked];
}

type Kept = {
  /** The generations drawn whole, and the zoomed windows drawn. */
  readonly drawn: ReadonlyMap<string, Drawn>;
  readonly views: ReadonlyMap<string, Drawn>;
  readonly refused: ReadonlyMap<string, Refused>;
  readonly engine: string | null;
};

/** The newest `most` of `map` once `key` is set to `value`. */
function newest<T>(map: ReadonlyMap<string, T>, key: string, value: T, most: number) {
  const next = new Map(map);
  next.delete(key);
  next.set(key, value);
  for (const old of next.keys()) {
    if (next.size <= most) break;
    next.delete(old);
  }
  return next;
}

/** What is kept once `job` answered `result`: the newest pictures, `KEPT` at most. */
function keep(then: Kept, job: Job, result: PlantGrowth, ms: number): Kept {
  if (result.status !== "rendered") {
    const refused = new Map(then.refused);
    refused.set(job.key, result);
    return { ...then, refused };
  }
  // The checkout's CLI changed: its earlier pictures are let go.
  const same = then.engine === result.engine;
  const drawn: ReadonlyMap<string, Drawn> = same ? then.drawn : new Map();
  const views: ReadonlyMap<string, Drawn> = same ? then.views : new Map();
  const picture: Drawn = {
    draft: job.request.draft,
    size: job.size,
    engine: result.engine,
    ms,
    warning: result.warning,
    picture: result.picture,
  };
  const refused = new Map(then.refused);
  refused.delete(job.key);
  return job.request.view
    ? { drawn, views: newest(views, job.key, picture, KEPT_VIEWS), refused, engine: result.engine }
    : { drawn: newest(drawn, job.key, picture, KEPT), views, refused, engine: result.engine };
}

/** A point in `element`, CSS pixels from its middle, and half its size. */
function fromMiddle(element: Element, clientX: number, clientY: number) {
  const box = element.getBoundingClientRect();
  return {
    at: { x: clientX - box.left - box.width / 2, y: clientY - box.top - box.height / 2 },
    half: { width: box.width / 2, height: box.height / 2 },
  };
}

/** The mesh open in the mesh editor, by its branch type's name and its place there. */
function meshTitle(branchTypes: readonly LsystemField[], path: MeshSourcePath) {
  const branch = typeof path[1] === "number" ? branchTypes[path[1]] : undefined;
  const place = path
    .slice(2)
    .filter((step) => step !== "mesh")
    .map((step) => (typeof step === "number" ? `${step + 1}` : step))
    .join(" ");
  return `${(branch && branchName(branch)) || path.slice(0, 2).join(" ")}, ${place}`;
}

/** A branch type's `name`, or "" for none. */
function branchName(branch: LsystemField) {
  const name = fieldAt(branch, "name");
  return name?.kind === "value" && typeof name.value === "string" ? name.value : "";
}

const wholeNumber = (text: string, max: number) => {
  if (!/^\d{1,10}$/.test(text.trim())) return null;
  const value = Number(text);
  return value <= max ? value : null;
};

export function LsystemPreview({ editor }: { editor: LsystemEditorBinding }) {
  const gt = useGT();
  const { state, update } = useLsystemEditSession(editor.sessionKey, editor.path, editor.contents);
  const [info, setInfo] = useState<LsystemInfo | null>(null);
  const [species, setSpecies] = useState<string | null>(null);
  const [host, setHost] = useState(NO_HOST);
  const base = state?.base;
  const [seedText, setSeedText] = useState(() =>
    String(base?.previewSeed && base.previewSeed > 0 ? base.previewSeed : 1),
  );
  const [generationsText, setGenerationsText] = useState(() =>
    String(
      base?.maxGeneration && base.maxGeneration > 0 ? base.maxGeneration : DEFAULT_GENERATIONS,
    ),
  );
  // The panel's room for the picture, CSS pixels.
  const [area, setArea] = useState<{ width: number; height: number } | null>(null);
  // The display's pixels a CSS pixel, followed as the window moves to another display.
  const [ratio, setRatio] = useState(() => globalThis.devicePixelRatio || 1);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the display's pixel ratio lives outside React; a media query says when it changes.
  useEffect(() => {
    const query = globalThis.matchMedia?.(`(resolution: ${ratio}dppx)`);
    if (!query) return;
    const changed = () => setRatio(globalThis.devicePixelRatio || 1);
    query.addEventListener("change", changed);
    return () => query.removeEventListener("change", changed);
  }, [ratio]);
  // The picture's panel, once laid out: its size is followed, and its wheel zooms.
  const [areaElement, areaRef] = useState<HTMLDivElement | null>(null);
  // The generation the slider is on, null for the file's preview generation.
  const [shown, setShown] = useState<number | null>(null);
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState<{ text: string; error: boolean } | null>(null);
  // The inline mesh open in the mesh editor, and whether it holds edits not yet in the draft.
  const [meshOpen, setMeshOpen] = useState<MeshSourcePath | null>(null);
  const [meshDirty, setMeshDirty] = useState(false);
  const dirty = state !== null && (isDirty(state) || meshDirty);
  const { onDirtyChange } = editor;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the file tab's unsaved marker lives in the parent panel's state, outside this view; the parent ignores a repeat.
  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);

  const { info: readInfo, grow } = editor;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the plants come from the server, once a file.
  useEffect(() => {
    let live = true;
    // Once a file, keyed by it: a new binding for the same file asks nothing again.
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- keyed by the file, not by the binding's identity.
    void readInfo().then((result) => {
      if (live) setInfo(result);
    });
    return () => {
      live = false;
    };
  }, [editor.sessionKey]);

  const ready = info?.status === "ready" ? info : null;
  const plant = species !== null && ready?.species.includes(species) ? species : ready?.species[0];
  const seed = wholeNumber(seedText, 2 ** 31 - 1);
  const generations = wholeNumber(generationsText, MAX_GENERATIONS);
  // The text as shown: the file with the edits written in, as a save would write it.
  const draft = state && (textToSave(state) ?? state.source.text);

  // The text grown: the one shown, once the edits pause. An edit after a pause grows at once.
  const [settled, setSettled] = useState(draft);
  const lastEdit = useRef(Number.NEGATIVE_INFINITY);
  if (settled === null && draft !== null) setSettled(draft);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- edits pause in time, outside React; a timer says when.
  useEffect(() => {
    if (draft === null || draft === settled) return;
    const now = performance.now();
    const paused = now - lastEdit.current >= TYPING_MS;
    lastEdit.current = now;
    if (paused) {
      setSettled(draft);
      return;
    }
    const timer = setTimeout(() => setSettled(draft), TYPING_MS);
    return () => clearTimeout(timer);
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- keyed by the text shown; the one grown follows it.
  }, [draft]);

  // What a growth asks but its generation, size and text.
  const settings =
    plant !== undefined && seed !== null && generations !== null
      ? { species: plant, seed, ...(host !== NO_HOST ? { host } : {}) }
      : null;
  const keyOf = (text: string, generation: number) =>
    settings &&
    JSON.stringify([text, settings.species, settings.host ?? "", settings.seed, generation]);

  // The pictures drawn, oldest first, the growths refused, and the CLI that drew them.
  const [kept, setKept] = useState<Kept>(() => ({
    drawn: new Map(),
    views: new Map(),
    refused: new Map(),
    engine: null,
  }));

  const preview = state?.base.previewGeneration ?? null;
  const last = generations ?? 0;
  const generation = Math.min(shown ?? (preview !== null && preview > 0 ? preview : last), last);
  const shownKey = settled !== null ? keyOf(settled, generation) : null;
  const hit = shownKey !== null ? kept.drawn.get(shownKey) : undefined;
  // The picture on screen: the generation shown once drawn, the last one until then.
  const [held, setHeld] = useState<Drawn | null>(null);
  if (hit && hit !== held) setHeld(hit);
  const onScreen = hit ?? held;

  // The window of the world the pictures lie in: the slider's last generation's, so the plant
  // keeps its scale as the slider steps, with the picture on screen's added. Kept while a new
  // text's last generation is drawn.
  const lastKey = settled !== null ? keyOf(settled, last) : null;
  const lastDrawn = lastKey !== null ? kept.drawn.get(lastKey) : undefined;
  const plantWindow = lastDrawn ? extentOf(lastDrawn.picture) : null;
  const frameKey = settings ? JSON.stringify([settings, last]) : null;
  const [heldWindow, setHeldWindow] = useState<{ key: string; from: Drawn } | null>(null);
  if (lastDrawn && frameKey !== null && heldWindow?.from !== lastDrawn)
    setHeldWindow({ key: frameKey, from: lastDrawn });
  const frame = unionExtent(
    plantWindow ??
      (heldWindow && heldWindow.key === frameKey ? extentOf(heldWindow.from.picture) : null),
    onScreen ? extentOf(onScreen.picture) : null,
  );
  const size = area ? drawSize(area, frame, ratio) : null;

  const job = (generationAsked: number): Job | null => {
    const key = settled !== null ? keyOf(settled, generationAsked) : null;
    if (key === null || settled === null || !settings || size === null) return null;
    return {
      key,
      size,
      request: { ...settings, generation: generationAsked, size, draft: settled },
    };
  };
  const shownJob = job(generation);
  const shownRefused = shownKey !== null ? kept.refused.get(shownKey) : undefined;
  // Behind the generation shown: the slider's last (its window), then its neighbours. Never
  // for a text that does not grow.
  const behind: Job[] = [];
  if (shownJob && !shownRefused)
    for (const next of [
      last,
      ...Array.from(
        { length: NEIGHBOURS * 2 },
        (_, i) => generation + (i % 2 ? 1 : -1) * (Math.floor(i / 2) + 1),
      ),
    ]) {
      const queued = next >= 0 && next <= last && next !== generation ? job(next) : null;
      if (queued) behind.push(queued);
    }
  // The camera, the game's (plantCamera.ts): the picture moves at once every frame, and where the
  // camera comes to rest is drawn sharp REST_MS after the last input, over the whole plant.
  const [camera, setCamera] = useState<Camera>(STILL);
  const zoom = camera.shown;
  const [rested, setRested] = useState<Zoom>(WHOLE);
  const [inputs, setInputs] = useState(0);
  const wholeWindow = area && frame ? visibleWindow({ area, frame, zoom: WHOLE }) : null;
  const limits: CameraLimits = {
    half: { width: (area?.width ?? 0) / 2, height: (area?.height ?? 0) / 2 },
    // The closest: a window CLOSEST_CM across.
    maxScale: wholeWindow
      ? Math.min(Math.max((wholeWindow.right - wholeWindow.left) / CLOSEST_CM, 1), MAX_SCALE)
      : 1,
  };
  const moving = cameraMoving(camera);
  // What the gestures' handlers and timers read, as of the last render.
  const latest = useRef({ camera, limits });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the DOM's handlers and timers run outside render; they read the camera of the last one.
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
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a gesture rests in time, outside React; a timer says when.
  useEffect(() => {
    if (inputs === 0) return;
    const timer = setTimeout(() => {
      const now = latest.current;
      // A drag held rests once it is let go: the release is an input.
      if (now.camera.drag) return;
      const to = cameraDestination(now.camera, now.limits);
      setRested((then) => (sameZoom(then, to) ? then : to));
    }, REST_MS);
    return () => clearTimeout(timer);
  }, [inputs, latest]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the camera stopped where it was not foreseen (a clamp): that window, once.
  useEffect(() => {
    if (moving) return;
    const at = latest.current.camera.shown;
    setRested((then) => (sameZoom(then, at) ? then : at));
  }, [moving, latest]);
  const layout = area && frame ? { area, frame, zoom } : null;
  // The window's shape follows the whole plant's frame at this generation.
  const asked =
    area && frame && hit && settled !== null && settings && shownKey !== null
      ? viewRequest({ area, frame, zoom: rested }, hit.picture.width / hit.picture.height, ratio)
      : null;
  const viewJob: Job | null =
    asked && shownKey !== null && settled !== null && settings
      ? {
          key: `${shownKey}\nview ${asked.view.x},${asked.view.y},${asked.view.width}`,
          size: asked.size,
          request: { ...settings, generation, size: asked.size, draft: settled, view: asked.view },
        }
      : null;
  const viewHit = viewJob ? kept.views.get(viewJob.key) : undefined;
  // The window on screen: the one asked once drawn, the last one of this generation until then.
  const [heldView, setHeldView] = useState<{ key: string; drawn: Drawn } | null>(null);
  if (viewHit && shownKey !== null && heldView?.drawn !== viewHit)
    setHeldView({ key: shownKey, drawn: viewHit });
  const zoomed =
    zoom.scale > 1 ? (viewHit ?? (heldView?.key === shownKey ? heldView.drawn : null)) : null;

  const missing = (wanted: Job) => {
    const have = (wanted.request.view ? kept.views : kept.drawn).get(wanted.key);
    return !(have && have.size >= wanted.size) && !kept.refused.has(wanted.key);
  };

  // One growth at a time, so a fast edit or drag never queues work: the newest wish runs next.
  // The one shown first. One drawn behind it is stopped for it.
  const running = useRef<{
    readonly key: string;
    readonly size: number;
    readonly behind: boolean;
    readonly stop: AbortController;
  } | null>(null);
  const nextJob =
    shownJob && missing(shownJob)
      ? shownJob
      : viewJob && missing(viewJob)
        ? viewJob
        : behind.find(missing);
  const nextBehind = nextJob !== shownJob && nextJob !== viewJob;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a growth is a server call; its picture arrives after this render.
  useEffect(() => {
    const now = running.current;
    if (!nextJob) return;
    if (now) {
      if (now.key === nextJob.key && now.size >= nextJob.size) return;
      if (!now.behind || nextBehind) return;
      now.stop.abort();
      running.current = null;
    }
    const stop = new AbortController();
    const job = nextJob;
    running.current = { key: job.key, size: job.size, behind: nextBehind, stop };
    void timed(() => grow(job.request, stop.signal)).then(([result, ms]) => {
      if (stop.signal.aborted) return;
      running.current = null;
      setKept((then) => keep(then, job, result, ms));
    });
    // Each render looks again, and asks only when the next wish is not running already.
  }, [nextJob, nextBehind, grow, running]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the growth running is a server call; a closed view stops it, on the server too.
  useEffect(() => {
    const growing = running;
    return () => growing.current?.stop.abort();
  }, [running]);
  // The gestures: a scroll or a pinch zooms about the pointer, a drag pans with the game's glide.
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const pointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.pointerType === "mouse" && event.button !== 0) return;
    event.currentTarget.setPointerCapture?.(event.pointerId);
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    const at = { x: event.clientX, y: event.clientY };
    const first = pointers.current.size === 1;
    // One pointer drags. A second one pinches: the drag stops, with no glide.
    setCamera((then) => (first ? dragStart(then, at) : pinchTo(then, then.shown)));
    setInputs((count) => count + 1);
  };
  const pointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const was = pointers.current.get(event.pointerId);
    if (!was) return;
    const others = [...pointers.current].filter(([id]) => id !== event.pointerId);
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    const element = event.currentTarget;
    const other = others[0]?.[1];
    if (!other) {
      const at = { x: event.clientX, y: event.clientY };
      setCamera((then) => dragTo(then, at));
      return;
    }
    // Two fingers: the pinch's spread zooms about their middle, and the middle's move pans.
    const before = Math.hypot(was.x - other.x, was.y - other.y);
    const after = Math.hypot(event.clientX - other.x, event.clientY - other.y);
    const middle = fromMiddle(
      element,
      (event.clientX + other.x) / 2,
      (event.clientY + other.y) / 2,
    );
    const { maxScale } = latest.current.limits;
    setCamera((then) => {
      const factor = before > 0 ? after / before : 1;
      const scale = Math.min(Math.max(then.shown.scale * factor, 1), maxScale);
      return pinchTo(
        then,
        panBy(
          zoomAbout(then.shown, middle.at, scale / then.shown.scale, middle.half),
          (event.clientX - was.x) / 2,
          (event.clientY - was.y) / 2,
          middle.half,
        ),
      );
    });
    setInputs((count) => count + 1);
  };
  const pointerUp = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!pointers.current.delete(event.pointerId)) return;
    const left = [...pointers.current.values()][0];
    const at = { x: event.clientX, y: event.clientY };
    const { limits: now } = latest.current;
    // The last pointer let go glides on. One left of a pinch drags from where it is.
    setCamera((then) => (left ? dragStart(then, left) : dragEnd(dragTo(then, at), now)));
    setInputs((count) => count + 1);
  };
  const whole = () => {
    setCamera(STILL);
    setRested(WHOLE);
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the panel's size and its wheel live in the DOM; an observer and a listener follow them while it is shown.
  useEffect(() => {
    if (!areaElement) return;
    const unobserve = observeResize(areaElement, ([entry]) => {
      if (!entry) return;
      const { width, height } = entry.contentRect;
      setArea((last) =>
        last?.width === width && last.height === height ? last : { width, height },
      );
    });
    // Not passive: a wheel over the picture zooms it and scrolls nothing else.
    const zoomed = (event: WheelEvent) => {
      event.preventDefault();
      // A trackpad's pinch comes as a wheel with Ctrl held, in smaller steps.
      const factor = wheelFactor(event);
      const { at } = fromMiddle(areaElement, event.clientX, event.clientY);
      const now = latest.current.limits;
      setCamera((then) => zoomTowards(then, at, factor, now));
      setInputs((count) => count + 1);
    };
    areaElement.addEventListener("wheel", zoomed, { passive: false });
    return () => {
      unobserve?.();
      areaElement.removeEventListener("wheel", zoomed);
    };
  }, [areaElement, latest]);

  const growAgain = () => {
    setKept((then) => ({ ...then, refused: new Map() }));
  };

  // The field a refused text names by its line, shown at the field.
  const fieldError =
    shownRefused?.status === "failed" && settled !== null
      ? lsystemErrorField(settled, shownRefused.reason)
      : null;

  // Where the plant's meshes are: each species' own and the checkout's mesh files, from the info.
  const plantMeshes = info && info.status !== "error" ? info.meshes : undefined;
  const meshFiles = plantMeshes?.files ?? null;
  const prefabMeshes = plantMeshes?.prefab ?? [];
  const { openFile } = editor;
  // The checkout's folder in the workspace: the file's path before its data/lsystems.
  const lsystemsAt = editor.path.search(/(?:^|[\\/])data[\\/]lsystems[\\/]/);
  const checkoutPath = lsystemsAt <= 0 ? "" : editor.path.slice(0, lsystemsAt + 1);

  // The editor's tabs: the rules, the growth's own fields, the branch types, and the JSON.
  const [tab, setTab] = useState<"rules" | "growth" | "branches" | "json">("rules");
  // The JSON tab's text while it is no L-system: the draft stays the last one that was.
  const [rawText, setRawText] = useState<string | null>(null);

  if (!state) return null;

  const tabs = [
    ["rules", gt("Rules")],
    ["growth", gt("Growth", { $context: "the L-system's own fields, how it grows" })],
    ["branches", gt("Branch types")],
    ["json", gt("JSON", { $context: "the file's text" })],
  ] as const;
  const actions: FieldActions = {
    set: (edits) =>
      update((latest) => showEdit(latest, withLsystemValues(latest.base, latest.current, edits))),
    openMesh: setMeshOpen,
    meshFiles: meshFiles ? new Set(meshFiles) : null,
    openMeshFile: openFile ? (filePath) => openFile(`${checkoutPath}assets/${filePath}`) : null,
  };
  const fields: FieldsContext = { actions, error: fieldError };
  // The inline mesh in the mesh editor: its text in the draft, and its save written back there.
  const meshText = meshOpen && lsystemMeshText(state.current, meshOpen);
  const meshShown = meshText ? parsePolyzoniaMesh("mesh.json", meshText) : null;
  const meshEditor: MeshEditorBinding | null =
    meshOpen && meshText !== null
      ? {
          sessionKey: `${editor.sessionKey}\nmesh ${JSON.stringify(meshOpen)}`,
          path: `${editor.path}#${meshOpen.join("/")}.json`,
          contents: meshText,
          canSave: true,
          save: async (contents, expected) => {
            let outcome: MeshSaveOutcome = {
              status: "error",
              message: gt("The mesh would make the file no L-system."),
            };
            update((latest) => {
              const now = lsystemMeshText(latest.current, meshOpen);
              if (now !== expected) {
                outcome = { status: "changed", contents: now };
                return latest;
              }
              const next = withLsystemMeshText(latest.base, latest.current, meshOpen, contents);
              if (!next) return latest;
              outcome = { status: "saved" };
              return showEdit(latest, next);
            });
            return outcome;
          },
          onDirtyChange: setMeshDirty,
        }
      : null;
  // The fields' tree: a part no edit changed is the same object, so it draws nothing again.
  const tree = lsystemFields(state.current);
  const listOf = (field: LsystemField | undefined) => (field?.kind === "array" ? field.items : []);
  const contexts = listOf(fieldAt(tree, "ruleContexts"));
  const branchTypes = listOf(fieldAt(tree, "branchTypes"));
  const rawRead = rawText === null ? null : withLsystemText(state.base, state.current, rawText);
  const rawError =
    rawRead === null || !isLsystemTextProblem(rawRead)
      ? null
      : rawRead.problem === "json"
        ? rawRead.detail
        : rawRead.problem === "object"
          ? gt("An L-system is a JSON object.")
          : rawRead.problem === "contexts"
            ? gt("An L-system has a list of ruleContexts.")
            : rawRead.problem === "rule"
              ? gt("Each of its ruleContexts needs a rule text.")
              : gt("It holds a key twice.");

  const save = async () => {
    if (saving || state.conflict !== null || !editor.canSave) return;
    const text = textToSave(state);
    const snapshot = state.current;
    if (text === null) return;
    setSaving(true);
    setStatus(null);
    const outcome = await editor
      .save(text, expectedOnDisk(state))
      .catch((cause: unknown): MeshSaveOutcome => ({ status: "error", message: String(cause) }));
    setSaving(false);
    if (outcome.status === "error") {
      setStatus({ text: gt("Could not save: {error}", { error: outcome.message }), error: true });
      return;
    }
    if (outcome.status === "changed") {
      update((latest) => saveRefused(latest, outcome.contents));
      setStatus({ text: gt("Not saved: the file changed on disk"), error: true });
      return;
    }
    // The saved text differs from the one grown, so the view grows it again.
    update((latest) => savedEdit(latest, text, snapshot));
    setStatus({ text: gt("Saved", { $context: "the L-system file was written" }), error: false });
  };

  const keyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
      event.preventDefault();
      event.stopPropagation();
      void save();
    }
    // Grows again what did not grow, from the rules too.
    if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
      event.preventDefault();
      growAgain();
    }
  };

  const canSave = editor.canSave && state.conflict === null && dirty && !saving;
  const growthNote =
    info === null
      ? gt("Finding the plants that grow this L-system…")
      : info.status !== "ready"
        ? gt("Not grown: {reason}", { reason: info.reason })
        : shownRefused?.status === "unavailable" || shownRefused?.status === "error"
          ? gt("Not grown: {reason}", { reason: shownRefused.reason })
          : shownRefused?.status === "failed"
            ? gt("The growth failed ({command}): {reason}", {
                command: shownRefused.command,
                reason: shownRefused.reason,
              })
            : null;
  // The picture shows the rules as they are now, edits included.
  const editsNote =
    onScreen && !growthNote && onScreen.draft === draft && dirty
      ? gt("Grown from your unsaved edits.")
      : null;
  const shownStatus = status?.error
    ? status
    : dirty && !saving
      ? { text: gt("Unsaved edits"), error: false }
      : status;
  const picture = onScreen?.picture;
  const extent = picture ? extentOf(picture) : null;
  const placed = layout && extent ? screenRect(layout, extent) : null;
  const zoomedExtent = zoomed ? extentOf(zoomed.picture) : null;
  const zoomedPlaced = layout && zoomedExtent ? screenRect(layout, zoomedExtent) : null;

  return (
    // The shortcuts reach it from its fields and buttons; it is no control itself.
    <div className="flex min-h-0 flex-1 flex-col" onKeyDown={keyDown}>
      <div className="flex flex-wrap items-center gap-2 border-b border-border/60 px-3 py-1.5 text-xs">
        {ready && ready.species.length > 1 ? (
          <Select value={plant ?? ""} onValueChange={(value) => setSpecies(String(value))}>
            <SelectTrigger aria-label={gt("Plant")} size="compact" className="w-auto">
              <SelectValue>{plant}</SelectValue>
            </SelectTrigger>
            <SelectPopup alignItemWithTrigger={false}>
              {ready.species.map((name) => (
                <SelectItem key={name} value={name}>
                  {name}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        ) : (
          <span className="font-medium">{plant ?? editor.path.split(/[\\/]/).at(-1)}</span>
        )}
        {ready && (
          <Select value={host} onValueChange={(value) => setHost(String(value))}>
            <SelectTrigger aria-label={gt("Host plant")} size="compact" className="w-auto">
              <SelectValue>
                {host === NO_HOST ? gt("No host", { $context: "a vine grown alone" }) : host}
              </SelectValue>
            </SelectTrigger>
            <SelectPopup alignItemWithTrigger={false}>
              <SelectItem value={NO_HOST}>
                {gt("No host", { $context: "a vine grown alone" })}
              </SelectItem>
              {ready.plants.map((name) => (
                <SelectItem key={name} value={name}>
                  {name}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        )}
        <label className="flex items-center gap-1">
          {gt("Seed", { $context: "the world's seed the plant grows from" })}
          <Input
            size="sm"
            className="w-24"
            inputMode="numeric"
            aria-invalid={seed === null}
            value={seedText}
            onChange={(event) => setSeedText(event.target.value)}
          />
        </label>
        <label className="flex items-center gap-1">
          {gt("Generations", { $context: "how many generations to grow" })}
          <Input
            size="sm"
            className="w-16"
            inputMode="numeric"
            aria-invalid={generations === null}
            value={generationsText}
            onChange={(event) => setGenerationsText(event.target.value)}
          />
        </label>
        {shownRefused && (
          <Button size="sm" variant="outline" onClick={growAgain}>
            {gt("Grow again", { $context: "verb, asks the engine to grow the plant once more" })}
          </Button>
        )}
        {onScreen && (
          <span className="ml-auto text-2xs text-muted-foreground tabular-nums">
            {gt("Drawn in {ms} ms", { ms: Math.round(onScreen.ms) })}
          </span>
        )}
      </div>
      {state.conflict !== null && (
        <MeshConflictBanner
          onReload={() => update((latest) => reloadFromDisk(latest, editor.path))}
          onKeep={() => update(keepEditing)}
        />
      )}
      <div
        ref={areaRef}
        className="relative flex min-h-40 flex-1 cursor-grab touch-none items-center justify-center overflow-hidden bg-muted/30 p-2 select-none active:cursor-grabbing"
        onPointerDown={pointerDown}
        onPointerMove={pointerMove}
        onPointerUp={pointerUp}
        onPointerCancel={pointerUp}
        onDoubleClick={whole}
      >
        {picture && placed ? (
          // The pictures lie in the panel by the world's window and the zoom, out of the layout so
          // they never size the panel: the whole plant, and over it the zoomed window drawn sharp.
          <div className="pointer-events-none absolute inset-2 overflow-hidden">
            <img
              src={picture.image}
              alt={gt("{plant} at generation {generation}", {
                plant: plant ?? "",
                generation: picture.generation,
              })}
              draggable={false}
              data-generation={picture.asked}
              data-size={onScreen?.size}
              className="absolute max-w-none"
              style={placed}
            />
            {zoomed && zoomedPlaced && (
              <img
                src={zoomed.picture.image}
                alt=""
                aria-hidden
                draggable={false}
                data-view=""
                className="absolute max-w-none"
                style={zoomedPlaced}
              />
            )}
          </div>
        ) : (
          <span className="px-6 text-center text-xs text-muted-foreground">
            {growthNote ?? (settings ? gt("Growing with the engine…") : null)}
          </span>
        )}
        {picture && (editsNote || onScreen?.warning || growthNote) && (
          // Over the picture's foot, so a note that comes and goes never changes the picture's
          // room, which would draw every picture again at the new size.
          <div className="pointer-events-none absolute inset-x-0 bottom-0 flex flex-col text-2xs">
            {editsNote && (
              <div className="border-t border-border/60 bg-background/90 px-3 py-1.5 text-muted-foreground">
                {editsNote}
              </div>
            )}
            {onScreen?.warning && (
              <div className="whitespace-pre-wrap border-t border-border/60 bg-background/90 px-3 py-1.5 text-warning">
                {onScreen.warning}
              </div>
            )}
            {growthNote && (
              <div
                role="alert"
                className="whitespace-pre-wrap border-t border-border/60 bg-background/90 px-3 py-1.5 text-warning"
              >
                {growthNote}
              </div>
            )}
          </div>
        )}
      </div>
      {picture && generations !== null && (
        <div className="flex shrink-0 flex-col gap-1 border-t border-border/60 px-3 py-1.5 text-2xs text-muted-foreground">
          <div className="flex items-center gap-2">
            <input
              type="range"
              className="min-w-0 flex-1"
              aria-label={gt("Generation")}
              min={0}
              max={last}
              value={generation}
              onChange={(event) => setShown(Number(event.target.value))}
            />
            <span className="shrink-0 tabular-nums text-foreground">
              {!picture.alive
                ? gt("Generation {generation} (the plant died)", { generation: picture.generation })
                : picture.generation >= picture.asked
                  ? gt("Generation {generation}", { generation: picture.generation })
                  : picture.done
                    ? gt("Generation {generation} (grows no more)", {
                        generation: picture.generation,
                      })
                    : gt("Generation {generation} (the render's time ran out before {asked})", {
                        generation: picture.generation,
                        asked: picture.asked,
                      })}
            </span>
          </div>
          <span className="truncate tabular-nums">
            {gt(
              "{segments, plural, one {{segments} segment} other {{segments} segments}}, {branches, plural, one {{branches} branch} other {{branches} branches}}, {leaves, plural, one {{leaves} leaf} other {{leaves} leaves}}, {flowers, plural, one {{flowers} flower} other {{flowers} flowers}}, {fruit} fruit",
              {
                segments: picture.segments,
                branches: picture.branches,
                leaves: picture.leaves,
                flowers: picture.flowers,
                fruit: picture.fruit,
              },
            )}
            {" · "}
            {gt("{width} cm wide, {height} cm tall, roots {depth} cm deep", {
              width: picture.bounds.right - picture.bounds.left,
              height: picture.bounds.height,
              depth: picture.bounds.depth,
            })}
          </span>
        </div>
      )}
      <div className="flex h-[45%] min-h-0 shrink-0 flex-col border-t border-border/60">
        {meshEditor && meshShown && meshOpen && (
          // A branch type's mesh, edited where the mesh preview edits a file. Its save writes the
          // draft, and the plant above grows again from it.
          <>
            <div className="flex items-center gap-2 px-3 py-1.5 text-xs">
              <Button size="sm" variant="outline" onClick={() => setMeshOpen(null)}>
                {gt("Back to the branch types")}
              </Button>
              <span className="min-w-0 truncate text-muted-foreground">
                {meshTitle(branchTypes, meshOpen)}
              </span>
              <Button size="sm" disabled={!canSave} onClick={() => void save()}>
                {saving
                  ? gt("Saving…")
                  : gt("Save", { $context: "verb, writes the L-system file" })}
              </Button>
              {meshDirty && (
                <span className="ml-auto text-2xs text-muted-foreground">
                  {gt("The mesh's edits reach the plant when the mesh is saved.")}
                </span>
              )}
            </div>
            <div className="flex min-h-0 flex-1 flex-col">
              <PolyzoniaMeshPreview mesh={meshShown} editor={meshEditor} />
            </div>
          </>
        )}
        <div
          className={`flex items-center gap-2 px-3 py-1.5 text-xs ${meshEditor && meshShown ? "hidden" : ""}`}
        >
          <div role="tablist" aria-label={gt("The L-system's parts")} className="flex gap-1">
            {tabs.map(([id, label]) => (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={tab === id}
                className={`rounded px-2 py-0.5 ${tab === id ? "bg-accent font-medium text-foreground" : "text-muted-foreground hover:text-foreground"}`}
                onClick={() => {
                  setTab(id);
                  setRawText(null);
                }}
              >
                {label}
              </button>
            ))}
          </div>
          <Button size="sm" disabled={!canSave} onClick={() => void save()}>
            {saving ? gt("Saving…") : gt("Save", { $context: "verb, writes the L-system file" })}
          </Button>
          {shownStatus && (
            <span
              role="status"
              className={`ml-auto text-2xs ${shownStatus.error ? "text-destructive" : "text-muted-foreground"}`}
            >
              {shownStatus.text}
            </span>
          )}
        </div>
        <div
          role="tabpanel"
          className={`flex min-h-0 flex-col gap-2 overflow-y-auto px-3 pb-2 text-2xs ${meshEditor && meshShown ? "hidden" : ""}`}
        >
          {tab === "rules" &&
            contexts.map((context, i) => (
              // oxlint-disable-next-line react/no-array-index-key -- a rule context's place in the file is its identity; their number never changes here.
              <div key={i} className="flex flex-col gap-1 rounded border border-border/60 p-2">
                <label className="flex flex-col gap-0.5 text-muted-foreground">
                  {gt("Rule context {number}", { number: i + 1 })}
                  <textarea
                    className="field-sizing-content max-h-64 min-h-10 w-full rounded-md border border-input bg-background px-2 py-1 font-mono text-xs text-foreground outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                    spellCheck={false}
                    value={state.current.rules[i] ?? ""}
                    onChange={(event) => {
                      const text = event.target.value;
                      update((latest) =>
                        showEdit(latest, withLsystemRules(latest.base, latest.current, i, text)),
                      );
                    }}
                  />
                </label>
                {fieldError && samePath(fieldError.path, ["ruleContexts", i, "rule"]) && (
                  <span className="text-destructive">{fieldError.message}</span>
                )}
                <FieldGrid>
                  <LsystemFields
                    field={context}
                    context={errorContextFor(fields, context)}
                    skip={["rule"]}
                  />
                </FieldGrid>
              </div>
            ))}
          {tab === "growth" && (
            <FieldGrid>
              {tree && (
                <LsystemFields
                  field={tree}
                  context={fields}
                  skip={["ruleContexts", "branchTypes"]}
                />
              )}
            </FieldGrid>
          )}
          {tab === "branches" &&
            prefabMeshes.map((own) => (
              <div key={own.species} className="flex items-center gap-2 text-muted-foreground">
                {gt("{species}'s own mesh:", { species: own.species })}
                <span className="font-mono text-foreground">{own.path}</span>
                {!own.exists ? (
                  gt("Not in this checkout", { $context: "a mesh file the L-system names" })
                ) : openFile ? (
                  <button
                    type="button"
                    className="text-primary underline-offset-2 hover:underline"
                    onClick={() => openFile(`${checkoutPath}${own.path}`)}
                  >
                    {gt("Open", { $context: "open a mesh file" })}
                  </button>
                ) : null}
              </div>
            ))}
          {tab === "branches" &&
            branchTypes.map((branch, i) => (
              <Group
                // oxlint-disable-next-line react/no-array-index-key -- a branch type's place in the file is its identity; their number never changes here.
                key={i}
                name={
                  <span>
                    {branchName(branch) || gt("Branch type {number}", { number: i + 1 })}{" "}
                    <span className="text-muted-foreground">{i}</span>
                  </span>
                }
                path={branch.path}
                context={fields}
                className="rounded border border-border/60"
              >
                <MeshStrip branch={branch} context={fields} />
                <LsystemFields field={branch} context={errorContextFor(fields, branch)} />
              </Group>
            ))}
          {tab === "json" && (
            <>
              <textarea
                aria-label={gt("The L-system's JSON")}
                className="min-h-64 w-full flex-1 rounded-md border border-input bg-background px-2 py-1 font-mono text-xs text-foreground outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring aria-invalid:border-destructive"
                spellCheck={false}
                aria-invalid={rawError !== null}
                value={rawText ?? state.current.text}
                onChange={(event) => {
                  const text = event.target.value;
                  const read = withLsystemText(state.base, state.current, text);
                  if (isLsystemTextProblem(read)) {
                    setRawText(text);
                    return;
                  }
                  setRawText(null);
                  update((latest) => {
                    const next = withLsystemText(latest.base, latest.current, text);
                    return isLsystemTextProblem(next) ? latest : showEdit(latest, next);
                  });
                }}
              />
              {rawError !== null && (
                <span role="alert" className="text-destructive">
                  {gt("Not grown, it is no L-system yet: {error}", { error: rawError })}
                </span>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
