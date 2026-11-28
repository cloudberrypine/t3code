/**
 * Mesh editing for the preview: move vertices, recolour triangles and move joints in the rest
 * pose, then save only what changed (polyzoniaMeshSource.ts writes each value in the file's own
 * style). Every edit stores the value the file will hold, so the mesh on screen after a save is
 * the mesh the file reads back as.
 */
import type { MeshJoint, MeshPoint, PolyzoniaMesh } from "./polyzoniaMesh.ts";
import {
  meshFieldStyle,
  meshSourceToken,
  storedMeshNumber,
  writeMeshSource,
  type MeshNumberStyle,
  type MeshSource,
  type MeshSourcePath,
  type MeshValueEdit,
} from "./polyzoniaMeshSource.ts";

/** The file the edit will be saved to, or a style for a mesh that has none yet. */
export type MeshNumberFormat = MeshNumberStyle | MeshSource;

const styleAt = (format: MeshNumberFormat, path: MeshSourcePath) =>
  typeof format === "string" ? format : meshFieldStyle(format, path);

const isCompact = (format: MeshNumberFormat) =>
  (typeof format === "string" ? format : format.style) === "compact";

export interface MeshTriangleRef {
  readonly layer: number;
  readonly triangle: number;
}

/** Vertices at the same rest position move together, so a drag never opens a seam between them. */
const COINCIDENT_DISTANCE = 0.001;

export function coincidentVertices(mesh: PolyzoniaMesh, index: number): number[] {
  const vertex = mesh.vertices[index];
  if (!vertex) return [];
  const found: number[] = [];
  mesh.vertices.forEach((other, i) => {
    if (Math.hypot(other.x - vertex.x, other.y - vertex.y) <= COINCIDENT_DISTANCE) found.push(i);
  });
  return found;
}

/**
 * A drag moves by whole hundredths (whole units where the file rounds positions), so a value
 * on an axis the drag did not move keeps every digit it had.
 */
function snapOffset(offset: number, format: MeshNumberFormat, coordinate: boolean) {
  return coordinate && isCompact(format) ? Math.round(offset) : Math.round(offset * 100) / 100;
}

/** `value` moved by `offset`, as the file will hold it. */
function shifted(
  value: number,
  offset: number,
  format: MeshNumberFormat,
  path: MeshSourcePath,
  coordinate: boolean,
) {
  // `+ 0` turns a negative zero positive, which no writer would print as `-0`.
  return offset === 0
    ? value
    : storedMeshNumber(value + offset, styleAt(format, path), coordinate) + 0;
}

/** Decal vertices sit on their triangle (barycentric), so they follow it and are not dragged. */
export function decalVertices(mesh: PolyzoniaMesh): ReadonlySet<number> {
  return new Set(mesh.decals.map((decal) => decal.vertexI));
}

/**
 * Moves the vertices by the offset that brings the first onto `target`. Decal vertices on a
 * triangle that moved follow it, as the posed mesh draws them.
 */
export function moveMeshVertices(
  mesh: PolyzoniaMesh,
  indices: readonly number[],
  target: MeshPoint,
  format: MeshNumberFormat,
): PolyzoniaMesh {
  const first = mesh.vertices[indices[0]!];
  if (!first) return mesh;
  const dx = snapOffset(target.x - first.x, format, true);
  const dy = snapOffset(target.y - first.y, format, true);
  if (dx === 0 && dy === 0) return mesh;
  const set = new Set(indices);
  const vertices = mesh.vertices.map((vertex, i) =>
    set.has(i)
      ? {
          x: shifted(vertex.x, dx, format, ["vertices", i, "x"], true),
          y: shifted(vertex.y, dy, format, ["vertices", i, "y"], true),
        }
      : vertex,
  );
  for (const decal of mesh.decals) {
    const triangle = mesh.layers[decal.layerI]?.triangles[decal.triangleI];
    if (!triangle || !triangle.indices.some((index) => set.has(index))) continue;
    const [a, b, c] = triangle.indices.map((index) => vertices[index]!) as [
      MeshPoint,
      MeshPoint,
      MeshPoint,
    ];
    const w = decal.barycentric;
    const i = decal.vertexI;
    const store = (value: number, axis: "x" | "y") =>
      storedMeshNumber(value, styleAt(format, ["vertices", i, axis]), true) + 0;
    vertices[i] = {
      x: store(a.x * w.x + b.x * w.y + c.x * w.z, "x"),
      y: store(a.y * w.x + b.y * w.y + c.y * w.z, "y"),
    };
  }
  return { ...mesh, vertices };
}

/**
 * Sets red, green and blue (`x`, `y`, `z`, from 0 to 1, as the file holds them); each triangle
 * keeps its own alpha. A colour taken from a triangle is passed exactly, so it writes no change.
 */
export function recolorMeshTriangles(
  mesh: PolyzoniaMesh,
  refs: readonly MeshTriangleRef[],
  color: { readonly x: number; readonly y: number; readonly z: number },
  format: MeshNumberFormat,
): PolyzoniaMesh {
  const byLayer = new Map<number, Set<number>>();
  for (const ref of refs) {
    const set = byLayer.get(ref.layer) ?? new Set<number>();
    set.add(ref.triangle);
    byLayer.set(ref.layer, set);
  }
  // Every triangle's colour is one field, so the first triangle's path names its style.
  const channel = (key: "x" | "y" | "z") =>
    storedMeshNumber(color[key], styleAt(format, ["layers", 0, "triangles", 0, "color", key]));
  const next = { x: channel("x"), y: channel("y"), z: channel("z") };
  let changed = false;
  const layers = mesh.layers.map((layer, l) => {
    const selected = byLayer.get(l);
    if (!selected) return layer;
    return {
      ...layer,
      triangles: layer.triangles.map((triangle, t) => {
        if (!selected.has(t)) return triangle;
        const c = triangle.color;
        if (c.x === next.x && c.y === next.y && c.z === next.z) return triangle;
        changed = true;
        return { ...triangle, color: { ...c, ...next } };
      }),
    };
  });
  return changed ? { ...mesh, layers } : mesh;
}

function descendantsOf(joints: readonly MeshJoint[], index: number): Set<number> {
  const found = new Set([index]);
  // Parents may come after children, so repeat until nothing joins.
  for (let grew = true; grew;) {
    grew = false;
    joints.forEach((joint, i) => {
      if (!found.has(i) && found.has(joint.parentI)) {
        found.add(i);
        grew = true;
      }
    });
  }
  return found;
}

/**
 * Moves a joint's rest position (with its descendants when asked). IK handles through a moved
 * joint get their lengths and bend side from the new rest pose, as Polyzonia's editor builds them,
 * so the validator's ik-length and ik-side hold and the leg keeps its length on the first solve.
 */
export function moveMeshJoint(
  mesh: PolyzoniaMesh,
  index: number,
  target: MeshPoint,
  format: MeshNumberFormat,
  withDescendants = false,
): PolyzoniaMesh {
  const joint = mesh.joints[index];
  if (!joint) return mesh;
  const dx = snapOffset(target.x - joint.position.x, format, false);
  const dy = snapOffset(target.y - joint.position.y, format, false);
  if (dx === 0 && dy === 0) return mesh;
  const set = withDescendants ? descendantsOf(mesh.joints, index) : new Set([index]);
  const joints = mesh.joints.map((item, i) =>
    set.has(i)
      ? {
          ...item,
          position: {
            x: shifted(item.position.x, dx, format, ["joints", i, "position", "x"], false),
            y: shifted(item.position.y, dy, format, ["joints", i, "position", "y"], false),
          },
        }
      : item,
  );
  const ikHandles = [];
  for (const [h, handle] of mesh.ikHandles.entries()) {
    if (![handle.startJointI, handle.midJointI, handle.endJointI].some((i) => set.has(i))) {
      ikHandles.push(handle);
      continue;
    }
    const s = joints[handle.startJointI]!.position;
    const m = joints[handle.midJointI]!.position;
    const e = joints[handle.endJointI]!.position;
    const length = (key: "rootToMidLength" | "midToTipLength", from: MeshPoint, to: MeshPoint) =>
      storedMeshNumber(
        Math.hypot(to.x - from.x, to.y - from.y),
        styleAt(format, ["ikHandles", h, key]),
      );
    const rootToMidLength = length("rootToMidLength", s, m);
    const midToTipLength = length("midToTipLength", m, e);
    // A limb segment of no length is no IK chain: the move stops short of it.
    if (rootToMidLength <= 0 || midToTipLength <= 0) return mesh;
    const reach = Math.hypot(e.x - s.x, e.y - s.y);
    const cross = (e.x - s.x) * (m.y - s.y) - (e.y - s.y) * (m.x - s.x);
    ikHandles.push({
      ...handle,
      rootToMidLength,
      midToTipLength,
      // A straight leg keeps its side: the validator only judges a visible bend.
      midJointIsLeftOfLine:
        reach > 1e-6 && Math.abs(cross) / reach > 0.5 ? cross > 0 : handle.midJointIsLeftOfLine,
    });
  }
  return { ...mesh, joints, ikHandles };
}

function boundsOf(points: readonly MeshPoint[]) {
  let minX = Infinity,
    minY = Infinity,
    maxX = -Infinity,
    maxY = -Infinity;
  for (const point of points) {
    minX = Math.min(minX, point.x);
    minY = Math.min(minY, point.y);
    maxX = Math.max(maxX, point.x);
    maxY = Math.max(maxY, point.y);
  }
  return { minX, minY, maxX, maxY };
}

/** The value edits that turn `base` into `edited`, both read from the same file. */
function meshValueEdits(
  source: MeshSource,
  base: PolyzoniaMesh,
  edited: PolyzoniaMesh,
): MeshValueEdit[] {
  const edits: MeshValueEdit[] = [];
  const number = (path: (string | number)[], before: number, after: number) => {
    if (before !== after) edits.push({ path, value: after });
  };
  edited.vertices.forEach((vertex, i) => {
    const before = base.vertices[i]!;
    number(["vertices", i, "x"], before.x, vertex.x);
    number(["vertices", i, "y"], before.y, vertex.y);
  });
  edited.layers.forEach((layer, l) =>
    layer.triangles.forEach((triangle, t) => {
      const before = base.layers[l]!.triangles[t]!.color;
      for (const channel of ["x", "y", "z", "w"] as const)
        number(
          ["layers", l, "triangles", t, "color", channel],
          before[channel],
          triangle.color[channel],
        );
    }),
  );
  edited.joints.forEach((joint, j) => {
    const before = base.joints[j]!.position;
    number(["joints", j, "position", "x"], before.x, joint.position.x);
    number(["joints", j, "position", "y"], before.y, joint.position.y);
  });
  edited.ikHandles.forEach((handle, h) => {
    const before = base.ikHandles[h]!;
    number(["ikHandles", h, "rootToMidLength"], before.rootToMidLength, handle.rootToMidLength);
    number(["ikHandles", h, "midToTipLength"], before.midToTipLength, handle.midToTipLength);
    if (before.midJointIsLeftOfLine !== handle.midJointIsLeftOfLine)
      edits.push({
        path: ["ikHandles", h, "midJointIsLeftOfLine"],
        value: handle.midJointIsLeftOfLine,
      });
  });
  // Bounds that matched the vertices keep matching them; bounds kept apart on purpose stay.
  const was = boundsOf(base.vertices);
  const now = boundsOf(edited.vertices);
  const bound = (
    key: "boundsMin" | "boundsMax",
    axis: "x" | "y",
    before: number,
    after: number,
  ) => {
    const token = meshSourceToken(source, [key, axis]);
    if (token === null || before === after) return;
    if (
      Math.abs(Number(token) - before) <= 0.001 ||
      Number(token) === storedMeshNumber(before, meshFieldStyle(source, [key, axis]), true)
    )
      edits.push({ path: [key, axis], value: after });
  };
  bound("boundsMin", "x", was.minX, now.minX);
  bound("boundsMin", "y", was.minY, now.minY);
  bound("boundsMax", "x", was.maxX, now.maxX);
  bound("boundsMax", "y", was.maxY, now.maxY);
  return edits;
}

/** The file's new text: `source` with only the edited values rewritten. */
export function saveMeshEdits(
  source: MeshSource,
  base: PolyzoniaMesh,
  edited: PolyzoniaMesh,
): string {
  return writeMeshSource(source, meshValueEdits(source, base, edited));
}
