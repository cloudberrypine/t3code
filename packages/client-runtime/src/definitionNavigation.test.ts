import { parseAngelScriptApi } from "@t3tools/shared/angelscript";
import { expect, it, vi } from "vite-plus/test";

import { resolveDefinitions, supportsDefinitionNavigation } from "./definitionNavigation.ts";

function reader(files: Record<string, string>) {
  return {
    read: vi.fn(async (relativePath: string) => {
      const contents = files[relativePath];
      return contents === undefined
        ? null
        : { relativePath, contents, byteLength: contents.length, truncated: false };
    }),
    search: vi.fn(async (query: string) => ({
      matches: Object.entries(files).flatMap(([path, contents]) =>
        contents
          .split("\n")
          .flatMap((lineContent, i) =>
            new RegExp(query).test(lineContent)
              ? [{ path, lineNumber: i + 1, lineContent, matchRanges: [] }]
              : [],
          ),
      ),
      truncated: false,
    })),
    findFiles: vi.fn(async (name: string) => ({
      entries: Object.keys(files)
        .filter((path) => path.split("/").at(-1) === name)
        .map((path) => ({ path, kind: "file" as const })),
      truncated: false,
    })),
  };
}

it("resolves C++ through the environment reads and lists equal-ranked overloads", async () => {
  const files = {
    "src/math.cpp":
      "int scale(int value) { return value; }\nfloat scale(float value) { return value; }",
    "src/main.cpp": "void run() { int value = scale(2); }",
  };
  const source = { path: "src/main.cpp", contents: files["src/main.cpp"] };
  expect(
    await resolveDefinitions({
      source,
      offset: source.contents.indexOf("scale"),
      api: null,
      ...reader(files),
    }),
  ).toEqual([
    { path: "src/math.cpp", line: 1 },
    { path: "src/math.cpp", line: 2 },
  ]);
  expect(
    await resolveDefinitions({
      source,
      offset: source.contents.indexOf("value"),
      api: null,
      ...reader(files),
    }),
  ).toEqual([{ path: "src/main.cpp", line: 1 }]);
});

it("falls back from the C++ bridge to AngelScript declarations", async () => {
  const apiSource = "void print(int value);\nvoid print(string value);";
  const api = parseAngelScriptApi(apiSource);
  api.source = { path: "scripts/ScriptingAPI.as", contents: apiSource };
  const source = { path: "scripts/main.as", contents: "void main() {\n  print(1);\n}" };
  expect(supportsDefinitionNavigation(source, api)).toBe(true);
  expect(supportsDefinitionNavigation({ path: "README.md", contents: "# Hi" }, api)).toBe(false);
  const definitions = await resolveDefinitions({
    source,
    offset: source.contents.indexOf("print"),
    api,
    ...reader({}),
  });
  expect(definitions).toEqual([
    { path: "scripts/ScriptingAPI.as", line: 1 },
    { path: "scripts/ScriptingAPI.as", line: 2 },
  ]);
  expect(
    await resolveDefinitions({
      source,
      offset: source.contents.indexOf("main"),
      api,
      ...reader({}),
    }),
  ).toEqual([{ path: "scripts/main.as", line: 1 }]);
});

it("opens the C a .beh binding's own declaration is implemented with", async () => {
  const engine = `bindings {
  effect T random_in(range<T> r) draws(1);
  condition until_called(tick t) wakes solve(UntilCalled);
}
`;
  const walk = `bindings {
  query int walk_arrival();
  run GroundMovement walk {
    idle void stop();
    int gap;
  };
}
`;
  const species = `#include "../../behaviours/engine.beh"
behaviour SlothBaby {
  initial state Main() { int n = random_in(1..2); }
}
bindings {
  query bool ShallowWater::wet_at(pos at);
}
`;
  const files = {
    "behaviours/engine.beh": engine,
    "bindings/walk.beh": walk,
    "species/SlothBaby/SlothBaby.beh": species,
    // A call at the start of a line is no definition, a declaration ends at `;`.
    "src/cli/cli_tests.c": "beh_random_in(&x, r);\n  beh_walk_ground_movement_stop(&x, 0);\n",
    "src/sim/sim_behaviour_rt.h": "BehInt beh_random_in(BehCtx *x, BehRange a_r);\n",
    "src/sim/sim_behaviour_engine.c": `BehInt
beh_random_in(BehCtx *x, BehRange a_r)
{
  return 0;
}
b32 beh_cond_until_called(BehCtx *x, Tick a_t) { return 0; }
Tick beh_solve_until_called(BehCtx *x, Tick a_t) { return a_t; }
`,
    "bindings/walk.c": `s32 beh_walk_walk_arrival(BehCtx *x) { return 0; }
void
beh_walk_ground_movement_stop(BehCtx *x, u32 run)
{
}
s32 beh_walk_ground_movement_gap(BehCtx *x, u32 run) { return 0; }
`,
    "species/SlothBaby/sloth_baby.c":
      "b32 beh_sloth_baby_shallow_water_wet_at(BehCtx *x, Pos a_at) { return 0; }\n",
  };
  const go = (path: keyof typeof files, needle: string, inside = 0) =>
    resolveDefinitions({
      source: { path, contents: files[path] },
      offset: files[path].indexOf(needle) + inside,
      api: null,
      ...reader(files),
    });
  expect(await go("behaviours/engine.beh", "random_in")).toEqual([
    { path: "src/sim/sim_behaviour_engine.c", line: 2 },
  ]);
  expect(await go("behaviours/engine.beh", "until_called")).toEqual([
    { path: "src/sim/sim_behaviour_engine.c", line: 6 },
  ]);
  expect(await go("behaviours/engine.beh", "UntilCalled")).toEqual([
    { path: "src/sim/sim_behaviour_engine.c", line: 7 },
  ]);
  expect(await go("bindings/walk.beh", "walk_arrival")).toEqual([
    { path: "bindings/walk.c", line: 1 },
  ]);
  expect(await go("bindings/walk.beh", "stop")).toEqual([{ path: "bindings/walk.c", line: 3 }]);
  expect(await go("bindings/walk.beh", "gap")).toEqual([{ path: "bindings/walk.c", line: 6 }]);
  expect(await go("species/SlothBaby/SlothBaby.beh", "wet_at", 0)).toEqual([
    { path: "species/SlothBaby/sloth_baby.c", line: 1 },
  ]);
  // A use of the binding opens its declaration, as an API call opens the API.
  expect(await go("species/SlothBaby/SlothBaby.beh", "random_in(1")).toEqual([
    { path: "behaviours/engine.beh", line: 2 },
  ]);
});
