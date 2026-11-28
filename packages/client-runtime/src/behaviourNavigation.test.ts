import { expect, it, vi } from "vite-plus/test";
import { navigationTargetAt } from "@t3tools/shared/angelscriptNavigation";
import { createBehaviourReferences } from "@t3tools/shared/behaviour";

import { resolveBehaviourNavigation } from "./behaviourNavigation.ts";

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
  expect(search).toHaveBeenCalledWith('flight\\.beh"');
  // The species' catalog, not the test program's: species come first.
  expect(await resolve("Hunt")).toEqual([{ path: "species/Bird/Bird.beh", line: 7 }]);
});
