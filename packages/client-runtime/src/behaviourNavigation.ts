import {
  behaviourIncludes,
  joinBehaviourPath,
  rankBehaviourDefinitions,
  resolveBehaviourDefinitions,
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
  // Only the clicked unit's own name settles it here: a file-level binding in an included file
  // outranks another unit's name in this one.
  const local = rankBehaviourDefinitions([source], offset);
  if (local.rank === 0) return local.definitions;
  const files = await withIncludes([source], read);
  const found = resolveBehaviourDefinitions(files, offset);
  if (found.length || !search) return found;
  for (const program of await includingPrograms(source.path, read, search)) {
    const closure = await withIncludes([program], read);
    const definitions = resolveBehaviourDefinitions(
      [source, ...closure.filter((file) => file.path !== source.path)],
      offset,
    );
    if (definitions.length) return definitions;
  }
  return [];
}

/** `files` and what they include, transitively, within the budget. */
async function withIncludes(
  files: AngelScriptSource[],
  read: ScriptingApiReader["read"],
): Promise<AngelScriptSource[]> {
  const result = [...files];
  const visited = new Set(files.map((file) => file.path));
  let pending = files.flatMap((file) =>
    behaviourIncludes(file.contents).map((path) => joinBehaviourPath(file.path, path)),
  );
  let bytes = files.reduce((sum, file) => sum + file.contents.length, 0);
  while (pending.length) {
    const batch = [...new Set(pending)].filter((path) => !visited.has(path));
    if (!batch.length || visited.size + batch.length > MAX_FILES) break;
    for (const path of batch) visited.add(path);
    const loaded = await Promise.all(
      batch.map(async (path) => {
        const file = await read(path);
        return file && !file.truncated ? { path, contents: file.contents } : null;
      }),
    );
    pending = [];
    for (const file of loaded) {
      if (!file) continue;
      bytes += file.contents.length;
      if (bytes > MAX_BYTES) return result;
      result.push(file);
      pending.push(
        ...behaviourIncludes(file.contents).map((path) => joinBehaviourPath(file.path, path)),
      );
    }
  }
  return result;
}

const escapeRegex = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const PROGRAM = /^\s*behaviour\s+[A-Za-z_]\w*\s*\{/m;

/**
 * The programs (files with a `behaviour` section) that include `path`, directly or through other
 * includes: species first, then the rest, each in path order.
 */
async function includingPrograms(
  path: string,
  read: ScriptingApiReader["read"],
  search: (query: string) => Promise<ProjectSearchContentsResult | null>,
): Promise<AngelScriptSource[]> {
  const programs = new Map<string, AngelScriptSource>();
  const seen = new Set([path]);
  let level = [path];
  for (let depth = 0; depth < MAX_INCLUDE_DEPTH && level.length; depth++) {
    const next: string[] = [];
    for (const target of level) {
      const name = target.split("/").at(-1)!;
      const result = await search(`${escapeRegex(name)}"`);
      const candidates = new Set(
        (result?.matches ?? [])
          .filter((match) => /\.(?:beh|pzb)$/i.test(match.path) && !seen.has(match.path))
          .filter((match) =>
            behaviourIncludes(match.lineContent).some(
              (include) => joinBehaviourPath(match.path, include) === target,
            ),
          )
          .map((match) => match.path),
      );
      for (const candidate of [...candidates].sort()) {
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
  return [...programs.values()]
    .sort((a, b) => species(a) - species(b) || a.path.localeCompare(b.path))
    .slice(0, MAX_PROGRAMS);
}
