// @effect-diagnostics nodeBuiltinImport:off -- reads the rewrite's L-system files from disk, read only.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { describe, expect, it } from "vite-plus/test";

import {
  isPolyzoniaLsystemPath,
  parsePolyzoniaLsystem,
  saveLsystemEdits,
  withLsystemRules,
} from "./polyzoniaLsystem.ts";
import {
  formatJsonString,
  meshSourceToken,
  parseMeshSource,
  writeMeshSource,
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
});
