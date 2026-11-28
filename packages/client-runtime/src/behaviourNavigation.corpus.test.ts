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
  analyzeBehaviour,
  joinBehaviourPath,
  tokenizeBehaviour,
  type BehaviourTokenKind,
} from "@t3tools/shared/behaviour";

import { resolveBehaviourNavigation } from "./behaviourNavigation.ts";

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
  it("follows every name the compiler resolves", async () => {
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
    const search = async (query: string) => {
      const pattern = new RegExp(query);
      const matches = behFiles.flatMap((path) =>
        (text(path) ?? "")
          .split("\n")
          .flatMap((lineContent, index) =>
            pattern.test(lineContent)
              ? [{ path, lineNumber: index + 1, lineContent, matchRanges: [] }]
              : [],
          ),
      );
      return { matches, truncated: false };
    };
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

    const report: Array<OracleUse & { outcome: Outcome; got?: string[] }> = [];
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

    // Every `// State tree` entry opens the state it names, as the compiler would resolve it where
    // it is called (the oracle's state_tree and tree_entries). One that names no state is a finding,
    // listed here, and must open nothing.
    const lineStart = (path: string, line: number) =>
      text(path)!
        .split("\n")
        .slice(0, line - 1)
        .reduce((sum, row) => sum + row.length + 1, 0);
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
    // Every name the compiler resolves is coloured for what it resolved to.
    expect(colourMisses).toEqual([]);
  });
});
