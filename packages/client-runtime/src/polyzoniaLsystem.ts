/**
 * Polyzonia L-system JSON (data/lsystems): the L-system view's document, the file's text as
 * edited. A field's edit replaces only its value's token (polyzoniaMeshSource.ts), so a save keeps
 * every other byte. Growth is never computed here: the checkout's engine grows it.
 */
import {
  meshSourceExtent,
  meshSourcePathAt,
  meshSourceToken,
  parseMeshSource,
  writeMeshSource,
  type MeshSource,
  type MeshSourceNode,
  type MeshSourcePath,
} from "./polyzoniaMeshSource.ts";

/** A JSON value as the file holds it. */
export type LsystemJson =
  | string
  | number
  | boolean
  | null
  | readonly LsystemJson[]
  | { readonly [key: string]: LsystemJson };

export interface PolyzoniaLsystem {
  /** The file's text with the edits written in. */
  readonly text: string;
  /** Its JSON: every field the file has, in file order. */
  readonly value: { readonly [key: string]: LsystemJson };
  /** Each rule context's `rule`, in file order. */
  readonly rules: readonly string[];
  /** Polyzonia's inspector preview: the seed and generation it shows first. */
  readonly previewSeed: number | null;
  readonly previewGeneration: number | null;
  readonly maxGeneration: number | null;
}

/** A file the L-system view opens: a `.json` in a `data/lsystems` folder. */
export function isPolyzoniaLsystemPath(path: string): boolean {
  return /(?:^|[\\/])data[\\/]lsystems[\\/](?:[^\\/]+[\\/])*[^\\/]+\.json$/i.test(path);
}

const wholeNumber = (value: unknown) =>
  typeof value === "number" && Number.isSafeInteger(value) ? value : null;

/**
 * Why a text is no L-system: no JSON (with the parser's words), no object, no `ruleContexts`,
 * a context with no `rule` text, or a key twice (which the in-place writer cannot edit).
 */
export type LsystemTextProblem =
  | { readonly problem: "json"; readonly detail: string }
  | { readonly problem: "object" | "contexts" | "rule" | "duplicate" };

export const isLsystemTextProblem = (
  value: PolyzoniaLsystem | LsystemTextProblem,
): value is LsystemTextProblem => "problem" in value;

/** The text as an L-system: an object whose `ruleContexts` each hold a `rule` text. */
function readLsystemText(text: string): PolyzoniaLsystem | LsystemTextProblem {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (cause) {
    return { problem: "json", detail: cause instanceof Error ? cause.message : String(cause) };
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) return { problem: "object" };
  const record = value as { readonly [key: string]: LsystemJson };
  const contexts = record.ruleContexts;
  if (!Array.isArray(contexts) || contexts.length === 0) return { problem: "contexts" };
  const rules: string[] = [];
  for (const context of contexts) {
    const rule = (context as { rule?: unknown } | null)?.rule;
    if (typeof rule !== "string") return { problem: "rule" };
    rules.push(rule);
  }
  return {
    text,
    value: record,
    rules,
    previewSeed: wholeNumber(record.previewSeed),
    previewGeneration: wholeNumber(record.previewGeneration),
    maxGeneration: wholeNumber(record.maxGeneration),
  };
}

/** Null when the text is not an L-system. */
export function parsePolyzoniaLsystem(path: string, text: string): PolyzoniaLsystem | null {
  if (!isPolyzoniaLsystemPath(path)) return null;
  const lsystem = readLsystemText(text);
  return isLsystemTextProblem(lsystem) ? null : lsystem;
}

/**
 * `current` with the value at `path` (a number, boolean or string the file holds) set, written in
 * the file's own form, or `base` itself when that gives its text back, so an edit typed back is none.
 */
export function withLsystemValue(
  base: PolyzoniaLsystem,
  current: PolyzoniaLsystem,
  path: MeshSourcePath,
  value: number | boolean | string,
): PolyzoniaLsystem {
  const source = sourceOf(current);
  if (!source || (typeof value === "number" && !Number.isFinite(value))) return current;
  // Set back to the file's value, it takes the file's token too: `0.90` stays `0.90`.
  const own = sourceOf(base);
  const token = own && meshSourceToken(own, path);
  const theirs = token !== null && token !== undefined ? JSON.parse(token) : undefined;
  const text = writeMeshSource(source, [
    theirs === value && token ? { path, value, token } : { path, value },
  ]);
  if (text === base.text) return base;
  if (text === current.text) return current;
  const next = readLsystemText(text);
  if (isLsystemTextProblem(next)) return current;
  // A number the file's style cannot hold (`1e-11` in a file of ten decimals) is no edit: the
  // field then shows what it typed as refused, not a value the draft never took.
  const written = typeof value === "number" ? sourceOf(next) : null;
  const now = written && meshSourceToken(written, path);
  if (typeof value === "number" && (now === null || Number(now) !== value)) return current;
  return afterEdit(next, current);
}

/** Each text's source, parsed once. */
const sources = new WeakMap<PolyzoniaLsystem, MeshSource | null>();
function sourceOf(lsystem: PolyzoniaLsystem): MeshSource | null {
  if (!sources.has(lsystem)) sources.set(lsystem, parseMeshSource(lsystem.text));
  return sources.get(lsystem) ?? null;
}

/**
 * The editor's tree of an L-system's fields: each node's path and, for a value, its token. A part
 * no edit changed is the previous tree's own object, so the view redraws only what changed.
 */
export type LsystemField =
  | {
      readonly kind: "value";
      readonly path: MeshSourcePath;
      /** As the text writes it: `0.90`, `true`, `"Stem"`. */
      readonly token: string;
      readonly value: number | boolean | string | null;
    }
  | {
      readonly kind: "object";
      readonly path: MeshSourcePath;
      readonly entries: readonly (readonly [string, LsystemField])[];
    }
  | {
      readonly kind: "array";
      readonly path: MeshSourcePath;
      readonly items: readonly LsystemField[];
    };

const trees = new WeakMap<PolyzoniaLsystem, LsystemField | null>();
/** The last tree drawn before an edit: what the edited text's tree shares its unchanged parts with. */
const before = new WeakMap<PolyzoniaLsystem, LsystemField>();
function afterEdit(next: PolyzoniaLsystem, current: PolyzoniaLsystem): PolyzoniaLsystem {
  const previous = trees.get(current) ?? before.get(current);
  if (previous && next !== current && !trees.has(next)) before.set(next, previous);
  return next;
}

function share(node: MeshSourceNode, path: MeshSourcePath, previous?: LsystemField): LsystemField {
  const at = previous?.path ?? path;
  if (node.kind === "value") {
    if (previous?.kind === "value" && previous.token === node.text) return previous;
    return { kind: "value", path: at, token: node.text, value: JSON.parse(node.text) };
  }
  if (node.kind === "array") {
    const old = previous?.kind === "array" ? previous.items : [];
    const items = node.items.map((item, i) => share(item, [...at, i], old[i]));
    return previous?.kind === "array" &&
      items.length === old.length &&
      items.every((item, i) => item === old[i])
      ? previous
      : { kind: "array", path: at, items };
  }
  const old = previous?.kind === "object" ? previous.entries : [];
  const byKey = new Map(old);
  const entries = node.entries.map(
    ([key, child]) => [key, share(child, [...at, key], byKey.get(key))] as const,
  );
  return previous?.kind === "object" &&
    entries.length === old.length &&
    entries.every(([key, child], i) => key === old[i]![0] && child === old[i]![1])
    ? previous
    : { kind: "object", path: at, entries };
}

/** The L-system's field tree, its unchanged parts the tree drawn before its last edit. */
export function lsystemFields(lsystem: PolyzoniaLsystem): LsystemField | null {
  if (!trees.has(lsystem)) {
    const source = sourceOf(lsystem);
    trees.set(lsystem, source && share(source.root, [], before.get(lsystem)));
    before.delete(lsystem);
  }
  return trees.get(lsystem) ?? null;
}

/** `current` with each value set in turn, as `withLsystemValue` sets one. */
export function withLsystemValues(
  base: PolyzoniaLsystem,
  current: PolyzoniaLsystem,
  edits: readonly { readonly path: MeshSourcePath; readonly value: number | boolean | string }[],
): PolyzoniaLsystem {
  return edits.reduce(
    (lsystem, edit) => withLsystemValue(base, lsystem, edit.path, edit.value),
    current,
  );
}

/** `base` with these rules, or `base` itself when they are its own. */
export function withLsystemRules(
  base: PolyzoniaLsystem,
  current: PolyzoniaLsystem,
  index: number,
  rule: string,
): PolyzoniaLsystem {
  return withLsystemValue(base, current, ["ruleContexts", index, "rule"], rule);
}

/** `current` as `text` reads (the JSON tab's), `base` for the file's own text, or why it is none. */
export function withLsystemText(
  base: PolyzoniaLsystem,
  current: PolyzoniaLsystem,
  text: string,
): PolyzoniaLsystem | LsystemTextProblem {
  if (text === base.text) return base;
  if (text === current.text) return current;
  const read = readLsystemText(text);
  if (isLsystemTextProblem(read)) return read;
  return parseMeshSource(text) ? afterEdit(read, current) : { problem: "duplicate" };
}

/** The inline mesh at `path` as the file writes it, from its `{` to its `}`: what the mesh editor edits. */
export function lsystemMeshText(lsystem: PolyzoniaLsystem, path: MeshSourcePath): string | null {
  const source = sourceOf(lsystem);
  const extent = source && meshSourceExtent(source, path);
  return extent?.kind === "object" ? lsystem.text.slice(extent.start, extent.end) : null;
}

/**
 * `current` with the inline mesh at `path` written as `text` (the mesh editor's save), `base` when
 * that gives the file's own text back, or null when the text there would be no L-system.
 */
export function withLsystemMeshText(
  base: PolyzoniaLsystem,
  current: PolyzoniaLsystem,
  path: MeshSourcePath,
  text: string,
): PolyzoniaLsystem | null {
  const source = sourceOf(current);
  const extent = source && meshSourceExtent(source, path);
  if (extent?.kind !== "object") return null;
  const spliced = current.text.slice(0, extent.start) + text + current.text.slice(extent.end);
  // A value the mesh gives back as the file had it takes the file's token too: the mesh
  // editor writes `1.0` for a vertex the file wrote `1.00`, once it has saved it moved.
  const next = withOwnTokens(base, spliced, path);
  if (next === null) return null;
  if (next === base.text) return base;
  if (next === current.text) return current;
  const read = readLsystemText(next);
  return isLsystemTextProblem(read) ? null : afterEdit(read, current);
}

/** `text` with each value under `path` that the file holds equal written as the file writes it. */
function withOwnTokens(base: PolyzoniaLsystem, text: string, path: MeshSourcePath): string | null {
  const source = parseMeshSource(text);
  if (!source) return null;
  const own = sourceOf(base);
  if (!own) return text;
  const edits: { path: MeshSourcePath; value: number | boolean; token: string }[] = [];
  const visit = (node: MeshSourceNode, at: MeshSourcePath) => {
    if (node.kind === "object") for (const [key, item] of node.entries) visit(item, [...at, key]);
    else if (node.kind === "array") node.items.forEach((item, i) => visit(item, [...at, i]));
    else if (!node.text.startsWith('"')) {
      const token = meshSourceToken(own, at);
      if (token === null || token === node.text) return;
      const value = JSON.parse(token) as number | boolean;
      if (JSON.parse(node.text) === value) edits.push({ path: at, value, token });
    }
  };
  const node = meshSourceNodeAt(source.root, path);
  if (node) visit(node, path);
  return edits.length ? writeMeshSource(source, edits) : text;
}

function meshSourceNodeAt(root: MeshSourceNode, path: MeshSourcePath): MeshSourceNode | null {
  let node: MeshSourceNode | undefined = root;
  for (const step of path) {
    if (typeof step === "number") node = node?.kind === "array" ? node.items[step] : undefined;
    else
      node = node?.kind === "object" ? node.entries.find(([key]) => key === step)?.[1] : undefined;
  }
  return node ?? null;
}

/** The file's new text: the edited one, its every unedited byte the file's. */
export function saveLsystemEdits(
  source: MeshSource,
  base: PolyzoniaLsystem,
  edited: PolyzoniaLsystem,
): string {
  return edited === base || edited.text === base.text ? source.text : edited.text;
}

/**
 * The field a compiler error names by its place in the text (`file:line[:column]: error: ...`):
 * the value at that place, or the first on that line.
 */
export function lsystemErrorField(
  text: string,
  error: string,
): { readonly path: MeshSourcePath; readonly message: string } | null {
  const located = /:(\d+)(?::(\d+))?: error: ([\s\S]*)$/.exec(error);
  const source = located && parseMeshSource(text);
  if (!located || !source) return null;
  const line = Number(located[1]);
  const column = located[2] === undefined ? null : Number(located[2]);
  let offset = 0;
  for (let at = 1; at < line; at++) {
    const next = text.indexOf("\n", offset);
    if (next < 0) return null;
    offset = next + 1;
  }
  const lineEnd = text.indexOf("\n", offset);
  const path = meshSourcePathAt(source, offset + (column === null ? 0 : column - 1), {
    before: lineEnd < 0 ? text.length : lineEnd,
  });
  return path && { path, message: located[3]!.trim() };
}
