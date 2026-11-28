import { useMeshAnimation } from "./useMeshAnimation";
import { MeshAnimationControls } from "./MeshAnimationControls";
import { useEffect, useRef, useState } from "react";
import {
  dragMeshJoint,
  meshBounds,
  meshColor,
  meshViewport,
  skinMesh,
  type MeshJoint,
  type MeshPoint,
  type PolyzoniaMesh,
} from "@t3tools/client-runtime/polyzonia-mesh";
import {
  coincidentVertices,
  decalVertices,
  moveMeshJoint,
  moveMeshVertices,
  recolorMeshTriangles,
  type MeshTriangleRef,
} from "@t3tools/client-runtime/polyzonia-mesh-edit";
import { useGT } from "gt-react";
import { MinusIcon, PlusIcon } from "lucide-react";
import { Button } from "~/components/ui/button";
import { Toggle } from "~/components/ui/toggle";
import { isMacPlatform } from "@t3tools/shared/keybindings";
import { observeResize } from "~/lib/observeResize";
import { useViewCamera } from "./useViewCamera";
import {
  MeshConflictBanner,
  MeshEditToolbar,
  MeshValidationPanel,
  type MeshEditTool,
  type MeshValidation,
} from "./MeshEditControls";
import {
  applyEdit,
  commitEdit,
  expectedOnDisk,
  isDirty,
  keepEditing,
  redoEdit,
  reloadFromDisk,
  saveRefused,
  savedEdit,
  showEdit,
  textToSave,
  undoEdit,
  useMeshEditSession,
  type MeshEditState,
} from "./meshEditSession";
import type { MeshSaveOutcome } from "./meshFileActions";

/** Polyzonia: what the file preview hands the mesh preview so it can edit and save the file. */
export interface MeshEditorBinding {
  /** One session per file: environment, workspace and path. */
  readonly sessionKey: string;
  readonly path: string;
  /** The file's text as the file view last read it. */
  readonly contents: string;
  readonly canSave: boolean;
  /** Writes the file, only while it still holds `expected`. */
  readonly save: (contents: string, expected: string) => Promise<MeshSaveOutcome>;
  /** Runs the mesh validator on the saved file. None for a mesh saved into another file's draft. */
  readonly validate?: () => Promise<MeshValidation>;
  readonly onDirtyChange?: (dirty: boolean) => void;
}

/** `wheelZoom` off leaves the wheel to the page around an inline preview; the zoom buttons remain. */
export function PolyzoniaMeshPreview({
  mesh,
  wheelZoom = true,
  editor,
}: {
  mesh: PolyzoniaMesh;
  wheelZoom?: boolean;
  editor?: MeshEditorBinding;
}) {
  return editor ? (
    <EditableMeshPreview mesh={mesh} wheelZoom={wheelZoom} editor={editor} />
  ) : (
    <MeshPreviewSurface mesh={mesh} wheelZoom={wheelZoom} />
  );
}

interface MeshEditProps {
  readonly state: MeshEditState;
  readonly update: (transition: (state: MeshEditState) => MeshEditState | null) => void;
  readonly save: () => void;
  /** Drops unsaved edits for the file on disk. */
  readonly reload: () => void;
  readonly saving: boolean;
  readonly canSave: boolean;
  readonly status: { readonly text: string; readonly error: boolean } | null;
  readonly validation: MeshValidation | null;
  readonly validating: boolean;
}

function EditableMeshPreview({
  mesh,
  wheelZoom,
  editor,
}: {
  mesh: PolyzoniaMesh;
  wheelZoom: boolean;
  editor: MeshEditorBinding;
}) {
  const gt = useGT();
  const { state, update } = useMeshEditSession(editor.sessionKey, editor.path, editor.contents);
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState<MeshEditProps["status"]>(null);
  // The check of one saved text: shown while the edits are based on that text.
  const [checked, setChecked] = useState<{ text: string; result: MeshValidation } | null>(null);
  const [validating, setValidating] = useState(false);
  const dirty = state !== null && isDirty(state);
  const { onDirtyChange } = editor;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the file tab's unsaved marker lives in the parent panel's state, outside this preview; the parent ignores a repeat.
  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);
  if (!state) return <MeshPreviewSurface mesh={mesh} wheelZoom={wheelZoom} />;
  const save = async () => {
    // A change on disk waits for the user's choice first: saving now would write over it.
    if (saving || state.conflict !== null) return;
    const text = textToSave(state);
    const snapshot = state.current;
    if (text === null) {
      update((latest) => savedEdit(latest, latest.source.text, snapshot));
      return;
    }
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
    update((latest) => savedEdit(latest, text, snapshot));
    setStatus({ text: gt("Saved", { $context: "the mesh file was written" }), error: false });
    const { validate } = editor;
    if (!validate) return;
    setValidating(true);
    const result = await validate().catch((cause: unknown): MeshValidation => ({
      status: "error",
      reason: String(cause),
    }));
    setChecked({ text, result });
    setValidating(false);
  };
  return (
    <MeshPreviewSurface
      mesh={state.current}
      wheelZoom={wheelZoom}
      edit={{
        state,
        update,
        save: () => void save(),
        reload: () => update((latest) => reloadFromDisk(latest, editor.path)),
        saving,
        canSave: editor.canSave && state.conflict === null,
        status,
        validation: checked?.text === state.source.text ? checked.result : null,
        validating,
      }}
    />
  );
}

type Drag = {
  readonly pointerId: number;
  readonly start: MeshPoint;
  readonly offset: MeshPoint;
  moved: boolean;
} & (
  | { readonly kind: "pan" }
  | {
      readonly kind: "pose";
      readonly mesh: PolyzoniaMesh;
      readonly index: number;
      readonly joints: readonly MeshJoint[];
    }
  | { readonly kind: "vertex"; readonly indices: readonly number[]; readonly before: PolyzoniaMesh }
  | {
      readonly kind: "joint";
      readonly index: number;
      readonly withDescendants: boolean;
      readonly before: PolyzoniaMesh;
    }
  | { readonly kind: "box"; readonly additive: boolean; end: MeshPoint | null }
  | { readonly kind: "pick"; readonly triangle: number | null; readonly toggle: boolean }
);

/** A drag the camera takes: on empty space, or a triangle's click that may become a pan. */
const cameraDrag = (drag: Drag) => drag.kind === "pan" || drag.kind === "pick";

/** Key names stay English (the i18n guide), so they are variables in the sentences. */
const modifier = () =>
  typeof navigator !== "undefined" && isMacPlatform(navigator.platform)
    ? { alt: "Option", command: "Command" }
    : { alt: "Alt", command: "Ctrl" };

function editHints(tool: MeshEditTool, gt: ReturnType<typeof useGT>): string[] {
  const { alt } = modifier();
  if (tool === "vertex")
    return [
      gt("Drag a vertex to move it with the vertices on the same spot"),
      gt("Grey vertices are decals and follow their triangle"),
    ];
  if (tool === "triangle")
    return [
      gt("Click a triangle to select it"),
      gt("Shift-click adds or removes"),
      gt("Shift-drag selects an area"),
      gt("{alt}-click takes its colour", { alt }),
    ];
  return [gt("Drag a joint to move its rest position"), gt("Shift-drag moves its children too")];
}

function hexColor(color: { readonly x: number; readonly y: number; readonly z: number }) {
  const channel = (value: number) =>
    Math.round(Math.max(0, Math.min(1, value)) * 255)
      .toString(16)
      .padStart(2, "0");
  return `#${channel(color.x)}${channel(color.y)}${channel(color.z)}`;
}

function insideTriangle(p: MeshPoint, a: MeshPoint, b: MeshPoint, c: MeshPoint) {
  const side = (u: MeshPoint, v: MeshPoint) =>
    (v.x - u.x) * (p.y - u.y) - (v.y - u.y) * (p.x - u.x);
  const d1 = side(a, b);
  const d2 = side(b, c);
  const d3 = side(c, a);
  return !((d1 < 0 || d2 < 0 || d3 < 0) && (d1 > 0 || d2 > 0 || d3 > 0));
}

function MeshPreviewSurface({
  mesh,
  wheelZoom,
  edit,
}: {
  mesh: PolyzoniaMesh;
  wheelZoom: boolean;
  edit?: MeshEditProps;
}) {
  const gt = useGT();
  const animation = useMeshAnimation(mesh);
  const [showVertices, setShowVertices] = useState(false);
  const [showJoints, setShowJoints] = useState(true);
  const [ikEnabled, setIkEnabled] = useState(true);
  const [editing, setEditing] = useState(false);
  const [tool, setTool] = useState<MeshEditTool>("vertex");
  const [color, setColor] = useState("#808080");
  // The colour the eyedropper took, exactly: applied while the picker still shows it.
  const [picked, setPicked] = useState<{
    hex: string;
    value: { x: number; y: number; z: number };
  } | null>(null);
  const [selection, setSelection] = useState<ReadonlySet<number>>(new Set());
  const [box, setBox] = useState<{ a: MeshPoint; b: MeshPoint } | null>(null);
  const editMode = editing && edit !== undefined;
  const ikEndJoints = new Set(ikEnabled ? mesh.ikHandles.map((handle) => handle.endJointI) : []);
  // A pose the user dragged survives a reload of the file (same rig); otherwise the rest pose.
  const [poseState, setPose] = useState<{ joints: readonly MeshJoint[] } | null>(null);
  const restPose = poseState === null || poseState.joints.length !== mesh.joints.length;
  const pose = editMode
    ? mesh.joints
    : (animation.sample?.joints ?? (restPose ? mesh.joints : poseState.joints));
  const [selected, setSelected] = useState<number | null>(null);
  const [size, setSize] = useState({ width: 1, height: 1 });
  const canvas = useRef<HTMLCanvasElement | null>(null);
  // The canvas as state too: the camera listens to its wheel and measures it.
  const [canvasNode, setCanvasNode] = useState<HTMLCanvasElement | null>(null);
  const [surface, surfaceRef] = useState<HTMLDivElement | null>(null);
  // The game's camera (viewCamera.ts): from half the fit out to 20 times it in, held on the mesh.
  const camera = useViewCamera(
    canvasNode,
    { half: { width: size.width / 2, height: size.height / 2 }, minScale: 0.5, maxScale: 20 },
    wheelZoom,
  );
  const zoom = camera.camera.shown;
  // Whether the last press was the camera's, so a double-click there fits the mesh.
  const pressedCamera = useRef(false);
  const drag = useRef<Drag | null>(null);
  // The view keeps its framing while the mesh is edited or reloaded; Fit frames it again.
  const [bounds, setBounds] = useState(() => meshBounds(mesh));
  const decals = decalVertices(mesh);
  const vertices = editMode ? mesh.vertices : (animation.sample?.vertices ?? skinMesh(mesh, pose));
  const fit = meshViewport(bounds, size.width, size.height, zoom.scale);
  const view = { ...fit, x: fit.x + zoom.x, y: fit.y + zoom.y };
  const triangles = mesh.layers.flatMap((layer, l) =>
    layer.triangles.map((triangle, t) => ({ ref: { layer: l, triangle: t }, triangle })),
  );
  const colors = triangles.map(({ triangle }) => meshColor(triangle.color));
  const liveSelection = [...selection].filter((index) => index < triangles.length);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- follows the canvas area's DOM size while mounted.
  useEffect(() => {
    if (!surface) return;
    return observeResize(surface, (entries) => {
      const entry = entries.at(-1);
      if (entry) setSize({ width: entry.contentRect.width, height: entry.contentRect.height });
    });
  }, [surface]);

  // Draw only when geometry, controls, or viewport change; no idle animation loop.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- paints the canvas, a DOM node outside React, from this render's mesh and view.
  useEffect(() => {
    const element = canvas.current;
    const context = element?.getContext("2d");
    if (!element || !context) return;
    const ratio = window.devicePixelRatio || 1;
    element.width = Math.max(1, Math.round(size.width * ratio));
    element.height = Math.max(1, Math.round(size.height * ratio));
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    const screen = (p: MeshPoint) => ({
      x: p.x * view.scale + view.x,
      y: p.y * view.scale + view.y,
    });
    const trace = (indices: readonly number[]) => {
      context.beginPath();
      indices.forEach((index, corner) => {
        const p = screen(vertices[index]!);
        if (corner === 0) context.moveTo(p.x, p.y);
        else context.lineTo(p.x, p.y);
      });
      context.closePath();
    };
    triangles.forEach(({ triangle }, i) => {
      trace(triangle.indices);
      context.fillStyle = colors[i]!;
      context.fill();
    });
    const circle = (p: MeshPoint, radius: number, fill: string) => {
      const point = screen(p);
      context.beginPath();
      context.arc(point.x, point.y, radius, 0, Math.PI * 2);
      context.fillStyle = fill;
      context.fill();
      context.strokeStyle = "#18181b";
      context.lineWidth = 1;
      context.stroke();
    };
    if (editMode && tool === "triangle")
      for (const index of liveSelection) {
        trace(triangles[index]!.triangle.indices);
        context.strokeStyle = "#18181b";
        context.lineWidth = 3;
        context.stroke();
        context.strokeStyle = "#ffffff";
        context.lineWidth = 1.5;
        context.stroke();
      }
    const current = drag.current;
    const moving = current?.kind === "vertex" ? new Set(current.indices) : null;
    if ((editMode && tool === "vertex") || (!editMode && showVertices))
      vertices.forEach((vertex, i) => {
        if (moving?.has(i)) circle(vertex, 4, "#ffffff");
        else circle(vertex, 2.5, editMode && decals.has(i) ? "#a1a1aa" : "#f87171");
      });
    if ((editMode && tool === "joint") || (!editMode && showJoints)) {
      for (const joint of pose) {
        const parent = pose[joint.parentI];
        if (!parent) continue;
        const a = screen(parent.position),
          b = screen(joint.position);
        context.beginPath();
        context.moveTo(a.x, a.y);
        context.lineTo(b.x, b.y);
        context.strokeStyle = "#18181b";
        context.lineWidth = 4;
        context.stroke();
        context.strokeStyle = "#fbbf24";
        context.lineWidth = 2;
        context.stroke();
      }
      pose.forEach((joint, i) => {
        const isHandle = !editMode && ikEndJoints.has(i);
        circle(
          joint.position,
          i === selected ? 7 : 5,
          i === selected ? "#fff" : isHandle ? "#38bdf8" : "#fbbf24",
        );
        if (isHandle) {
          const p = screen(joint.position);
          context.strokeStyle = "#38bdf8";
          context.strokeRect(p.x - 9, p.y - 9, 18, 18);
        }
      });
    }
    if (box) {
      context.setLineDash([4, 3]);
      context.strokeStyle = "#ffffff";
      context.lineWidth = 1;
      context.strokeRect(box.a.x, box.a.y, box.b.x - box.a.x, box.b.y - box.a.y);
      context.setLineDash([]);
    }
  }, [
    triangles,
    vertices,
    pose,
    colors,
    selected,
    showJoints,
    ikEndJoints,
    showVertices,
    editMode,
    tool,
    decals,
    liveSelection,
    box,
    size,
    view.x,
    view.y,
    view.scale,
  ]);

  const localPoint = (event: { clientX: number; clientY: number }) => {
    const rect = canvas.current!.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  };
  const worldPoint = (p: MeshPoint) => ({
    x: (p.x - view.x) / view.scale,
    y: (p.y - view.y) / view.scale,
  });
  const nearest = (points: readonly (MeshPoint | null)[], point: MeshPoint, radius: number) => {
    let index: number | null = null,
      distance = radius;
    points.forEach((p, i) => {
      if (!p) return;
      const d = Math.hypot(
        p.x * view.scale + view.x - point.x,
        p.y * view.scale + view.y - point.y,
      );
      if (d < distance) {
        index = i;
        distance = d;
      }
    });
    return index as number | null;
  };
  const triangleAt = (point: MeshPoint) => {
    const p = worldPoint(point);
    // The last drawn is on top.
    for (let i = triangles.length - 1; i >= 0; i--) {
      const [a, b, c] = triangles[i]!.triangle.indices.map((index) => vertices[index]!) as [
        MeshPoint,
        MeshPoint,
        MeshPoint,
      ];
      if (insideTriangle(p, a, b, c)) return i;
    }
    return null;
  };
  const reset = () => {
    drag.current = null;
    animation.select("");
    setPose(null);
  };
  const refs = (indices: Iterable<number>): MeshTriangleRef[] =>
    [...indices].flatMap((index) => (triangles[index] ? [triangles[index].ref] : []));
  const format = edit?.state.source ?? "fixed";
  const applyColor = () => {
    if (!edit || !liveSelection.length) return;
    const value =
      picked?.hex === color
        ? picked.value
        : {
            x: Number.parseInt(color.slice(1, 3), 16) / 255,
            y: Number.parseInt(color.slice(3, 5), 16) / 255,
            z: Number.parseInt(color.slice(5, 7), 16) / 255,
          };
    edit.update((state) =>
      applyEdit(state, recolorMeshTriangles(state.current, refs(liveSelection), value, format)),
    );
  };
  const dirty = edit ? isDirty(edit.state) : false;
  const setEditMode = (next: boolean) => {
    drag.current = null;
    setBox(null);
    setSelected(null);
    if (next) animation.select("");
    setEditing(next);
  };
  const editStatus = !edit
    ? null
    : edit.status?.error
      ? edit.status
      : dirty && !edit.saving
        ? { text: gt("Unsaved edits"), error: false }
        : edit.status;

  const pointerDown = (event: React.PointerEvent<HTMLCanvasElement>) => {
    if (event.button !== 0) return;
    // A second finger while the camera drags pinches, and the press is no click.
    if (camera.held() > 0 && (!drag.current || cameraDrag(drag.current))) {
      if (drag.current) drag.current.moved = true;
      event.currentTarget.setPointerCapture(event.pointerId);
      camera.press(event);
      return;
    }
    if (drag.current) return;
    event.currentTarget.focus();
    const point = localPoint(event);
    const radius = event.pointerType === "touch" ? 24 : 12;
    const base = {
      pointerId: event.pointerId,
      start: point,
      offset: { x: 0, y: 0 },
      moved: false,
    };
    const offsetTo = (target: MeshPoint) => {
      const p = worldPoint(point);
      return { x: target.x - p.x, y: target.y - p.y };
    };
    let next: Drag = { ...base, kind: "pan" };
    if (editMode) {
      const current = edit.state.current;
      if (tool === "vertex") {
        // Decal vertices are placed from their triangle, so they are not picked up.
        const index = nearest(
          current.vertices.map((vertex, i) => (decals.has(i) ? null : vertex)),
          point,
          radius,
        );
        if (index !== null)
          next = {
            ...base,
            kind: "vertex",
            indices: coincidentVertices(current, index).filter((i) => !decals.has(i)),
            before: current,
            offset: offsetTo(current.vertices[index]!),
          };
      } else if (tool === "joint") {
        const index = nearest(
          current.joints.map((joint) => joint.position),
          point,
          radius,
        );
        setSelected(index);
        if (index !== null)
          next = {
            ...base,
            kind: "joint",
            index,
            withDescendants: event.shiftKey,
            before: current,
            offset: offsetTo(current.joints[index]!.position),
          };
      } else {
        const triangle = triangleAt(point);
        if (event.altKey && triangle !== null) {
          // Takes the colour and leaves the selection; a drag from here pans.
          const { x, y, z } = triangles[triangle]!.triangle.color;
          setColor(hexColor({ x, y, z }));
          setPicked({ hex: hexColor({ x, y, z }), value: { x, y, z } });
        } else if (triangle === null && event.shiftKey)
          next = { ...base, kind: "box", additive: true, end: null };
        else next = { ...base, kind: "pick", triangle, toggle: event.shiftKey };
      }
    } else {
      let index: number | null = null;
      if (showJoints && mesh.canSkin && !animation.clip)
        index = nearest(
          pose.map((joint) => joint.position),
          point,
          radius,
        );
      setSelected(index);
      if (index !== null)
        next = {
          ...base,
          kind: "pose",
          mesh,
          index,
          joints: pose,
          offset: offsetTo(pose[index]!.position),
        };
    }
    drag.current = next;
    event.currentTarget.setPointerCapture(event.pointerId);
    // Empty space and a triangle's click are the camera's to drag: a drag there pans. Anything
    // else grabbed stops the camera, so the grab and its moves see one transform.
    pressedCamera.current = next.kind === "pan" || (next.kind === "pick" && next.triangle === null);
    if (cameraDrag(next)) camera.press(event);
    else camera.hold();
  };

  const pointerMove = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const current = drag.current;
    if (!current || current.pointerId !== event.pointerId) {
      camera.move(event);
      return;
    }
    const point = localPoint(event);
    if (!current.moved && Math.hypot(point.x - current.start.x, point.y - current.start.y) < 3)
      return;
    current.moved = true;
    const p = worldPoint(point);
    const target = { x: p.x + current.offset.x, y: p.y + current.offset.y };
    switch (current.kind) {
      case "pan":
      case "pick":
        camera.move(event);
        return;
      case "box":
        current.end = point;
        setBox({ a: current.start, b: point });
        return;
      case "pose":
        if (current.mesh !== mesh || animation.clip) return;
        setPose({
          joints: dragMeshJoint(
            current.joints,
            current.index,
            target,
            ikEnabled ? mesh.ikHandles : [],
          ),
        });
        return;
      case "vertex":
        edit?.update((state) =>
          showEdit(state, moveMeshVertices(current.before, current.indices, target, format)),
        );
        return;
      case "joint":
        edit?.update((state) =>
          showEdit(
            state,
            moveMeshJoint(current.before, current.index, target, format, current.withDescendants),
          ),
        );
    }
  };

  const pointerEnd = (event: React.PointerEvent<HTMLCanvasElement>, cancelled: boolean) => {
    const current = drag.current;
    // The camera's pointers: the last let go glides on, and a click moves nothing.
    camera.release(
      event,
      cancelled
        ? "cancel"
        : current?.pointerId === event.pointerId && !current.moved
          ? "still"
          : "move",
    );
    if (!current || current.pointerId !== event.pointerId) return;
    drag.current = null;
    if (!cameraDrag(current)) camera.hold(false);
    if (current.kind === "vertex" || current.kind === "joint") {
      const before = current.before;
      edit?.update((state) => (cancelled ? showEdit(state, before) : commitEdit(state, before)));
      // The joint moved in the rest pose, so an earlier dragged pose no longer fits it.
      if (current.kind === "joint" && current.moved) setPose(null);
    } else if (current.kind === "box" && !cancelled && current.end) {
      const a = worldPoint(current.start);
      const b = worldPoint(current.end);
      const [minX, maxX] = [Math.min(a.x, b.x), Math.max(a.x, b.x)];
      const [minY, maxY] = [Math.min(a.y, b.y), Math.max(a.y, b.y)];
      const inside = triangles.flatMap(({ triangle }, i) => {
        const [x, y] = triangle.indices.reduce(
          ([sx, sy], index) => [sx + vertices[index]!.x / 3, sy + vertices[index]!.y / 3],
          [0, 0],
        );
        return x >= minX && x <= maxX && y >= minY && y <= maxY ? [i] : [];
      });
      setSelection((previous) => new Set(current.additive ? [...previous, ...inside] : inside));
    } else if (current.kind === "pick" && !current.moved && !cancelled) {
      const { triangle, toggle } = current;
      setSelection((previous) => {
        if (triangle === null) return toggle ? previous : new Set();
        if (!toggle) return new Set([triangle]);
        const next = new Set(previous);
        if (next.has(triangle)) next.delete(triangle);
        else next.add(triangle);
        return next;
      });
    }
    setBox(null);
  };

  // On the whole preview, so the shortcuts work after a click on its buttons too; text fields
  // and the colour picker keep their keys, and only the canvas takes arrows and Escape.
  // The mesh framed whole again, as it is now.
  const fitView = () => {
    camera.reset();
    setBounds(meshBounds(mesh));
  };

  const keyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement;
    if (target.closest("input, textarea, select, [contenteditable]")) return;
    const onCanvas = target === canvas.current;
    const command = event.metaKey || event.ctrlKey;
    if (edit && command && event.key.toLowerCase() === "s") {
      event.preventDefault();
      event.stopPropagation();
      // Mid-drag the mesh is not an edit yet: saving it could keep a move the drag then drops.
      if (dirty && edit.canSave && !drag.current) edit.save();
      return;
    }
    if (editMode) {
      const key = event.key.toLowerCase();
      if (command && (key === "z" || key === "y")) {
        event.preventDefault();
        event.stopPropagation();
        if (drag.current) return;
        const redo = key === "y" || event.shiftKey;
        edit.update(redo ? redoEdit : undoEdit);
        return;
      }
      if (command && key === "a" && tool === "triangle") {
        event.preventDefault();
        event.stopPropagation();
        setSelection(new Set(triangles.map((_, i) => i)));
        return;
      }
      if (event.key === "Escape" && onCanvas) {
        event.preventDefault();
        setSelection(new Set());
        setSelected(null);
      }
      return;
    }
    if (!onCanvas) return;
    if (event.key === "Escape") {
      event.preventDefault();
      reset();
      return;
    }
    const step = (event.shiftKey ? 10 : 2) / view.scale;
    const delta = {
      ArrowLeft: [-step, 0],
      ArrowRight: [step, 0],
      ArrowUp: [0, -step],
      ArrowDown: [0, step],
    }[event.key];
    if (!delta || selected === null || !showJoints || !mesh.canSkin || animation.clip) return;
    event.preventDefault();
    event.stopPropagation();
    const joint = pose[selected];
    if (joint)
      setPose({
        joints: dragMeshJoint(
          pose,
          selected,
          { x: joint.position.x + delta[0]!, y: joint.position.y + delta[1]! },
          ikEnabled ? mesh.ikHandles : [],
        ),
      });
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col" onKeyDown={keyDown}>
      {!editMode && <MeshAnimationControls animation={animation} />}
      <div className="flex flex-wrap items-center gap-1 border-b border-border/60 px-3 py-1.5">
        {edit && (
          <Toggle size="sm" pressed={editing} onPressedChange={setEditMode}>
            {gt("Edit", { $context: "verb, turns on mesh editing" })}
          </Toggle>
        )}
        {!editMode && (
          <>
            <Toggle size="sm" pressed={showVertices} onPressedChange={setShowVertices}>
              {gt("Vertices", { $context: "toggle, shows a mesh's vertices" })}
            </Toggle>
            <Toggle
              size="sm"
              pressed={showJoints}
              onPressedChange={setShowJoints}
              disabled={!mesh.joints.length}
            >
              {gt("Joints", { $context: "toggle, shows a mesh's skeleton" })}
            </Toggle>
            {mesh.ikHandles.length > 0 && (
              <Toggle
                size="sm"
                pressed={ikEnabled}
                onPressedChange={setIkEnabled}
                disabled={!mesh.canSkin || animation.clip !== null}
                aria-label={gt("Inverse kinematics")}
              >
                {gt("IK", { $context: "short for inverse kinematics" })}
              </Toggle>
            )}
            <Button
              size="sm"
              variant="ghost"
              onClick={reset}
              disabled={!mesh.canSkin && !animation.clip}
            >
              {gt("Reset pose")}
            </Button>
          </>
        )}
        <Button size="sm" variant="ghost" onClick={fitView}>
          {gt("Fit", { $context: "verb, fits the mesh in the view" })}
        </Button>
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label={gt("Zoom out")}
          onClick={() => camera.zoomBy(1 / 1.25)}
        >
          <MinusIcon />
        </Button>
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label={gt("Zoom in")}
          onClick={() => camera.zoomBy(1.25)}
        >
          <PlusIcon />
        </Button>
        {edit && !editMode && dirty && (
          <Button size="sm" onClick={edit.save} disabled={!edit.canSave || edit.saving}>
            {edit.saving ? gt("Saving…") : gt("Save edits")}
          </Button>
        )}
        <span className="ml-auto text-2xs text-muted-foreground">
          {gt(
            "{vertices, plural, one {{vertices} vertex} other {{vertices} vertices}} · {triangles, plural, one {{triangles} triangle} other {{triangles} triangles}}",
            { vertices: mesh.vertices.length, triangles: colors.length },
          )}
        </span>
      </div>
      {editMode && (
        <MeshEditToolbar
          tool={tool}
          onToolChange={(next) => {
            setTool(next);
            setSelected(null);
          }}
          hasJoints={mesh.joints.length > 0}
          color={color}
          onColorChange={setColor}
          selectedCount={liveSelection.length}
          onApplyColor={applyColor}
          canUndo={edit.state.undo.length > 0}
          canRedo={edit.state.redo.length > 0}
          onUndo={() => edit.update(undoEdit)}
          onRedo={() => edit.update(redoEdit)}
          dirty={dirty}
          canSave={edit.canSave}
          saving={edit.saving}
          onSave={edit.save}
          status={editStatus?.text ?? null}
          statusIsError={editStatus?.error ?? false}
        />
      )}
      {edit?.state.conflict != null && (
        <MeshConflictBanner onReload={edit.reload} onKeep={() => edit.update(keepEditing)} />
      )}
      <div ref={surfaceRef} className="relative min-h-0 flex-1 overflow-hidden bg-muted/30">
        <canvas
          ref={(node) => {
            canvas.current = node;
            setCanvasNode(node);
          }}
          className="absolute inset-0 size-full touch-none outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          tabIndex={0}
          aria-label={
            editMode
              ? gt(
                  "Mesh editor. Drag vertices or joints, click triangles to select them. {command}-Z undoes, {command}-S saves.",
                  { command: modifier().command },
                )
              : gt(
                  "Mesh preview. Drag joints to pose, drag background to pan, scroll to zoom. Select a joint and use arrow keys to pose. Escape resets.",
                )
          }
          onPointerDown={pointerDown}
          onPointerMove={pointerMove}
          onPointerUp={(event) => pointerEnd(event, false)}
          onPointerCancel={(event) => pointerEnd(event, true)}
          onLostPointerCapture={(event) => pointerEnd(event, false)}
          onDoubleClick={() => {
            if (pressedCamera.current) fitView();
          }}
        />
      </div>
      {edit && <MeshValidationPanel validation={edit.validation} running={edit.validating} />}
      <div className="shrink-0 border-t border-border/60 px-3 py-1.5 text-2xs text-muted-foreground">
        {(editMode
          ? [...editHints(tool, gt), gt("Drag the background to pan")]
          : [
              selected !== null && pose[selected]
                ? pose[selected]!.name || gt("Joint {index}", { index: selected })
                : null,
              mesh.canSkin
                ? gt("Drag joints to pose")
                : mesh.joints.length
                  ? gt("No skinning weights")
                  : null,
              ikEndJoints.size > 0 ? gt("Drag square IK handles to bend limbs") : null,
              gt("Drag background to pan"),
              wheelZoom ? gt("Scroll to zoom") : null,
              edit ? gt("Edit to change the mesh") : gt("Preview only"),
            ]
        )
          .filter((hint) => hint !== null)
          .join(" · ")}
      </div>
    </div>
  );
}
