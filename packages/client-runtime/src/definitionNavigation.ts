import type {
  AngelScriptDefinition,
  AngelScriptSource,
} from "@t3tools/shared/angelscriptNavigation";
import { usesAngelScript, type AngelScriptApi } from "@t3tools/shared/angelscript";
import { angelScriptCppSymbol, isCppPath } from "@t3tools/shared/cppNavigation";
import { behaviourNativeSymbol, isBehaviourPath } from "@t3tools/shared/behaviour";
import { isPolyzoniaTextPath, looksLikePolyzoniaText } from "@t3tools/shared/polyzonia-text";

import { resolveAngelScriptDefinitions } from "./angelscript.ts";
import {
  resolveBehaviourNative,
  resolveBehaviourNavigation,
  resolveBehaviourUses,
} from "./behaviourNavigation.ts";
import { resolveCppDefinitions } from "./cppNavigation.ts";
import { resolvePolyzoniaTextNavigation } from "./polyzoniaTextNavigation.ts";

export type { AngelScriptDefinition as Definition } from "@t3tools/shared/angelscriptNavigation";

/** The environment reads definition lookups need; each returns null when the request fails. */
export interface DefinitionReader {
  read: Parameters<typeof resolveCppDefinitions>[0]["read"];
  search: Parameters<typeof resolveCppDefinitions>[0]["search"];
  findFiles: Parameters<typeof resolveCppDefinitions>[0]["findFiles"];
}

/** Whether a file's symbols can be followed: C/C++ always, AngelScript once recognized. */
export function supportsDefinitionNavigation(
  source: AngelScriptSource,
  api: AngelScriptApi | null,
) {
  return (
    isCppPath(source.path) ||
    isBehaviourPath(source.path) ||
    (isPolyzoniaTextPath(source.path) && looksLikePolyzoniaText(source.contents, source.path)) ||
    usesAngelScript(source.path, source.contents, api)
  );
}

/**
 * Every client resolves definitions the same way: C/C++ sources, AngelScript calls into the
 * native API and a .beh binding's declaration go through the C++ resolver first, the rest through
 * AngelScript's or the behaviour resolver. An empty result
 * means nothing was found; more than one means equal-ranked overloads the user can choose from.
 */
export async function resolveDefinitions({
  source,
  offset,
  api,
  uses = false,
  ...reader
}: DefinitionReader & {
  source: AngelScriptSource;
  offset: number;
  api: AngelScriptApi | null;
  /** A client that lets the user choose among results: a declaration's own name lists where
   * programs use it (find references), a binding's after its C. */
  uses?: boolean;
}): Promise<AngelScriptDefinition[]> {
  if (isBehaviourPath(source.path)) {
    // A binding's own declaration opens the C function the engine implements it with.
    const native = behaviourNativeSymbol(source, offset);
    const natives = native ? await resolveBehaviourNative(source.path, native, reader) : [];
    // A declaration lists its uses, a binding's after its C.
    if (uses) {
      const found = await resolveBehaviourUses({ source, offset, ...reader });
      if (found.length) return [...natives, ...found];
    }
    if (natives.length) return natives;
    return resolveBehaviourNavigation({ source, offset, ...reader });
  }
  if (isPolyzoniaTextPath(source.path))
    return resolvePolyzoniaTextNavigation({
      source,
      offset,
      read: reader.read,
      search: reader.search,
    });
  const angelScript = usesAngelScript(source.path, source.contents, api);
  const apiSymbol = angelScript ? angelScriptCppSymbol(source, offset) : null;
  if (isCppPath(source.path) || apiSymbol) {
    const definitions = await resolveCppDefinitions({
      source,
      offset,
      ...(apiSymbol ? { apiSymbol } : {}),
      ...reader,
    });
    if (definitions.length || !angelScript) return definitions;
  }
  return resolveAngelScriptDefinitions({ source, api, offset, read: reader.read });
}

/** What a hover shows of one definition: the comment above it and its declaration's lines. */
export interface DefinitionPreview {
  path: string;
  line: number;
  /** The comment directly above the declaration, its markers kept, dedented. */
  comment: string[];
  /** The declaration: its line, and the lines after it while its parentheses are open. */
  code: string[];
}

const MAX_PREVIEWS = 3;
const MAX_COMMENT_LINES = 12;
const MAX_CODE_LINES = 6;
const MAX_BLOCK_LINES = 12;
/** The .beh blocks that declare data, whose preview is their contents. */
const DATA_BLOCK = /^(?:params|memory|struct|event|enum|input)\b/;

const isCommentLine = (line: string) => {
  const text = line.trim();
  return (
    text.startsWith("//") ||
    text.startsWith("/*") ||
    /^\*(?:\s|\/|$)/.test(text) ||
    text.endsWith("*/")
  );
};

function dedent(lines: string[]) {
  const indent = Math.min(
    ...lines.filter((line) => line.trim()).map((line) => /^\s*/.exec(line)![0].length),
  );
  return lines.map((line) => line.slice(Number.isFinite(indent) ? indent : 0).trimEnd());
}

/**
 * A definition's preview in `contents`, at its 1-based `line`: a declaration that starts a block
 * loses the block's opening brace, and a definition that is itself a comment (a sound list's row
 * or a file's head) shows that line alone.
 */
export function definitionPreview(contents: string, line: number) {
  const lines = contents.split("\n");
  const index = line - 1;
  if (index < 0 || index >= lines.length) return null;
  const comment: string[] = [];
  for (let i = index - 1; i >= 0 && comment.length < MAX_COMMENT_LINES; i--) {
    if (!isCommentLine(lines[i]!)) break;
    comment.unshift(lines[i]!);
  }
  const code: string[] = [];
  let depth = 0;
  for (let i = index; i < lines.length && code.length < MAX_CODE_LINES; i++) {
    const text = lines[i]!;
    code.push(text);
    if (i === index && isCommentLine(text)) break;
    for (const char of text.replace(/\/\/.*$/, "")) {
      if (char === "(") depth++;
      else if (char === ")") depth--;
    }
    if (depth <= 0) break;
  }
  // `params` with its brace on the next line opens the block there.
  const next = lines[index + code.length];
  if (DATA_BLOCK.test(code[0]!.trim()) && !code.at(-1)!.includes("{") && next?.trim().startsWith("{"))
    code.push(next);
  const opens = /\{\s*(?:\/\/.*)?$/.test(code.at(-1)!);
  if (opens && DATA_BLOCK.test(code[0]!.trim())) {
    // A block of declarations (Lib::Params, Lib::Object, an enum's values) shows what it holds.
    let braces = 1;
    const end = lines.findIndex((text, i) => {
      if (i <= index + code.length - 1) return false;
      for (const char of text.replace(/\/\/.*$/, "")) {
        if (char === "{") braces++;
        else if (char === "}") braces--;
      }
      return braces <= 0;
    });
    const last = end < 0 ? lines.length : end + 1;
    const body = lines.slice(index + code.length, last);
    code.push(...body.slice(0, MAX_BLOCK_LINES));
    if (body.length > MAX_BLOCK_LINES) code.push(`${/^\s*/.exec(body[0]!)![0]}…`);
    return { comment: dedent(comment), code: dedent(code) };
  }
  code[code.length - 1] = code.at(-1)!.replace(/\s*\{\s*$/, "");
  return { comment: dedent(comment), code: dedent(code) };
}

/**
 * Hover: what resolveDefinitions would open for the name at `offset`, previewed (at most three,
 * for equal-ranked overloads). Each file is read once.
 */
export async function resolveDefinitionPreviews(
  input: Parameters<typeof resolveDefinitions>[0],
): Promise<DefinitionPreview[]> {
  // One read of each file, for the resolution and the previews both.
  const reads = new Map<string, ReturnType<DefinitionReader["read"]>>();
  const read: DefinitionReader["read"] = (path) => {
    if (!reads.has(path)) reads.set(path, input.read(path));
    return reads.get(path)!;
  };
  const definitions = (await resolveDefinitions({ ...input, read, uses: false })).slice(
    0,
    MAX_PREVIEWS,
  );
  const contentsOf = async (path: string) => {
    if (path === input.source.path) return input.source.contents;
    const result = await read(path);
    return result && !result.truncated ? result.contents : null;
  };
  const previews = await Promise.all(
    definitions.map(async (definition) => {
      const contents = await contentsOf(definition.path);
      const preview = contents === null ? null : definitionPreview(contents, definition.line);
      return preview ? { ...definition, ...preview } : null;
    }),
  );
  return previews.filter((preview) => preview !== null);
}
