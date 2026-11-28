import {
  behaviourIncludeForms,
  behaviourStem,
  joinBehaviourPath,
  rankBehaviourDefinitions,
  type BehaviourFile,
} from "@t3tools/shared/behaviour";
import type {
  AngelScriptDefinition,
  AngelScriptSource,
} from "@t3tools/shared/angelscriptNavigation";
import type { ProjectSearchContentsResult } from "@t3tools/contracts";

import type { ScriptingApiReader } from "./angelscript.ts";

const MAX_FILES = 32;
const MAX_BYTES = 4_000_000;
/** How many programs that include a library are tried, and how far up the includes go. */
const MAX_PROGRAMS = 4;
const MAX_INCLUDE_DEPTH = 4;
/** What one click may ask of the environment while looking for the programs. */
const MAX_SEARCHES = 16;
const MAX_READS = 32;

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
}: {
  source: AngelScriptSource;
  offset: number;
  read: ScriptingApiReader["read"];
  search?: (query: string) => Promise<ProjectSearchContentsResult | null>;
}): Promise<AngelScriptDefinition[]> {
  // Only what no include can change settles it here: a file-level binding in an included file
  // outranks another unit's name in this one, and an argument's type picks a value's enum.
  const local = rankBehaviourDefinitions([source], offset);
  if (local.settled) return local.definitions;
  const found = rankBehaviourDefinitions(await withIncludes([source], read), offset);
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
 * other includes, in the compiler's order (driver.program_files): species first, then by file
 * name. A file with units counts only where it is included for them, not by `#include bindings`.
 */
async function includingPrograms(
  source: AngelScriptSource,
  read: ScriptingApiReader["read"],
  search: (query: string) => Promise<ProjectSearchContentsResult | null>,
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
      const result = await search(`${escapeRegex(name)}"`);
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
  const stem = (file: AngelScriptSource) =>
    file.path
      .split("/")
      .at(-1)!
      .replace(/\.[^.]*$/, "");
  return [...programs.values()]
    .sort(
      (a, b) =>
        species(a) - species(b) || stem(a).localeCompare(stem(b)) || a.path.localeCompare(b.path),
    )
    .slice(0, MAX_PROGRAMS);
}

/** A C function's definition on a line: its name at the start or after its return type, no `;`. */
const definitionLine = (name: string) =>
  new RegExp(`^(?:[A-Za-z_][\\w ]*[ *])?${escapeRegex(name)}[ \\t]*\\(`);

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
    search: (query: string) => Promise<ProjectSearchContentsResult | null>;
  },
): Promise<AngelScriptDefinition[]> {
  const pattern = definitionLine(name);
  const definedIn = (file: string, contents: string) =>
    contents
      .split("\n")
      .flatMap((row, index) =>
        pattern.test(row) && !row.trimEnd().endsWith(";") ? [{ path: file, line: index + 1 }] : [],
      );
  // The C beside a .beh is named by its stem in snake case: Capybara.beh's is capybara.c.
  const split = path.lastIndexOf("/") + 1;
  const beside = `${path.slice(0, split)}${behaviourStem(path.slice(split))}.c`;
  const local = await reader.read(beside);
  if (local && !local.truncated) {
    const found = definedIn(beside, local.contents);
    if (found.length) return found.slice(0, 1);
  }
  const result = await reader.search(pattern.source);
  const found = (result?.matches ?? []).filter(
    (match) =>
      /\.c$/.test(match.path) &&
      pattern.test(match.lineContent) &&
      !match.lineContent.trimEnd().endsWith(";"),
  );
  if (found.length)
    return found.slice(0, 1).map((match) => ({ path: match.path, line: match.lineNumber }));
  return [];
}
