// @effect-diagnostics nodeBuiltinImport:off -- reads Polyzonia's mesh files from disk, read only.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { describe, expect, it } from "vite-plus/test";

import { parsePolyzoniaMesh, type PolyzoniaMesh } from "./polyzoniaMesh.ts";
import {
  coincidentVertices,
  moveMeshJoint,
  moveMeshVertices,
  recolorMeshTriangles,
  saveMeshEdits,
} from "./polyzoniaMeshEdit.ts";
import {
  formatMeshNumber,
  meshFieldStyle,
  parseMeshSource,
  pythonFloatRepr,
  roundHalfEven,
  writeMeshSource,
  type MeshNumberStyle,
  type MeshSource,
} from "./polyzoniaMeshSource.ts";

// Polyzonia's meshes as the rewrite imports them, read only. Elsewhere (CI) those tests skip.
const MESH_DIR =
  process.env.POLYZONIA_MESH_DIR ??
  NodePath.join(NodeOS.homedir(), "Projects", "polyzonia-rewrite", "assets", "meshes");
const meshFiles = NodeFS.existsSync(MESH_DIR)
  ? (NodeFS.readdirSync(MESH_DIR, { recursive: true, encoding: "utf8" }) as string[])
      .filter((name) => name.endsWith(".json"))
      .toSorted()
      .map((name) => NodePath.join(MESH_DIR, name))
  : [];

/** Every value's path, for comparing two versions of a file. */
function numberTokens(text: string): Map<string, unknown> {
  const out = new Map<string, unknown>();
  const walk = (value: unknown, path: string) => {
    if (Array.isArray(value)) value.forEach((item, i) => walk(item, `${path}.${i}`));
    else if (value && typeof value === "object")
      for (const [key, item] of Object.entries(value)) walk(item, `${path}.${key}`);
    else out.set(path, value);
  };
  walk(JSON.parse(text), "");
  return out;
}

/** The layout without its numbers: two files that differ only in edited values match here. */
const layout = (text: string) =>
  text.replace(/"(?:[^"\\]|\\.)*"|-?\d+(?:\.\d+)?(?:[eE][-+]?\d+)?|true|false/g, (token) =>
    token.startsWith('"') ? token : "#",
  );

/** The paths whose values differ, compared as numbers so `1` and `1.0` count as equal. */
function changedPaths(before: string, after: string): string[] {
  const a = numberTokens(before);
  const b = numberTokens(after);
  expect([...b.keys()]).toEqual([...a.keys()]);
  return [...a].filter(([path, value]) => value !== b.get(path)).map(([path]) => path);
}

function load(text: string): { source: MeshSource; mesh: PolyzoniaMesh } {
  const source = parseMeshSource(text);
  const mesh = parsePolyzoniaMesh("mesh.json", text);
  if (!source || !mesh) throw new Error("not a mesh");
  return { source, mesh };
}

const sample = {
  vertices: [
    { x: 10.5, y: 20.25 },
    { x: 30, y: 20.25 },
    { x: 10.5, y: 40.125 },
    { x: 10.5, y: 20.25 },
  ],
  vertexAnimations: [],
  layers: [
    {
      triangles: [
        { color: { w: 1, x: 0.2800000012, y: 0.5, z: 0.25 }, indices: [0, 1, 2] },
        { color: { w: 1, x: 0.1, y: 0.1, z: 0.1 }, indices: [3, 1, 2] },
      ],
    },
  ],
  originVertexI: 0,
  directionVertexI: 1,
  boundsMin: { x: 10.5, y: 20.25 },
  boundsMax: { x: 30, y: 40.125 },
  joints: [
    { name: "Hip", parentI: -1, position: { x: 10, y: 20 } },
    { name: "Knee", parentI: 0, position: { x: 20, y: 30 } },
    { name: "Foot", parentI: 1, position: { x: 30, y: 20 } },
  ],
  weights: [0, 1, 2, 0].map((jointI) => ({ jointWeights: [{ jointI, value: 1 }] })),
  ikHandles: [
    {
      descendantJointI: -1,
      endJointI: 2,
      midJointI: 1,
      midJointIsLeftOfLine: true,
      midToTipLength: 14.1421356237,
      rootToMidLength: 14.1421356237,
      startJointI: 0,
    },
  ],
};

/** The sample in the three layouts Polyzonia's meshes use. */
const layouts: Record<MeshNumberStyle, string> = {
  // The game's writer: four spaces, ten decimals at most.
  fixed: JSON.stringify(sample, null, 4),
  // Python's json.dump: floats keep `.0`.
  repr: `${JSON.stringify(sample, null, 2).replace(/"(w|value)": 1\b/g, '"$1": 1.0')}\n`,
  // compact_mesh_json.py: one line, vertex and bounds x and y rounded half to even.
  compact: `${JSON.stringify({
    ...sample,
    vertices: sample.vertices.map((v) => ({ x: roundHalfEven(v.x), y: roundHalfEven(v.y) })),
    boundsMin: { x: 10, y: 20 },
    boundsMax: { x: 30, y: 40 },
  })}\n`,
};

describe("number style", () => {
  it("writes Python's float repr", () => {
    const cases: [number, string][] = [
      [1e-5, "1e-05"],
      [1.5e-7, "1.5e-07"],
      [0.0001, "0.0001"],
      [0.00012, "0.00012"],
      [123, "123.0"],
      [1e16, "1e+16"],
      [1.2345678901234568e16, "1.2345678901234568e+16"],
      [0.1, "0.1"],
      [-0.30000000000000004, "-0.30000000000000004"],
      [5e-324, "5e-324"],
      [1.7976931348623157e308, "1.7976931348623157e+308"],
      [123456789012345.6, "123456789012345.6"],
      [-2.5e-5, "-2.5e-05"],
      [0.5019607843137255, "0.5019607843137255"],
      [1e15, "1000000000000000.0"],
    ];
    for (const [value, text] of cases) expect(pythonFloatRepr(value)).toBe(text);
  });

  it("rounds half to even like Python's round", () => {
    const values = [0.5, 1.5, 2.5, -0.5, -1.5, -2.5, 2.4999999999999996, 3.5000000000000004, -0.4];
    expect(values.map(roundHalfEven)).toEqual([0, 2, 2, 0, -2, -2, 2, 4, 0]);
    expect(Object.is(roundHalfEven(-0.4), -0)).toBe(false);
  });

  it("formats each style the way its writer does", () => {
    expect(formatMeshNumber(0.5019607843137255, "fixed")).toBe("0.5019607843");
    expect(formatMeshNumber(12, "fixed")).toBe("12");
    expect(formatMeshNumber(-0.00000000001, "fixed")).toBe("0");
    expect(formatMeshNumber(-0, "fixed")).toBe("-0");
    expect(formatMeshNumber(-0, "repr", { previous: "-0.0" })).toBe("-0.0");
    expect(formatMeshNumber(-0, "compact")).toBe("0");
    expect(formatMeshNumber(12, "repr", { previous: "3.5" })).toBe("12.0");
    expect(formatMeshNumber(12, "repr", { previous: "3" })).toBe("12");
    expect(formatMeshNumber(12.5, "repr", { previous: "3" })).toBe("12.5");
    expect(formatMeshNumber(12.5, "compact", { coordinate: true })).toBe("12");
    expect(formatMeshNumber(13.5, "compact", { coordinate: true })).toBe("14");
    expect(formatMeshNumber(12, "compact")).toBe("12");
    expect(formatMeshNumber(0.5019607843137255, "compact")).toBe("0.5019607843137255");
  });

  it("tells the three layouts apart", () => {
    for (const [style, text] of Object.entries(layouts))
      expect(parseMeshSource(text)?.style, style).toBe(style);
  });
});

describe("saving a sample in each layout", () => {
  it.each(Object.entries(layouts) as [MeshNumberStyle, string][])(
    "%s: keeps the file without edits and changes only edited values",
    (style, text) => {
      const { source, mesh } = load(text);
      expect(writeMeshSource(source, [])).toBe(text);
      expect(saveMeshEdits(source, mesh, mesh)).toBe(text);

      // Vertex 0 and its twin, vertex 3, move together; the bounds follow.
      const twins = coincidentVertices(mesh, 0);
      expect(twins).toEqual([0, 3]);
      const moved = moveMeshVertices(mesh, twins, { x: 5.257, y: 21.5 }, source);
      const saved = saveMeshEdits(source, mesh, moved);
      expect(layout(saved)).toBe(layout(text));
      expect(changedPaths(text, saved)).toEqual([
        ".vertices.0.x",
        ".vertices.0.y",
        ".vertices.3.x",
        ".vertices.3.y",
        ".boundsMin.x",
      ]);
      const reread = load(saved).mesh;
      expect(reread.vertices).toEqual(moved.vertices);
      if (style === "compact") expect(reread.vertices[0]).toEqual({ x: 5, y: 22 });
      else expect(reread.vertices[0]).toEqual({ x: 5.26, y: 21.5 });
    },
  );

  it("writes new values in the file's own number style", () => {
    const { source, mesh } = load(layouts.fixed);
    const red = recolorMeshTriangles(
      mesh,
      [{ layer: 0, triangle: 1 }],
      { x: 128 / 255, y: 0, z: 1 },
      source,
    );
    expect(saveMeshEdits(source, mesh, red)).toContain(
      '"w": 1,\n                        "x": 0.5019607843,\n                        "y": 0,\n                        "z": 1\n',
    );
    const repr = load(layouts.repr);
    const reprGreen = recolorMeshTriangles(
      repr.mesh,
      [{ layer: 0, triangle: 1 }],
      { x: 0, y: 128 / 255, z: 1 },
      repr.source,
    );
    // `x` is written as the game wrote that field (the next test), `y` and `z` as Python.
    expect(saveMeshEdits(repr.source, repr.mesh, reprGreen)).toContain(
      '"w": 1.0,\n            "x": 0,\n            "y": 0.5019607843137255,\n            "z": 1.0\n',
    );
  });

  it("writes a field in the style its own numbers show, in a file that mixes them", () => {
    // The Python file's colour `x` holds the game's ten decimals (0.2800000012): a value a script
    // carried over. New values there keep that style, the rest of the file Python's.
    const { source, mesh } = load(layouts.repr);
    expect(source.style).toBe("repr");
    expect(meshFieldStyle(source, ["layers", 0, "triangles", 1, "color", "x"])).toBe("fixed");
    const painted = recolorMeshTriangles(
      mesh,
      [{ layer: 0, triangle: 1 }],
      { x: 128 / 255, y: 128 / 255, z: 1 },
      source,
    );
    expect(saveMeshEdits(source, mesh, painted)).toContain(
      '"x": 0.5019607843,\n            "y": 0.5019607843137255,',
    );
    expect(load(saveMeshEdits(source, mesh, painted)).mesh.layers).toEqual(painted.layers);
  });

  it("refuses a file with a key twice, which readers and the writer would take differently", () => {
    expect(parseMeshSource('{"vertices": [{"x": 1, "y": 2, "x": 3}]}')).toBeNull();
  });

  it("moves a vertex by whole hundredths, so an axis it did not move keeps its digits", () => {
    const point = { x: 1.2345678901, y: 7.1922912598 };
    const vertices = sample.vertices.map((vertex, i) => (i === 1 ? point : vertex));
    const text = JSON.stringify({ ...sample, vertices }, null, 4);
    const { source, mesh } = load(text);
    // Three units right, and a hair's breadth down that rounds to no move.
    const moved = moveMeshVertices(mesh, [1], { x: 4.2345678901, y: 7.1942912598 }, source);
    expect(moved.vertices[1]).toEqual({ x: 4.2345678901, y: 7.1922912598 });
    expect(changedPaths(text, saveMeshEdits(source, mesh, moved))).toEqual([".vertices.1.x"]);
  });

  it("moves a joint and keeps its IK handle true to the new rest pose", () => {
    const { source, mesh } = load(layouts.fixed);
    const moved = moveMeshJoint(mesh, 1, { x: 20, y: 10 }, source);
    const saved = saveMeshEdits(source, mesh, moved);
    expect(changedPaths(layouts.fixed, saved)).toEqual([
      ".joints.1.position.y",
      ".ikHandles.0.midJointIsLeftOfLine",
    ]);
    // The knee went to the other side of the hip-foot line; both bones keep their length.
    expect(load(saved).mesh.ikHandles[0]!.midJointIsLeftOfLine).toBe(false);
    const longer = moveMeshJoint(mesh, 2, { x: 40, y: 20 }, source);
    expect(changedPaths(layouts.fixed, saveMeshEdits(source, mesh, longer))).toEqual([
      ".joints.2.position.x",
      ".ikHandles.0.midToTipLength",
    ]);
    expect(longer.ikHandles[0]!.midToTipLength).toBe(22.360679775);
    // A knee dragged onto the hip would leave a bone of no length: the move stops short of it.
    const hip = mesh.joints[0]!.position;
    expect(moveMeshJoint(mesh, 1, hip, source)).toBe(mesh);
    const all = moveMeshJoint(mesh, 0, { x: 11, y: 20 }, source, true);
    expect(all.joints.map((joint) => joint.position.x)).toEqual([11, 21, 31]);
    expect(all.ikHandles).toEqual(mesh.ikHandles);
  });
});

describe.skipIf(meshFiles.length === 0)("Polyzonia's meshes", () => {
  const files = meshFiles.map((file) => ({ file, text: NodeFS.readFileSync(file, "utf8") }));

  it("load and save byte for byte with no change", () => {
    for (const { file, text } of files) {
      const source = parseMeshSource(text);
      expect(source, file).not.toBeNull();
      expect(writeMeshSource(source!, []), file).toBe(text);
      const mesh = parsePolyzoniaMesh(file, text);
      if (mesh) expect(saveMeshEdits(source!, mesh, mesh), file).toBe(text);
    }
  });

  // The style decides only edited values, so files mixing styles still save; most are pure.
  it("write their own numbers back as written", () => {
    const impure: string[] = [];
    for (const { file, text } of files) {
      const source = parseMeshSource(text)!;
      let pure = true;
      const visit = (node: MeshSource["root"]) => {
        if (node.kind === "object") for (const [, child] of node.entries) visit(child);
        else if (node.kind === "array") for (const child of node.items) visit(child);
        else if (/^-|^\d/.test(node.text)) {
          const style = source.fieldStyles.get(node.field) ?? source.style;
          const written = formatMeshNumber(Number(node.text), style, {
            previous: node.text,
            coordinate: node.coordinate,
          });
          if (written !== node.text) pure = false;
        }
      };
      visit(source.root);
      if (!pure) impure.push(NodePath.relative(MESH_DIR, file));
    }
    expect(impure.length, impure.join(", ")).toBeLessThanOrEqual(Math.ceil(files.length * 0.03));
  });

  const editable = () =>
    files.flatMap(({ file, text }) => {
      const source = parseMeshSource(text);
      const mesh = parsePolyzoniaMesh(file, text);
      return source && mesh ? [{ file, text, source, mesh }] : [];
    });

  it("change only the moved vertices (and the bounds they push)", () => {
    for (const { file, text, source, mesh } of editable()) {
      const index = Math.floor(mesh.vertices.length / 2);
      const twins = coincidentVertices(mesh, index);
      const start = mesh.vertices[index]!;
      const moved = moveMeshVertices(mesh, twins, { x: start.x + 3.33, y: start.y - 2.71 }, source);
      const saved = saveMeshEdits(source, mesh, moved);
      expect(layout(saved), file).toBe(layout(text));
      const changed = changedPaths(text, saved);
      // Decal vertices on a triangle through a moved vertex follow it.
      const followers = mesh.decals.flatMap((decal) =>
        mesh.layers[decal.layerI]!.triangles[decal.triangleI]!.indices.some((i) =>
          twins.includes(i),
        )
          ? [decal.vertexI]
          : [],
      );
      const allowed = new Set(
        [...twins, ...followers]
          .flatMap((i) => [`.vertices.${i}.x`, `.vertices.${i}.y`])
          .concat([".boundsMin.x", ".boundsMin.y", ".boundsMax.x", ".boundsMax.y"]),
      );
      expect(
        changed.filter((path) => !allowed.has(path)),
        file,
      ).toEqual([]);
      for (const i of twins) expect(changed, file).toContain(`.vertices.${i}.x`);
      expect(parsePolyzoniaMesh(file, saved)!.vertices, file).toEqual(moved.vertices);
    }
  });

  it("change only the recoloured triangles' colours", () => {
    for (const { file, text, source, mesh } of editable()) {
      const layer = mesh.layers.findIndex((item) => item.triangles.length > 1);
      if (layer < 0) continue;
      const refs = [
        { layer, triangle: 0 },
        { layer, triangle: 1 },
      ];
      const painted = recolorMeshTriangles(
        mesh,
        refs,
        { x: 201 / 255, y: 13 / 255, z: 77 / 255 },
        source,
      );
      const saved = saveMeshEdits(source, mesh, painted);
      expect(layout(saved), file).toBe(layout(text));
      const changed = changedPaths(text, saved);
      expect(
        changed.filter((path) => !/^\.layers\.\d+\.triangles\.[01]\.color\.[xyz]$/.test(path)),
        file,
      ).toEqual([]);
      expect(changed.length, file).toBeGreaterThan(0);
      expect(parsePolyzoniaMesh(file, saved)!.layers, file).toEqual(painted.layers);
    }
  });

  it("change only the moved joint and its IK handles", () => {
    for (const { file, text, source, mesh } of editable()) {
      if (!mesh.joints.length) continue;
      const handle = mesh.ikHandles[0];
      const index = handle ? handle.midJointI : mesh.joints.length - 1;
      const start = mesh.joints[index]!.position;
      const moved = moveMeshJoint(mesh, index, { x: start.x + 4.5, y: start.y + 1.25 }, source);
      const saved = saveMeshEdits(source, mesh, moved);
      expect(layout(saved), file).toBe(layout(text));
      const changed = changedPaths(text, saved);
      expect(
        changed.filter(
          (path) =>
            path !== `.joints.${index}.position.x` &&
            path !== `.joints.${index}.position.y` &&
            !/^\.ikHandles\.\d+\.(rootToMidLength|midToTipLength|midJointIsLeftOfLine)$/.test(path),
        ),
        file,
      ).toEqual([]);
      expect(changed, file).toContain(`.joints.${index}.position.x`);
      const reread = parsePolyzoniaMesh(file, saved)!;
      expect(reread.joints, file).toEqual(moved.joints);
      expect(reread.ikHandles, file).toEqual(moved.ikHandles);
    }
  });
});
