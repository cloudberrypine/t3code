import { expect, it, vi } from "vite-plus/test";
import { navigationTargetAt } from "@t3tools/shared/angelscriptNavigation";
import { createBehaviourReferences } from "@t3tools/shared/behaviour";

import { resolveBehaviourNavigation, resolveBehaviourUses } from "./behaviourNavigation.ts";

const file = (contents: string) => ({
  contents,
  relativePath: "",
  byteLength: contents.length,
  truncated: false,
});

it("reads includes when only another unit in this file defines the name", async () => {
  const contents = `#include "engine.beh"
behaviour Sloth {
  state Browsing() { random_in(p.range); }
}
library Other {
  int random_in(range r) { return 0; }
}
`;
  const read = vi.fn(async (path: string) =>
    path === "behaviours/engine.beh"
      ? file("bindings {\n  effect tick random_in(range r);\n}\n")
      : null,
  );
  const definitions = await resolveBehaviourNavigation({
    source: { path: "behaviours/sloth.beh", contents },
    offset: contents.indexOf("random_in(p") + 2,
    read,
  });
  expect(read).toHaveBeenCalledWith("behaviours/engine.beh");
  expect(definitions).toEqual([{ path: "behaviours/engine.beh", line: 2 }]);
});

it("does not read includes when the clicked unit defines the name", async () => {
  const contents = `#include "engine.beh"
behaviour Sloth {
  state Browsing() { await Rest(); }
  state Rest() { wait_for(1t); }
}
`;
  const read = vi.fn(async () => null);
  const definitions = await resolveBehaviourNavigation({
    source: { path: "behaviours/sloth.beh", contents },
    offset: contents.indexOf("Rest()") + 1,
    read,
  });
  expect(read).not.toHaveBeenCalled();
  expect(definitions).toEqual([{ path: "behaviours/sloth.beh", line: 4 }]);
});

it("follows parameters, saved memory, enum values, refusal names and wait conditions", async () => {
  const source = {
    path: "behaviours/species/capybara.beh",
    contents: `#include "../engine.beh"
behaviour Capybara {
  params { range<tick> nap_duration = 4s..8s; }
  memory { bool in_cover = false; }
  state Rest() {
    o.in_cover = true;
    await until_called(random_in(p.nap_duration));
    if (progress() == Arrived) refuse TargetUnreachable;
  }
}
bindings {
  enum Progress { Arrived, Moving };
  refusal { TargetUnreachable };
}`,
  };
  const engine = {
    path: "behaviours/engine.beh",
    contents: `bindings {
  condition until_called(tick t) wakes solve(UntilCalled);
  effect T random_in(range<T> r) draws(1);
}`,
  };
  const read = vi.fn(async (path: string) => (path === engine.path ? file(engine.contents) : null));
  for (const [name, expression, path, line] of [
    ["in_cover", "o.in_cover", source.path, 4],
    ["nap_duration", "p.nap_duration", source.path, 3],
    ["Arrived", "Arrived)", source.path, 12],
    ["TargetUnreachable", "TargetUnreachable;", source.path, 13],
    ["until_called", "until_called(", engine.path, 2],
    ["random_in", "random_in(", engine.path, 3],
  ] as const) {
    const offset = source.contents.indexOf(expression) + expression.indexOf(name);
    const target = navigationTargetAt(source, offset);
    expect(target && source.contents.slice(target.start, target.end)).toBe(name);
    expect(await resolveBehaviourNavigation({ source, offset, read })).toEqual([{ path, line }]);
  }
});

it("follows behaviour locals and state arguments in their own block", async () => {
  const source = {
    path: "behaviours/species/capybara.beh",
    contents: `behaviour Capybara {
  state Browsing(entity leader) {
    if (leader) {
      entity cover = find_distant_cover();
      await Rest(cover);
    }
    entity cover = nearby_cover();
    await Rest(cover);
  }
}`,
  };
  const read = vi.fn(async () => null);
  const calls = [...source.contents.matchAll(/Rest\(cover\)/g)];
  const references = createBehaviourReferences(source.contents);
  for (const [offset, line] of [
    [source.contents.indexOf("if (leader)") + 4, 2],
    [calls[0]!.index + 5, 4],
    [calls[1]!.index + 5, 7],
  ] as const) {
    expect(navigationTargetAt(source, offset)).not.toBeNull();
    expect(await resolveBehaviourNavigation({ source, offset, read })).toEqual([
      { path: source.path, line },
    ]);
    expect(references(offset).map((range) => range.line)).toEqual([
      line,
      source.contents.slice(0, offset).split("\n").length,
    ]);
  }
  expect(read).not.toHaveBeenCalled();
});

it("resolves a library's names in the first program that includes it", async () => {
  const library = `library Flight {
  state Fly() { if (distance(self.position, self.position) > 0) perform(Hunt); }
}
`;
  const species = `#include "../../behaviours/engine.beh"
#include "../../libraries/flight.beh"
behaviour Bird {
  initial state Main() { await Flight::Fly(); }
}
bindings {
  enum Action { Hunt };
}
`;
  const files: Record<string, string> = {
    "libraries/flight.beh": library,
    "species/Bird/Bird.beh": species,
    "behaviours/tests/flight.beh": species,
    "behaviours/engine.beh": "bindings {\n  query int distance(pos a, pos b);\n}\n",
  };
  const read = async (path: string) => (path in files ? file(files[path]!) : null);
  const search = vi.fn(async (query: string) => ({
    matches: Object.entries(files).flatMap(([path, contents]) =>
      contents
        .split("\n")
        .flatMap((lineContent, index) =>
          new RegExp(query).test(lineContent)
            ? [{ path, lineNumber: index + 1, lineContent, matchRanges: [] }]
            : [],
        ),
    ),
    truncated: false,
  }));
  const resolve = (needle: string) =>
    resolveBehaviourNavigation({
      source: { path: "libraries/flight.beh", contents: library },
      offset: library.indexOf(needle) + 1,
      read,
      search,
    });
  expect(await resolve("distance")).toEqual([{ path: "behaviours/engine.beh", line: 2 }]);
  // In the .beh files only, before the search's cap.
  expect(search).toHaveBeenCalledWith('flight\\.beh"', { fileExtensions: [".beh", ".pzb"] });
  // The species' catalog, not the test program's: species come first.
  expect(await resolve("Hunt")).toEqual([{ path: "species/Bird/Bird.beh", line: 7 }]);
});

/** An in-memory checkout: its reader, and a content search over its lines. */
function checkout(files: Record<string, string>) {
  const read = vi.fn(async (path: string) => (path in files ? file(files[path]!) : null));
  const search = vi.fn(async (query: string) => ({
    matches: Object.entries(files).flatMap(([path, contents]) =>
      contents
        .split("\n")
        .flatMap((lineContent, index) =>
          new RegExp(query).test(lineContent)
            ? [{ path, lineNumber: index + 1, lineContent, matchRanges: [] }]
            : [],
        ),
    ),
    truncated: false,
  }));
  const resolve = (path: string, needle: string, inside = 0) =>
    resolveBehaviourNavigation({
      source: { path, contents: files[path]! },
      offset: files[path]!.indexOf(needle) + inside,
      read,
      search,
    });
  return { read, search, resolve };
}

it("takes only the bindings of a file included by `#include bindings`", async () => {
  const { resolve } = checkout({
    "main.beh": `#include bindings "bridge.beh"
bindings {
  query int Ghost::read();
}
behaviour Main {
  initial state S() { int n = Ghost::read(); }
}
`,
    "bridge.beh": "library Ghost {\n  int read() { return 1; }\n}\n",
  });
  expect(await resolve("main.beh", "Ghost::read()", 7)).toEqual([{ path: "main.beh", line: 3 }]);
});

it("resolves a library in the programs that include it for its units, in the compiler's order", async () => {
  const library = "library Lib {\n  int read() { return get(); }\n}\n";
  const program = (include: string, name: string) =>
    `${include}\nbindings {\n  query int get();\n}\nbehaviour ${name} {\n  initial state S() { int n = Lib::read(); }\n}\n`;
  const { resolve } = checkout({
    "lib.beh": library,
    "species/Ant/Ant.beh": program('#include bindings "../../lib.beh"', "Ant"),
    "species/Ant/Zed.beh": program('#include "../../lib.beh"', "Zed"),
    "species/Zebra/Able.beh": program('#include "../../lib.beh"', "Able"),
  });
  // Not Ant, which takes only the library's bindings, and Able before Zed by file name.
  expect(await resolve("lib.beh", "get()")).toEqual([{ path: "species/Zebra/Able.beh", line: 3 }]);
});

it("orders the programs by their stem, the file name in snake case, as beh_layout sorts them", async () => {
  const library = "library Lib {\n  int read() { return value(); }\n}\n";
  const program = (name: string) =>
    `#include "../../lib.beh"\nbindings {\n  query int value();\n}\nbehaviour ${name} {\n  initial state S() { int n = Lib::read(); }\n}\n`;
  const { resolve } = checkout({
    "lib.beh": library,
    "species/Abacus/Abacus.beh": program("Abacus"),
    "species/AThing/AThing.beh": program("AThing"),
  });
  // `a_thing` sorts before `abacus` (code points), though `AThing` sorts after `Abacus`.
  expect(await resolve("lib.beh", "value()")).toEqual([
    { path: "species/AThing/AThing.beh", line: 3 },
  ]);
});

it("looks for the includer's binding before another library's fn of the name", async () => {
  const { resolve } = checkout({
    "one.beh": '#include "two.beh"\nlibrary One {\n  int read() { return get(); }\n}\n',
    "two.beh": "library Two {\n  int get() { return 1; }\n}\n",
    "species/Ant/Ant.beh":
      '#include "../../one.beh"\nbindings {\n  query int get();\n}\nbehaviour Ant {\n  initial state S() { wait_for(1t); }\n}\n',
  });
  expect(await resolve("one.beh", "get()")).toEqual([{ path: "species/Ant/Ant.beh", line: 3 }]);
});

it("reads the includes before settling a value's enum", async () => {
  const { resolve, read } = checkout({
    "main.beh": `#include "rules.beh"
behaviour Main {
  enum Other { High };
  initial state S() { int n = read(High); }
}
`,
    "rules.beh":
      "bindings {\n  enum Rules::Level { High };\n  query int read(Rules::Level level);\n}\n",
  });
  expect(await resolve("main.beh", "High)")).toEqual([{ path: "rules.beh", line: 2 }]);
  expect(read).toHaveBeenCalledWith("rules.beh");
});

it("bounds the search for includers of a library", async () => {
  const files: Record<string, string> = {
    "lib.beh": "library L {\n  int read() { return missing(); }\n}\n",
  };
  // Ten files include each file, four levels up, and none is a program.
  let level = ["lib.beh"];
  for (let depth = 0; depth < 4; depth++) {
    const next: string[] = [];
    for (const target of level)
      for (let i = 0; i < 10; i++) {
        const path = `${target.replace(/\.beh$/, "")}_${i}.beh`;
        files[path] = `#include "${target}"\n`;
        next.push(path);
      }
    level = next;
  }
  const { resolve, read, search } = checkout(files);
  expect(await resolve("lib.beh", "missing()")).toEqual([]);
  expect(search.mock.calls.length).toBeLessThanOrEqual(16);
  expect(read.mock.calls.length).toBeLessThanOrEqual(32 + 32);
});

it("lists where programs use a library's state or fn, from its declaration", async () => {
  const files = {
    "libraries/mating.beh": `library Mating requires(walk) {
  bool due() { return true; }
  state WalkToMate(entity mate) { if (due()) wait_for(1t); }
}
`,
    "species/Bird/Bird.beh": `#include "../../libraries/mating.beh"
// State tree
//   Main
//   |-- Mating::WalkToMate
behaviour Bird {
  bool due() { return false; }
  initial state Main() {
    if (Mating::due()) await Mating::WalkToMate(self);
    if (due()) wait_for(1t);
  }
}
`,
  };
  const { read, search } = checkout(files);
  const uses = async (needle: string) =>
    (
      await resolveBehaviourUses({
        source: { path: "libraries/mating.beh", contents: files["libraries/mating.beh"] },
        offset: files["libraries/mating.beh"].indexOf(needle),
        read,
        search,
      })
    ).map(({ path, line }) => ({ path, line }));
  // The tree entry and the call, not the species' own `due`, a comment or the declaration.
  expect(await uses("WalkToMate(")).toEqual([
    { path: "species/Bird/Bird.beh", line: 4 },
    { path: "species/Bird/Bird.beh", line: 8 },
  ]);
  expect(await uses("due()")).toEqual([
    { path: "species/Bird/Bird.beh", line: 8 },
    { path: "libraries/mating.beh", line: 3 },
  ]);
  // A parameter nothing uses.
  expect(await uses("mate)")).toEqual([]);
  // A library's memory block is its Lib::Object.
  const withMemory = {
    ...files,
    "libraries/mating.beh": `library Mating {\n  memory {\n    entity partner;\n  }\n}\n`,
    "species/Bird/Bird.beh": `#include "../../libraries/mating.beh"
behaviour Bird {
  memory {
    Mating::Object mating;
  }
}
`,
  };
  const memory = checkout(withMemory);
  expect(
    await resolveBehaviourUses({
      source: { path: "libraries/mating.beh", contents: withMemory["libraries/mating.beh"] },
      offset: withMemory["libraries/mating.beh"].indexOf("memory"),
      ...memory,
    }),
  ).toEqual([{ path: "species/Bird/Bird.beh", line: 4, text: "Mating::Object mating;" }]);
  // A use is no declaration.
  expect(await uses("due()) wait_for")).toEqual([]);
});

it("lists the uses of every kind of declaration, each with its line", async () => {
  const files = {
    "bindings/walk.beh": `bindings {
  enum Gait { Amble, Trot }
  query bool tired(entity who);
}
`,
    "species/Fox/Fox.beh": `#include bindings "../../bindings/walk.beh"
behaviour Fox {
  params {
    int hearing = 12;
  }
  memory {
    entity den;
  }
  struct Leg { int length; }
  initial state Main() {
    int tries = p.hearing;
    if (tired(self)) await Rest(Gait::Trot);
    tries = tries + 1;
    o.den = self;
  }
  state Rest(Gait gait) {
    if (o.den == self && gait == Gait::Trot) wait_for(1t);
  }
}
`,
    "species/Owl/Owl.beh": `#include bindings "../../bindings/walk.beh"
behaviour Owl {
  params {
    int hearing = 30;
  }
  initial state Main() { if (tired(self) && p.hearing > 1) wait_for(1t); }
}
`,
  };
  const { read, search } = checkout(files);
  const uses = async (path: keyof typeof files, needle: string, skip = 0) =>
    (
      await resolveBehaviourUses({
        source: { path, contents: files[path] },
        offset: files[path].indexOf(needle) + skip,
        read,
        search,
      })
    ).map(({ path, line, text }) => `${path}:${line} ${text}`);
  const fox = "species/Fox/Fox.beh";
  // A param, the Fox's own and not the Owl's of its name.
  expect(await uses(fox, "hearing =")).toEqual([`${fox}:11 int tries = p.hearing;`]);
  expect(await uses(fox, "den;")).toEqual([
    `${fox}:14 o.den = self;`,
    `${fox}:17 if (o.den == self && gait == Gait::Trot) wait_for(1t);`,
  ]);
  expect(await uses(fox, "Rest(Gait gait")).toEqual([
    `${fox}:12 if (tired(self)) await Rest(Gait::Trot);`,
  ]);
  // A variable and a state's parameter, in their own file.
  expect(await uses(fox, "tries =")).toEqual([`${fox}:13 tries = tries + 1;`]);
  expect(await uses(fox, "gait)")).toEqual([
    `${fox}:17 if (o.den == self && gait == Gait::Trot) wait_for(1t);`,
  ]);
  // An enum value and a binding of a bindings file, from each program that includes it.
  expect(await uses("bindings/walk.beh", "Trot")).toEqual([
    `${fox}:12 if (tired(self)) await Rest(Gait::Trot);`,
    `${fox}:17 if (o.den == self && gait == Gait::Trot) wait_for(1t);`,
  ]);
  expect(await uses("bindings/walk.beh", "tired")).toEqual([
    `${fox}:12 if (tired(self)) await Rest(Gait::Trot);`,
    "species/Owl/Owl.beh:6 initial state Main() { if (tired(self) && p.hearing > 1) wait_for(1t); }",
  ]);
  expect(await uses("bindings/walk.beh", "Gait {")).toEqual([
    `${fox}:12 if (tired(self)) await Rest(Gait::Trot);`,
    `${fox}:16 state Rest(Gait gait) {`,
    `${fox}:17 if (o.den == self && gait == Gait::Trot) wait_for(1t);`,
  ]);
  // A struct nothing names, and a name that declares nothing.
  expect(await uses(fox, "Leg")).toEqual([]);
  expect(await uses(fox, "self;")).toEqual([]);
});

it("finds the uses beside a declaration, a library parameter's names, a block's and a program's", async () => {
  const files = {
    "libraries/home.beh": `#include bindings "../bindings/other.beh"
library Home {
  params {
    int reach = 3;
  }
  int sum(int x) { return x + p.reach; }
  int clamp_reach(int reach) { return reach; }
  int level() { return read(High); }
}
`,
    "bindings/other.beh": "bindings {\n  enum Other { High };\n}\n",
    "species/Fox/Fox.beh": `#include "../../libraries/home.beh"
behaviour Fox {
  params {
    Home::Params home = { .reach = 4 };
  }
  initial state Main() { int r = Home::clamp_reach(.reach = 3); }
}
bindings {
  enum Actual { High };
  query int read(Actual a);
}
`,
  };
  const { read, search } = checkout(files);
  const uses = async (path: keyof typeof files, needle: string, skip = 0) =>
    (
      await resolveBehaviourUses({
        source: { path, contents: files[path] },
        offset: files[path].indexOf(needle) + skip,
        read,
        search,
      })
    ).map(({ path, line }) => `${path}:${line}`);
  const home = "libraries/home.beh";
  const fox = "species/Fox/Fox.beh";
  // A parameter used on its own declaration's line.
  expect(await uses(home, "x)")).toEqual([`${home}:6`]);
  // A library fn's parameter, named by a caller in another file.
  expect(await uses(home, "reach) {")).toEqual([`${fox}:6`, `${home}:7`]);
  // `params {`: where programs embed Home::Params, and its own `p.`.
  expect(await uses(home, "params")).toEqual([`${fox}:4`, `${home}:6`]);
  // The library's `High` read as the program that includes it reads it.
  expect(await uses(fox, "High")).toEqual([`${home}:8`]);
});
