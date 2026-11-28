// @effect-diagnostics nodeBuiltinImport:off - reads the engine's checkout and runs its compiler.
/**
 * Polyzonia: every name the behaviour compiler resolves and every State tree entry
 * (scripts/behaviour_resolutions.py) must open its definition. Opt-in: PZ_BEH_CORPUS=<checkout of
 * polyzonia-rewrite>, and PZ_BEH_REPORT=<file> writes each use with its outcome.
 */
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { describe, expect, it } from "vite-plus/test";
import { navigationTargets } from "@t3tools/shared/angelscriptNavigation";
import {
  behaviourDeclarationAt,
  behaviourOutline,
  analyzeBehaviour,
  behaviourNativeSymbol,
  joinBehaviourPath,
  tokenizeBehaviour,
  type BehaviourTokenKind,
} from "@t3tools/shared/behaviour";

import { resolveBehaviourNavigation, resolveBehaviourUses } from "./behaviourNavigation.ts";
import { definitionPreview, resolveDefinitions } from "./definitionNavigation.ts";

const root = process.env.PZ_BEH_CORPUS;

interface OracleUse {
  file: string;
  line: number;
  name: string;
  form: "name" | "qualifier" | "field" | "designator";
  kind: string;
  targets: Array<[string, number]>;
}

/**
 * The colour a name takes for what the compiler resolved it to (absent: not checked). A run
 * takes the qualifier's colour, as it qualifies its modes and fields.
 */
const COLOURS: Record<string, ReadonlyArray<BehaviourTokenKind | "none">> = {
  "binding/name": ["function"],
  "fn/name": ["function"],
  "state/name": ["state"],
  "enum value/name": ["constant"],
  "failure/name": ["constant"],
  "refusal/name": ["constant"],
  "event/name": ["event", "type"],
  "struct/name": ["type"],
  "type/name": ["type"],
  "unit/qualifier": ["qualifier"],
  "run/name": ["qualifier"],
  "run mode/field": ["function"],
  "param/field": ["param"],
  "memory/field": ["memory"],
  "param/designator": ["param", "none"],
  "variable/name": ["none"],
  "sound/name": ["constant"],
  "input/field": ["constant"],
  "parameter/name": ["none"],
  "input module/name": ["qualifier"],
  "run target/field": ["none"],
};

type Outcome =
  | "ok"
  | "not a link"
  | "nothing"
  | "wrong"
  | "several"
  | "no token"
  | "names no state";

describe.skipIf(!root)("behaviour corpus", () => {
  // Read once, for every case below: the oracle, the checkout and the clients' ways to click.
  let shared: ReturnType<typeof setup> | undefined;
  const context = () => (shared ??= setup());
  async function setup() {
    const checkout = NodePath.resolve(root!);
    const oracle = JSON.parse(
      NodeChildProcess.execFileSync(
        "python3",
        ["-B", NodePath.join(import.meta.dirname, "../scripts/behaviour_resolutions.py"), checkout],
        { maxBuffer: 256 * 1024 * 1024 },
      ).toString(),
    ) as {
      uses: OracleUse[];
      errors: string[];
      tree: Array<{
        file: string;
        line: number;
        column: number;
        name: string;
        targets: Array<[string, number]>;
      }>;
      findings: Array<{ file: string; line: number; name: string; reason: string }>;
      natives: Array<{
        file: string;
        line: number;
        name: string;
        c: string;
        defined: [string, number] | null;
      }>;
    };
    expect(oracle.errors).toEqual([]);

    const contents = new Map<string, string | null>();
    const text = (path: string) => {
      if (!contents.has(path)) {
        try {
          contents.set(path, NodeFS.readFileSync(NodePath.join(checkout, path), "utf8"));
        } catch {
          contents.set(path, null);
        }
      }
      return contents.get(path)!;
    };
    const read = async (path: string) => {
      const body = text(path);
      return body === null
        ? null
        : { contents: body, relativePath: path, byteLength: body.length, truncated: false };
    };
    // The environment's content search (a regex over every line), here over the checkout's .beh.
    const behFiles = NodeFS.readdirSync(checkout, { recursive: true, encoding: "utf8" })
      .filter((path) => path.endsWith(".beh") && !path.startsWith("build/"))
      .map((path) => path.split(NodePath.sep).join("/"));
    // Each file's lines split once. A whole word's query (`(?:^|[^\w])name(?:[^\w]|$)`) or a
    // literal's matches only lines that hold its text.
    const rows = new Map<string, string[]>();
    const rowsOf = (path: string) => {
      if (!rows.has(path)) rows.set(path, (text(path) ?? "").split("\n"));
      return rows.get(path)!;
    };
    const literal = (query: string) => {
      const core = query.replace(/^\(\?:\^\|\[\^\\w\]\)/, "").replace(/\(\?:\[\^\\w\]\|\$\)$/, "");
      return /^(?:\\[^\w]|[^\\.*+?()[\]{}|^$])*$/.test(core)
        ? core.replaceAll(/\\(.)/g, "$1")
        : undefined;
    };
    // As the environment's search answers: at most 500 matches (the clients' limit).
    const search = async (query: string, _options?: { fileExtensions?: readonly string[] }) => {
      const pattern = new RegExp(query);
      const word = literal(query);
      const matches = behFiles.flatMap((path) =>
        rowsOf(path).flatMap((lineContent, index) =>
          (word === undefined || lineContent.includes(word)) && pattern.test(lineContent)
            ? [{ path, lineNumber: index + 1, lineContent, matchRanges: [] }]
            : [],
        ),
      );
      return { matches: matches.slice(0, 500), truncated: matches.length > 500 };
    };
    // The environment's file search by exact name, over the whole checkout.
    const allFiles = NodeFS.readdirSync(checkout, { recursive: true, encoding: "utf8" })
      .map((path) => path.split(NodePath.sep).join("/"))
      .filter((path) => !/^(?:build|external|\.git)\//.test(path));
    const findFiles = async (name: string) => ({
      entries: allFiles
        .filter((path) => path.split("/").at(-1) === name)
        .map((path) => ({ path, kind: "file" as const })),
      truncated: false,
    });
    const links = new Map<string, ReturnType<typeof navigationTargets>>();
    const linksOf = (path: string) => {
      if (!links.has(path)) links.set(path, navigationTargets({ path, contents: text(path)! }));
      return links.get(path)!;
    };
    const tokensOf = new Map<string, ReturnType<typeof tokenizeBehaviour>>();

    // As the clients do: the link under the click, resolved at its start.
    const clicks = async (path: string, offset: number) => {
      const link = linksOf(path).find((link) => link.start <= offset && offset < link.end);
      if (!link) return { linked: false, definitions: [] };
      const definitions = await resolveBehaviourNavigation({
        source: { path, contents: text(path)! },
        offset: link.start,
        read,
        search,
        findFiles,
      });
      return { linked: true, definitions };
    };

    const semantics = new Map<string, ReturnType<typeof analyzeBehaviour>["tokens"]>();
    const colourAt = (path: string, offset: number) => {
      if (!semantics.has(path)) semantics.set(path, analyzeBehaviour(text(path)!).tokens);
      return semantics.get(path)!.find((token) => token.start <= offset && offset < token.end)
        ?.kind;
    };
    const colourMisses: string[] = [];

    const lineStart = (path: string, line: number) =>
      text(path)!
        .split("\n")
        .slice(0, line - 1)
        .reduce((sum, row) => sum + row.length + 1, 0);
    // A binding's declaration opens the C the engine implements it with: emit_c.py's name for
    // it, found by the C resolver over the checkout's C (src/ and the .c beside a bindings file).
    const cFiles = NodeFS.readdirSync(checkout, { recursive: true, encoding: "utf8" })
      .map((path) => path.split(NodePath.sep).join("/"))
      .filter((path) => /\.[ch]$/.test(path) && !/^(?:build|external)\//.test(path));
    const cLines = new Map(cFiles.map((path) => [path, (text(path) ?? "").split("\n")]));
    const cSearch = async (query: string) => {
      const pattern = new RegExp(query, "m");
      // Only lines holding the query's longest word can match it: a faster scan, the same hits.
      const word = (query.match(/[A-Za-z_]\w{3,}/g) ?? []).sort((a, b) => b.length - a.length)[0];
      const matches = [...cLines].flatMap(([path, rows]) =>
        rows.flatMap((lineContent, index) =>
          (!word || lineContent.includes(word)) && pattern.test(lineContent)
            ? [{ path, lineNumber: index + 1, lineContent, matchRanges: [] }]
            : [],
        ),
      );
      return { matches, truncated: false };
    };
    const report: Array<OracleUse & { outcome: Outcome; got?: string[] }> = [];
    return {
      oracle,
      text,
      read,
      search,
      findFiles,
      linksOf,
      tokensOf,
      clicks,
      colourAt,
      colourMisses,
      lineStart,
      cSearch,
      behFiles,
      report,
    };
  }

  it("follows every name the compiler resolves, and colours it", async () => {
    const { oracle, text, tokensOf, clicks, colourAt, colourMisses, report } = await context();
    for (const use of oracle.uses) {
      const source = text(use.file);
      if (source === null) continue;
      if (!tokensOf.has(use.file))
        tokensOf.set(
          use.file,
          tokenizeBehaviour(source).filter((token) => token.kind !== "comment"),
        );
      const tokens = tokensOf.get(use.file)!;
      const offsets: number[] = [];
      tokens.forEach((token, i) => {
        if (token.line !== use.line || token.kind !== "name") return;
        const dotted = tokens[i - 1]?.kind === "op" && tokens[i - 1]!.text === ".";
        if (use.form === "qualifier") {
          if (token.text.startsWith(`${use.name}::`)) offsets.push(token.start);
        } else if ((use.form === "name") === !dotted && token.text === use.name) {
          offsets.push(token.start + token.text.lastIndexOf(":") + 1);
        }
      });
      const want = new Set(use.targets.map(([file, line]) => `${file}:${line}`));
      let outcome: Outcome = "no token";
      let got: string[] | undefined;
      for (const offset of offsets) {
        const { linked, definitions } = await clicks(use.file, offset);
        const found = [...new Set(definitions.map((d) => `${d.path}:${d.line}`))];
        const result: Outcome = !linked
          ? "not a link"
          : found.length === 0
            ? "nothing"
            : !found.every((entry) => want.has(entry))
              ? "wrong"
              : found.length > 1 && want.size === 1
                ? "several"
                : "ok";
        // The best of the line's tokens of that name: a line may hold it twice.
        const rank: Outcome[] = ["ok", "several", "wrong", "nothing", "not a link", "no token"];
        if (rank.indexOf(result) < rank.indexOf(outcome)) {
          outcome = result;
          got = found;
        }
        if (outcome === "ok") {
          const colour = colourAt(use.file, offset) ?? "none";
          const allowed = COLOURS[`${use.kind}/${use.form}`];
          if (allowed && !allowed.includes(colour))
            colourMisses.push(
              `${use.kind}/${use.form} ${use.name} as ${colour}: ${use.file}:${use.line}`,
            );
          break;
        }
      }
      report.push({ ...use, outcome, ...(got && outcome !== "ok" ? { got } : {}) });
    }

    // Every include path opens its file: `#include "f"` and `#include bindings "f"`, as the
    // compiler reads them (tools/behc/syntax.py's parse_file), found here apart from the code under test.
    for (const file of new Set(oracle.uses.map((use) => use.file))) {
      const tokens = tokenizeBehaviour(text(file)!);
      for (const [i, token] of tokens.entries()) {
        if (token.kind !== "directive" || !/^#[ \t]*include$/.test(token.text)) continue;
        const word = tokens[i + 1];
        const pathToken = word?.kind === "name" && word.text === "bindings" ? tokens[i + 2] : word;
        if (pathToken?.kind !== "str") continue;
        const path = pathToken.text.replace(/^"|"$/g, "");
        const target = joinBehaviourPath(file, path);
        const { linked, definitions } = await clicks(file, pathToken.start + 1);
        const found = definitions.map((d) => `${d.path}:${d.line}`);
        report.push({
          file,
          line: pathToken.line,
          name: path,
          form: "name",
          kind: "include",
          targets: [[target, 1]],
          outcome: !linked
            ? "not a link"
            : found.length === 0
              ? "nothing"
              : found.join() === `${target}:1`
                ? "ok"
                : "wrong",
          ...(found.join() === `${target}:1` ? {} : { got: found }),
        });
      }
    }

    const misses = report.filter((use) => use.outcome !== "ok").map((use) => use.outcome);
    expect(misses).toEqual([]);
    // Every name the compiler resolves is coloured for what it resolved to.
    expect(colourMisses).toEqual([]);
  });

  it("opens each State tree entry's state, and nothing for one that names none", async () => {
    const { oracle, text, clicks, lineStart, report } = await context();
    // Every `// State tree` entry opens the state it names, as the compiler would resolve it where
    // it is called (the oracle's state_tree and tree_entries). One that names no state is a finding,
    // listed here, and must open nothing.
    for (const entry of oracle.tree) {
      const offset =
        lineStart(entry.file, entry.line) + entry.column + entry.name.lastIndexOf(":") + 1;
      const { linked, definitions } = await clicks(entry.file, offset);
      const found = definitions.map((d) => `${d.path}:${d.line}`);
      const want = entry.targets.map(([file, line]) => `${file}:${line}`).join();
      const outcome: Outcome = !linked
        ? "not a link"
        : !found.length
          ? "nothing"
          : found.join() === want
            ? "ok"
            : "wrong";
      report.push({
        ...entry,
        form: "name",
        kind: "tree entry",
        outcome,
        ...(outcome === "ok" ? {} : { got: found }),
      });
    }
    for (const finding of oracle.findings) {
      const at = text(finding.file)!.split("\n")[finding.line - 1]!.indexOf(finding.name);
      const { definitions } = await clicks(
        finding.file,
        lineStart(finding.file, finding.line) + at,
      );
      const got = definitions.map((d) => `${d.path}:${d.line}`);
      report.push({
        ...finding,
        form: "name",
        kind: "tree entry",
        targets: [],
        outcome: got.length ? "wrong" : "names no state",
        ...(got.length ? { got } : {}),
      });
    }
    if (oracle.findings.length)
      process.stderr.write(
        "State tree entries that name no state:\n" +
          oracle.findings.map((f) => `${f.file}:${f.line} ${f.name}: ${f.reason}\n`).join(""),
      );

    if (process.env.PZ_BEH_REPORT)
      NodeFS.writeFileSync(process.env.PZ_BEH_REPORT, JSON.stringify(report, null, 1));
    const misses = report.filter((use) => use.outcome !== "ok" && use.outcome !== "names no state");
    const summary: Record<string, number> = {};
    for (const use of misses)
      summary[`${use.kind}: ${use.outcome}`] = (summary[`${use.kind}: ${use.outcome}`] ?? 0) + 1;
    expect({ uses: report.length, misses: misses.length, summary }).toEqual({
      uses: report.length,
      misses: 0,
      summary: {},
    });
  });

  it("opens the C each binding declaration is implemented with", async () => {
    const { oracle, text, read, findFiles, linksOf, lineStart, cSearch } = await context();
    const nativeMisses: string[] = [];
    for (const native of oracle.natives) {
      const source = { path: native.file, contents: text(native.file)! };
      const row = source.contents.split("\n")[native.line - 1]!;
      const column = new RegExp(`(?<![\\w:])${native.name}(?!\\w)`).exec(
        row.split("//")[0]!,
      )?.index;
      if (column === undefined) {
        nativeMisses.push(`${native.file}:${native.line} ${native.name}: no token`);
        continue;
      }
      // As the clients do: the link under the declaration's name, resolved at its start.
      const at = lineStart(native.file, native.line) + column;
      const link = linksOf(native.file).find((link) => link.start <= at && at < link.end);
      if (!link) {
        nativeMisses.push(`${native.file}:${native.line} ${native.name}: not a link`);
        continue;
      }
      const offset = link.start;
      const symbol = behaviourNativeSymbol(source, offset);
      if (symbol !== native.c) {
        nativeMisses.push(
          `${native.file}:${native.line} ${native.name}: ${symbol} for ${native.c}`,
        );
        continue;
      }
      if (!native.defined) continue;
      const definitions = await resolveDefinitions({
        source,
        offset,
        api: null,
        read,
        search: cSearch,
        findFiles,
      });
      const want = `${native.defined[0]}:${native.defined[1]}`;
      const got = definitions.map((d) => `${d.path}:${d.line}`).join();
      if (got !== want)
        nativeMisses.push(`${native.file}:${native.line} ${native.c}: ${got} for ${want}`);
    }
    expect(nativeMisses).toEqual([]);
  });

  // From a declaration, its uses: what the compiler resolves to it (the oracle's uses and State
  // tree entries, turned around), no more and no fewer. Every library state and fn, and up to
  // PER_KIND declarations of every other kind, the first by path and line.
  const PER_KIND = 40;
  const references = async (kinds: ReadonlySet<string>) => {
    const { oracle, text, read, search, lineStart } = await context();
    const wanted = new Map<string, { kind: string; name: string; uses: Set<string> }>();
    // By declaration: its place and name, as one line may declare several (an enum's values).
    const want = (target: [string, number], kind: string, name: string, use: string) => {
      if (!/\.beh$/.test(target[0])) return;
      const key = `${target[0]}:${target[1]}:${name}`;
      if (!wanted.has(key)) wanted.set(key, { kind, name, uses: new Set() });
      wanted.get(key)!.uses.add(use);
    };
    // A run's kept target is its `keeps_target` flag: no name there to start from.
    for (const use of oracle.uses)
      for (const target of use.targets)
        if (use.kind !== "run target")
          want(target, use.kind, use.name.split("::").at(-1)!, `${use.file}:${use.line}`);
    // The names the compiler records on each line, whole (`Action::Poop` is one).
    const named = new Map<string, string[]>();
    for (const use of oracle.uses) {
      const key = `${use.file}:${use.line}`;
      named.set(key, [...(named.get(key) ?? []), use.name]);
    }
    for (const entry of oracle.tree)
      for (const target of entry.targets)
        want(target, "state", entry.name.split("::").at(-1)!, `${entry.file}:${entry.line}`);
    const checked = new Set(oracle.uses.map((use) => use.file));
    const byKind = new Map<string, string[]>();
    for (const [key, { kind }] of [...wanted].sort(([a], [b]) => (a < b ? -1 : 1))) {
      if (!kinds.has(kind)) continue;
      const library = key.startsWith("libraries/") && (kind === "state" || kind === "fn");
      const keys = byKind.get(kind) ?? [];
      if (library || keys.length < PER_KIND) keys.push(key);
      byKind.set(kind, keys);
    }
    const misses: string[] = [];
    const counts: string[] = [];
    for (const [kind, keys] of [...byKind].sort(([a], [b]) => (a < b ? -1 : 1))) {
      let found = 0;
      for (const key of keys) {
        const { name, uses } = wanted.get(key)!;
        const [file, line] = [key.split(":")[0]!, Number(key.split(":")[1])];
        const place = `${file}:${line}`;
        const contents = text(file)!;
        const row = contents.split("\n")[line - 1]!;
        // The declaration: the name on its line that declares something, `params {` for Params.
        const word = name === "Params" ? "params" : name === "Object" ? "memory" : name;
        const starts = [...row.matchAll(new RegExp(`(?<![\\w])${word}(?![\\w])`, "g"))].map(
          (match) => lineStart(file, line) + match.index,
        );
        const offset = starts.find((at) => behaviourDeclarationAt(file, contents, at));
        if (offset === undefined) {
          misses.push(`${key} ${kind}: no declaration`);
          continue;
        }
        const got = await resolveBehaviourUses({
          source: { path: file, contents },
          offset,
          read,
          search,
        });
        const listed = new Set(got.map((use) => `${use.path}:${use.line}`));
        found += listed.size;
        // The oracle lists a use once per line, as the uses here are.
        // What the compiler checks: a file it fails (an error case) or never reads has no uses.
        const missing = [...uses].filter((use) => !listed.has(use) && use !== place);
        // `Enum::Value` names its enum too, which the compiler records as the value alone. It
        // records no use on the declaration's own line (`for (int i = 0; i < n; i++)`), and a
        // block's own `p.x` and `o.x` as the field's.
        const receiver = { Params: /\bp\./, Object: /\bo\./ }[name];
        const extra = [...listed].filter(
          (use) =>
            !uses.has(use) &&
            use !== place &&
            checked.has(use.split(":")[0]!) &&
            !(named.get(use) ?? []).some((whole) => whole.startsWith(`${name}::`)) &&
            !(
              receiver &&
              use.startsWith(`${file}:`) &&
              receiver.test(contents.split("\n")[Number(use.split(":")[1]) - 1]!)
            ),
        );
        if (missing.length || extra.length)
          misses.push(`${key} ${kind}: missing ${missing.join(" ")} extra ${extra.join(" ")}`);
      }
      counts.push(`${kind} ${keys.length} (${found} uses)`);
    }
    process.stderr.write(`references: ${counts.join(", ")}\n`);
    expect(byKind.size).toBe(kinds.size);
    return misses;
  };

  it("lists the uses of states and fns", async () => {
    expect(await references(new Set(["state", "fn"]))).toEqual([]);
  });

  it("lists the uses of bindings and inputs", async () => {
    expect(await references(new Set(["binding", "input"]))).toEqual([]);
  });

  it("lists the uses of runs, their modes and fields, and parameters", async () => {
    const kinds = new Set(["run", "run mode", "run field", "parameter"]);
    expect(await references(kinds)).toEqual([]);
  });

  it("lists the uses of params, memory and fields", async () => {
    const kinds = new Set(["param", "memory", "struct field", "event field", "variable"]);
    expect(await references(kinds)).toEqual([]);
  });

  it("lists the uses of catalogs, enums, types and units", async () => {
    const kinds = new Set(["enum value", "failure", "refusal", "type", "unit", "event"]);
    expect(await references(new Set([...kinds, "struct", "const"]))).toEqual([]);
  });

  // The outline: each entry on a line that names it, and every state and fn the compiler
  // resolves a name to in its file's outline.
  it("outlines every file's declarations", async () => {
    const { oracle, text, behFiles } = await context();
    const misses: string[] = [];
    const outlined = new Set<string>();
    for (const file of behFiles) {
      const rows = text(file)!.split("\n");
      for (const entry of behaviourOutline(file, text(file)!)) {
        outlined.add(`${file}:${entry.line}:${entry.name}`);
        if (!rows[entry.line - 1]!.includes(entry.name))
          misses.push(`${file}:${entry.line} ${entry.kind} ${entry.name}`);
      }
    }
    let declarations = 0;
    for (const use of oracle.uses) {
      if (use.kind !== "state" && use.kind !== "fn") continue;
      for (const [file, line] of use.targets) {
        const key = `${file}:${line}:${use.name.split("::").at(-1)}`;
        declarations++;
        if (!outlined.has(key)) misses.push(`not outlined: ${key}`);
      }
    }
    process.stderr.write(`outline: ${outlined.size} entries, ${declarations} state and fn uses\n`);
    expect([...new Set(misses)]).toEqual([]);
  });

  // Every link in the game's .beh opens something. A file alone cannot tell a builtin member of
  // a value whose type an include gives (`burrow_entrance(home).x`, a pos's) from a struct's
  // field, so that one stays a link, and a binding whose C is not written yet opens nothing.
  const openNothing = async (files: (path: string) => boolean) => {
    const { oracle, text, read, search, findFiles, linksOf, cSearch, behFiles } = await context();
    const everything = async (query: string) => {
      const [beh, c] = await Promise.all([search(query), cSearch(query)]);
      return { matches: [...beh.matches, ...c.matches], truncated: false };
    };
    const unwritten = new Set(
      oracle.natives.filter((native) => !native.defined).map((n) => `${n.file}:${n.line}`),
    );
    const builtinMembers = new Set(["x", "y", "position", "row", "column", "valid", "count"]);
    builtinMembers.add("push").add("lo").add("hi").add("source");
    const dead: string[] = [];
    const blank: string[] = [];
    let linked = 0;
    let previewed = 0;
    for (const file of behFiles.filter(files)) {
      const source = { path: file, contents: text(file)! };
      const tokens = tokenizeBehaviour(source.contents);
      for (const link of linksOf(file)) {
        linked++;
        const definitions = await resolveDefinitions({
          source,
          offset: link.start,
          api: null,
          read,
          search: everything,
          findFiles,
        });
        if (definitions.length) {
          // Its hover shows a declaration: what resolveDefinitionPreviews reads for it.
          for (const definition of definitions.slice(0, 3)) {
            const body = text(definition.path);
            const preview = body === null ? null : definitionPreview(body, definition.line);
            if (preview?.code[0]?.trim()) previewed++;
            else blank.push(`${file}:${link.start} ${definition.path}:${definition.line}`);
          }
          continue;
        }
        const i = tokens.findIndex((token) => token.start <= link.start && link.start < token.end);
        const where = `${file}:${tokens[i]?.line}`;
        const name = source.contents.slice(link.start, link.end);
        if (tokens[i - 1]?.text === "." && builtinMembers.has(name)) continue;
        if (!unwritten.has(where)) dead.push(`${where} ${name}`);
      }
    }
    process.stderr.write(
      `${linked} links, ${dead.length} open nothing, ${previewed} hover previews, ${blank.length} blank\n`,
    );
    return [...dead, ...blank.map((where) => `blank hover: ${where}`)];
  };

  it("opens something from every link of the species' .beh", async () => {
    expect(await openNothing((path) => path.startsWith("species/"))).toEqual([]);
  });

  it("opens something from every link of the libraries, bindings and engine", async () => {
    const game = /^(?:libraries|bindings)\/|^behaviours\/engine\.beh$/;
    expect(await openNothing((path) => game.test(path))).toEqual([]);
  });
});
