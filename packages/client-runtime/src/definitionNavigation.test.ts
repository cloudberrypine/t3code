import { parseAngelScriptApi } from "@t3tools/shared/angelscript";
import { navigationTargets } from "@t3tools/shared/angelscriptNavigation";
import { expect, it, vi } from "vite-plus/test";

import {
  definitionPreview,
  resolveDefinitionPreviews,
  resolveDefinitions,
  supportsDefinitionNavigation,
} from "./definitionNavigation.ts";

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
  // A client with a picker: the declaration's C, then its uses. One without uses opens its C.
  const choose = (path: keyof typeof files, needle: string) =>
    resolveDefinitions({
      source: { path, contents: files[path] },
      offset: files[path].indexOf(needle),
      api: null,
      uses: true,
      ...reader(files),
    });
  expect(await choose("behaviours/engine.beh", "random_in")).toEqual([
    { path: "src/sim/sim_behaviour_engine.c", line: 2 },
    {
      path: "species/SlothBaby/SlothBaby.beh",
      line: 3,
      text: "initial state Main() { int n = random_in(1..2); }",
    },
  ]);
  expect(await choose("bindings/walk.beh", "walk_arrival")).toEqual([
    { path: "bindings/walk.c", line: 1 },
  ]);
  // A use keeps opening its declaration.
  expect(await choose("species/SlothBaby/SlothBaby.beh", "random_in(1")).toEqual([
    { path: "behaviours/engine.beh", line: 2 },
  ]);
});

it("opens a run's `resolve` and `void finish()` modes and a program's router glue, never a comment", async () => {
  const files = {
    "bindings/hunter_lookout.beh": `bindings {
  run HunterLookout hunters { keeps_target; lookout; resolve void solve(); idle void stop(); };
  run JointAnimator anim { void finish(); };
}
`,
    // An old body in a comment, and a prototype with a comment after it, are no definition.
    "bindings/hunter_lookout.c": `/*
void beh_hunter_lookout_hunter_lookout_solve(BehCtx *x, u32 run) {}
*/
void beh_hunter_lookout_joint_animator_finish(BehCtx *x, u32 run); // prototype
void
beh_hunter_lookout_hunter_lookout_solve(BehCtx *x, u32 run)
{
}
void beh_hunter_lookout_joint_animator_finish(BehCtx *x, u32 run) {}
`,
    "species/GreenHermit/GreenHermit.beh": `behaviour GreenHermit {
  initial state Main() { wait_for(1t); }
}
bindings {
  router { handle, interrupt };
}
`,
    "species/GreenHermit/green_hermit.c": `// beh_green_hermit_route_handle(w, actor) is the router's
b32
beh_green_hermit_route_handle(World *w, AnimalId actor)
{
  return 0;
}
`,
  };
  // As the clients do: the link under the name, resolved at its start.
  const go = async (path: keyof typeof files, needle: string) => {
    const contents = files[path];
    const at = contents.indexOf(needle);
    const link = navigationTargets({ path, contents }).find((l) => l.start <= at && at < l.end);
    if (!link) return "not a link";
    return resolveDefinitions({
      source: { path, contents },
      offset: link.start,
      api: null,
      ...reader(files),
    });
  };
  expect(await go("bindings/hunter_lookout.beh", "solve()")).toEqual([
    { path: "bindings/hunter_lookout.c", line: 6 },
  ]);
  expect(await go("bindings/hunter_lookout.beh", "finish")).toEqual([
    { path: "bindings/hunter_lookout.c", line: 9 },
  ]);
  expect(await go("species/GreenHermit/GreenHermit.beh", "handle")).toEqual([
    { path: "species/GreenHermit/green_hermit.c", line: 3 },
  ]);
});

it("opens a sound in the sound list and an input's engine module", async () => {
  const files = {
    "behaviours/engine.beh": `bindings {
  input { Life from sim_behaviour_rt };
  effect void play_sound(sound s, percent volume);
}
`,
    "species/Armadillo/Armadillo.beh": `#include "../../behaviours/engine.beh"
behaviour Armadillo {
  initial state Main() { play_sound(Digging, 60%); }
}
`,
    // A one-shot's key is its file's stem without trailing digits, its first file by path.
    "assets/external.txt": `assets/audio/Dig.ogg\tassets/audio/Dig.ogg\tabc\t1\taudio
assets/audio/Digging2.ogg\tassets/audio/Digging2.ogg\tabc\t1\taudio
assets/audio/Digging1.ogg\tassets/audio/Digging1.ogg\tabc\t1\taudio
assets/audio/ambient/Digging.ogg\tassets/audio/ambient/Digging.ogg\tabc\t1\taudio
`,
    "tools/sim_behaviour_rt.c": "",
    "src/sim/sim_behaviour_rt.c": "",
  };
  const go = (path: keyof typeof files, needle: string) =>
    resolveDefinitions({
      source: { path, contents: files[path] },
      offset: files[path].indexOf(needle),
      api: null,
      ...reader(files),
    });
  expect(await go("species/Armadillo/Armadillo.beh", "Digging")).toEqual([
    { path: "assets/external.txt", line: 3 },
  ]);
  expect(await go("behaviours/engine.beh", "sim_behaviour_rt")).toEqual([
    { path: "src/sim/sim_behaviour_rt.c", line: 1 },
  ]);
});

it("previews a definition with the comment above it, its open parentheses and no brace", () => {
  const contents = [
    "behaviour Fox {",
    "  params {",
    "    // How far it hears a call.",
    "    // In cells.",
    "    int hearing = 12 @pz(hearing);",
    "  }",
    "",
    "  /* Walks home,",
    "   * then sleeps. */",
    "  state Home(entity burrow,",
    "             int tries) requests(wait) {",
    "  }",
    "}",
  ].join("\n");
  expect(definitionPreview(contents, 5)).toEqual({
    comment: ["// How far it hears a call.", "// In cells."],
    code: ["int hearing = 12 @pz(hearing);"],
  });
  expect(definitionPreview(contents, 10)).toEqual({
    comment: ["/* Walks home,", " * then sleeps. */"],
    code: ["state Home(entity burrow,", "           int tries) requests(wait)"],
  });
  expect(definitionPreview(contents, 1)).toEqual({ comment: [], code: ["behaviour Fox"] });
  // A block of data shows what it holds.
  expect(definitionPreview(contents, 2)).toEqual({
    comment: [],
    code: [
      "params {",
      "  // How far it hears a call.",
      "  // In cells.",
      "  int hearing = 12 @pz(hearing);",
      "}",
    ],
  });
  // Its brace on the next line.
  expect(definitionPreview("memory\n{\n  entity den;\n}\n", 1)?.code).toEqual([
    "memory",
    "{",
    "  entity den;",
    "}",
  ]);
  const values = Array.from({ length: 20 }, (_, i) => `  Value${i},`);
  expect(definitionPreview(["enum Action {", ...values, "}"].join("\n"), 1)?.code).toEqual([
    "enum Action {",
    ...values.slice(0, 12),
    "  …",
  ]);
  // A pointer's store is code, not a comment's line.
  expect(definitionPreview("*out = 1;\nint f(void);", 2)).toEqual({
    comment: [],
    code: ["int f(void);"],
  });
  // A row of a list that is itself a comment shows alone.
  expect(definitionPreview("// head (\nint x;", 1)).toEqual({ comment: [], code: ["// head ("] });
  expect(definitionPreview(contents, 99)).toBeNull();
});

it("previews what a .beh name opens, in this file and in an included one, reading each once", async () => {
  const files = {
    "libraries/home.beh": [
      "library Home {",
      "  // Back to the burrow.",
      "  state Return() {",
      "  }",
      "}",
    ].join("\n"),
  };
  const source = {
    path: "species/Fox/Fox.beh",
    contents: [
      '#include "../../libraries/home.beh"',
      "behaviour Fox {",
      "  params {",
      "    int hearing = 12; // cells",
      "  }",
      "  state Idle() {",
      "    if (p.hearing > 1) Home::Return();",
      "  }",
      "}",
    ].join("\n"),
  };
  const environment = reader(files);
  const at = (needle: string) =>
    resolveDefinitionPreviews({
      source,
      offset: source.contents.indexOf(needle),
      api: null,
      ...environment,
    });
  expect(await at("hearing >")).toEqual([
    { path: source.path, line: 4, comment: [], code: ["int hearing = 12; // cells"] },
  ]);
  expect(await at("Return()")).toEqual([
    {
      path: "libraries/home.beh",
      line: 3,
      comment: ["// Back to the burrow."],
      code: ["state Return()"],
    },
  ]);
  expect(await at("Idle")).toEqual([
    { path: source.path, line: 6, comment: [], code: ["state Idle()"] },
  ]);
  // The include is read once, for the resolution and the preview.
  expect(
    environment.read.mock.calls.filter(([path]) => path === "libraries/home.beh"),
  ).toHaveLength(1);
});
