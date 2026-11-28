// @effect-diagnostics nodeBuiltinImport:off - reads the prototype's real sources from disk when present.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { describe, expect, it } from "vite-plus/test";

import {
  behaviourOutline,
  analyzeBehaviour,
  behaviourColors,
  behaviourDefinitions,
  behaviourIncludes,
  behaviourLineSemantics,
  behaviourNavigationTargets,
  behaviourStateTree,
  colorBehaviourTokens,
  createBehaviourRevisionSemantics,
  highlightBehaviour,
  isBehaviourLanguage,
  isBehaviourPath,
  joinBehaviourPath,
  resolveBehaviourDefinitions,
  tokenizeBehaviour,
  type BehaviourTokenKind,
} from "./behaviour.ts";

// Part of the Sloth in the C-like syntax (the approved target look, 2026-11-23).
const SLOTH = `#include "../engine.beh"
#include "mating.beh"

behaviour Sloth {
  use MammalBirth;

  params {
    tick  dig_duration = 2s;
    range rest_after_meal_range = 4s..8s;
    dist  conceal_min_height = 300cm;
    SlothDung::Params dung = { .stop_above_ground_cells = 1, .blend = 45% };
  }

  memory {
    entity current_tree;
    bool   sleep_after_next_meal = false;
  }

  initial state Falling() requests(park) {
    defer { climb.paused = false; }
    fall.start();
    await fall.done();
    transition Browsing;
  }

  // Its normal life: eat leaves, or wander and rest when there is nothing to eat.
  state Browsing() {
    on failed(climb) {
      if (!Mating::climb_route_lost_ahead()) transition Falling;
    }
    on event GroupMove(meet) {
      if (SlothMating::accept_invitation(meet)) transition JoiningMate;
    }
    if (MammalPregnancy::update() == MammalPregnancy::MateNeeded && Mating::ready()) {
      entity mate = SlothMating::find_mate();
      if (mate && await MeetAtStemTop(mate, plant_holding(mate))) {
        o.current_tree = plant_holding(self);
      }
    }
    if (await EatLeaves()) {
      bool take_nap = o.sleep_after_next_meal;
      await HangStill(random_in(p.rest_after_meal_range), take_nap);
    } else {
      await Wander();
    }
    restart;
  }

  state Dunging() requests(wait) {
    entity tree = home_tree();
    if (await SlothDung::ClimbDown(tree)) await DungInHollow(tree);
    transition Browsing;
  }

  // The tail digs a hollow, the dung goes in, and it covers it.
  state DungInHollow(entity tree) {
    wait_for(p.dig_duration);
    if (!SlothDung::has_dung()) fail EmptyStomach;
    entity dung = Pooping::spawn(poop_preset());
    perform(DungAtTree, .at = self.position);   // 100 bp
    wait_for(p.cover_duration);
  }

  state HangStill(tick duration, bool take_nap) {
    tick rest_until = now + duration;
    if (take_nap) {
      await after(p.settle_before_sleep);
    }
    await until(rest_until);
  }

  on event Moved { o.current_tree = none; }

  refusal availability DungAtTree() {
    if (!SlothDung::has_dung()) return StomachEmpty;
    return available;
  }
  on request DungAtTree { accept Dunging; }

  entity home_tree() {
    return o.current_tree;
  }
}

library SlothDung requires climb, path {
  state ClimbDown(entity tree) {
    await DungInHollow(tree);
  }
  state DungInHollow(entity tree) {
    wait_for(1t);
  }
}
`;

/** Each token's text and kind, in order, on the 1-based line. */
function kindsOn(source: string, line: number): Array<[string, BehaviourTokenKind]> {
  return analyzeBehaviour(source)
    .tokens.filter((token) => token.line === line)
    .map((token) => [source.slice(token.start, token.end), token.kind]);
}

function lineOf(source: string, text: string, from = 0): number {
  const index = source.indexOf(text, from);
  if (index < 0) throw new Error(`no line with ${text}`);
  return source.slice(0, index).split("\n").length;
}

describe("paths and fences", () => {
  it("recognizes .beh and .pzb sources and fence tags", () => {
    expect(isBehaviourPath("behaviours/drafts/sloth_full.beh")).toBe(true);
    expect(isBehaviourPath("behaviours/sloth.pzb")).toBe(true);
    expect(isBehaviourPath("Sloth.BEH")).toBe(true);
    expect(isBehaviourPath("behaviours/sloth.bindings")).toBe(false);
    expect(isBehaviourPath("Sloth.as")).toBe(false);
    expect(isBehaviourLanguage("beh")).toBe(true);
    expect(isBehaviourLanguage("pzb")).toBe(true);
    expect(isBehaviourLanguage("angelscript")).toBe(false);
    expect(isBehaviourLanguage(undefined)).toBe(false);
  });
});

describe("tokens", () => {
  it("lexes units, strings, qualified names, directives and comments", () => {
    expect(
      tokenizeBehaviour('wait_for(0.25s); // "quoted" wait\n#include "a//b.beh"').map((token) => [
        token.kind,
        token.text,
      ]),
    ).toEqual([
      ["name", "wait_for"],
      ["op", "("],
      ["num", "0.25s"],
      ["op", ")"],
      ["op", ";"],
      ["comment", '// "quoted" wait'],
      ["directive", "#include"],
      ["str", '"a//b.beh"'],
    ]);
    expect(tokenizeBehaviour("x 2t 4000cm 45% 3..8 Lib::A::b").map((t) => t.text)).toEqual([
      "x",
      "2t",
      "4000cm",
      "45%",
      "3",
      "..",
      "8",
      "Lib::A::b",
    ]);
  });

  it("splits a block comment into one token a line", () => {
    const tokens = tokenizeBehaviour("a /* one\n  two */ b");
    expect(tokens.map((token) => [token.kind, token.text, token.line])).toEqual([
      ["name", "a", 1],
      ["comment", "/* one", 1],
      ["comment", "  two */", 2],
      ["name", "b", 2],
    ]);
  });

  it("colours declarations, params, memory and literals", () => {
    expect(kindsOn(SLOTH, lineOf(SLOTH, "tick  dig_duration"))).toEqual([
      ["tick", "type"],
      ["dig_duration", "param"],
      ["2s", "number"],
    ]);
    expect(kindsOn(SLOTH, lineOf(SLOTH, "range rest_after"))).toEqual([
      ["range", "type"],
      ["rest_after_meal_range", "param"],
      ["4s", "number"],
      ["8s", "number"],
    ]);
    expect(kindsOn(SLOTH, lineOf(SLOTH, "SlothDung::Params dung"))).toEqual([
      ["SlothDung::", "qualifier"],
      ["Params", "type"],
      ["dung", "param"],
      // A Params initializer's designators are the library's params.
      ["stop_above_ground_cells", "param"],
      ["1", "number"],
      ["blend", "param"],
      ["45%", "number"],
    ]);
    expect(kindsOn(SLOTH, lineOf(SLOTH, "entity current_tree;"))).toEqual([
      ["entity", "type"],
      ["current_tree", "memory"],
    ]);
    expect(kindsOn(SLOTH, lineOf(SLOTH, "bool take_nap"))).toEqual([
      ["bool", "type"],
      ["o", "memory"],
      ["sleep_after_next_meal", "memory"],
    ]);
    expect(kindsOn(SLOTH, lineOf(SLOTH, '#include "mating'))).toEqual([
      ["#include", "keyword"],
      ['"mating.beh"', "string"],
    ]);
  });

  it("colours states where they are defined, entered and awaited", () => {
    expect(kindsOn(SLOTH, lineOf(SLOTH, "initial state Falling"))).toEqual([
      ["initial", "keyword"],
      ["state", "keyword"],
      ["Falling", "state"],
      ["requests", "keyword"],
      ["park", "keyword"],
    ]);
    expect(kindsOn(SLOTH, lineOf(SLOTH, "state DungInHollow(entity"))).toEqual([
      ["state", "keyword"],
      ["DungInHollow", "state"],
      ["entity", "type"],
    ]);
    expect(kindsOn(SLOTH, lineOf(SLOTH, "if (mate && await"))).toEqual([
      ["if", "control"],
      ["await", "wait"],
      ["MeetAtStemTop", "state"],
      ["plant_holding", "function"],
    ]);
    expect(kindsOn(SLOTH, lineOf(SLOTH, "if (await SlothDung::ClimbDown"))).toEqual([
      ["if", "control"],
      ["await", "wait"],
      ["SlothDung::", "qualifier"],
      ["ClimbDown", "state"],
      ["await", "wait"],
      ["DungInHollow", "state"],
    ]);
    expect(kindsOn(SLOTH, lineOf(SLOTH, "on request DungAtTree"))).toEqual([
      ["on", "keyword"],
      ["request", "keyword"],
      ["DungAtTree", "constant"],
      ["accept", "control"],
      ["Dunging", "state"],
    ]);
  });

  it("colours waits, handlers, events, qualifiers and catalog names", () => {
    expect(kindsOn(SLOTH, lineOf(SLOTH, "wait_for(p.dig_duration)"))).toEqual([
      ["wait_for", "wait"],
      ["p", "param"],
      ["dig_duration", "param"],
    ]);
    expect(kindsOn(SLOTH, lineOf(SLOTH, "await after("))).toEqual([
      ["await", "wait"],
      ["after", "keyword"],
      ["p", "param"],
      ["settle_before_sleep", "param"],
    ]);
    expect(kindsOn(SLOTH, lineOf(SLOTH, "await fall.done()"))).toEqual([
      ["await", "wait"],
      ["fall", "qualifier"], // a run, before its mode
      ["done", "function"],
    ]);
    expect(kindsOn(SLOTH, lineOf(SLOTH, "on event GroupMove"))).toEqual([
      ["on", "keyword"],
      ["event", "keyword"],
      ["GroupMove", "event"],
    ]);
    expect(kindsOn(SLOTH, lineOf(SLOTH, "if (MammalPregnancy::update()"))).toEqual([
      ["if", "control"],
      ["MammalPregnancy::", "qualifier"],
      ["update", "function"],
      ["MammalPregnancy::", "qualifier"],
      ["MateNeeded", "constant"],
      ["Mating::", "qualifier"],
      ["ready", "function"],
    ]);
    expect(kindsOn(SLOTH, lineOf(SLOTH, "if (!SlothDung::has_dung()) fail"))).toEqual([
      ["if", "control"],
      ["SlothDung::", "qualifier"],
      ["has_dung", "function"],
      ["fail", "control"],
      ["EmptyStomach", "constant"],
    ]);
    expect(kindsOn(SLOTH, lineOf(SLOTH, "perform(DungAtTree"))).toEqual([
      ["perform", "control"],
      ["DungAtTree", "constant"],
      ["self", "constant"],
      ["// 100 bp", "comment"],
    ]);
    expect(kindsOn(SLOTH, lineOf(SLOTH, "refusal availability"))).toEqual([
      ["refusal", "type"],
      ["availability", "keyword"],
      ["DungAtTree", "constant"],
    ]);
    expect(kindsOn(SLOTH, lineOf(SLOTH, "library SlothDung"))).toEqual([
      ["library", "keyword"],
      ["SlothDung", "qualifier"],
      ["requires", "keyword"],
    ]);
  });

  it("reads the converted programs' bindings, lists and await any conditions", () => {
    const source = `bindings {
  input { Life, Position };
  effect T random_in(range<T> r) draws(1);
  effect void asleep(bool on);
  run FallMovement fall { void start(); idle void stop(); const int velocity_y; };
  use { MammalBirth };
}
state A() {
  await any {
    Courted reply = event(Courted);
    until(reply_by);
  }
  await after(1s) shows state_Settling;
  wait_until(rest_until);
}
`;
    expect(kindsOn(source, 2).slice(0, 1)).toEqual([["input", "keyword"]]);
    expect(kindsOn(source, 3)).toEqual([
      ["effect", "keyword"],
      ["T", "type"],
      ["random_in", "function"],
      ["range", "type"],
      ["T", "type"],
      ["draws", "keyword"],
      ["1", "number"],
    ]);
    expect(kindsOn(source, 4)).toEqual([
      ["effect", "keyword"],
      ["void", "type"],
      ["asleep", "function"],
      ["bool", "type"],
    ]);
    expect(kindsOn(source, 5).map(([text, kind]) => `${text}=${kind}`)).toEqual([
      "run=keyword",
      "FallMovement=type",
      "void=type",
      "start=function",
      "idle=keyword",
      "void=type",
      "stop=function",
      "const=keyword",
      "int=type",
    ]);
    expect(kindsOn(source, 6)).toEqual([
      ["use", "keyword"],
      ["MammalBirth", "constant"],
    ]);
    expect(kindsOn(source, 10)).toEqual([
      ["Courted", "type"],
      ["event", "keyword"],
      ["Courted", "event"],
    ]);
    expect(kindsOn(source, 11)).toEqual([["until", "keyword"]]);
    expect(kindsOn(source, 13)).toEqual([
      ["await", "wait"],
      ["after", "keyword"],
      ["1s", "number"],
      ["shows", "keyword"],
      ["state_Settling", "string"],
    ]);
    expect(kindsOn(source, 14)[0]).toEqual(["wait_until", "wait"]);
    expect([...analyzeBehaviour(source).lines.keys()].sort((a, b) => a - b)).toEqual([
      9, 10, 11, 12, 13, 14,
    ]);
  });

  it("reads a flat file (routine and activity) with its own line rules", () => {
    const source = `# The Sloth, flat.
routine
  if browse
    start SlothBrowse with fall_on_purpose
  end
activity SlothBrowse
step ApproachLeaf
  follow to_leaf else missed
  wait_for chew_time Chew  # chews
  finish
missed:
  fail CannotReach
`;
    const { lines } = analyzeBehaviour(source);
    expect([...lines.keys()]).toEqual([8, 9]);
    expect(kindsOn(source, 4)).toEqual([
      ["start", "control"],
      ["SlothBrowse", "state"],
      ["with", "control"],
      ["fall_on_purpose", "function"],
    ]);
    expect(kindsOn(source, 9)).toEqual([
      ["wait_for", "wait"],
      ["Chew", "constant"],
      ["# chews", "comment"],
    ]);
    expect(kindsOn(source, 11)).toEqual([["missed:", "constant"]]);
    expect(
      resolveBehaviourDefinitions(
        [{ path: "sloth.beh", contents: source }],
        source.indexOf("SlothBrowse") + 1,
      ),
    ).toEqual([{ path: "sloth.beh", line: 6 }]);
  });

  it("colours each name for what the compiler resolves it to", () => {
    const source = `library Nest requires(walk) {
  memory { int tries = 0; }
  state Build() { walk.start(); }
}
behaviour Bird {
  params {
    Nest::Params nest = { .tries = 2 };
  }
  memory {
    Nest::Object nest;
  }
  initial state Main() requests(Mate: wait, park) {
    int dist = o.nest.tries + walk.gap;
    send(self, Pong, .n = dist);
    discard(Pong);
    TargetQuery q = (TargetQuery){ .free = false };
    if (!perform(Mate)) return Helper::handle(req, Resting);
  }
  state Resting() { wait_for(1t); }
  on failed(walk) { restart; }
  refusal exact Mate(req) { return available; }
}
`;
    const kind = (needle: string, word: string) =>
      kindsOn(source, lineOf(source, needle)).find(([text]) => text === word)?.[1];
    expect(kind("requires(walk)", "walk")).toBe("qualifier");
    expect(kind("walk.start", "walk")).toBe("qualifier");
    expect(kind(".tries = 2", "tries")).toBe("param");
    expect(kind("requests(Mate", "Mate")).toBe("constant");
    expect(kind("requests(Mate", "park")).toBe("keyword");
    expect(kind("int dist", "dist")).toBeUndefined();
    expect(kind("int dist", "tries")).toBe("memory");
    expect(kind("send(self", "Pong")).toBe("event");
    expect(kind("send(self", "dist")).toBeUndefined();
    expect(kind("discard(Pong", "Pong")).toBe("event");
    expect(kind("(TargetQuery){", "TargetQuery")).toBe("type");
    expect(kind("perform(Mate)", "Mate")).toBe("constant");
    expect(kind("perform(Mate)", "Resting")).toBe("state");
    expect(kind("on failed(walk)", "walk")).toBe("qualifier");
    expect(kind("refusal exact Mate", "Mate")).toBe("constant");
  });

  it("reads a request policy as a keyword, never a wait", () => {
    const line = lineOf(SLOTH, "state Dunging() requests(wait)");
    expect(kindsOn(SLOTH, line)).toEqual([
      ["state", "keyword"],
      ["Dunging", "state"],
      ["requests", "keyword"],
      ["wait", "keyword"],
    ]);
    expect(analyzeBehaviour(SLOTH).lines.get(line)).toBeUndefined();
  });
});

describe("wait lines", () => {
  it("marks every line that waits or awaits a state, and nothing else", () => {
    const { lines } = analyzeBehaviour(SLOTH);
    const waiting = SLOTH.split("\n")
      .map((text, index) => [text.trim(), lines.get(index + 1)] as const)
      .filter(([, kind]) => kind === "wait")
      .map(([text]) => text);
    expect(waiting).toEqual([
      "await fall.done();",
      "if (mate && await MeetAtStemTop(mate, plant_holding(mate))) {",
      "if (await EatLeaves()) {",
      "await HangStill(random_in(p.rest_after_meal_range), take_nap);",
      "await Wander();",
      "if (await SlothDung::ClimbDown(tree)) await DungInHollow(tree);",
      "wait_for(p.dig_duration);",
      "wait_for(p.cover_duration);",
      "await after(p.settle_before_sleep);",
      "await until(rest_until);",
      "await DungInHollow(tree);",
      "wait_for(1t);",
    ]);
  });

  it("marks an await any block, a continued statement and an awaited event", () => {
    const source = `state Meet(entity mate) {
  while (!coming && now < reply_by) {
    await any {
      Courted reply = event(Courted);
      after(p.reply_wait);
    }
    if (!reply) break;
  }
  Ping m = await event(Ping);
  await Mating::contact(mate,
      Mating::contact_distance());
  wait_for_current;
  /* await not here */
  log("await not here");
}
`;
    const { lines, tokens } = analyzeBehaviour(source);
    expect([...lines.keys()].sort((a, b) => a - b)).toEqual([3, 4, 5, 6, 9, 10, 11]);
    const text = (line: number) =>
      tokens
        .filter((token) => token.line === line)
        .map((token) => `${source.slice(token.start, token.end)}=${token.kind}`);
    expect(text(3)).toEqual(["await=wait", "any=wait"]);
    expect(text(9)).toEqual(["Ping=type", "await=wait", "event=keyword", "Ping=event"]);
    expect(text(12)).toEqual(["wait_for_current=control"]);
  });

  it("marks only the wait's own lines, never the statement around it", () => {
    const waits = (source: string) =>
      [...analyzeBehaviour(source).lines.keys()].sort((a, b) => a - b);
    // A brace-less body, an Allman brace, a control header, a case label, a bare else and a
    // multi-line for header stay unmarked.
    expect(waits("state A() {\n  if (await X())\n    foo();\n  bar();\n}")).toEqual([2]);
    expect(waits("state A() {\n  if (await X())\n  {\n    foo();\n  }\n}")).toEqual([2]);
    expect(waits("state A() {\n  if (cond)\n    await X();\n}")).toEqual([3]);
    expect(waits("switch (k) {\n  case One:\n    wait_for(1s);\n}")).toEqual([3]);
    expect(waits("if (a) foo();\nelse\n  await X();")).toEqual([3]);
    expect(waits("for (int i = 0; i < 3;\n     i++)\n  wait(1t);")).toEqual([3]);
    // An unclosed bracket (a file mid-edit) ends at its statement.
    expect(waits("state A() {\n  wait_for(p.x;\n  foo();\n}\nstate B() {\n  baz();\n}")).toEqual([
      2,
    ]);
  });

  it("paints CRLF comments and strings within their row", () => {
    const semantics = behaviourLineSemantics('x; // c\r\ny("a\r\n');
    expect(semantics.tokens.get(1)).toEqual([{ start: 3, end: 7, line: 1, kind: "comment" }]);
    expect(semantics.tokens.get(2)?.find((token) => token.kind === "string")).toMatchObject({
      start: 2,
      end: 4,
    });
  });

  it("colours a name list's word as a keyword", () => {
    const source = "behaviour X {\n  failure { A, B };\n  input { C };\n}";
    expect(kindsOn(source, 2)).toEqual([
      ["failure", "keyword"],
      ["A", "constant"],
      ["B", "constant"],
    ]);
    expect(kindsOn(source, 3)).toEqual([
      ["input", "keyword"],
      ["C", "constant"],
    ]);
  });

  it("reads a lone fragment (a diff hunk or a search result)", () => {
    expect(analyzeBehaviour("    await fall.done();").lines.get(1)).toBe("wait");
    expect(analyzeBehaviour("  } else if (await X()) {").lines.get(1)).toBe("wait");
    expect(analyzeBehaviour("  // wait_for(p.x);").lines.size).toBe(0);
    expect(analyzeBehaviour('  log("await");').lines.size).toBe(0);
  });
});

describe("line views and colours", () => {
  it("gives line-relative tokens and keeps the line kinds", () => {
    const semantics = behaviourLineSemantics("state A() {\n  wait_for(1t);\n}\n");
    expect(semantics.lines.get(2)).toBe("wait");
    expect(semantics.tokens.get(2)?.[0]).toMatchObject({ start: 2, end: 10, kind: "wait" });
  });

  it("splits syntax tokens at semantic boundaries and emphasizes the wait word", () => {
    const line = "  wait_for(p.dig_duration); // dig";
    const semantics = behaviourLineSemantics(line).tokens.get(1)!;
    const colored = colorBehaviourTokens([{ content: line, color: "#000" }], semantics, "dark");
    expect(colored.map((token) => token.content).join("")).toBe(line);
    expect(colored.find((token) => token.content === "wait_for")).toMatchObject({
      color: behaviourColors.dark.wait,
      fontStyle: 2,
    });
    expect(colored.find((token) => token.content === "// dig")?.color).toBe(
      behaviourColors.dark.comment,
    );
  });

  it("highlights a whole snippet line by line, preserving its text", () => {
    const source = "state A() {\r\n  await after(2s);\r\n}";
    const lines = highlightBehaviour(source);
    expect(lines.map((line) => line.tokens.map((token) => token.content).join(""))).toEqual([
      "state A() {",
      "  await after(2s);",
      "}",
    ]);
    expect(lines.map((line) => line.lineKind)).toEqual([null, "wait", null]);
  });

  it("aligns full-revision semantics to the displayed rows of a partial diff", () => {
    const oldContents = "state A() {\n  await any {\n    until(t);\n  }\n  /* a\n  b */\n}\n";
    const newContents = oldContents.replace("until(t)", "until(later)");
    const revision = createBehaviourRevisionSemantics({ oldContents, newContents });
    // Alone, a condition row would not read as part of a wait, nor a comment's second line.
    expect(analyzeBehaviour("    until(later);").lines.size).toBe(0);
    expect(revision("additions", 3, "    until(later);\n")?.lineKind).toBe("wait");
    expect(revision("deletions", 3, "    until(t);")?.lineKind).toBe("wait");
    expect(revision("additions", 6, "  b */")?.tokens).toEqual([
      { start: 0, end: 6, line: 6, kind: "comment" },
    ]);
    expect(revision("additions", 3, "    changed")).toBeNull();
  });

  it("keeps every colour readable on its theme's code surfaces", () => {
    const luminance = (hex: string) => {
      const [r, g, b] = [1, 3, 5].map((i) => {
        const value = Number.parseInt(hex.slice(i, i + 2), 16) / 255;
        return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
      }) as [number, number, number];
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const kinds = Object.keys(behaviourColors.light).filter(
      (key) => !/Background|Stripe/.test(key),
    ) as BehaviourTokenKind[];
    for (const kind of kinds) {
      // The darkest light code surface (a changed word on a deleted line) is luminance 0.69.
      expect((0.69 + 0.05) / (luminance(behaviourColors.light[kind]) + 0.05), kind).toBeGreaterThan(
        4.5,
      );
      expect((luminance(behaviourColors.dark[kind]) + 0.05) / 0.05, kind).toBeGreaterThan(4.5);
    }
  });
});

describe("navigation", () => {
  it("lists definitions per unit, including library states and functions", () => {
    const sites = behaviourDefinitions(SLOTH);
    expect(
      sites.filter((site) => site.kind === "state").map((s) => `${s.unit}::${s.name}`),
    ).toEqual([
      "Sloth::Falling",
      "Sloth::Browsing",
      "Sloth::Dunging",
      "Sloth::DungInHollow",
      "Sloth::HangStill",
      "SlothDung::ClimbDown",
      "SlothDung::DungInHollow",
    ]);
    // An availability names its action, a value of the Action catalog: it defines no fn.
    expect(sites.filter((site) => site.kind === "fn").map((site) => site.name)).toEqual([
      "home_tree",
    ]);
    expect(sites.filter((site) => site.kind === "unit").map((site) => site.name)).toEqual([
      "Sloth",
      "SlothDung",
    ]);
  });

  it("resolves states and functions in their unit, and qualified names to their library", () => {
    const files = [{ path: "behaviours/drafts/sloth_full.beh", contents: SLOTH }];
    const path = files[0]!.path;
    // In Sloth, DungInHollow is Sloth's own; in SlothDung, the library's own.
    const slothCall = SLOTH.indexOf("await DungInHollow(tree)") + "await ".length;
    expect(resolveBehaviourDefinitions(files, slothCall + 1)).toEqual([
      { path, line: lineOf(SLOTH, "state DungInHollow") },
    ]);
    const libraryCall =
      SLOTH.indexOf("await DungInHollow", SLOTH.indexOf("library SlothDung")) + "await ".length;
    expect(resolveBehaviourDefinitions(files, libraryCall + 1)).toEqual([
      { path, line: lineOf(SLOTH, "state DungInHollow", SLOTH.indexOf("library SlothDung")) },
    ]);
    const qualified = SLOTH.indexOf("SlothDung::ClimbDown") + "SlothDung::".length;
    expect(resolveBehaviourDefinitions(files, qualified + 1)).toEqual([
      { path, line: lineOf(SLOTH, "state ClimbDown") },
    ]);
    expect(resolveBehaviourDefinitions(files, SLOTH.indexOf("SlothDung::ClimbDown") + 2)).toEqual([
      { path, line: lineOf(SLOTH, "library SlothDung") },
    ]);
    expect(resolveBehaviourDefinitions(files, SLOTH.indexOf("home_tree()") + 2)).toEqual([
      { path, line: lineOf(SLOTH, "entity home_tree() {") },
    ]);
    expect(resolveBehaviourDefinitions(files, SLOTH.indexOf("transition Browsing") + 12)).toEqual([
      { path, line: lineOf(SLOTH, "state Browsing") },
    ]);
    expect(resolveBehaviourDefinitions(files, SLOTH.indexOf("JoiningMate") + 1)).toEqual([]);
  });

  it("prefers the clicked unit's own function to a file-level binding of that name", () => {
    const source =
      "bindings { query int distance(pos a, pos b); }\nbehaviour X {\n  int distance(pos a, pos b) { return 1; }\n  state S() { distance(a, b); }\n}";
    const files = [{ path: "x.beh", contents: source }];
    expect(resolveBehaviourDefinitions(files, source.lastIndexOf("distance(a") + 1)).toEqual([
      { path: "x.beh", line: 3 },
    ]);
  });

  it("follows includes and names the clickable ranges", () => {
    const engine =
      "bindings {\n  query int distance(pos a, pos b);\n  effect tick random_in(range r);\n}\n";
    const files = [
      { path: "behaviours/drafts/sloth_full.beh", contents: SLOTH },
      { path: "behaviours/engine.beh", contents: engine },
    ];
    expect(behaviourIncludes(SLOTH)).toEqual(["../engine.beh", "mating.beh"]);
    expect(joinBehaviourPath(files[0]!.path, "../engine.beh")).toBe("behaviours/engine.beh");
    expect(resolveBehaviourDefinitions(files, SLOTH.indexOf("random_in(") + 2)).toEqual([
      { path: "behaviours/engine.beh", line: 3 },
    ]);
    expect(resolveBehaviourDefinitions(files, SLOTH.indexOf("../engine") + 2)).toEqual([
      { path: "behaviours/engine.beh", line: 1 },
    ]);
    const targets = behaviourNavigationTargets(SLOTH).map((target) =>
      SLOTH.slice(target.start, target.end),
    );
    expect(targets).toContain("EatLeaves");
    expect(targets).toContain("home_tree");
    expect(targets).toContain("../engine.beh");
    expect(targets).not.toContain("wait_for");
    // Builtins have nothing to go to.
    expect(targets).not.toContain("entity");
    expect(targets).not.toContain("self");
  });

  it("reads `#include bindings`, and the unit after it", () => {
    const source = `#include "../../behaviours/engine.beh"
#include bindings "../../bindings/walk.beh"
behaviour Armadillo {
  initial state Rooting() { await Dig(); }
  state Dig() { walk_arrival(); }
}
`;
    const path = "species/Armadillo/Armadillo.beh";
    expect(behaviourIncludes(source)).toEqual([
      "../../behaviours/engine.beh",
      "../../bindings/walk.beh",
    ]);
    const walk = "bindings {\n  query int walk_arrival();\n}\n";
    const files = [
      { path, contents: source },
      { path: "bindings/walk.beh", contents: walk },
    ];
    const targets = behaviourNavigationTargets(source).map(({ start, end }) =>
      source.slice(start, end),
    );
    expect(targets).toContain("../../bindings/walk.beh");
    expect(resolveBehaviourDefinitions(files, source.indexOf("walk.beh") + 1)).toEqual([
      { path: "bindings/walk.beh", line: 1 },
    ]);
    expect(resolveBehaviourDefinitions(files, source.indexOf("walk_arrival") + 1)).toEqual([
      { path: "bindings/walk.beh", line: 2 },
    ]);
    // The states are the unit's: the include before it ends at its path.
    expect(behaviourDefinitions(source)).toContainEqual({
      name: "Dig",
      unit: "Armadillo",
      kind: "state",
      line: 5,
    });
  });

  describe("resolves as the compiler does", () => {
    const engine = `bindings {
  effect T random_in(range<T> r) draws(1);
  query bool chance(percent p);
}
`;
    const walk = `#include "../behaviours/engine.beh"
bindings {
  query int walk_arrival();
  run GroundMovement walk {
    void move_to(int x);
    idle void start();
    int gap;
  };
  struct WalkPlan { int x; tick at; };
  query WalkPlan walk_plan(entity who);
  event Pong { int n; };
  enum Water::Level { Low, High };
  query bool water_at(Water::Level level);
}
`;
    const mating = `#include "../behaviours/engine.beh"
#include bindings "../bindings/walk.beh"
library Mating requires(walk) {
  params {
    tick partner_pause_duration = 10s;
    WalkPlan plan;
  }
  memory {
    entity partner;
  }
  state WalkToMate(entity mate) { walk.move_to(mate.position.x); }
  bool due() { return o.partner != none; }
}
bindings {
  query int mating_gap();
}
`;
    const armadillo = `#include "../../behaviours/engine.beh"
#include "../../libraries/mating.beh"
#include bindings "../../bindings/walk.beh"
behaviour Armadillo {
  params {
    int reach = 30cm;
    Mating::Params mating = {
      .partner_pause_duration = 30s,
      .plan.at = 2s,
    };
  }
  memory {
    Mating::Object mating;
  }
  initial state Rooting() {
    if (Mating::due()) await Mating::WalkToMate(o.mating.partner);
    walk.start();
    int gap = walk.gap + Mating::mating_gap() + walk_plan(self).x + p.mating.plan.at;
    if (!walk_arrival()) fail Lost;
    await any {
      Pong b = event(Pong);
      bool late = until(now + 5s);
    }
    if (b && b.n > 0 && water_at(High)) transition Rooting refuse Busy;
    restart;
  }
  refusal availability Hunt() { return available; }
  on request Hunt(req) { if (req.exact) refuse Busy; accept Rooting; }
  on event Pong(m) { o.mating.partner = none; }
  state Inner() requests(Hunt: wait) { perform(Hunt, .on = self); }
}
bindings {
  enum Action { Hunt };
  refusal { Busy };
  failure { Lost };
}
`;
    const files = [
      { path: "species/Armadillo/Armadillo.beh", contents: armadillo },
      { path: "libraries/mating.beh", contents: mating },
      { path: "bindings/walk.beh", contents: walk },
      { path: "behaviours/engine.beh", contents: engine },
    ];
    const at = (needle: string, inside = 0, from = 0) => armadillo.indexOf(needle, from) + inside;
    const go = (offset: number) => resolveBehaviourDefinitions(files, offset);
    const species = (needle: string) => ({ path: files[0]!.path, line: lineOf(armadillo, needle) });
    const library = (needle: string) => ({ path: files[1]!.path, line: lineOf(mating, needle) });
    const bindings = (needle: string) => ({ path: files[2]!.path, line: lineOf(walk, needle) });

    it("opens a library's Params and Object at its params and memory", () => {
      expect(go(at("Mating::Params", 9))).toEqual([library("params {")]);
      expect(go(at("Mating::Object", 9))).toEqual([library("memory {")]);
      expect(go(at("Mating::Object", 1))).toEqual([library("library Mating")]);
    });

    it("follows designators, fields through Params and Object, and calls' results", () => {
      expect(go(at(".partner_pause_duration", 2))).toEqual([library("partner_pause_duration")]);
      expect(go(at(".plan.at", 2))).toEqual([library("WalkPlan plan")]);
      expect(go(at(".plan.at", 6))).toEqual([bindings("struct WalkPlan")]);
      expect(go(at("o.mating.partner", 10))).toEqual([library("entity partner")]);
      expect(go(at("o.mating.partner", 3))).toEqual([species("Mating::Object mating")]);
      expect(go(at("p.mating.plan.at", 14))).toEqual([bindings("struct WalkPlan")]);
      expect(go(at("walk_plan(self).x", 16))).toEqual([bindings("struct WalkPlan")]);
      expect(go(at("p.mating", 0))).toEqual([species("params {")]);
    });

    it("follows runs, their modes and fields, and a library's own bindings", () => {
      expect(go(at("walk.start", 1))).toEqual([bindings("run GroundMovement walk")]);
      expect(go(at("walk.start", 6))).toEqual([bindings("idle void start")]);
      expect(go(at("walk.gap", 6))).toEqual([bindings("int gap")]);
      expect(go(at("Mating::mating_gap", 9))).toEqual([library("query int mating_gap")]);
      expect(go(at("Mating::due", 9))).toEqual([library("bool due")]);
      expect(go(at("Mating::WalkToMate", 9))).toEqual([library("state WalkToMate")]);
      expect(
        resolveBehaviourDefinitions(
          [files[1]!, files[2]!, files[3]!],
          mating.indexOf("requires(walk)") + 10,
        ),
      ).toEqual([bindings("run GroundMovement walk")]);
    });

    it("names actions, failures, refusals and events by where they stand", () => {
      expect(go(at("availability Hunt", 14))).toEqual([species("enum Action")]);
      expect(go(at("on request Hunt", 12))).toEqual([species("enum Action")]);
      expect(go(at("requests(Hunt", 10))).toEqual([species("enum Action")]);
      expect(go(at("perform(Hunt", 9))).toEqual([species("enum Action")]);
      expect(go(at("fail Lost", 6))).toEqual([species("failure { Lost }")]);
      expect(go(at("refuse Busy", 8))).toEqual([species("refusal { Busy }")]);
      expect(go(at("on event Pong", 10))).toEqual([bindings("event Pong")]);
      expect(go(at("event(Pong)", 7))).toEqual([bindings("event Pong")]);
      expect(go(at("water_at(High)", 10))).toEqual([bindings("enum Water::Level")]);
    });

    it("keeps an `await any` binding after the wait, and a handler's", () => {
      expect(go(at("b && b.n", 0))).toEqual([species("Pong b")]);
      expect(go(at("b.n", 2))).toEqual([bindings("event Pong")]);
      expect(go(at("req.exact", 0))).toEqual([species("on request Hunt(req)")]);
    });
  });

  it("calls a fn and awaits a state of one name", () => {
    const source = `library Hidden {
  state Inner() { wait_for(1t); }
  int Inner() { return 1; }
}
behaviour X {
  initial state Main() {
    int n = Hidden::Inner();
    await Hidden::Inner();
  }
}
`;
    const files = [{ path: "x.beh", contents: source }];
    expect(resolveBehaviourDefinitions(files, source.indexOf("Hidden::Inner()") + 9)).toEqual([
      { path: "x.beh", line: 3 },
    ]);
    expect(resolveBehaviourDefinitions(files, source.indexOf("await Hidden") + 15)).toEqual([
      { path: "x.beh", line: 2 },
    ]);
  });

  it("opens the states a State tree comment names, as the compiler would resolve them", () => {
    const library = `library Mating {
  state WalkToMate() { transition MateWith; }
  state MateWith() { wait_for(1t); }
}
`;
    const source = `#include "mating.beh"
// State tree:
//
//   Rooting [initial]         the routine, then
//   |                         a continued description that names Hunting
//   |-- Mating::WalkToMate ?
//   |   \`-- MateWith         a library state's child is its library's
//   \`-- Dig, Rest
//   Hunting                   the Hunt request
//
//   Rooting                   prose after the tree, no entry
behaviour Armadillo {
  initial state Rooting() { wait_for(1t); }
  state Dig() { wait_for(1t); }
  state Rest() { wait_for(1t); }
  state Hunting() { wait_for(1t); }
  state MateWith() { wait_for(1t); }
}
`;
    const entries = behaviourStateTree(source);
    expect(entries.map((entry) => [entry.name, entry.scope])).toEqual([
      ["Rooting", ""],
      ["Mating::WalkToMate", ""],
      ["MateWith", "Mating"],
      ["Dig", ""],
      ["Rest", ""],
      ["Hunting", ""],
    ]);
    const links = behaviourNavigationTargets(source).map(({ start, end }) =>
      source.slice(start, end),
    );
    for (const entry of entries) expect(links).toContain(entry.name);
    const files = [
      { path: "species/a.beh", contents: source },
      { path: "species/mating.beh", contents: library },
    ];
    const go = (entry: number) => resolveBehaviourDefinitions(files, entries[entry]!.start);
    expect(go(0)).toEqual([{ path: "species/a.beh", line: lineOf(source, "state Rooting") }]);
    expect(go(1)).toEqual([{ path: "species/mating.beh", line: 2 }]);
    expect(go(2)).toEqual([{ path: "species/mating.beh", line: 3 }]);
    expect(go(4)).toEqual([{ path: "species/a.beh", line: lineOf(source, "state Rest") }]);
    expect(go(5)).toEqual([{ path: "species/a.beh", line: lineOf(source, "state Hunting") }]);
  });

  it("links each part of a qualified name, and resolves a link at its start", () => {
    const source = `library Pacing {
  state PaceLap() { wait_for(1t); }
}
behaviour X {
  initial state Main() { await Pacing::PaceLap(); }
}
`;
    const files = [{ path: "x.beh", contents: source }];
    const links = behaviourNavigationTargets(source).filter(
      (link) => link.line === 5 && source.slice(link.start, link.end).startsWith("Pac"),
    );
    expect(links.map(({ start, end }) => source.slice(start, end))).toEqual([
      "Pacing::",
      "PaceLap",
    ]);
    expect(resolveBehaviourDefinitions(files, links[0]!.start)).toEqual([
      { path: "x.beh", line: 1 },
    ]);
    expect(resolveBehaviourDefinitions(files, links[1]!.start)).toEqual([
      { path: "x.beh", line: 2 },
    ]);
  });

  it("keeps to the compiler's scopes and to the syntax around a name", () => {
    const source = `bindings {
  const int count;
  const int limit;
  struct Pair { int x; };
  struct Data {
    int field;
  };
  enum Shade { Light };
  run GroundMovement walk {
    void step();
    int step;
  };
}
library Lib {
  int read() { return 1; }
}
bindings {
  query int read();
}
behaviour X {
  params { int field = 1; }
  enum Shade { Light };
  int Step(int amount) { return amount; }
  state Step(int duration) { wait_for(1t); }
  state Next() { wait_for(1t); }
  initial state Main() {
    if (limit > 0) { int count = count; }
    for (int count = 0; count <= 1; count++) { int k = count; }
    int after = count;
    Data p = make_data();
    int f = p.field;
    int s = Step(.amount = 2);
    int x = Pair(.x = 1).x;
    int g = walk.step;
    walk.step();
    if (1 < limit) { int Next = 0; transition Next; }
    Shade shade = Light;
    int r = Lib::read();
  }
}
`;
    const files = [{ path: "x.beh", contents: source }];
    const go = (needle: string, inside: number) =>
      resolveBehaviourDefinitions(files, source.indexOf(needle) + inside);
    const line = (needle: string) => [{ path: "x.beh", line: lineOf(source, needle) }];
    expect(go("= count;", 2)).toEqual(line("const int count"));
    expect(go("after = count", 8)).toEqual(line("const int count"));
    expect(go("k = count", 4)).toEqual(line("for (int count"));
    expect(go("p.field", 2)).toEqual(line("int field;"));
    expect(go(".amount", 1)).toEqual(line("int Step(int amount)"));
    expect(go("1).x", 3)).toEqual(line("struct Pair"));
    expect(go("walk.step;", 5)).toEqual(line("int step;"));
    expect(go("walk.step()", 5)).toEqual(line("void step();"));
    expect(go("< limit", 2)).toEqual(line("const int limit"));
    expect(go("transition Next", 11)).toEqual(line("state Next"));
    expect(go("Shade shade", 0)).toEqual(line("enum Shade { Light };\n  run"));
    expect(go("Lib::read()", 5)).toEqual(line("int read() { return 1; }"));
  });

  it("links no name the language builds in, and keeps every declaration a link", () => {
    const source = `bindings {
  effect T random_in(range<T> r) draws(1);
  effect bool grow_up() leaves;
  condition host_gone(entity host) wakes push(host.Life);
  condition ready() wakes any_wake;
  input { Life from sim_behaviour_rt };
  run HunterLookout hunters { keeps_target; lookout; resolve void solve(); idle void stop(); };
  run JointAnimator anim { movement; void finish(); };
}
library Mating requires(walk) {
  params {
    int reach = 80cm @pz(mating.contactDistance);
  }
  memory { list<entity, 4> seen; }
  bool near(entity mate) {
    o.seen.push(mate);
    return abs(mate.position.x - self.position.x) <= min(p.reach, o.seen.count) && claim(mate);
  }
  state Go(entity mate) {
    walk.follow(mate);
    await walk.done();
    if (walk.failed) return;
  }
}
behaviour Bird {
  on request Mate(req) inline { accept Courting(.at = req.site); }
  state Courting() { wait_for(1t); }
}
`;
    const links = behaviourNavigationTargets(source).map(
      ({ line, start, end }) => `${line}:${source.slice(start, end)}`,
    );
    // Builtins: calls, members of builtin values, what every run has, a run's flags, @pz keys.
    for (const inert of [
      "2:T",
      "3:leaves",
      "5:any_wake",
      "7:keeps_target",
      "7:lookout",
      "7:resolve",
      "8:movement",
      "12:pz",
      "12:mating",
      "12:contactDistance",
      "16:push",
      "17:abs",
      "17:position",
      "17:x",
      "17:min",
      "17:count",
      "17:claim",
      "21:done",
      "22:failed",
      "26:at",
      "26:site",
    ])
      expect(links).not.toContain(inert);
    // A binding's name whatever its word, a push's parameter and input, the input's module.
    for (const link of ["7:solve", "8:finish", "4:host", "4:Life", "6:sim_behaviour_rt"])
      expect(links).toContain(link);

    const colours = analyzeBehaviour(source).tokens.map(
      ({ line, start, end, kind }) => `${line}:${source.slice(start, end)}:${kind}`,
    );
    for (const colour of [
      "3:leaves:keyword",
      "5:any_wake:keyword",
      "6:from:keyword",
      "6:sim_behaviour_rt:qualifier",
      "4:Life:constant",
      "7:solve:function",
      "7:keeps_target:keyword",
      "8:finish:function",
      "12:pz:keyword",
      "12:contactDistance:string",
      "26:inline:keyword",
    ])
      expect(colours).toContain(colour);
  });

  it("opens a declaration itself, and a push, a kept target and an accepted parameter", () => {
    const source = `bindings {
  struct Shape { int speed; };
  query int gap(entity mate, Shape shape);
  condition host_gone(entity host) wakes push(host.Life);
  input { Life from sim_behaviour_rt };
  run EntityMonitor monitor { keeps_target; void start(entity e); idle void stop(); };
}
behaviour Bird {
  failure { Lost };
  answer handle(request req, state activity = none) {
    accept activity;
  }
  initial state Main() {
    monitor.start(self);
    entity seen = monitor.target;
    Chewing: wait_for(1t);
  }
}
`;
    const files = [{ path: "x.beh", contents: source }];
    const go = (needle: string, inside = 0) =>
      resolveBehaviourDefinitions(files, source.indexOf(needle) + inside);
    const line = (needle: string) => [{ path: "x.beh", line: lineOf(source, needle) }];
    expect(go("speed")).toEqual(line("int speed"));
    expect(go("mate,")).toEqual(line("entity mate"));
    expect(go("host.Life")).toEqual(line("entity host"));
    expect(go("Life)")).toEqual(line("input {"));
    expect(go("Lost")).toEqual(line("failure { Lost"));
    expect(go("Chewing")).toEqual(line("Chewing:"));
    expect(go("monitor.target", 8)).toEqual(line("keeps_target"));
    // check.py's accept: a request helper's state parameter before any state of the name.
    expect(go("accept activity", 7)).toEqual(line("state activity"));
    const colour = analyzeBehaviour(source).tokens.find(
      (token) => token.start === source.indexOf("accept activity") + 7,
    );
    expect(colour).toBeUndefined();
  });

  it("links the State tree entries of a hunk that starts below the tree's heading", () => {
    const hunk = `//   Main
//   |-- LeaveWater
//   \`-- Rest, Hide
  initial state Main() { wait_for(1t); }
`;
    const links = behaviourNavigationTargets(hunk, true).map(({ start, end }) =>
      hunk.slice(start, end),
    );
    expect(links).toEqual(expect.arrayContaining(["Main", "LeaveWater", "Rest", "Hide"]));
    // Prose is no tree: a comment block that draws no branch stays text.
    const prose = "//   Main waits here\n  wait_for(1t);\n";
    expect(behaviourNavigationTargets(prose, true)).toEqual([]);
  });

  it("colours every value of a long list", () => {
    // One pass finds each name's bracket (enclosingOpens): a long list costs its length.
    const values = Array.from({ length: 16_000 }, (_, i) => `V${i}`);
    const source = `bindings {\n  enum Big { ${values.join(", ")} };\n}\n`;
    const constants = analyzeBehaviour(source).tokens.filter((token) => token.kind === "constant");
    expect(constants).toHaveLength(values.length);
  });

  it("offers flat-form labels in a partial diff", () => {
    const fragment = "activity SlothBrowse\n  step ApproachLeaf\n  follow to_leaf else missed\n";
    const links = behaviourNavigationTargets(fragment, true).map(({ start, end }) =>
      fragment.slice(start, end),
    );
    expect(links).toContain("missed");
  });

  it("offers variable hits in a partial diff that omits their declarations", () => {
    const fragment = "  await Rest(cover, p.duration, self.position.x); // ignored";
    const targets = (partial: boolean) =>
      behaviourNavigationTargets(fragment, partial).map(({ start, end }) =>
        fragment.slice(start, end),
      );
    // Every name that can have a definition is a link, in a file as in a fragment; what a
    // fragment omits resolves against its full revision.
    expect(targets(false)).toEqual(["Rest", "cover", "p", "duration"]);
    expect(targets(true)).toEqual(["Rest", "cover", "p", "duration"]);
  });
});

// The prototype's sources, where this machine has them: every line that holds a wait keyword
// outside comments and strings is a wait line. A flat file waits where a line starts with one.
const PROTOTYPE_ROOTS = [
  NodePath.join(NodeOS.homedir(), "Projects/polyc-prototype/.worktrees/beh/a/behaviours"),
  NodePath.join(NodeOS.homedir(), "Projects/polyc-prototype/a/behaviours"),
];
function sources(dir: string): string[] {
  return NodeFS.readdirSync(dir).flatMap((name) => {
    const path = NodePath.join(dir, name);
    if (NodeFS.statSync(path).isDirectory()) return sources(path);
    return /\.beh$/.test(path) ? [path] : [];
  });
}
// Old line-based files (`end` closes a block) from before the conversion are not this lexer's.
const prototypeSources = PROTOTYPE_ROOTS.filter(NodeFS.existsSync)
  .flatMap(sources)
  .filter((path) => !/^\s*end\s*$/m.test(NodeFS.readFileSync(path, "utf8")));
it.skipIf(prototypeSources.length === 0)("marks every wait in the prototype's sources", () => {
  for (const path of prototypeSources) {
    const source = NodeFS.readFileSync(path, "utf8");
    const { lines } = analyzeBehaviour(source);
    const flat = /^(?:\s*(?:#.*)?\n)*\s*(?:routine|activity)\b/.test(source);
    const code = (
      flat ? source : source.replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, " "))
    )
      .split("\n")
      .map((line) =>
        line.replace(flat ? /#.*$/ : /\/\/.*$/, "").replace(/"(?:[^"\\]|\\.)*"/g, '""'),
      );
    code.forEach((line, index) => {
      const waits = flat
        ? /^\s*(?:wait|wait_for|await|follow)\b/.test(line)
        : /\bawait\b(?!\s*[;)])|\bwait(?:_for|_until)?\s*\(/.test(line) &&
          !/requests\s*\(\s*wait\s*\)/.test(line);
      // A multi-line wait and an `await any` block mark their other lines too.
      if (waits) expect(lines.get(index + 1), `${path}:${index + 1}: ${line.trim()}`).toBe("wait");
    });
  }
});

describe("outline", () => {
  it("lists a file's units, their blocks, fields, states and fns, and its bindings, by line", () => {
    const source = `#include "engine.beh"
library Home {
  params {
    int reach = 3;
  }
  memory {
    entity burrow;
  }
  enum Mood { Calm, Wary }
  bool near() { return true; }
  state Return() { wait_for(1t); }
}
behaviour Fox {
  initial state Main() { await Home::Return(); }
}
bindings {
  query bool tired(entity who);
  run Walking walk { idle void stop(); int gap; };
  struct Leg { int length; };
  event Heard(entity by);
  enum Gait { Amble };
  const int LEGS = 4;
}
`;
    expect(
      behaviourOutline("species/Fox/Fox.beh", source).map(
        (entry) => `${"  ".repeat(entry.depth)}${entry.kind} ${entry.name} ${entry.line}`,
      ),
    ).toEqual([
      "library Home 2",
      "  params params 3",
      "    param reach 4",
      "  memory memory 6",
      "    field burrow 7",
      "  enum Mood 9",
      "  fn near 10",
      "  state Return 11",
      "behaviour Fox 13",
      "  state Main 14",
      "binding tired 17",
      "run walk 18",
      "  run mode stop 18",
      "struct Leg 19",
      "event Heard 20",
      "enum Gait 21",
      "const LEGS 22",
    ]);
  });
});

describe("a unit's blocks", () => {
  it("links a unit's params and memory words, each opening itself, and no other block word", () => {
    const source = "library Home {\n  params {\n    int reach = 3;\n  }\n  memory {\n    entity den;\n  }\n  state Go() {\n    params_of(den);\n  }\n}\n";
    const links = behaviourNavigationTargets(source).map((link) =>
      source.slice(link.start, link.end),
    );
    expect(links.filter((text) => text === "params" || text === "memory")).toEqual([
      "params",
      "memory",
    ]);
    const file = { path: "libraries/home.beh", contents: source };
    expect(resolveBehaviourDefinitions([file], source.indexOf("memory"))).toEqual([
      { path: "libraries/home.beh", line: 5 },
    ]);
  });
});
