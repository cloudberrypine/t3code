import { expect, it, vi } from "vite-plus/test";
import { navigationTargetAt } from "@t3tools/shared/angelscriptNavigation";

import { resolveDefinitions, supportsDefinitionNavigation } from "./definitionNavigation.ts";
import { resolvePolyzoniaTextNavigation } from "./polyzoniaTextNavigation.ts";

const file = (contents: string) => ({
  contents,
  relativePath: "",
  byteLength: contents.length,
  truncated: false,
});

const SPECIES = `species Cecropia {
  mesh = "Cecropia.json";
  script = ReproductivePlant;
  SpeciesMetadata {
    reproduction {
      lifecycle {
        step = { .stagePrefabName = CecropiaSeed, .advanceActionName = PlantSeed };
      }
    }
  }
  LSystem.filePath = "lsystems/Cecropia.json";
  stage CecropiaSeed {
    slot = 1;
    mesh = SeedMesh;
  }
}
`;
const PATH = "species/Cecropia/Cecropia.species";

async function follow(text: string, files: Record<string, string>, source = SPECIES, path = PATH) {
  const read = vi.fn(async (candidate: string) =>
    candidate in files ? file(files[candidate]!) : null,
  );
  const offset = source.indexOf(text) + 1;
  const definitions = await resolvePolyzoniaTextNavigation({
    source: { path, contents: source },
    offset,
    read,
  });
  return { definitions, read };
}

it("follows a name to the block of this file it names, with no read", async () => {
  const { definitions, read } = await follow("CecropiaSeed,", {});
  expect(definitions).toEqual([{ path: PATH, line: 12 }]);
  expect(read).not.toHaveBeenCalled();
});

it("follows a quoted mesh to the species' part under assets/meshes, with one read", async () => {
  const { definitions, read } = await follow('"Cecropia.json"', {
    "assets/meshes/Cecropia/Cecropia.json": "{}",
  });
  expect(definitions).toEqual([{ path: "assets/meshes/Cecropia/Cecropia.json", line: 1 }]);
  expect(read).toHaveBeenCalledOnce();
});

it("follows a quoted path relative to the engine's data", async () => {
  const { definitions } = await follow('"lsystems/', { "data/lsystems/Cecropia.json": "{}" });
  expect(definitions).toEqual([{ path: "data/lsystems/Cecropia.json", line: 1 }]);
});

it("follows a script and a mesh name to Polyzonia's files of that name", async () => {
  expect(
    (await follow("ReproductivePlant", { "data/scripts/ReproductivePlant.as": "" })).definitions,
  ).toEqual([{ path: "data/scripts/ReproductivePlant.as", line: 1 }]);
  expect((await follow("SeedMesh", { "assets/meshes/SeedMesh.json": "{}" })).definitions).toEqual([
    { path: "assets/meshes/SeedMesh.json", line: 1 },
  ]);
});

it("follows a level's species to its .species, at its top block, from a nested checkout", async () => {
  const level = "level B1 {\n  plants = {Macrolobium};\n  dependencies = {N1};\n}\n";
  const root = "engine/";
  const files = {
    "engine/species/Macrolobium/Macrolobium.species": "// header\n\nspecies Macrolobium {\n}\n",
    "engine/levels/N1/N1.level": "level N1 {\n}\n",
  };
  const species = await follow("Macrolobium", files, level, `${root}levels/B1/B1.level`);
  expect(species.definitions).toEqual([
    { path: "engine/species/Macrolobium/Macrolobium.species", line: 3 },
  ]);
  const dependency = await follow("N1}", files, level, `${root}levels/B1/B1.level`);
  expect(dependency.definitions).toEqual([{ path: "engine/levels/N1/N1.level", line: 1 }]);
});

it("finds nothing for a name nothing defines, a key or a number", async () => {
  expect((await follow("PlantSeed", {})).definitions).toEqual([]);
  expect((await follow("slot", {})).definitions).toEqual([]);
  expect((await follow(" 1;", {})).definitions).toEqual([]);
});

it("is reached through the shared resolver, and its click targets are names and paths", async () => {
  const source = { path: PATH, contents: SPECIES };
  expect(supportsDefinitionNavigation(source, null)).toBe(true);
  const definitions = await resolveDefinitions({
    source,
    offset: SPECIES.indexOf("CecropiaSeed,") + 1,
    api: null,
    read: async () => null,
    search: async () => null,
    findFiles: async () => null,
  });
  expect(definitions).toEqual([{ path: PATH, line: 12 }]);
  expect(navigationTargetAt(source, SPECIES.indexOf("ReproductivePlant") + 1)).not.toBeNull();
  expect(navigationTargetAt(source, SPECIES.indexOf("script") + 1)).toBeNull();
});

it("follows a script or mesh name to its file, never to a block of the same name", async () => {
  const source =
    "species MarshGrass {\n  script = MarshGrass;\n  stage MarshGrassSeed {\n    mesh = MarshGrassSeed;\n  }\n}\n";
  const path = "species/MarshGrass/MarshGrass.species";
  const files = {
    "data/scripts/MarshGrass.as": "",
    "assets/meshes/MarshGrassSeed.json": "{}",
  };
  expect((await follow("MarshGrass;", files, source, path)).definitions).toEqual([
    { path: "data/scripts/MarshGrass.as", line: 1 },
  ]);
  expect((await follow("MarshGrassSeed;", files, source, path)).definitions).toEqual([
    { path: "assets/meshes/MarshGrassSeed.json", line: 1 },
  ]);
});

it("follows a level's roster entry to its species, not to the goal that names it", async () => {
  const level =
    "level P00 {\n  plants = {SpikedPepper};\n  goals {\n    species SpikedPepper {\n    }\n  }\n}\n";
  const files = { "species/SpikedPepper/SpikedPepper.species": "species SpikedPepper {\n}\n" };
  const { definitions } = await follow("SpikedPepper}", files, level, "levels/P00/P00.level");
  expect(definitions).toEqual([{ path: "species/SpikedPepper/SpikedPepper.species", line: 1 }]);
});

it("follows a ground to its environment and a child prefab through a declaration search", async () => {
  const level =
    "level P00 {\n  groundPath = RiversEdgeGround;\n  highlightPrefabName = MarshGrassSeedHead;\n}\n";
  const path = "levels/P00/P00.level";
  const ground = await follow(
    "RiversEdgeGround",
    {
      "data/campaign/environments/RiversEdgeGround.json": "{}",
    },
    level,
    path,
  );
  expect(ground.definitions).toEqual([
    { path: "data/campaign/environments/RiversEdgeGround.json", line: 1 },
  ]);
  const search = vi.fn(async (query: string) => ({
    truncated: false,
    matches: new RegExp(query).test("  child MarshGrassSeedHead {")
      ? [
          {
            path: "species/MarshGrass/MarshGrass.species",
            lineNumber: 51,
            lineContent: "  child MarshGrassSeedHead {",
            matchRanges: [],
          },
          { path: "notes/README.md", lineNumber: 3, lineContent: "child", matchRanges: [] },
        ]
      : [],
  }));
  const definitions = await resolvePolyzoniaTextNavigation({
    source: { path, contents: level },
    offset: level.indexOf("MarshGrassSeedHead") + 1,
    read: async () => null,
    search,
  });
  expect(definitions).toEqual([{ path: "species/MarshGrass/MarshGrass.species", line: 51 }]);
});

it("leaves a Qt Designer .ui alone", () => {
  const source = {
    path: "forms/main.ui",
    contents: '<ui>\n<widget class="QWidget" name="Main">\n',
  };
  expect(supportsDefinitionNavigation(source, null)).toBe(false);
  expect(navigationTargetAt(source, source.contents.indexOf("Main") + 1)).toBeNull();
});
