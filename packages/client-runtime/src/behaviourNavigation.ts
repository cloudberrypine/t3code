import {
  behaviourIncludeForms,
  behaviourDeclarationAt,
  behaviourNameOccurrences,
  behaviourNavigationTargets,
  behaviourStem,
  joinBehaviourPath,
  rankBehaviourDefinitions,
  type BehaviourFile,
} from "@t3tools/shared/behaviour";
import type {
  AngelScriptDefinition,
  AngelScriptSource,
} from "@t3tools/shared/angelscriptNavigation";
import type { ProjectSearchEntriesResult } from "@t3tools/contracts";

import type { ScriptingApiReader } from "./angelscript.ts";
import type { ContentSearch } from "./cppNavigation.ts";

const MAX_FILES = 32;
/** A search for .beh names looks in .beh files only, before the search's cap. */
const BEHAVIOUR_FILES = { fileExtensions: [".beh", ".pzb"] };
const MAX_BYTES = 4_000_000;
/** How many programs that include a library are tried, and how far up the includes go. */
const MAX_PROGRAMS = 4;
const MAX_INCLUDE_DEPTH = 4;
/** What one click may ask of the environment while looking for the programs. */
const MAX_SEARCHES = 16;
const MAX_READS = 32;
/** The C files a binding's search may read to find its definition. */
const MAX_NATIVE_READS = 8;

/**
 * Polyzonia: go to definition in `.beh`, over the file's includes (both `#include` forms). A name
 * a library takes from its includer resolves in the first program that includes it, species
 * first, as the compiler checks a library (driver.check_libraries).
 */
export async function resolveBehaviourNavigation({
  source,
  offset,
  read,
  search,
  findFiles,
  program,
}: {
  source: AngelScriptSource;
  offset: number;
  read: ScriptingApiReader["read"];
  search?: ContentSearch;
  findFiles?: (exactFileName: string) => Promise<ProjectSearchEntriesResult | null>;
  /** The program to resolve a name the file takes from its includer in, when it includes the
   * file, before the first that does (find references from that program's declaration). */
  program?: AngelScriptSource;
}): Promise<AngelScriptDefinition[]> {
  // Only what no include can change settles it here: a file-level binding in an included file
  // outranks another unit's name in this one, and an argument's type picks a value's enum.
  const local = rankBehaviourDefinitions([source], offset);
  if (local.module) return engineModule(local.module, findFiles);
  if (local.settled && !local.sound) return local.definitions;
  // In the program asked for, when it includes the file: as that program's compile reads it.
  if (program && program.path !== source.path) {
    const closure = await withIncludes([program], read);
    if (closure.some((file) => file.path === source.path)) {
      const ranked = rankBehaviourDefinitions(
        [source, ...closure.filter((file) => file.path !== source.path)],
        offset,
      );
      if (ranked.sound) return soundFiles(ranked.sound, read);
      if (ranked.definitions.length) return ranked.definitions;
    }
  }
  const found = rankBehaviourDefinitions(await withIncludes([source], read), offset);
  if (found.sound) return soundFiles(found.sound, read);
  // Another unit's name (rank 2 and up) is the last resort: the includer's bindings come first.
  if (found.rank < 2 || !search) return found.definitions;
  for (const program of await includingPrograms(source, read, search)) {
    const closure = await withIncludes([program], read);
    const definitions = rankBehaviourDefinitions(
      [source, ...closure.filter((file) => file.path !== source.path)],
      offset,
    );
    if (definitions.rank < found.rank) return definitions.definitions;
  }
  return found.definitions;
}

/** The sound list the build fetches the sounds by (tools/devtool/gen.py's EXTERNAL_LIST). */
const SOUND_LIST = "assets/external.txt";

/**
 * A sound's files in the sound list, where the compiler finds it (tools/behc/sounds.py): a
 * one-shot's key is its path under assets/audio/ without `.ogg` and its stem's trailing digits
 * (gen.py's audio_groups), so `Build` is Build1.ogg to Build4.ogg. The first file, by path.
 */
async function soundFiles(
  name: string,
  read: ScriptingApiReader["read"],
): Promise<AngelScriptDefinition[]> {
  const list = await read(SOUND_LIST);
  if (!list || list.truncated) return [];
  const file = new RegExp(`^assets/audio/(${escapeRegex(name)}\\d*\\.ogg)(?:\\t|$)`);
  const rows = list.contents
    .split("\n")
    .flatMap((row, index) => {
      const match = file.exec(row.trim().replaceAll("\\", "/"));
      return match ? [{ path: match[1]!, line: index + 1 }] : [];
    })
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return rows.slice(0, 1).map(({ line }) => ({ path: SOUND_LIST, line }));
}

/** An input's engine module: the C file of that name, in src/ first (syntax.py's input list). */
async function engineModule(
  name: string,
  findFiles: ((exactFileName: string) => Promise<ProjectSearchEntriesResult | null>) | undefined,
): Promise<AngelScriptDefinition[]> {
  const result = await findFiles?.(`${name}.c`);
  const paths = (result?.entries ?? [])
    .filter((entry) => entry.kind === "file" && entry.path.split("/").at(-1) === `${name}.c`)
    .map((entry) => entry.path)
    .sort(
      (a, b) => Number(!a.startsWith("src/")) - Number(!b.startsWith("src/")) || (a < b ? -1 : 1),
    );
  return paths.slice(0, 1).map((path) => ({ path, line: 1 }));
}

/**
 * `files` and what they include, transitively, within the budget. A file reached only through
 * `#include bindings` gives its bindings and not its units, as the compiler reads it.
 */
async function withIncludes(
  files: AngelScriptSource[],
  read: ScriptingApiReader["read"],
): Promise<BehaviourFile[]> {
  const loaded = new Map<string, BehaviourFile>(files.map((file) => [file.path, { ...file }]));
  const includes = (file: BehaviourFile) =>
    behaviourIncludeForms(file.contents).map((include) => ({
      path: joinBehaviourPath(file.path, include.path),
      bindingsOnly: Boolean(file.bindingsOnly) || include.bindings,
    }));
  let pending = [...loaded.values()].flatMap(includes);
  let bytes = files.reduce((sum, file) => sum + file.contents.length, 0);
  while (pending.length) {
    const next: typeof pending = [];
    const wanted = new Map<string, boolean>();
    for (const { path, bindingsOnly } of pending) {
      const known = loaded.get(path);
      // A file first reached for its bindings and then plainly gives its units after all.
      if (known?.bindingsOnly && !bindingsOnly) {
        delete known.bindingsOnly;
        next.push(...includes(known));
      } else if (!known) wanted.set(path, (wanted.get(path) ?? true) && bindingsOnly);
    }
    if (loaded.size + wanted.size > MAX_FILES) break;
    const batch = await Promise.all(
      [...wanted].map(async ([path, bindingsOnly]) => {
        const file = await read(path);
        return file && !file.truncated
          ? { path, contents: file.contents, ...(bindingsOnly ? { bindingsOnly } : {}) }
          : null;
      }),
    );
    for (const file of batch) {
      if (!file) continue;
      bytes += file.contents.length;
      if (bytes > MAX_BYTES) return [...loaded.values()];
      loaded.set(file.path, file);
      next.push(...includes(file));
    }
    pending = next;
  }
  return [...loaded.values()];
}

const escapeRegex = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const PROGRAM = /^\s*behaviour\s+[A-Za-z_]\w*\s*\{/m;
const UNIT = /^\s*(?:behaviour|library)\s+[A-Za-z_]\w*/m;

/**
 * The programs (files with a `behaviour` section) that include `source`, directly or through
 * other includes, in the compiler's order (driver.program_files): species first, then by stem
 * (tools/beh_layout.py's, the file name in snake case), then path. A file with units counts only
 * where it is included for them, not by `#include bindings`.
 */
async function includingPrograms(
  source: AngelScriptSource,
  read: ScriptingApiReader["read"],
  search: ContentSearch,
): Promise<AngelScriptSource[]> {
  const programs = new Map<string, AngelScriptSource>();
  const units = UNIT.test(source.contents);
  const seen = new Set([source.path]);
  let [searches, reads] = [0, 0];
  let level = [source.path];
  for (let depth = 0; depth < MAX_INCLUDE_DEPTH && level.length; depth++) {
    const next: string[] = [];
    for (const target of level) {
      if (++searches > MAX_SEARCHES) break;
      const name = target.split("/").at(-1)!;
      const result = await search(`${escapeRegex(name)}"`, BEHAVIOUR_FILES);
      const candidates = new Set(
        (result?.matches ?? [])
          .filter((match) => /\.(?:beh|pzb)$/i.test(match.path) && !seen.has(match.path))
          .filter((match) =>
            behaviourIncludeForms(match.lineContent).some(
              (include) =>
                (!units || !include.bindings) &&
                joinBehaviourPath(match.path, include.path) === target,
            ),
          )
          .map((match) => match.path),
      );
      for (const candidate of [...candidates].sort()) {
        if (++reads > MAX_READS) break;
        seen.add(candidate);
        const file = await read(candidate);
        if (!file || file.truncated) continue;
        if (PROGRAM.test(file.contents))
          programs.set(candidate, { path: candidate, contents: file.contents });
        else next.push(candidate);
      }
    }
    if (programs.size >= MAX_PROGRAMS) break;
    level = next;
  }
  const species = (file: AngelScriptSource) => (/(?:^|\/)species\//.test(file.path) ? 0 : 1);
  const stem = (file: AngelScriptSource) => behaviourStem(file.path.split("/").at(-1)!);
  // Python's sort: by code point, so `a_thing` comes before `abacus`.
  const order = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  return [...programs.values()]
    .sort((a, b) => species(a) - species(b) || order(stem(a), stem(b)) || order(a.path, b.path))
    .slice(0, MAX_PROGRAMS);
}

/** A C function's definition on a line: its name at the start or after its return type, no `;`. */
const definitionLine = (name: string) =>
  new RegExp(`^(?:[A-Za-z_][\\w ]*[ *])?${escapeRegex(name)}[ \\t]*\\(`);

/** Each line of C with its comments blanked: block comments across lines, `//` to the end. */
function codeLines(contents: string): string[] {
  let inBlock = false;
  return contents.split("\n").map((row) => {
    let code = "";
    for (let i = 0; i < row.length; i++) {
      if (inBlock) {
        if (row.startsWith("*/", i)) [inBlock, i] = [false, i + 1];
        continue;
      }
      if (row.startsWith("/*", i)) [inBlock, i] = [true, i + 1];
      else if (row.startsWith("//", i)) break;
      else code += row[i];
    }
    return code;
  });
}

/** The lines (1-based) of `contents` that define `pattern`'s function, outside comments. */
function definedLines(contents: string, pattern: RegExp): number[] {
  return codeLines(contents).flatMap((row, index) =>
    pattern.test(row) && !row.trimEnd().endsWith(";") ? [index + 1] : [],
  );
}

/**
 * The C function `name` a binding of `path` is implemented with: in the .c beside it first, where
 * the build puts a bindings file's C (beh_layout.bindings_c), else where a search finds it
 * defined in a .c file (engine.beh's, in the runtime).
 */
export async function resolveBehaviourNative(
  path: string,
  name: string,
  reader: {
    read: ScriptingApiReader["read"];
    search: ContentSearch;
  },
): Promise<AngelScriptDefinition[]> {
  const pattern = definitionLine(name);
  // The C beside a .beh is named by its stem in snake case: Capybara.beh's is capybara.c.
  const split = path.lastIndexOf("/") + 1;
  const beside = `${path.slice(0, split)}${behaviourStem(path.slice(split))}.c`;
  const local = await reader.read(beside);
  if (local && !local.truncated) {
    const [line] = definedLines(local.contents, pattern);
    if (line) return [{ path: beside, line }];
  }
  // A search reads lines alone: each file it names is read to tell a definition from a comment.
  const result = await reader.search(pattern.source);
  const files = [
    ...new Set(
      (result?.matches ?? [])
        .filter((match) => /\.c$/.test(match.path) && pattern.test(match.lineContent))
        .map((match) => match.path),
    ),
  ];
  for (const file of files.slice(0, MAX_NATIVE_READS)) {
    const contents = await reader.read(file);
    if (!contents || contents.truncated) continue;
    const [line] = definedLines(contents.contents, pattern);
    if (line) return [{ path: file, line }];
  }
  return [];
}

/** How many files that name a library's state or fn are read for its uses. */
const MAX_USE_FILES = 96;

/** A use, with its line's text for a picker to show. */
export interface BehaviourUse extends AngelScriptDefinition {
  text: string;
}

/** The trimmed text of the line `offset` is on. */
function lineAt(contents: string, offset: number) {
  const start = contents.lastIndexOf("\n", offset - 1) + 1;
  const end = contents.indexOf("\n", offset);
  return contents.slice(start, end < 0 ? contents.length : end).trim();
}

/**
 * Find references: from a declaration's own name (a state, fn, binding, param, memory field,
 * enum value, struct, variable and the rest the language declares), every name and State tree
 * entry that resolves to it, as go to definition resolves it (the compiler's rules), species
 * first. A variable is named in its own file only. Empty when `offset` is no declaration's name.
 */
export async function resolveBehaviourUses({
  source,
  offset,
  read,
  search,
}: {
  source: AngelScriptSource;
  offset: number;
  read: ScriptingApiReader["read"];
  search: ContentSearch;
}): Promise<BehaviourUse[]> {
  const declared = behaviourDeclarationAt(source.path, source.contents, offset);
  if (!declared) return [];
  const reads = new Map<string, ReturnType<ScriptingApiReader["read"]>>();
  const cached: ScriptingApiReader["read"] = (path) => {
    if (!reads.has(path)) reads.set(path, read(path));
    return reads.get(path)!;
  };
  // A library's names look for the programs that include it, the same searches for each.
  const searches = new Map<string, ReturnType<typeof search>>();
  const searched: typeof search = (query, options) => {
    const key = `${query}\0${options?.fileExtensions?.join(",") ?? ""}`;
    if (!searches.has(key)) searches.set(key, search(query, options));
    return searches.get(key)!;
  };
  const result = declared.local
    ? { matches: [], truncated: false }
    : await search(`(?:^|[^\\w])${escapeRegex(declared.name)}(?:[^\\w]|$)`, BEHAVIOUR_FILES);
  // A file that names `Lib::name` first, then one that names it in code, then in a comment only
  // (a State tree), so a common word's mentions in prose come last.
  const score = new Map<string, number>();
  for (const match of result?.matches ?? []) {
    if (!/\.(?:beh|pzb)$/i.test(match.path)) continue;
    const code = match.lineContent.split("//")[0]!;
    const rank = code.includes(`${declared.unit}::${declared.name}`)
      ? 0
      : new RegExp(`(?:^|[^\\w])${escapeRegex(declared.name)}(?:[^\\w]|$)`).test(code)
        ? 1
        : 2;
    score.set(match.path, Math.min(score.get(match.path) ?? rank, rank));
  }
  // Its own file first, whatever the search found.
  score.set(source.path, -1);
  const files = [...score]
    .sort((a, b) => a[1] - b[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    .slice(0, MAX_USE_FILES)
    .map(([path]) => path);
  const uses: BehaviourUse[] = [];
  for (const path of files) {
    const file = path === source.path ? { contents: source.contents } : await cached(path);
    if (!file || ("truncated" in file && file.truncated)) continue;
    // Only what a click can follow: the links, as the clients hit-test them.
    const links = new Set(behaviourNavigationTargets(file.contents).map((link) => link.start));
    // A unit's params and memory are also its own file's `p.` and `o.`.
    const receiver = { Params: "p", Object: "o" }[declared.name];
    const occurrences = [
      ...behaviourNameOccurrences(file.contents, declared.name),
      ...(receiver && path === source.path ? behaviourNameOccurrences(file.contents, receiver) : []),
    ];
    for (const at of occurrences) {
      if (!links.has(at)) continue;
      const found = await resolveBehaviourNavigation({
        source: { path, contents: file.contents },
        offset: at,
        read: cached,
        search: searched,
        program: source,
      });
      const line = file.contents.slice(0, at).split("\n").length;
      // Only the declaration's own name: a use beside it on its line is a use.
      const self = path === source.path && at === declared.start;
      if (!self && found.some((d) => d.path === source.path && d.line === declared.line))
        uses.push({ path, line, text: lineAt(file.contents, at) });
    }
  }
  const species = (path: string) => (/(?:^|\/)species\//.test(path) ? 0 : 1);
  const seen = new Set<string>();
  return uses
    .filter((use) => !seen.has(`${use.path}:${use.line}`) && seen.add(`${use.path}:${use.line}`))
    .sort(
      (a, b) =>
        species(a.path) - species(b.path) ||
        (a.path < b.path ? -1 : a.path > b.path ? 1 : a.line - b.line),
    );
}
