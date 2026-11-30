// @effect-diagnostics nodeBuiltinImport:off - reads the engine's real data files from disk when present.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { describe, expect, it } from "vite-plus/test";

import {
  POLYZONIA_TEXT_TYPES,
  POLYZONIA_TEXT_UNITS,
  analyzePolyzoniaText,
  createPolyzoniaTextRevisionSemantics,
  highlightPolyzoniaText,
  isPolyzoniaTextLanguage,
  isPolyzoniaTextPath,
  looksLikePolyzoniaText,
  polyzoniaTextBlocks,
  polyzoniaTextCandidates,
  polyzoniaTextReferenceAt,
  polyzoniaTextLineSemantics,
  tokenizePolyzoniaText,
  type PolyzoniaTextRole,
} from "./polyzoniaText.ts";

const lex = (source: string) =>
  tokenizePolyzoniaText(source)
    .filter((token) => token.kind !== "space")
    .map((token) => [token.kind, token.text]);
const roles = (source: string) =>
  analyzePolyzoniaText(source).map((token) => [token.role, token.text] as const);
const roleOf = (source: string, text: string): PolyzoniaTextRole | undefined =>
  analyzePolyzoniaText(source).find((token) => token.text === text)?.role;

describe("types", () => {
  it("knows every type's extension, in paths and fences", () => {
    for (const { extension } of POLYZONIA_TEXT_TYPES) {
      expect(isPolyzoniaTextPath(`data/Name.${extension}`)).toBe(true);
      expect(isPolyzoniaTextLanguage(extension)).toBe(true);
    }
    expect(isPolyzoniaTextPath("species/Cecropia/Cecropia.SPECIES")).toBe(true);
    expect(isPolyzoniaTextPath("species/Cecropia/Cecropia.mesh.json")).toBe(false);
    expect(isPolyzoniaTextPath("behaviours/sloth.beh")).toBe(false);
    expect(isPolyzoniaTextLanguage("json")).toBe(false);
    expect(isPolyzoniaTextLanguage(undefined)).toBe(false);
  });

  it("colours an environment file, as the engine's import writes them", () => {
    // AndeanBackground.environment's head (environments landing B, ./dev import-pz).
    const source = [
      "// AndeanBackground.environment: a background, its sky, layers and rivers.",
      "background AndeanBackground {",
      "  skyColor = rgba(0.39924154, 0.7959783, 0.8227848, 1);",
      "  skyBottomColor = #5BB9C0;",
      "  sceneryColorByDepth {",
      "    stop {",
      "      position = 0.202;",
      "    }",
      "  }",
      "}",
    ].join("\n");
    expect(
      POLYZONIA_TEXT_TYPES.find((type) => type.extension === "environment"),
    ).not.toHaveProperty("planned");
    expect(isPolyzoniaTextPath("data/campaign/environments/AndeanBackground.environment")).toBe(
      true,
    );
    expect(tokenizePolyzoniaText(source).filter((token) => token.kind === "invalid")).toEqual([]);
    const kinds = new Set(
      highlightPolyzoniaText(source).flatMap((line) => line.tokens.map((token) => token.kind)),
    );
    for (const kind of ["comment", "keyword", "number"] as const) expect(kinds).toContain(kind);
  });

  it("leaves another tool's XML file of a shared extension alone", () => {
    expect(looksLikePolyzoniaText('<?xml version="1.0"?>\n<ui version="4.0">')).toBe(false);
    expect(looksLikePolyzoniaText("// hud.ui\nhud {\n  panelX = 78pt;\n}\n")).toBe(true);
  });
});

describe("lexer", () => {
  it("lexes numbers with every unit", () => {
    for (const unit of POLYZONIA_TEXT_UNITS)
      expect(lex(`a = 1.5${unit};`)[2]).toEqual(["num", `1.5${unit}`]);
    expect(lex("cost = 150bp;")).toEqual([
      ["name", "cost"],
      ["op", "="],
      ["num", "150bp"],
      ["op", ";"],
    ]);
    expect(lex("scale = 15%..15%;").slice(2, 5)).toEqual([
      ["num", "15%"],
      ["op", ".."],
      ["num", "15%"],
    ]);
    expect(lex("speed = 38.345cm/s;")[2]).toEqual(["num", "38.345cm/s"]);
    expect(lex("x = -1bp;").slice(2, 4)).toEqual([
      ["op", "-"],
      ["num", "1bp"],
    ]);
  });

  it("lexes colours, strings, names and operators", () => {
    expect(lex("color = #355B35FF;")[2]).toEqual(["color", "#355B35FF"]);
    expect(lex('v = "{\\"x\\":5}";')[2]).toEqual(["str", '"{\\"x\\":5}"']);
    expect(lex("at = pos(-30cm, 21cm);").map(([kind]) => kind)).toEqual([
      "name",
      "op",
      "name",
      "op",
      "op",
      "num",
      "op",
      "num",
      "op",
      "op",
    ]);
  });

  it("lexes comments, and keeps a CRLF line comment off its carriage return", () => {
    expect(lex("// a\n/* b\nc */ x;")).toEqual([
      ["comment", "// a"],
      ["comment", "/* b\nc */"],
      ["name", "x"],
      ["op", ";"],
    ]);
    const crlf = tokenizePolyzoniaText("// a\r\nx;");
    expect(crlf[0]).toMatchObject({ kind: "comment", text: "// a" });
    expect(crlf[1]).toMatchObject({ kind: "space", text: "\r\n" });
  });

  it("marks what the reader refuses as invalid, and lexes on after it", () => {
    for (const bad of ["5px", "1e5", "05", "1.0e-4", "::", "@", '"\\n"', '"open'])
      expect(lex(`a = ${bad};`).some(([kind]) => kind === "invalid")).toBe(true);
    expect(lex("a = 5px; b")).toEqual([
      ["name", "a"],
      ["op", "="],
      ["invalid", "5px"],
      ["op", ";"],
      ["name", "b"],
    ]);
    expect(lex("/* open")).toEqual([["invalid", "/* open"]]);
    // A unit is only a unit at a word's end, as the reader's `(?![A-Za-z_0-9])`.
    expect(lex("a = 5bpx;")[2]?.[0]).toBe("invalid");
  });

  it("rebuilds the source from its tokens", () => {
    const source = 'species A {\r\n  cost = 1bp; // c\n\t/* x\n */ b = "s";\n}\n';
    expect(
      tokenizePolyzoniaText(source)
        .map((token) => token.text)
        .join(""),
    ).toBe(source);
  });
});

describe("roles", () => {
  it("reads a head's type word, its name and its braces", () => {
    expect(roles("species Cecropia {\n}")).toEqual([
      ["keyword", "species"],
      ["block", "Cecropia"],
      ["brace", "{"],
      ["brace", "}"],
    ]);
    expect(roles("target A, B {")).toEqual([
      ["keyword", "target"],
      ["block", "A"],
      ["block", "B"],
      ["brace", "{"],
    ]);
    expect(roles("statistic Capybara EatLeaf {").map(([role]) => role)).toEqual([
      "keyword",
      "block",
      "block",
      "brace",
    ]);
    expect(roles('function "Surface Noise" {')).toEqual([
      ["keyword", "function"],
      ["string", '"Surface Noise"'],
      ["brace", "{"],
    ]);
  });

  it("reads components, field blocks and keys", () => {
    expect(roleOf("SpeciesMetadata {", "SpeciesMetadata")).toBe("component");
    expect(roleOf("ActiveLeafLitter;", "ActiveLeafLitter")).toBe("component");
    expect(roleOf("requirements {", "requirements")).toBe("key");
    expect(roleOf("command;", "command")).toBe("key");
    expect(roleOf("cost = 10bp;", "cost")).toBe("key");
    // A clip's name before `=` is a key, capitalized or not.
    expect(roleOf("Idle = 70fps;", "Idle")).toBe("key");
    expect(roles('LSystem.filePath = "lsystems/Cecropia.json";').slice(0, 2)).toEqual([
      ["component", "LSystem"],
      ["key", "filePath"],
    ]);
    expect(roles("location.substrate = {Ground};").slice(0, 2)).toEqual([
      ["key", "location"],
      ["key", "substrate"],
    ]);
    expect(roles('override minOffsetFromTip = "100";').slice(0, 2)).toEqual([
      ["keyword", "override"],
      ["key", "minOffsetFromTip"],
    ]);
    expect(roles("state Guarding = DefendClutch;")).toEqual([
      ["keyword", "state"],
      ["key", "Guarding"],
      ["value", "DefendClutch"],
    ]);
    expect(roles('clip "A name" = 24fps;')).toEqual([
      ["keyword", "clip"],
      ["string", '"A name"'],
      ["number", "24fps"],
    ]);
  });

  it("reads values: numbers, enums, sets, booleans, colours, strings and functions", () => {
    expect(roles("scale = 15%..15%;").slice(1)).toEqual([
      ["number", "15%"],
      ["number", "15%"],
    ]);
    expect(roles("reproductionBaseCost = -1bp;").slice(1)).toEqual([
      ["number", "-"],
      ["number", "1bp"],
    ]);
    expect(roles("substrate = {Ground, Water};").slice(1)).toEqual([
      ["brace", "{"],
      ["value", "Ground"],
      ["value", "Water"],
      ["brace", "}"],
    ]);
    expect(roleOf("waterFilter = OutOfWater;", "OutOfWater")).toBe("value");
    expect(roleOf("isTarget = true;", "true")).toBe("boolean");
    expect(roleOf("isTarget = false;", "false")).toBe("boolean");
    expect(roleOf("color = #355B35;", "#355B35")).toBe("color");
    expect(roleOf('englishName = "Cecropia";', '"Cecropia"')).toBe("string");
    expect(roles("color = rgba(0.2, 0.3, 0.2, 1);").slice(0, 3)).toEqual([
      ["key", "color"],
      ["function", "rgba"],
      ["number", "0.2"],
    ]);
    expect(roleOf("location = pos(491.5, 606.5);", "pos")).toBe("function");
  });

  it("reads an initializer's fields and the field each value goes to", () => {
    const tokens = analyzePolyzoniaText(
      "step = { .stagePrefabName = Cecropia, .advanceActionName = DisperseSeed };",
    );
    expect(tokens.map((token) => [token.role, token.text])).toEqual([
      ["key", "step"],
      ["brace", "{"],
      ["key", "stagePrefabName"],
      ["value", "Cecropia"],
      ["key", "advanceActionName"],
      ["value", "DisperseSeed"],
      ["brace", "}"],
    ]);
    expect(tokens.find((token) => token.text === "Cecropia")?.field).toBe("stagePrefabName");
    expect(analyzePolyzoniaText("script = Seed;")[1]?.field).toBe("script");
    expect(analyzePolyzoniaText('mesh = "Part.mesh.json";')[1]?.field).toBe("mesh");
  });

  it("leaves comments whole and punctuation and refused text unpainted", () => {
    expect(roles("a = 1; // note")).toEqual([
      ["key", "a"],
      ["number", "1"],
      ["comment", "// note"],
    ]);
    expect(roles("a = 5px;")).toEqual([["key", "a"]]);
  });
});

describe("lines", () => {
  it("splits a block comment at its lines, without carriage returns", () => {
    const semantics = polyzoniaTextLineSemantics("/* a\r\nb */ x;");
    expect(semantics.tokens.get(1)).toEqual([{ start: 0, end: 4, line: 1, kind: "comment" }]);
    expect(semantics.tokens.get(2)?.[0]).toEqual({ start: 0, end: 4, line: 2, kind: "comment" });
  });

  it("highlights a snippet as coloured lines that keep every character", () => {
    const source = "level P00 {\n  plants = {A};\n}";
    const lines = highlightPolyzoniaText(source);
    expect(lines.map((line) => line.tokens.map((token) => token.content).join(""))).toEqual(
      source.split("\n"),
    );
    expect(lines[0]!.tokens[0]).toEqual({ content: "level", kind: "keyword" });
  });
});

describe("review cases", () => {
  it("reads escapes pair by pair, as species.py's unescape", () => {
    expect(lex('v = "foo\\\\bar";')[2]?.[0]).toBe("str");
    expect(lex('v = "a\\\\";')[2]?.[0]).toBe("str");
    expect(lex('v = "a\\\\\\n";')[2]?.[0]).toBe("invalid");
  });

  it("reads an initializer's keys by their tokens and carries its field to every value", () => {
    const tokens = analyzePolyzoniaText(
      'step = { .a . b = X, .mesh = "Part.mesh.json", .list = {P, Q} };',
    );
    const of = (text: string) => tokens.find((token) => token.text === text);
    expect(of("b")).toMatchObject({ role: "key" });
    expect(of("X")).toMatchObject({ role: "value", field: "b" });
    expect(of('"Part.mesh.json"')).toMatchObject({ role: "string", field: "mesh" });
    expect(of("Q")).toMatchObject({ role: "value", field: "list" });
  });

  it("links a path by its field or its shape, never a quoted decimal", () => {
    const at = (source: string, text: string) =>
      polyzoniaTextReferenceAt(source, source.indexOf(text) + 1);
    expect(at('override leafDropChance = "0.15";', "0.15")).toBeNull();
    expect(at('mesh = "Part Name.mesh.json";', "Part")).toMatchObject({
      kind: "path",
      text: "Part Name.mesh.json",
    });
    expect(at('iconPath = "icons/campaign/B1.svg";', "icons")).toMatchObject({ kind: "path" });
    expect(at('englishName = "Cecropia";', "Cecropia")).toBeNull();
  });

  it("opens a .species' quoted part under assets/meshes/<Name>/", () => {
    const source = 'species Cacao {\n  mesh = "CacaoSeed.json";\n}\n';
    const reference = polyzoniaTextReferenceAt(source, source.indexOf("CacaoSeed") + 1)!;
    expect(polyzoniaTextCandidates("x/species/Cacao/Cacao.species", reference)).toEqual([
      "x/assets/meshes/Cacao/CacaoSeed.json",
      "x/species/Cacao/CacaoSeed.json",
      "x/CacaoSeed.json",
      "x/data/CacaoSeed.json",
      "x/assets/CacaoSeed.json",
    ]);
    // Another field's path is the file's, the data's or the assets'.
    const icon = 'iconPath = "icons/B1.svg";';
    expect(
      polyzoniaTextCandidates(
        "species/Cacao/Cacao.species",
        polyzoniaTextReferenceAt(icon, icon.indexOf("icons") + 1)!,
      )[0],
    ).toBe("species/Cacao/icons/B1.svg");
  });

  it("finds the engine's root at whole folder names", () => {
    const reference = {
      kind: "name",
      text: "P00",
      field: undefined,
      start: 0,
      end: 0,
      line: 1,
    } as const;
    expect(
      polyzoniaTextCandidates("metadata/engine/data/campaign/Campaign.campaign", reference)[1],
    ).toBe("metadata/engine/levels/P00/P00.level");
    expect(polyzoniaTextCandidates("data/campaign/Campaign.campaign", reference)[1]).toBe(
      "levels/P00/P00.level",
    );
    expect(polyzoniaTextCandidates("x/myspecies/A/A.species", reference)[0]).toBe(
      "x/myspecies/A/species/P00/P00.species",
    );
  });

  it("checks the content of a .ui only", () => {
    expect(looksLikePolyzoniaText("<draft>", "species/A/A.species")).toBe(true);
    expect(looksLikePolyzoniaText("<ui/>", "forms/main.ui")).toBe(false);
    expect(looksLikePolyzoniaText("hud {", "data/ui/hud.ui")).toBe(true);
  });
});

describe("revisions", () => {
  it("reads a diff row from its full revision, as a comment inside a block comment", () => {
    const newContents = "/* a\n  cost = 1bp;\n*/\ncost = 2bp;\r\n";
    const revision = createPolyzoniaTextRevisionSemantics({ oldContents: "", newContents });
    expect(revision("additions", 2, "  cost = 1bp;\n")?.tokens).toEqual([
      { start: 0, end: 13, line: 2, kind: "comment" },
    ]);
    expect(revision("additions", 4, "cost = 2bp;\r\n")?.tokens.map((token) => token.kind)).toEqual([
      "state",
      "number",
    ]);
    // A row whose text differs from the revision's keeps the hunk's own reading.
    expect(revision("additions", 2, "  cost = 3bp;\n")).toBeNull();
    expect(revision("deletions", 1, "x")).toBeNull();
  });
});

describe("blocks", () => {
  it("lists every head with its type word, name, line and depth", () => {
    const source = [
      "species Cecropia {",
      "  SpeciesMetadata {",
      "    action EatFruit {",
      "      reward = 2bp;",
      "    }",
      "  }",
      "  child CecropiaFruit {",
      "    step = { .a = B };",
      "  }",
      "}",
    ].join("\n");
    expect(
      polyzoniaTextBlocks(source).map(({ type, name, line, depth }) => [type, name, line, depth]),
    ).toEqual([
      ["species", "Cecropia", 1, 0],
      ["SpeciesMetadata", null, 2, 1],
      ["action", "EatFruit", 3, 2],
      ["child", "CecropiaFruit", 7, 1],
    ]);
  });
});

// The engine's own files, where this machine has its checkout: every token known and every line
// rebuilt from its tokens. Read only.
const ENGINE_ROOTS = [
  process.env.PZ_ENGINE_ROOT,
  NodePath.join(NodeOS.homedir(), "Projects/polyzonia-rewrite"),
].filter((root): root is string => !!root && NodeFS.existsSync(NodePath.join(root, "species")));

function engineFiles(root: string): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const entry of NodeFS.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name.startsWith(".") || entry.name === "build" || entry.name === "node_modules")
        continue;
      const path = NodePath.join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (isPolyzoniaTextPath(entry.name)) out.push(path);
    }
  };
  for (const folder of ["species", "levels", "data"])
    if (NodeFS.existsSync(NodePath.join(root, folder))) walk(NodePath.join(root, folder));
  return out;
}

const engineSources = ENGINE_ROOTS.slice(0, 1).flatMap(engineFiles);

it.skipIf(engineSources.length === 0)("lexes every file of the engine's checkout", () => {
  const extensions = new Set<string>();
  for (const path of engineSources) {
    const source = NodeFS.readFileSync(path, "utf8");
    extensions.add(NodePath.extname(path));
    const tokens = tokenizePolyzoniaText(source);
    const invalid = tokens.filter((token) => token.kind === "invalid");
    expect(invalid.map((token) => `${path}:${token.line}: ${token.text}`)).toEqual([]);
    // Every line is its tokens' text, split at the line breaks.
    expect(tokens.map((token) => token.text).join("")).toBe(source);
    const lines = highlightPolyzoniaText(source);
    expect(lines.map((line) => line.tokens.map((token) => token.content).join(""))).toEqual(
      source.split("\n").map((line) => line.replace(/\r$/, "")),
    );
    // Every name, number, string and colour takes a colour.
    const painted = new Set(analyzePolyzoniaText(source).map((token) => token.start));
    const unpainted = tokens.filter(
      (token) => token.kind !== "space" && token.kind !== "op" && !painted.has(token.start),
    );
    expect(unpainted.map((token) => `${path}:${token.line}: ${token.text}`)).toEqual([]);
  }
  expect([...extensions].sort()).toEqual(
    expect.arrayContaining([".campaign", ".level", ".species"]),
  );
});
