/**
 * Polyzonia mesh and L-system JSON, edited in place. The meshes come in several layouts, so a save never
 * re-serializes: it replaces only the edited values' tokens, each in the file's own number style
 * (MeshNumberStyle), and keeps every other byte. A save with no edits returns the file unchanged.
 */

export type MeshSourcePath = readonly (string | number)[];

/** A parsed value: an object, an array, or a token at its place in the text. */
export type MeshSourceNode = SourceNode;
type SourceNode =
  | {
      readonly kind: "object";
      /** From its `{` to past its `}`. */
      readonly start: number;
      readonly end: number;
      readonly entries: readonly (readonly [string, SourceNode])[];
    }
  | {
      readonly kind: "array";
      readonly start: number;
      readonly end: number;
      readonly items: readonly SourceNode[];
    }
  | {
      readonly kind: "value";
      readonly start: number;
      readonly end: number;
      readonly text: string;
      /** A vertex or bounds `x` or `y`, as compact_mesh_json.py tells them. */
      readonly coordinate: boolean;
      /** The field the value fills, its path with indices as `*`: `.vertices.*.x`. */
      readonly field: string;
    };

/**
 * - `fixed`: the game's writer, at most ten decimals with trailing zeros dropped (`12.25`, `3`).
 * - `repr`: Python's `json.dump`, the shortest round trip with `.0` on floats (`12.0`, `1e-05`).
 * - `compact`: compact_mesh_json.py, Python's numbers with integral floats as ints and vertex and
 *   bounds `x` and `y` rounded half to even.
 */
export type MeshNumberStyle = "fixed" | "repr" | "compact";

export interface MeshSource {
  readonly text: string;
  readonly root: SourceNode;
  /** The file's style, for fields that show none of their own. */
  readonly style: MeshNumberStyle;
  /**
   * Fields whose own numbers show a different style. A file a script touched can hold one
   * field in Python's style among fields the game wrote.
   */
  readonly fieldStyles: ReadonlyMap<string, MeshNumberStyle>;
  /** Strings write characters past ASCII as `\u` escapes, as Python's json does: no string in the file holds one raw. */
  readonly asciiStrings: boolean;
}

export interface MeshValueEdit {
  readonly path: MeshSourcePath;
  readonly value: number | boolean | string;
  /** The value's token as another text wrote it (the file's own, for a value set back): written as is. */
  readonly token?: string;
}

const COORDINATE_KEYS = new Set(["vertices", "boundsMin", "boundsMax"]);
const NUMBER = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][-+]?\d+)?/;
const LITERAL = /^(?:true|false|null)/;

class SourceParser {
  index = 0;
  /** Whitespace between tokens rules out the compact layout; a final newline does not. */
  whitespaceBetweenTokens = false;
  /** A string holds a character past ASCII as it is, not escaped. */
  rawNonAscii = false;
  readonly numbers: {
    readonly text: string;
    readonly coordinate: boolean;
    readonly field: string;
  }[] = [];

  readonly text: string;

  constructor(text: string) {
    this.text = text;
  }

  parse(): SourceNode {
    this.skipWhitespace(false);
    const node = this.value(null, false, "");
    this.skipWhitespace(false);
    if (this.index !== this.text.length) throw new Error("trailing content");
    return node;
  }

  skipWhitespace(between = true) {
    const start = this.index;
    while (this.index < this.text.length && " \t\n\r".includes(this.text[this.index]!))
      this.index++;
    if (between && this.index > start) this.whitespaceBetweenTokens = true;
  }

  /** `parentKey` is compact_mesh_json.py's: the key a value sits under, passed through lists. */
  value(parentKey: string | null, coordinate: boolean, field: string): SourceNode {
    const char = this.text[this.index];
    if (char === "{") return this.object(parentKey, field);
    if (char === "[") return this.array(parentKey, field);
    const start = this.index;
    if (char === '"') this.string();
    else {
      const rest = this.text.slice(start, start + 64);
      const number = NUMBER.exec(rest)?.[0];
      const literal = number === undefined ? LITERAL.exec(rest)?.[0] : undefined;
      const token = number ?? literal;
      if (token === undefined) throw new Error(`unexpected token at ${start}`);
      this.index += token.length;
      if (number !== undefined) this.numbers.push({ text: number, coordinate, field });
    }
    return {
      kind: "value",
      start,
      end: this.index,
      text: this.text.slice(start, this.index),
      coordinate,
      field,
    };
  }

  string(): string {
    const start = this.index;
    this.index++;
    while (this.index < this.text.length && this.text[this.index] !== '"') {
      if (this.text[this.index] === "\\") this.index++;
      this.index++;
    }
    if (this.index >= this.text.length) throw new Error("unterminated string");
    this.index++;
    const token = this.text.slice(start, this.index);
    if (/[^\x20-\x7e]/.test(token)) this.rawNonAscii = true;
    return JSON.parse(token) as string;
  }

  object(parentKey: string | null, field: string): SourceNode {
    const start = this.index;
    this.index++;
    const entries: (readonly [string, SourceNode])[] = [];
    const keys = new Set<string>();
    this.skipWhitespace();
    if (this.text[this.index] === "}") {
      this.index++;
      return { kind: "object", start, end: this.index, entries };
    }
    for (;;) {
      this.skipWhitespace();
      if (this.text[this.index] !== '"') throw new Error(`expected a key at ${this.index}`);
      const key = this.string();
      // Readers keep the last of two equal keys and the writer would edit the first.
      if (keys.has(key)) throw new Error(`duplicate key ${key}`);
      keys.add(key);
      this.skipWhitespace();
      if (this.text[this.index] !== ":") throw new Error(`expected ':' at ${this.index}`);
      this.index++;
      this.skipWhitespace();
      const coordinate = parentKey !== null && COORDINATE_KEYS.has(parentKey) && isXY(key);
      entries.push([key, this.value(key, coordinate, `${field}.${key}`)]);
      this.skipWhitespace();
      const next = this.text[this.index++];
      if (next === "}") return { kind: "object", start, end: this.index, entries };
      if (next !== ",") throw new Error(`expected ',' or '}' at ${this.index - 1}`);
    }
  }

  array(parentKey: string | null, field: string): SourceNode {
    const start = this.index;
    this.index++;
    const items: SourceNode[] = [];
    this.skipWhitespace();
    if (this.text[this.index] === "]") {
      this.index++;
      return { kind: "array", start, end: this.index, items };
    }
    for (;;) {
      this.skipWhitespace();
      items.push(this.value(parentKey, false, `${field}.*`));
      this.skipWhitespace();
      const next = this.text[this.index++];
      if (next === "]") return { kind: "array", start, end: this.index, items };
      if (next !== ",") throw new Error(`expected ',' or ']' at ${this.index - 1}`);
    }
  }
}

function isXY(key: string) {
  return key === "x" || key === "y";
}

const isFloatToken = (text: string) => /[.eE]/.test(text);

/** Only Python writes an exponent, a float's `.0`, or more than ten decimals. */
const showsRepr = (text: string) =>
  /[eE]/.test(text) || /\.\d*0$/.test(text) || /\.\d{11,}/.test(text);
/** The game's writer stops at ten decimals. (Ints say nothing: Python keeps ints as ints.) */
const showsFixed = (text: string) => /\.\d{10}$/.test(text);

function detectStyle(parser: SourceParser): Pick<MeshSource, "style" | "fieldStyles"> {
  const floats = parser.numbers.filter((number) => isFloatToken(number.text));
  if (
    !parser.whitespaceBetweenTokens &&
    parser.numbers.every((number) => !number.coordinate || !isFloatToken(number.text)) &&
    floats.every((number) => !/\.0+(?:$|[eE])/.test(number.text))
  )
    return { style: "compact", fieldStyles: new Map() };
  const style = floats.some(({ text }) => showsRepr(text)) ? "repr" : "fixed";
  // Per field, the style its own numbers show most; a field that shows neither takes the file's.
  const votes = new Map<string, { repr: number; fixed: number }>();
  for (const { text, field } of floats) {
    const vote = votes.get(field) ?? { repr: 0, fixed: 0 };
    if (showsRepr(text)) vote.repr++;
    else if (showsFixed(text)) vote.fixed++;
    votes.set(field, vote);
  }
  const fieldStyles = new Map<string, MeshNumberStyle>();
  for (const [field, vote] of votes) {
    const own = vote.repr > vote.fixed ? "repr" : vote.fixed > vote.repr ? "fixed" : style;
    if (own !== style) fieldStyles.set(field, own);
  }
  return { style, fieldStyles };
}

const fieldOf = (path: MeshSourcePath) =>
  path.map((step) => `.${typeof step === "number" ? "*" : step}`).join("");

/** The style a value at `path` is written in. */
export function meshFieldStyle(source: MeshSource, path: MeshSourcePath): MeshNumberStyle {
  return source.fieldStyles.get(fieldOf(path)) ?? source.style;
}

/** Null when the text is not JSON this module can keep byte for byte. */
export function parseMeshSource(text: string): MeshSource | null {
  try {
    const parser = new SourceParser(text);
    const root = parser.parse();
    return { text, root, ...detectStyle(parser), asciiStrings: !parser.rawNonAscii };
  } catch {
    return null;
  }
}

function lookup(node: SourceNode | undefined, path: MeshSourcePath): SourceNode | undefined {
  for (const step of path) {
    if (!node) return undefined;
    if (typeof step === "number") node = node.kind === "array" ? node.items[step] : undefined;
    else
      node = node.kind === "object" ? node.entries.find(([key]) => key === step)?.[1] : undefined;
  }
  return node;
}

/** The value's token as written, or null when the path names no number or boolean. */
export function meshSourceToken(source: MeshSource, path: MeshSourcePath): string | null {
  return meshSourceSpan(source, path)?.text ?? null;
}

/** Where the value's token is in the text, or null when the path names no number or boolean. */
export function meshSourceSpan(
  source: MeshSource,
  path: MeshSourcePath,
): { readonly start: number; readonly end: number; readonly text: string } | null {
  const node = lookup(source.root, path);
  return node?.kind === "value" ? { start: node.start, end: node.end, text: node.text } : null;
}

/** Where any value, object or array at `path` is in the text, or null for none. */
export function meshSourceExtent(
  source: MeshSource,
  path: MeshSourcePath,
): { readonly kind: SourceNode["kind"]; readonly start: number; readonly end: number } | null {
  const node = lookup(source.root, path);
  return node ? { kind: node.kind, start: node.start, end: node.end } : null;
}

/**
 * The path of the value whose token holds `offset`, else of the first value that starts after
 * it and before `options.before`: what a compiler's `line:column` names. Null for neither.
 */
export function meshSourcePathAt(
  source: MeshSource,
  offset: number,
  options: { readonly before?: number } = {},
): MeshSourcePath | null {
  let after: { readonly start: number; readonly path: MeshSourcePath } | null = null;
  const visit = (node: SourceNode, path: MeshSourcePath): MeshSourcePath | null => {
    if (node.kind === "value") {
      if (offset >= node.start && offset < node.end) return path;
      if (
        node.start >= offset &&
        node.start < (options.before ?? Number.POSITIVE_INFINITY) &&
        (!after || node.start < after.start)
      )
        after = { start: node.start, path };
      return null;
    }
    const children: readonly (readonly [string | number, SourceNode])[] =
      node.kind === "object" ? node.entries : node.items.map((item, i) => [i, item] as const);
    for (const [step, child] of children) {
      const found = visit(child, [...path, step]);
      if (found) return found;
    }
    return null;
  };
  return (
    visit(source.root, []) ?? (after as { readonly path: MeshSourcePath } | null)?.path ?? null
  );
}

/** Python's ints have no negative zero; the game's writer prints one as `-0`. */
function integerText(value: number, negativeZero = false) {
  if (Object.is(value, -0)) return negativeZero ? "-0" : "0";
  return Math.abs(value) < 1e21 ? String(value) : BigInt(value).toString();
}

/** Python's `repr(float)`: the shortest round trip, exponent below 1e-4 and from 1e16. */
export function pythonFloatRepr(value: number): string {
  if (!Number.isFinite(value)) throw new Error("mesh numbers are finite");
  if (Object.is(value, -0)) return "-0.0";
  const [mantissa, exponentText] = value.toExponential().split("e") as [string, string];
  const exponent = Number(exponentText);
  const digits = mantissa.replace("-", "").replace(".", "");
  const sign = mantissa.startsWith("-") ? "-" : "";
  if (exponent < -4 || exponent >= 16)
    return `${sign}${digits[0]}${digits.length > 1 ? `.${digits.slice(1)}` : ""}e${exponent < 0 ? "-" : "+"}${String(Math.abs(exponent)).padStart(2, "0")}`;
  if (exponent < 0) return `${sign}0.${"0".repeat(-exponent - 1)}${digits}`;
  const whole = digits.slice(0, exponent + 1).padEnd(exponent + 1, "0");
  return `${sign}${whole}.${digits.slice(exponent + 1) || "0"}`;
}

/** Python's `round(x)`: to the nearest integer, halves to even. */
export function roundHalfEven(value: number): number {
  const floor = Math.floor(value);
  const rest = value - floor;
  const rounded = rest > 0.5 ? floor + 1 : rest < 0.5 ? floor : floor % 2 === 0 ? floor : floor + 1;
  return rounded === 0 ? 0 : rounded;
}

/**
 * The text a value takes in a file of this style. `previous` is the token it replaces, which
 * decides between `3` and `3.0` in a Python file; `coordinate` marks a vertex or bounds `x` or
 * `y`, which compact files round.
 */
export function formatMeshNumber(
  value: number,
  style: MeshNumberStyle,
  options: { readonly previous?: string | null; readonly coordinate?: boolean } = {},
): string {
  if (!Number.isFinite(value)) throw new Error("mesh numbers are finite");
  if (style === "compact") {
    if (options.coordinate) return integerText(roundHalfEven(value));
    return Number.isInteger(value) ? integerText(value) : pythonFloatRepr(value);
  }
  if (style === "repr") {
    const wasFloat = options.previous ? isFloatToken(options.previous) : !Number.isInteger(value);
    return Number.isInteger(value) && !wasFloat ? integerText(value) : pythonFloatRepr(value);
  }
  if (Number.isInteger(value)) return integerText(value, true);
  const fixed = value.toFixed(10).replace(/0+$/, "").replace(/\.$/, "");
  return fixed === "-0" ? "0" : fixed;
}

/** The value a number has once written in this style, so the editor holds what the file will. */
export function storedMeshNumber(
  value: number,
  style: MeshNumberStyle,
  coordinate = false,
): number {
  return Number(formatMeshNumber(value, style, { coordinate }));
}

const SHORT_ESCAPES: Record<string, string> = {
  '"': '\\"',
  "\\": "\\\\",
  "\n": "\\n",
  "\r": "\\r",
  "\t": "\\t",
  "\b": "\\b",
  "\f": "\\f",
};

/** A JSON string as Python's json and the game's writer write it: `\n`-style escapes, `\u00xx` below space. */
export function formatJsonString(value: string, ascii: boolean): string {
  const unsafe = ascii ? /["\\\x00-\x1f\x7f-\uffff]/g : /["\\\x00-\x1f]/g;
  return `"${value.replace(
    unsafe,
    (char) => SHORT_ESCAPES[char] ?? `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`,
  )}"`;
}

/**
 * The file with each edit's token replaced, every other byte unchanged. Edits must name existing
 * number, boolean or string values (the mesh editor never adds or removes keys); an edit to a value that
 * is already what the file holds keeps its token as written.
 */
export function writeMeshSource(source: MeshSource, edits: readonly MeshValueEdit[]): string {
  const replacements = new Map<number, { end: number; text: string }>();
  for (const edit of edits) {
    const node = lookup(source.root, edit.path);
    if (node?.kind !== "value") throw new Error(`no value at ${edit.path.join(".")}`);
    let text: string;
    if (edit.token !== undefined) {
      if (JSON.parse(edit.token) !== edit.value)
        throw new Error(`${edit.path.join(".")}: its token is not its value`);
      text = edit.token;
    } else if (typeof edit.value === "string") {
      if (!node.text.startsWith('"')) throw new Error(`${edit.path.join(".")} is not a string`);
      if (JSON.parse(node.text) === edit.value) continue;
      text = formatJsonString(edit.value, source.asciiStrings);
    } else if (typeof edit.value === "boolean") {
      if (node.text !== "true" && node.text !== "false")
        throw new Error(`${edit.path.join(".")} is not a boolean`);
      text = String(edit.value);
    } else {
      if (!/^-|^\d/.test(node.text)) throw new Error(`${edit.path.join(".")} is not a number`);
      if (Number(node.text) === edit.value) continue;
      text = formatMeshNumber(edit.value, source.fieldStyles.get(node.field) ?? source.style, {
        previous: node.text,
        coordinate: node.coordinate,
      });
    }
    if (text !== node.text) replacements.set(node.start, { end: node.end, text });
  }
  if (!replacements.size) return source.text;
  const starts = [...replacements.keys()].sort((a, b) => a - b);
  let out = "";
  let cursor = 0;
  for (const start of starts) {
    const replacement = replacements.get(start)!;
    out += source.text.slice(cursor, start) + replacement.text;
    cursor = replacement.end;
  }
  return out + source.text.slice(cursor);
}
