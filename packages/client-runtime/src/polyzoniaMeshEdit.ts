/**
 * Mesh editing for the preview: move vertices, recolour triangles and move joints in the rest
 * pose, then save only what changed (polyzoniaMeshSource.ts writes each value in the file's own
 * style). Every edit stores the value the file will hold, so the mesh on screen after a save is
 * the mesh the file reads back as.
 */
import type { MeshJoint, MeshPoint, PolyzoniaMesh } from "./polyzoniaMesh.ts";
import {
  meshSourceToken,
  storedMeshNumber,
  writeMeshSource,
  type MeshNumberStyle,
  type MeshSource,
  type MeshValueEdit,
} from "./polyzoniaMeshSource.ts";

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

/** Positions the editor writes: whole units where the file rounds them, else hundredths. */
function quantizeMeshPoint(
  point: MeshPoint,
  style: MeshNumberStyle,
  coordinate: boolean,
): MeshPoint {
  // `+ 0` turns a negative zero positive, which no writer would print as `-0`.
  const step = (value: number) =>
    storedMeshNumber(Math.round(value * 100) / 100, style, coordinate) + 0;
  return { x: step(point.x), y: step(point.y) };
}

/** Moves the vertices so the first one lands on `target`, the rest by the same offset. */
export function moveMeshVertices(
  mesh: PolyzoniaMesh,
  indices: readonly number[],
  target: MeshPoint,
  style: MeshNumberStyle,
): PolyzoniaMesh {
  const first = mesh.vertices[indices[0]!];
  if (!first) return mesh;
  const moved = quantizeMeshPoint(target, style, true);
  if (moved.x === first.x && moved.y === first.y) return mesh;
  const dx = moved.x - first.x;
  const dy = moved.y - first.y;
  const set = new Set(indices);
  return {
    ...mesh,
    vertices: mesh.vertices.map((vertex, i) =>
      !set.has(i)
        ? vertex
        : i === indices[0]
          ? moved
          : quantizeMeshPoint({ x: vertex.x + dx, y: vertex.y + dy }, style, true),
    ),
  };
}

/** Sets red, green and blue; each triangle keeps its own alpha. */
export function recolorMeshTriangles(
  mesh: PolyzoniaMesh,
  refs: readonly MeshTriangleRef[],
  color: { readonly r: number; readonly g: number; readonly b: number },
  style: MeshNumberStyle,
): PolyzoniaMesh {
  const byLayer = new Map<number, Set<number>>();
  for (const ref of refs) {
    const set = byLayer.get(ref.layer) ?? new Set<number>();
    set.add(ref.triangle);
    byLayer.set(ref.layer, set);
  }
  const channel = (value: number) => storedMeshNumber(value / 255, style);
  const next = { x: channel(color.r), y: channel(color.g), z: channel(color.b) };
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
  style: MeshNumberStyle,
  withDescendants = false,
): PolyzoniaMesh {
  const joint = mesh.joints[index];
  if (!joint) return mesh;
  const moved = quantizeMeshPoint(target, style, false);
  const dx = moved.x - joint.position.x;
  const dy = moved.y - joint.position.y;
  if (dx === 0 && dy === 0) return mesh;
  const set = withDescendants ? descendantsOf(mesh.joints, index) : new Set([index]);
  const joints = mesh.joints.map((item, i) =>
    !set.has(i)
      ? item
      : {
          ...item,
          position:
            i === index
              ? moved
              : quantizeMeshPoint(
                  { x: item.position.x + dx, y: item.position.y + dy },
                  style,
                  false,
                ),
        },
  );
  const ikHandles = mesh.ikHandles.map((handle) => {
    if (![handle.startJointI, handle.midJointI, handle.endJointI].some((i) => set.has(i)))
      return handle;
    const s = joints[handle.startJointI]!.position;
    const m = joints[handle.midJointI]!.position;
    const e = joints[handle.endJointI]!.position;
    const reach = Math.hypot(e.x - s.x, e.y - s.y);
    const cross = (e.x - s.x) * (m.y - s.y) - (e.y - s.y) * (m.x - s.x);
    return {
      ...handle,
      rootToMidLength: storedMeshNumber(Math.hypot(m.x - s.x, m.y - s.y), style),
      midToTipLength: storedMeshNumber(Math.hypot(e.x - m.x, e.y - m.y), style),
      // A straight leg keeps its side: the validator only judges a visible bend.
      midJointIsLeftOfLine:
        reach > 1e-6 && Math.abs(cross) / reach > 0.5 ? cross > 0 : handle.midJointIsLeftOfLine,
    };
  });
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
      Number(token) === storedMeshNumber(before, source.style, true)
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
