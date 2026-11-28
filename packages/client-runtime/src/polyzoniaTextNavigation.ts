import type {
  AngelScriptDefinition,
  AngelScriptSource,
} from "@t3tools/shared/angelscriptNavigation";
import {
  isPolyzoniaTextPath,
  polyzoniaTextBlockLine,
  polyzoniaTextCandidates,
  polyzoniaTextReferenceAt,
} from "@t3tools/shared/polyzonia-text";

import type { ScriptingApiReader } from "./angelscript.ts";

/**
 * Polyzonia: go to definition in the engine's text data format (`.species`, `.level`, ...). A
 * name goes to the block of this file it names (a stage, a child, an action), else to the
 * species, level or campaign file of that name; a mesh or script name and a quoted path go to
 * their file. Each candidate file is one read, the first that exists wins.
 */
export async function resolvePolyzoniaTextNavigation({
  source,
  offset,
  read,
}: {
  source: AngelScriptSource;
  offset: number;
  read: ScriptingApiReader["read"];
}): Promise<AngelScriptDefinition[]> {
  const reference = polyzoniaTextReferenceAt(source.contents, offset);
  if (!reference) return [];
  if (reference.kind === "name") {
    const line = polyzoniaTextBlockLine(source.contents, reference.text, reference.start);
    if (line !== null) return [{ path: source.path, line }];
  }
  const candidates = polyzoniaTextCandidates(source.path, reference).filter(
    (path) => path !== source.path,
  );
  const files = await Promise.all(candidates.map((path) => read(path).catch(() => null)));
  for (const [index, file] of files.entries()) {
    if (!file) continue;
    const path = candidates[index]!;
    const line =
      reference.kind === "name" && isPolyzoniaTextPath(path) && !file.truncated
        ? polyzoniaTextBlockLine(file.contents, reference.text)
        : null;
    return [{ path, line: line ?? 1 }];
  }
  return [];
}
