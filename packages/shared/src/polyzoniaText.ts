/**
 * Polyzonia: the engine's text data format (`.species`, `.level`, ...; the engine's
 * docs/plans/ports/species-format.md section 2). The lexer follows tools/behc/species.py's
 * tokenizer token for token; clients paint its tokens over plain text in the behaviour palette.
 */
import type {
  BehaviourHighlightedLine,
  BehaviourLineSemantics,
  BehaviourTokenKind,
} from "./behaviour.ts";

/**
 * Every type in the format, one line a type: its extension is also its chat fence's name. The
 * planned ones are text-formats.md's (section 1 to 7), highlighted before they land.
 */
export const POLYZONIA_TEXT_TYPES = [
  { extension: "species", what: "a species: its prefab, stages and children" },
  { extension: "level", what: "a level of the campaign" },
  { extension: "campaign", what: "the campaign map, its levels in order" },
  { extension: "environment", what: "a ground, a background or the water palettes" },
  { extension: "ui", what: "game-wide tuning or a UI area's layout numbers", planned: true },
  { extension: "actions", what: "the actions and abilities", planned: true },
  { extension: "shot", what: "a shot the engine renders", planned: true },
] as const;

const EXTENSIONS = new Set<string>(POLYZONIA_TEXT_TYPES.map((type) => type.extension));

export function isPolyzoniaTextPath(path: string): boolean {
  const match = /\.([A-Za-z]+)$/.exec(path);
  return match !== null && EXTENSIONS.has(match[1]!.toLowerCase());
}

/** Chat code fences tagged with a type's extension (`species`, `level`, ...). */
export function isPolyzoniaTextLanguage(language: string | null | undefined): boolean {
  return language !== null && language !== undefined && EXTENSIONS.has(language.toLowerCase());
}

/**
 * Whether a file of the format's extensions holds the format. Only `.ui` is shared, with Qt
 * Designer's XML, so only a `.ui` (or a fence of no path) that starts with `<` is refused.
 */
export function looksLikePolyzoniaText(source: string, path?: string): boolean {
  if (path !== undefined && !/\.ui$/i.test(path)) return true;
  return !/^\s*</.test(source.slice(0, 256));
}

// Lexer: species.py's tokenize, with the whitespace and comments it skips kept as tokens so the
// tokens rebuild the text, and the text it refuses kept as `invalid` tokens instead of an error.

/**
 * The units species.py's number takes (its UNITS), and `pt`, `pt/s` that text-formats.md section 8
 * adds for the `.ui` files. A longer unit comes before its prefix.
 */
export const POLYZONIA_TEXT_UNITS = [
  "cm/s",
  "cm",
  "/s",
  "bp",
  "deg",
  "rad",
  "fps",
  "s",
  "%",
  "pt/s",
  "pt",
] as const;

export type PolyzoniaTextLexKind =
  | "num"
  | "color"
  | "str"
  | "name"
  | "op"
  | "comment"
  | "space"
  | "invalid";

export interface PolyzoniaTextLexToken {
  kind: PolyzoniaTextLexKind;
  /** Offsets into the source. */
  start: number;
  end: number;
  text: string;
  /** 1-based line of its first character. */
  line: number;
}

const escapeRegex = (text: string) => text.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
const UNIT_PATTERN = [...POLYZONIA_TEXT_UNITS]
  .sort((a, b) => b.length - a.length)
  .map(escapeRegex)
  .join("|");
// species.py's TOKEN, in its order: a number, a colour, a string, a name, an operator.
const TOKEN = new RegExp(
  [
    `(?<num>[0-9]+(?:\\.[0-9]+)?(?:${UNIT_PATTERN})?(?![A-Za-z_0-9]))`,
    `(?<color>#[0-9A-Fa-f]{6}(?:[0-9A-Fa-f]{2})?(?![A-Za-z_0-9]))`,
    `(?<str>"(?:[^"\\\\\\n]|\\\\.)*")`,
    `(?<name>[A-Za-z_][A-Za-z_0-9]*)`,
    `(?<op>\\.\\.|[-{}()=,.;])`,
  ].join("|"),
  "y",
);
const SPACE = /[ \t\r\n]+/y;
// What the reader refuses, spanned so the rest of the line still lexes: a number with no such
// unit or an exponent, a string that never ends on its line, `::`.
const BAD_NUMBER = /[0-9]+(?:\.[0-9]+)?(?:[eE][-+]?[0-9]+)?[A-Za-z_0-9/%.]*/y;
const BAD_STRING = /"[^\n\r]*/y;
/** A string's escapes, read pair by pair: only \" and \\ (species.py's unescape). */
const badEscape = (text: string) => {
  for (let i = 1; i < text.length - 1; i++)
    if (text[i] === "\\") {
      if (text[i + 1] !== '"' && text[i + 1] !== "\\") return true;
      i++;
    }
  return false;
};

export function tokenizePolyzoniaText(source: string): PolyzoniaTextLexToken[] {
  const tokens: PolyzoniaTextLexToken[] = [];
  let pos = 0;
  let line = 1;
  const push = (kind: PolyzoniaTextLexKind, end: number) => {
    const text = source.slice(pos, end);
    tokens.push({ kind, start: pos, end, text, line });
    for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) line++;
    pos = end;
  };
  const match = (pattern: RegExp) => {
    pattern.lastIndex = pos;
    return pattern.exec(source);
  };
  while (pos < source.length) {
    const space = match(SPACE);
    if (space) {
      push("space", pos + space[0].length);
      continue;
    }
    if (source.startsWith("//", pos)) {
      let end = source.indexOf("\n", pos);
      if (end < 0) end = source.length;
      // A CRLF line's comment ends before its carriage return, which is whitespace.
      if (source[end - 1] === "\r" && end - 1 > pos + 1) end--;
      push("comment", end);
      continue;
    }
    if (source.startsWith("/*", pos)) {
      const close = source.indexOf("*/", pos + 2);
      // The reader refuses a /* comment that never ends.
      push(close < 0 ? "invalid" : "comment", close < 0 ? source.length : close + 2);
      continue;
    }
    const token = match(TOKEN);
    if (token?.groups) {
      const [kind] = Object.entries(token.groups).find(([, value]) => value !== undefined)!;
      const text = token[0];
      // A number has no leading zero; a string's only escapes are \" and \\.
      const refused =
        (kind === "num" && /^0[0-9]/.test(text)) || (kind === "str" && badEscape(text));
      push(refused ? "invalid" : (kind as PolyzoniaTextLexKind), pos + text.length);
      continue;
    }
    const bad = /[0-9]/.test(source[pos]!)
      ? match(BAD_NUMBER)
      : source[pos] === '"'
        ? match(BAD_STRING)
        : null;
    if (bad) push("invalid", pos + bad[0].length);
    else push("invalid", pos + (source.startsWith("::", pos) ? 2 : 1));
  }
  return tokens;
}

// Classifier: what each token is in its statement, the reader's statements (species.py's
// `statements`): `head {`, `}`, `words = value;` and `words;`, one a line.

export type PolyzoniaTextRole =
  | "comment"
  | "string"
  | "number"
  /** A head's type word: `species`, `stage`, `action`, `target`, and `override`, `state`, `clip`. */
  | "keyword"
  /** A component's name (`SpeciesMetadata {`, `Clickable;`, `LSystem.filePath`). */
  | "component"
  /** A head's name after its type word (`species Cecropia`, `action EatFruit`). */
  | "block"
  /** A field: the name before `=`, a field block (`requirements {`), an initializer's `.field`. */
  | "key"
  /** A name as a value: an enum member, a set's member, a prefab, action or script. */
  | "value"
  | "boolean"
  | "color"
  /** `pos(` and `rgba(`. */
  | "function"
  | "brace"
  | "invalid";

/** The behaviour palette's colour each role takes. */
const ROLE_COLORS: Record<PolyzoniaTextRole, BehaviourTokenKind | null> = {
  comment: "comment",
  string: "string",
  number: "number",
  keyword: "keyword",
  component: "type",
  block: "type",
  key: "state",
  value: "event",
  boolean: "control",
  color: "constant",
  function: "function",
  brace: "qualifier",
  invalid: null,
};

export interface PolyzoniaTextToken {
  start: number;
  end: number;
  /** 1-based line. */
  line: number;
  role: PolyzoniaTextRole;
  /** The palette colour, as the behaviour language's tokens carry it. */
  kind: BehaviourTokenKind;
  text: string;
  /** For a key, a value or a string: the field it is written to (`mesh`, `script`), if any. */
  field?: string;
}

const isUpper = (text: string) => /^[A-Z]/.test(text);
const VALUE_FUNCTIONS = new Set(["pos", "rgba"]);

function classifyStatement(code: readonly PolyzoniaTextLexToken[], out: PolyzoniaTextToken[]) {
  const emit = (token: PolyzoniaTextLexToken, role: PolyzoniaTextRole, field?: string) => {
    const kind = ROLE_COLORS[role];
    if (!kind) return;
    out.push({
      start: token.start,
      end: token.end,
      line: token.line,
      role,
      kind,
      text: token.text,
      ...(field !== undefined ? { field } : {}),
    });
  };
  const literal = (token: PolyzoniaTextLexToken) => {
    if (token.kind === "num") emit(token, "number");
    else if (token.kind === "str") emit(token, "string");
    else if (token.kind === "color") emit(token, "color");
    else if (token.kind === "invalid") emit(token, "invalid");
    else if (token.kind === "op" && (token.text === "{" || token.text === "}"))
      emit(token, "brace");
  };
  let i = 0;
  while (i < code.length) {
    const first = code[i]!;
    if (first.kind === "op" && first.text === "}") {
      emit(first, "brace");
      i++;
      continue;
    }
    // The statement's end: `;`, or a head's `{` before any `=` (as the reader finds it).
    let eq = -1;
    let end = i;
    for (; end < code.length; end++) {
      const token = code[end]!;
      if (token.kind !== "op") continue;
      if (token.text === "=" && eq < 0) eq = end;
      else if (token.text === ";" || (token.text === "{" && eq < 0)) break;
    }
    const words = code.slice(i, eq >= 0 ? eq : end);
    const field = classifyWords(words, eq >= 0, emit, literal);
    if (eq >= 0) classifyValue(code.slice(eq + 1, end), field, emit, literal);
    if (end < code.length) literal(code[end]!);
    i = end + 1;
  }
}

/**
 * The words before `=`, `;` or `{`. One name: a field, or a capitalized component outside a set.
 * More: a type word (or pair component), then the head's keys, or the field a set writes
 * (`override name =`). Returns the field the statement writes.
 */
function classifyWords(
  words: readonly PolyzoniaTextLexToken[],
  set: boolean,
  emit: (token: PolyzoniaTextLexToken, role: PolyzoniaTextRole, field?: string) => void,
  literal: (token: PolyzoniaTextLexToken) => void,
): string | undefined {
  // A dotted path (`LSystem.filePath`) is one word.
  const groups: PolyzoniaTextLexToken[][] = [];
  for (const token of words) {
    const previous = groups.at(-1);
    const last = previous?.at(-1);
    const dotted =
      last !== undefined &&
      last.end === token.start &&
      ((token.kind === "op" && token.text === ".") || (last.kind === "op" && last.text === "."));
    if (previous && dotted) previous.push(token);
    else groups.push([token]);
  }
  const names = groups.filter((group) => group[0]!.kind === "name" || group[0]!.kind === "str");
  let field: string | undefined;
  for (const group of groups) {
    const index = names.indexOf(group);
    if (index < 0) {
      for (const token of group) literal(token);
      continue;
    }
    const lastName = index === names.length - 1;
    for (const [at, token] of group.entries()) {
      if (token.kind === "str") emit(token, "string");
      if (token.kind !== "name") {
        if (token.kind !== "str" && token.kind !== "op") literal(token);
        continue;
      }
      if (at < group.length - 1) {
        // `LSystem.filePath`, `location.substrate`: a component or a struct field on the way.
        emit(token, isUpper(token.text) ? "component" : "key");
        continue;
      }
      let role: PolyzoniaTextRole;
      if (names.length === 1)
        role = !set && group.length === 1 && isUpper(token.text) ? "component" : "key";
      else if (index === 0) role = isUpper(token.text) ? "component" : "keyword";
      else role = set && lastName ? "key" : "block";
      if (role === "key" && (names.length === 1 || lastName)) field = token.text;
      emit(token, role, role === "key" ? token.text : undefined);
    }
    if (set && lastName && group[0]!.kind === "str") field = group[0]!.text.slice(1, -1);
  }
  return field;
}

function classifyValue(
  value: readonly PolyzoniaTextLexToken[],
  field: string | undefined,
  emit: (token: PolyzoniaTextLexToken, role: PolyzoniaTextRole, field?: string) => void,
  literal: (token: PolyzoniaTextLexToken) => void,
) {
  // The field each value goes to: the statement's, or inside `{ .a = X, .b = {Y, Z} }` the
  // initializer's, kept per brace so a list's comma does not end it.
  let current = field;
  const enclosing: Array<string | undefined> = [];
  for (const [index, token] of value.entries()) {
    const previous = value[index - 1];
    const next = value[index + 1];
    if (token.kind === "op") {
      if (token.text === "-" && next?.kind === "num") emit(token, "number");
      else literal(token);
      if (token.text === "{") enclosing.push(current);
      else if (token.text === "}") current = enclosing.pop() ?? field;
      else if (token.text === ",") current = enclosing.at(-1) ?? field;
      continue;
    }
    if (token.kind === "str") {
      emit(token, "string", current);
      continue;
    }
    if (token.kind !== "name") {
      literal(token);
      continue;
    }
    if (previous?.kind === "op" && previous.text === ".") {
      // An initializer's `.stagePrefabName` (or `.a . b`), the field its value goes to.
      emit(token, "key", token.text);
      current = token.text;
      continue;
    }
    if (token.text === "true" || token.text === "false") emit(token, "boolean");
    else if (VALUE_FUNCTIONS.has(token.text) && next?.kind === "op" && next.text === "(")
      emit(token, "function");
    else emit(token, "value", current);
  }
}

/** Every painted token of the source, in order. */
export function analyzePolyzoniaText(source: string): PolyzoniaTextToken[] {
  const lexed = tokenizePolyzoniaText(source);
  const out: PolyzoniaTextToken[] = [];
  let line: PolyzoniaTextLexToken[] = [];
  let lineNumber = 1;
  const flush = () => {
    classifyStatement(line, out);
    line = [];
  };
  for (const token of lexed) {
    if (token.kind === "space") {
      if (token.text.includes("\n")) flush();
      lineNumber = token.line;
      continue;
    }
    if (token.kind === "comment" || (token.kind === "invalid" && token.text.startsWith("/*"))) {
      // A block comment's lines each take the comment colour (split in behaviourLineSemantics' way).
      out.push({
        start: token.start,
        end: token.end,
        line: token.line,
        role: token.kind === "comment" ? "comment" : "invalid",
        kind: "comment",
        text: token.text,
      });
      if (token.text.includes("\n")) flush();
      continue;
    }
    if (token.line !== lineNumber) flush();
    lineNumber = token.line;
    line.push(token);
  }
  flush();
  // A comment is emitted as it is met, before the statement its line ends with.
  return out.sort((a, b) => a.start - b.start);
}

const MAX_ANALYZED = 2_000_000;

/**
 * The painted tokens line by line, offsets relative to each line's start, in the shape the
 * behaviour language's painter takes. A token over several lines (a block comment) is split at
 * each line break, without its carriage return.
 */
export function polyzoniaTextLineSemantics(source: string): BehaviourLineSemantics {
  const tokens: BehaviourLineSemantics["tokens"] = new Map();
  if (source.length > MAX_ANALYZED) return { tokens, lines: new Map() };
  const offsets = [0];
  for (let i = 0; i < source.length; i++) if (source[i] === "\n") offsets.push(i + 1);
  for (const token of analyzePolyzoniaText(source)) {
    if (token.role === "invalid") continue;
    let line = token.line;
    let start = token.start;
    while (start < token.end) {
      const lineStart = offsets[line - 1]!;
      const next = offsets[line] ?? source.length + 1;
      let end = Math.min(token.end, next - 1);
      if (end > start && source[end - 1] === "\r" && end === next - 1) end--;
      if (end > start) {
        const list = tokens.get(line) ?? [];
        list.push({ start: start - lineStart, end: end - lineStart, line, kind: token.kind });
        tokens.set(line, list);
      }
      start = next;
      line++;
    }
  }
  return { tokens, lines: new Map() };
}

// Blocks: every head of the file, its type word and its name, for navigation (and an outline).

export interface PolyzoniaTextBlock {
  /** The head's type word, or the component or field it opens (`species`, `SpeciesMetadata`). */
  type: string;
  /** Its key (`Cecropia`), if the head has one. */
  name: string | null;
  /** 1-based line of its head. */
  line: number;
  /** Offsets of its name (or of its type word when it has none). */
  start: number;
  end: number;
  depth: number;
}

export function polyzoniaTextBlocks(source: string): PolyzoniaTextBlock[] {
  const blocks: PolyzoniaTextBlock[] = [];
  const code = tokenizePolyzoniaText(source).filter(
    (token) => token.kind !== "space" && token.kind !== "comment",
  );
  let depth = 0;
  let statement: PolyzoniaTextLexToken[] = [];
  let eq = false;
  for (const token of code) {
    if (statement.length && token.line !== statement[0]!.line) {
      statement = [];
      eq = false;
    }
    if (token.kind === "op" && token.text === "}" && !statement.length) {
      depth = Math.max(0, depth - 1);
      continue;
    }
    if (token.kind === "op" && token.text === "=") eq = true;
    if (token.kind === "op" && token.text === ";") {
      statement = [];
      eq = false;
      continue;
    }
    if (token.kind === "op" && token.text === "{" && !eq) {
      const words = statement.filter((t) => t.kind === "name" || t.kind === "str");
      if (words.length) {
        const name = words.length > 1 ? words[1]! : null;
        const text = name?.kind === "str" ? name.text.slice(1, -1) : (name?.text ?? null);
        blocks.push({
          type: words[0]!.text,
          name: text,
          line: words[0]!.line,
          start: (name ?? words[0]!).start,
          end: (name ?? words[0]!).end,
          depth,
        });
      }
      depth++;
      statement = [];
      continue;
    }
    if (!eq || token.kind !== "op" || (token.text !== "{" && token.text !== "}"))
      statement.push(token);
  }
  return blocks;
}

// Snippets: a whole snippet as coloured lines, for chat code fences.

export function highlightPolyzoniaText(source: string): BehaviourHighlightedLine[] {
  const semantics = polyzoniaTextLineSemantics(source);
  return source.split("\n").map((raw, index) => {
    const text = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
    const tokens: BehaviourHighlightedLine["tokens"] = [];
    let cursor = 0;
    for (const token of semantics.tokens.get(index + 1) ?? []) {
      if (token.start > cursor)
        tokens.push({ content: text.slice(cursor, token.start), kind: null });
      tokens.push({ content: text.slice(token.start, token.end), kind: token.kind });
      cursor = token.end;
    }
    if (cursor < text.length) tokens.push({ content: text.slice(cursor), kind: null });
    return { tokens, lineKind: null };
  });
}

// Go to definition: a name to the block of the file that it names, or to the species, level or
// campaign file of that name; a mesh or script name, or a quoted path, to its file.

export interface PolyzoniaTextReference {
  /** `name`: a value or a head's key; `path`: a quoted file path. */
  kind: "name" | "path";
  text: string;
  /** The field it is written to (`mesh`, `script`, `stagePrefabName`), if any. */
  field: string | undefined;
  start: number;
  end: number;
  line: number;
}

const PATH_FIELDS = new Set(["mesh", "preview"]);
// A quoted path elsewhere: a folder or an extension that starts with a letter (not "0.15").
const looksLikePath = (text: string) =>
  !/\s/.test(text) && /^[\w.-]+(?:\/[\w.-]+)*\.[A-Za-z][A-Za-z0-9]{1,4}$/.test(text);

function references(source: string): PolyzoniaTextReference[] {
  const out: PolyzoniaTextReference[] = [];
  for (const token of analyzePolyzoniaText(source)) {
    if (token.role === "value" || token.role === "block")
      out.push({ kind: "name", text: token.text, field: token.field, ...at(token) });
    else if (token.role === "string") {
      const text = token.text.slice(1, -1);
      if (text && (PATH_FIELDS.has(token.field ?? "") || looksLikePath(text)))
        out.push({ kind: "path", text, field: token.field, ...at(token) });
    }
  }
  return out;
}

const at = (token: PolyzoniaTextToken) => ({
  start: token.start,
  end: token.end,
  line: token.line,
});

/** What a click can follow: names and quoted paths. */
export function polyzoniaTextNavigationTargets(source: string) {
  return references(source).map(({ line, start, end }) => ({ line, start, end }));
}

export function polyzoniaTextReferenceAt(
  source: string,
  offset: number,
): PolyzoniaTextReference | null {
  return references(source).find((entry) => entry.start <= offset && offset < entry.end) ?? null;
}

/**
 * Where the engine's tree starts, from a data file's own path: species/<Name>/<Name>.species,
 * levels/<Level>/<Level>.level and data/... sit at fixed places in it.
 */
function polyzoniaTextRoot(path: string): string {
  const placed =
    /^((?:.*\/)?)(?:species|levels)\/[^/]+\/[^/]+$/.exec(path) ?? /^((?:.*?\/)?)data\//.exec(path);
  return placed ? placed[1]! : path.slice(0, path.lastIndexOf("/") + 1);
}

/** `dir/../a/b` normalized; a leading `..` that leaves the workspace is kept. */
function joinPolyzoniaTextPath(dir: string, relative: string): string {
  const parts = dir.split("/").filter((part) => part !== "");
  for (const part of relative.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === ".." && parts.length && parts.at(-1) !== "..") parts.pop();
    else parts.push(part);
  }
  return parts.join("/");
}

/**
 * The files a reference may name, most likely first. A .species' part (`mesh = "Part.json";` is
 * assets/meshes/<Name>/Part.json), mesh and script names (`mesh = Name;` is meshes/Name.json,
 * `script = Name;` data/scripts/Name.as), a path from the file, data or assets, and a prefab,
 * level or campaign of that name.
 */
export function polyzoniaTextCandidates(path: string, reference: PolyzoniaTextReference): string[] {
  const root = polyzoniaTextRoot(path);
  const dir = path.slice(0, path.lastIndexOf("/") + 1);
  const join = (base: string, relative: string) => joinPolyzoniaTextPath(base, relative);
  const { text, field } = reference;
  if (reference.kind === "path") {
    // The engine reads a part only there, so a copy of that name elsewhere is no part.
    const species = /([^/]+)\.species$/.exec(path)?.[1];
    if (species && field === "mesh") return [join(root, `assets/meshes/${species}/${text}`)];
    return [
      ...new Set([
        join(dir, text),
        join(root, text),
        join(root, `data/${text}`),
        join(root, `assets/${text}`),
      ]),
    ];
  }
  if (field === "script") return [join(root, `data/scripts/${text}.as`)];
  if (PATH_FIELDS.has(field ?? ""))
    return [join(root, `assets/meshes/${text}.json`), join(root, `meshes/${text}.json`)];
  return [
    join(root, `species/${text}/${text}.species`),
    join(root, `levels/${text}/${text}.level`),
    join(root, `data/campaign/${text}.campaign`),
    join(root, `data/campaign/environments/${text}.environment`),
    join(root, `data/campaign/environments/${text}.json`),
  ];
}

/** Fields whose name is a file of its own, never a block of this file. */
export function polyzoniaTextNamesFile(reference: PolyzoniaTextReference): boolean {
  return (
    reference.kind === "path" ||
    reference.field === "script" ||
    PATH_FIELDS.has(reference.field ?? "")
  );
}

// The heads that declare what a name names: a file's top record, its stages, its children and
// its actions. A level's goal `species X {` only refers to X.
const DECLARING = new Set(["stage", "child", "action"]);

/** The line of the head that declares a name in a file of the format, other than at `except`. */
export function polyzoniaTextBlockLine(
  source: string,
  name: string,
  except?: number,
): number | null {
  const block = polyzoniaTextBlocks(source).find(
    (entry) =>
      entry.name === name &&
      entry.start !== except &&
      (entry.depth === 0 || DECLARING.has(entry.type)),
  );
  return block?.line ?? null;
}

/** A content search (a regex) for a stage or child of that name in another species file. */
export function polyzoniaTextDeclarationQuery(name: string): string {
  return `^\\s*(stage|child) ${name}\\s*\\{`;
}

/**
 * Each full revision read once, its rows matched to a partial diff's by their text, as
 * createBehaviourRevisionSemantics does for the behaviour language (a hunk inside a block comment).
 */
export function createPolyzoniaTextRevisionSemantics(contents: {
  oldContents: string;
  newContents: string;
}) {
  const stripCr = (text: string) => (text.endsWith("\r") ? text.slice(0, -1) : text);
  const sides = [contents.oldContents, contents.newContents].map((source) => ({
    lines: source.length <= MAX_ANALYZED ? source.split("\n").map(stripCr) : [],
    semantics: polyzoniaTextLineSemantics(source),
  }));
  return (side: "additions" | "deletions", line: number, displayed: string) => {
    const entry = sides[side === "additions" ? 1 : 0]!;
    const actual = entry.lines[line - 1];
    if (actual === undefined || stripCr(displayed.replace(/\n$/, "")) !== actual) return null;
    return { tokens: entry.semantics.tokens.get(line) ?? [], lineKind: null };
  };
}
