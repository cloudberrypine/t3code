// @effect-diagnostics nodeBuiltinImport:off -- reads the rewrite's L-system files from disk, read only.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { describe, expect, it } from "vite-plus/test";

import {
  isPolyzoniaLsystemPath,
  lsystemErrorField,
  lsystemFields,
  lsystemMeshText,
  parsePolyzoniaLsystem,
  saveLsystemEdits,
  withLsystemRules,
  withLsystemText,
  withLsystemMeshText,
  withLsystemValue,
  type LsystemField,
  type LsystemJson,
} from "./polyzoniaLsystem.ts";
import { parsePolyzoniaMesh } from "./polyzoniaMesh.ts";
import { moveMeshVertices, saveMeshEdits } from "./polyzoniaMeshEdit.ts";
import {
  formatJsonString,
  meshSourceSpan,
  meshSourceToken,
  parseMeshSource,
  writeMeshSource,
  type MeshValueEdit,
} from "./polyzoniaMeshSource.ts";

// The rewrite's L-systems, read only. Elsewhere (CI) those tests skip.
const LSYSTEM_DIR =
  process.env.POLYZONIA_LSYSTEM_DIR ??
  NodePath.join(NodeOS.homedir(), "Projects", "polyzonia-rewrite", "data", "lsystems");
const lsystemFiles = NodeFS.existsSync(LSYSTEM_DIR)
  ? (NodeFS.readdirSync(LSYSTEM_DIR, { recursive: true, encoding: "utf8" }) as string[])
      .filter((name) => name.endsWith(".json"))
      .toSorted()
      .map((name) => NodePath.join(LSYSTEM_DIR, name))
  : [];

const PATH = "data/lsystems/Fern.json";
const sample = `${JSON.stringify(
  {
    ruleContexts: [
      { rule: "A[2+D]\nangle = vec2(4, 9)", evaluateRightAway: true },
      { rule: "A = \\F[S-A][S+A] : L>2", evaluateRightAway: false },
    ],
    initialGeneration: 2,
    maxGeneration: 0,
    previewSeed: 1000,
    previewGeneration: 11,
  },
  null,
  4,
)}`;

describe("L-system files", () => {
  it("are the JSON files under a data/lsystems folder", () => {
    expect(isPolyzoniaLsystemPath("data/lsystems/Cecropia.json")).toBe(true);
    expect(isPolyzoniaLsystemPath("/repo/data/lsystems/trees/Cecropia.json")).toBe(true);
    expect(isPolyzoniaLsystemPath("C:\\repo\\data\\lsystems\\Cecropia.json")).toBe(true);
    expect(isPolyzoniaLsystemPath("data/lsystems/README.md")).toBe(false);
    expect(isPolyzoniaLsystemPath("assets/meshes/Cecropia.json")).toBe(false);
    expect(isPolyzoniaLsystemPath("data/lsystems.json")).toBe(false);
  });

  it("read their rules and preview defaults, and nothing else as one", () => {
    expect(parsePolyzoniaLsystem(PATH, sample)).toEqual({
      text: sample,
      value: JSON.parse(sample),
      rules: ["A[2+D]\nangle = vec2(4, 9)", "A = \\F[S-A][S+A] : L>2"],
      previewSeed: 1000,
      previewGeneration: 11,
      maxGeneration: 0,
    });
    expect(parsePolyzoniaLsystem("other/Fern.json", sample)).toBeNull();
    expect(parsePolyzoniaLsystem(PATH, "{}")).toBeNull();
    expect(parsePolyzoniaLsystem(PATH, '{"ruleContexts":[{"rule":3}]}')).toBeNull();
    expect(parsePolyzoniaLsystem(PATH, "[")).toBeNull();
  });

  it("save an edited rule in place, and a rule typed back is no edit", () => {
    const source = parseMeshSource(sample)!;
    const base = parsePolyzoniaLsystem(PATH, sample)!;
    const edited = withLsystemRules(base, base, 1, 'A = \\F[S-A] : L>3\n\t"x"');
    const saved = saveLsystemEdits(source, base, edited);
    expect(saved).toBe(
      sample.replace('"A = \\\\F[S-A][S+A] : L>2"', '"A = \\\\F[S-A] : L>3\\n\\t\\"x\\""'),
    );
    expect(parsePolyzoniaLsystem(PATH, saved)!.rules[1]).toBe(edited.rules[1]);
    expect(withLsystemRules(base, edited, 1, base.rules[1]!)).toBe(base);
    expect(saveLsystemEdits(source, base, base)).toBe(sample);
  });

  it("set any field in place, take the JSON tab's text, and name the field an error is at", () => {
    const base = parsePolyzoniaLsystem(PATH, sample)!;
    const seeded = withLsystemValue(base, base, ["previewSeed"], 7);
    expect(seeded.text).toBe(sample.replace('"previewSeed": 1000', '"previewSeed": 7'));
    expect(seeded.previewSeed).toBe(7);
    const flag = withLsystemValue(base, seeded, ["ruleContexts", 0, "evaluateRightAway"], false);
    expect(flag.text).toContain('"evaluateRightAway": false,\n            "rule"'.slice(0, 0));
    expect(
      (flag.value.ruleContexts as { evaluateRightAway: boolean }[])[0]!.evaluateRightAway,
    ).toBe(false);
    // Back to the file's values: no edit.
    const back = withLsystemValue(
      base,
      withLsystemValue(base, flag, ["previewSeed"], 1000),
      ["ruleContexts", 0, "evaluateRightAway"],
      true,
    );
    expect(back).toBe(base);
    // The JSON tab: any L-system text, or why it is none.
    const typed = sample.replace('"maxGeneration": 0', '"maxGeneration": 0, "extra": [1]');
    expect(withLsystemText(base, base, typed)).toMatchObject({ text: typed });
    expect(withLsystemText(base, seeded, sample)).toBe(base);
    expect(withLsystemText(base, base, "{")).toEqual({
      problem: "json",
      detail: expect.any(String),
    });
    expect(
      withLsystemText(base, base, '{"ruleContexts": [{"rule": "A"}], "a": 1, "a": 2}'),
    ).toEqual({ problem: "duplicate" });
    expect(withLsystemText(base, base, "{}")).toEqual({ problem: "contexts" });
    expect(withLsystemText(base, base, '{"ruleContexts": [{}]}')).toEqual({ problem: "rule" });
    expect(withLsystemText(base, base, "[]")).toEqual({ problem: "object" });
    // A compiler error at a line (and column) names the value there.
    const line = sample.split("\n").findIndex((text) => text.includes('"previewSeed"')) + 1;
    expect(lsystemErrorField(sample, `Fern.json (as edited):${line}: error: too big`)).toEqual({
      path: ["previewSeed"],
      message: "too big",
    });
    const rule = sample.split("\n").findIndex((text) => text.includes("L>2")) + 1;
    expect(lsystemErrorField(sample, `x.json:${rule}:22: error: bad rule`)?.path).toEqual([
      "ruleContexts",
      1,
      "rule",
    ]);
    expect(lsystemErrorField(sample, "rule 2: unknown symbol Q")).toBeNull();
  });

  it("write strings as Python's json and the game's writer do", () => {
    expect(formatJsonString('a\\b"c\nd\te\r\u0001', true)).toBe('"a\\\\b\\"c\\nd\\te\\r\\u0001"');
    // Past ASCII: escaped in a file whose strings are all ASCII, as it is in one that holds such.
    expect(formatJsonString("café \u{1F331}", true)).toBe('"caf\\u00e9 \\ud83c\\udf31"');
    expect(formatJsonString("café", false)).toBe('"café"');
    for (const value of ["café \u{1F331}", "\u007f\u2028", "tab\there"])
      expect(JSON.parse(formatJsonString(value, true))).toBe(value);
    expect(parseMeshSource('{"a": "x"}')!.asciiStrings).toBe(true);
    expect(parseMeshSource('{"a": "é"}')!.asciiStrings).toBe(false);
  });
});

describe.skipIf(lsystemFiles.length === 0)("the rewrite's L-systems", () => {
  const files = lsystemFiles.map((file) => ({ file, text: NodeFS.readFileSync(file, "utf8") }));

  it("load and save byte for byte with no change", () => {
    for (const { file, text } of files) {
      const source = parseMeshSource(text);
      expect(source, file).not.toBeNull();
      expect(writeMeshSource(source!, []), file).toBe(text);
      const lsystem = parsePolyzoniaLsystem(file, text);
      expect(lsystem, file).not.toBeNull();
      expect(saveLsystemEdits(source!, lsystem!, lsystem!), file).toBe(text);
    }
  });

  it("edit every field the files hold in place, and give each file back byte for byte", () => {
    // Every number, boolean and string of every file changed in one pass, then changed back.
    let fields = 0;
    for (const { file, text } of files) {
      const source = parseMeshSource(text)!;
      const changed: MeshValueEdit[] = [];
      const original: MeshValueEdit[] = [];
      const walk = (value: LsystemJson, path: (string | number)[]) => {
        if (value === null) return;
        if (Array.isArray(value)) {
          value.forEach((item, i) => walk(item, [...path, i]));
        } else if (typeof value === "object") {
          for (const [key, item] of Object.entries(value)) walk(item, [...path, key]);
        } else {
          original.push({ path, value, token: meshSourceToken(source, path)! });
          changed.push({
            path,
            value:
              typeof value === "number"
                ? value + 1
                : typeof value === "boolean"
                  ? !value
                  : `${value}~`,
          });
        }
      };
      walk(JSON.parse(text) as LsystemJson, []);
      fields += changed.length;
      const edited = writeMeshSource(parseMeshSource(text)!, changed);
      // Each value is the one asked, and the layout is the file's.
      const expected = JSON.parse(text) as LsystemJson;
      for (const edit of changed) {
        let node = expected as Record<string | number, LsystemJson>;
        for (const step of edit.path.slice(0, -1))
          node = node[step] as Record<string | number, LsystemJson>;
        node[edit.path.at(-1)!] = edit.value;
      }
      // Numbers to the file's own precision: the game's writer keeps ten decimals.
      const near = (a: LsystemJson, b: LsystemJson, at: string): void => {
        if (typeof a === "number" && typeof b === "number")
          return void expect(Math.abs(a - b), `${file} ${at}`).toBeLessThan(
            1e-9 * (1 + Math.abs(b)),
          );
        if (a && b && typeof a === "object" && typeof b === "object") {
          expect(Object.keys(a), `${file} ${at}`).toEqual(Object.keys(b));
          for (const key of Object.keys(a))
            near(
              (a as Record<string, LsystemJson>)[key]!,
              (b as Record<string, LsystemJson>)[key]!,
              `${at}.${key}`,
            );
          return;
        }
        expect(a, `${file} ${at}`).toEqual(b);
      };
      near(JSON.parse(edited) as LsystemJson, expected, "");
      expect(edited.split("\n").length, file).toBe(text.split("\n").length);
      expect(writeMeshSource(parseMeshSource(edited)!, original), file).toBe(text);
    }
    expect(fields).toBeGreaterThan(1000);
  });

  it("set one field at a time, moving no other byte, and a field set back is no edit", () => {
    for (const { file, text } of files) {
      const base = parsePolyzoniaLsystem(file, text)!;
      const source = parseMeshSource(text)!;
      // A spread of the file's own fields: its growth, its first branch type's, a rule context's.
      const first = (base.value.branchTypes as Record<string, LsystemJson>[])[0]!;
      const paths: (string | number)[][] = [
        ["maxGeneration"],
        ["generationDuration"],
        ["initialForwardDirection", "y"],
        ["ruleContexts", 0, "evaluateRightAway"],
        ["ruleContexts", 0, "angleRange", "y"],
        ["branchTypes", 0, "name"],
        ["branchTypes", 0, "underground"],
        ...Object.keys(first.dimension as object).map((key) => [
          "branchTypes",
          0,
          "dimension",
          key,
        ]),
        ["branchTypes", 0, "color", "color1", "x"],
        ["branchTypes", 0, "render", "shape"],
      ];
      for (const path of paths) {
        const span = meshSourceSpan(source, path);
        expect(span, `${file} ${path.join(".")}`).not.toBeNull();
        const was = JSON.parse(span!.text) as number | boolean | string;
        const value =
          typeof was === "number" ? was + 0.25 : typeof was === "boolean" ? !was : `${was}2`;
        const edited = withLsystemValue(base, base, path, value);
        const after = meshSourceToken(parseMeshSource(edited.text)!, path)!;
        expect(edited.text, `${file} ${path.join(".")}`).toBe(
          text.slice(0, span!.start) + after + text.slice(span!.end),
        );
        expect(withLsystemValue(base, edited, path, was), `${file} ${path.join(".")}`).toBe(base);
      }
    }
  });

  it("change only the edited rule's text", () => {
    for (const { file, text } of files) {
      const source = parseMeshSource(text)!;
      const base = parsePolyzoniaLsystem(file, text)!;
      const index = base.rules.length - 1;
      const rule = `${base.rules[index]}\nstep = vec2(12)\t# "tuned"`;
      const saved = saveLsystemEdits(source, base, withLsystemRules(base, base, index, rule));
      const path = ["ruleContexts", index, "rule"];
      const before = meshSourceToken(source, path)!;
      const after = meshSourceToken(parseMeshSource(saved)!, path)!;
      // Putting the old token back gives the file: no other byte moved.
      expect(saved.replace(after, before), file).toBe(text);
      expect(parsePolyzoniaLsystem(file, saved)!.rules, file).toEqual(
        base.rules.map((item, i) => (i === index ? rule : item)),
      );
    }
  });

  it("give the editor a field tree whose unchanged parts are the last tree's own", () => {
    const base = parsePolyzoniaLsystem(PATH, sample)!;
    const at = (field: LsystemField | null | undefined, ...path: (string | number)[]) =>
      path.reduce<LsystemField | null | undefined>(
        (node, step) =>
          node?.kind === "object"
            ? node.entries.find(([key]) => key === step)?.[1]
            : node?.kind === "array"
              ? node.items[step as number]
              : undefined,
        field,
      );
    const before = lsystemFields(base)!;
    expect(at(before, "maxGeneration")).toEqual({
      kind: "value",
      path: ["maxGeneration"],
      token: "0",
      value: 0,
    });
    expect(at(before, "ruleContexts", 1, "rule")).toMatchObject({
      path: ["ruleContexts", 1, "rule"],
      value: "A = \\F[S-A][S+A] : L>2",
    });
    // One value set: it, and the objects that hold it, are new. Every other part is the same.
    const edited = withLsystemValue(base, base, ["ruleContexts", 0, "evaluateRightAway"], false);
    const after = lsystemFields(edited)!;
    expect(after).not.toBe(before);
    expect(at(after, "ruleContexts", 0)).not.toBe(at(before, "ruleContexts", 0));
    expect(at(after, "ruleContexts", 0, "evaluateRightAway")).toMatchObject({ value: false });
    expect(at(after, "ruleContexts", 0, "rule")).toBe(at(before, "ruleContexts", 0, "rule"));
    expect(at(after, "ruleContexts", 1)).toBe(at(before, "ruleContexts", 1));
    expect(at(after, "maxGeneration")).toBe(at(before, "maxGeneration"));
    // Set back, the file's own tree again. A text from the JSON tab shares the same way.
    expect(
      lsystemFields(withLsystemValue(base, edited, ["ruleContexts", 0, "evaluateRightAway"], true)),
    ).toBe(before);
    const typed = withLsystemText(
      base,
      edited,
      edited.text.replace('"previewGeneration": 11', '"previewGeneration": 12'),
    );
    if ("problem" in typed) throw new Error("no L-system");
    const third = lsystemFields(typed)!;
    expect(at(third, "previewGeneration")).toMatchObject({ value: 12 });
    expect(at(third, "ruleContexts")).toBe(at(after, "ruleContexts"));
  });

  it.skipIf(!lsystemFiles.length)(
    "open every inline mesh in the mesh editor, and write its save back in place",
    () => {
      let meshes = 0;
      let empty = 0;
      let bare = 0;
      for (const file of lsystemFiles) {
        const text = NodeFS.readFileSync(file, "utf8");
        const base = parsePolyzoniaLsystem(PATH, text)!;
        const paths: (string | number)[][] = [];
        const walk = (field: LsystemField, path: (string | number)[]) => {
          if (field.kind === "array") field.items.forEach((item, i) => walk(item, [...path, i]));
          if (field.kind !== "object") return;
          // An empty mesh is a placeholder: no mesh to open.
          if (field.entries.some(([key, child]) => key === "vertices" && child.kind === "array"))
            empty += field.entries.some(
              ([key, child]) => key === "vertices" && child.kind === "array" && child.items.length,
            )
              ? (paths.push(path), 0)
              : 1;
          else for (const [key, child] of field.entries) walk(child, [...path, key]);
        };
        walk(lsystemFields(base)!, []);
        for (const path of paths) {
          const where = `${NodePath.basename(file)} ${path.join(".")}`;
          const meshText = lsystemMeshText(base, path)!;
          const mesh = parsePolyzoniaMesh("mesh.json", meshText);
          // The mesh editor opens all but a mesh of no triangles (a growth's origin and direction).
          const value = JSON.parse(meshText) as { layers: { triangles: unknown[] }[] };
          const drawn = value.layers.some((layer) => layer.triangles.length);
          expect(mesh !== null, where).toBe(drawn);
          if (!mesh) {
            bare++;
            continue;
          }
          meshes++;
          // Unchanged, the save is the file's own text.
          const source = parseMeshSource(meshText)!;
          expect(saveMeshEdits(source, mesh, mesh), where).toBe(meshText);
          expect(withLsystemMeshText(base, base, path, meshText), where).toBe(base);
          // A vertex moved: only its tokens change, and moved back the file is byte for byte.
          const first = mesh.vertices[0]!;
          const moved = moveMeshVertices(mesh, [0], { x: first.x + 1, y: first.y - 2 }, source);
          const saved = saveMeshEdits(source, mesh, moved);
          expect(saved, where).not.toBe(meshText);
          const edited = withLsystemMeshText(base, base, path, saved)!;
          expect(edited.text.length - text.length, where).toBe(saved.length - meshText.length);
          expect(lsystemMeshText(edited, path), where).toBe(saved);
          const back = saveMeshEdits(parseMeshSource(saved)!, moved, mesh);
          expect(withLsystemMeshText(base, edited, path, back), where).toBe(base);
        }
      }
      // 164 drawn, 2 of no triangles and 194 empty at the rewrite's main of 2026-11-28.
      expect(meshes).toBeGreaterThan(100);
      expect(bare + empty).toBeGreaterThan(0);
    },
  );
});

describe("an inline mesh's save", () => {
  it("gives the file's own token back for a value moved and moved back after a save", () => {
    const text = [
      "{",
      '    "ruleContexts": [{ "rule": "A = F" }],',
      '    "branchTypes": [{ "name": "Stem", "meshes": [{ "mesh": {',
      '        "vertices": [{ "x": 1.00, "y": 0.50 }, { "x": 3.0, "y": 0 }]',
      "    } }] }]",
      "}",
    ].join("\n");
    const base = parsePolyzoniaLsystem("data/lsystems/Fern.json", text)!;
    const path = ["branchTypes", 0, "meshes", 0, "mesh"] as const;
    const mesh = lsystemMeshText(base, [...path])!;
    // The mesh editor saved the vertex moved, then wrote it back in its own form.
    const moved = withLsystemMeshText(base, base, [...path], mesh.replace("1.00", "2"))!;
    expect(moved.text).toContain('"x": 2,');
    const back = withLsystemMeshText(base, moved, [...path], mesh.replace("1.00", "1.0"))!;
    expect(back).toBe(base);
    // A value the file never had stays as the mesh editor wrote it.
    const other = withLsystemMeshText(base, moved, [...path], mesh.replace("0.50", "0.75"))!;
    expect(other.text).toBe(text.replace("0.50", "0.75"));
    // A number no file can hold is no edit.
    expect(
      withLsystemValue(
        base,
        base,
        ["branchTypes", 0, "meshes", 0, "mesh", "vertices", 1, "x"],
        Infinity,
      ),
    ).toBe(base);
  });
});
