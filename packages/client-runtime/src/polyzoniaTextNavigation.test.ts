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
  mesh = "Cecropia.mesh.json";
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

it("follows a quoted mesh to the file beside the .species", async () => {
  const { definitions } = await follow('"Cecropia.mesh.json"', {
    "species/Cecropia/Cecropia.mesh.json": "{}",
  });
  expect(definitions).toEqual([{ path: "species/Cecropia/Cecropia.mesh.json", line: 1 }]);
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
