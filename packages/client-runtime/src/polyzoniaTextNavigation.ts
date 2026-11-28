import type { ProjectSearchContentsResult } from "@t3tools/contracts";
import type {
  AngelScriptDefinition,
  AngelScriptSource,
} from "@t3tools/shared/angelscriptNavigation";
import {
  isPolyzoniaTextPath,
  polyzoniaTextBlockLine,
  polyzoniaTextCandidates,
  polyzoniaTextDeclarationQuery,
  polyzoniaTextNamesFile,
  polyzoniaTextReferenceAt,
} from "@t3tools/shared/polyzonia-text";

import type { ScriptingApiReader } from "./angelscript.ts";

/**
 * Polyzonia: go to definition in the engine's text data format. A mesh, script or path goes to its
 * file; a name to the head of this file that declares it, else the first candidate file that exists
 * (read in order), else the stages and children of that name a content search finds.
 */
export async function resolvePolyzoniaTextNavigation({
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
  const reference = polyzoniaTextReferenceAt(source.contents, offset);
  if (!reference) return [];
  if (!polyzoniaTextNamesFile(reference)) {
    const line = polyzoniaTextBlockLine(source.contents, reference.text, reference.start);
    if (line !== null) return [{ path: source.path, line }];
  }
  for (const path of polyzoniaTextCandidates(source.path, reference)) {
    if (path === source.path) continue;
    const file = await read(path).catch(() => null);
    if (!file) continue;
    const line =
      reference.kind === "name" && isPolyzoniaTextPath(path) && !file.truncated
        ? polyzoniaTextBlockLine(file.contents, reference.text)
        : null;
    return [{ path, line: line ?? 1 }];
  }
  if (reference.kind !== "name" || polyzoniaTextNamesFile(reference) || !search) return [];
  const result = await search(polyzoniaTextDeclarationQuery(reference.text)).catch(() => null);
  const matches = (result?.matches ?? []).filter((match) => isPolyzoniaTextPath(match.path));
  // More than one (a child several species share) is a choice the picker offers.
  return matches.slice(0, 20).map((match) => ({ path: match.path, line: match.lineNumber }));
}
