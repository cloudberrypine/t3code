/**
 * Polyzonia: the prototype's C-like behaviour language (`.beh`, formerly `.pzb`). Highlights has
 * no lexer for it, so clients render it as plain text and paint these tokens over it. A line waits
 * when a statement on it holds `await`, `wait_for(` or `wait(`: every place time passes.
 */

export type BehaviourTokenKind =
  | "comment"
  | "string"
  | "number"
  | "keyword"
  | "control"
  | "wait"
  | "type"
  | "constant"
  | "state"
  | "function"
  | "param"
  | "memory"
  | "qualifier"
  | "event";

export const BEHAVIOUR_TOKEN_KINDS: readonly BehaviourTokenKind[] = [
  "comment",
  "string",
  "number",
  "keyword",
  "control",
  "wait",
  "type",
  "constant",
  "state",
  "function",
  "param",
  "memory",
  "qualifier",
  "event",
];

/** `wait`: a statement on the line yields until a later tick (a wait or a state call). */
export type BehaviourLineKind = "wait";

export interface BehaviourSemanticToken {
  /** Offsets into the analyzed source (or into the line, from `behaviourLineSemantics`). */
  start: number;
  end: number;
  /** 1-based line. */
  line: number;
  kind: BehaviourTokenKind;
}

export interface BehaviourAnalysis {
  tokens: BehaviourSemanticToken[];
  /** 1-based line → its line kind, for every physical line of a waiting statement. */
  lines: Map<number, BehaviourLineKind>;
}

const BEHAVIOUR_PATH = /\.(?:beh|pzb)$/i;

export function isBehaviourPath(path: string): boolean {
  return BEHAVIOUR_PATH.test(path);
}

const FENCE_LANGUAGES = new Set(["beh", "pzb", "behaviour", "behavior"]);

/** Chat code fences tagged `beh` or `pzb` (and the spelled-out names). */
export function isBehaviourLanguage(language: string | null | undefined): boolean {
  return language !== null && language !== undefined && FENCE_LANGUAGES.has(language.toLowerCase());
}

// Lexer.

export type BehaviourLexKind = "name" | "num" | "str" | "op" | "comment" | "directive";

export interface BehaviourLexToken {
  kind: BehaviourLexKind;
  text: string;
  /** Absolute offsets into the source. A token never spans lines: a block comment is one a line. */
  start: number;
  end: number;
  /** 1-based physical line. */
  line: number;
}

const TOKEN = new RegExp(
  [
    /([ \t\r\f\v]+|\n)/.source, // 1 whitespace
    /(\/\/[^\r\n]*)/.source, // 2 line comment
    /(\/\*[\s\S]*?(?:\*\/|$))/.source, // 3 block comment, to the end of the source if unclosed
    /("(?:[^"\\\r\n]|\\.)*"?)/.source, // 4 string, to the end of the line if unclosed
    /(#[ \t]*[A-Za-z_]\w*)/.source, // 5 directive: #include
    /(\d+(?:\.\d+)?(?:cm|s|t|%)?(?![A-Za-z_\d]))/.source, // 6 number with its unit
    /([A-Za-z_]\w*(?:::[A-Za-z_]\w*)*)/.source, // 7 name, qualified: Lib::name
    /(\.\.|->|::|==|!=|<=|>=|&&|\|\||\+\+|--|[+\-*/%&|^]=|[-+*/%<>=(),.:?!{}[\];&|^~@])/.source, // 8
  ].join("|"),
  "y",
);

/** Every token of the source, comments included. Unknown characters are skipped. */
export function tokenizeBehaviour(source: string): BehaviourLexToken[] {
  const tokens: BehaviourLexToken[] = [];
  let pos = 0;
  let line = 1;
  while (pos < source.length) {
    TOKEN.lastIndex = pos;
    const match = TOKEN.exec(source);
    if (!match) {
      if (source[pos] === "\n") line++;
      pos++;
      continue;
    }
    const text = match[0];
    if (match[1] !== undefined) {
      if (text === "\n") line++;
    } else if (match[3] !== undefined) {
      // One comment token a line, so every row paints on its own.
      let start = pos;
      for (const part of text.split("\n")) {
        const content = part.replace(/\r$/, "");
        if (content.length > 0)
          tokens.push({ kind: "comment", text: content, start, end: start + content.length, line });
        start += part.length + 1;
        line++;
      }
      line--;
    } else {
      const kind: BehaviourLexKind =
        match[2] !== undefined
          ? "comment"
          : match[4] !== undefined
            ? "str"
            : match[5] !== undefined
              ? "directive"
              : match[6] !== undefined
                ? "num"
                : match[7] !== undefined
                  ? "name"
                  : "op";
      tokens.push({ kind, text, start: pos, end: pos + text.length, line });
    }
    pos += text.length;
  }
  return tokens;
}

const codes = new Map<string, readonly BehaviourLexToken[]>();

/** A source's tokens without its comments, kept for the last few sources: a click reads them often. */
function codeOf(source: string): readonly BehaviourLexToken[] {
  const cached = codes.get(source);
  if (cached) {
    // Least recently used goes first: the includes every click reads stay.
    codes.delete(source);
    codes.set(source, cached);
    return cached;
  }
  const code = tokenizeBehaviour(source).filter((token) => token.kind !== "comment");
  codes.set(source, code);
  if (codes.size > 64) codes.delete(codes.keys().next().value!);
  return code;
}

// Words.

const WAIT_CALLS = new Set(["wait", "wait_for", "wait_until"]);
/** What `await` waits on besides a state: `await after(d)`, `until(t)`, `event(E)`, `any { }`. */
const AWAIT_CONDITIONS = new Set(["after", "until", "event", "any"]);
const BUILTIN_TYPES = new Set([
  "int",
  "bool",
  "tick",
  "dist",
  "entity",
  "pos",
  "cell",
  "percent",
  "range",
  "refusal",
  "prefab",
  "sound",
  "list",
  "view",
  "void",
]);
const CONSTANTS = new Set([
  "true",
  "false",
  "none",
  "unset",
  "available",
  "no_cell",
  "no_prefab",
  "self",
  "now",
]);
const CONTROL = new Set([
  "if",
  "else",
  "while",
  "for",
  "do",
  "switch",
  "case",
  "default",
  "break",
  "continue",
  "return",
  "goto",
  "fail",
  "refuse",
  "transition",
  "restart",
  "finish",
  "accept",
  "perform",
  "send",
  "discard",
  "wait_for_current",
  "sizeof",
]);
const STRUCTURE = new Set([
  "behaviour",
  "library",
  "params",
  "memory",
  "enum",
  "state",
  "defer",
  "availability",
  "bindings",
]);
// Section words read in place: a name elsewhere (a run called `run`, a field `.on`).
const IN_PLACE = new Set([
  "requires",
  "use",
  "initial",
  "requests",
  "failure",
  "query",
  "effect",
  "condition",
  "const",
  "input",
  "run",
  "struct",
  "event",
]);

const isWord = (token: BehaviourLexToken | undefined, text: string) =>
  token !== undefined && token.kind === "name" && token.text === text;
const isOp = (token: BehaviourLexToken | undefined, text: string) =>
  token !== undefined && token.kind === "op" && token.text === text;
const isPascal = (text: string) => /^[A-Z]/.test(lastName(text));

function lastName(text: string) {
  const split = text.lastIndexOf("::");
  return split < 0 ? text : text.slice(split + 2);
}

type ScopeKind =
  | "unit"
  | "params"
  | "memory"
  | "bindings"
  | "enum"
  | "state"
  | "fn"
  | "handler"
  | "defer"
  | "awaitAny"
  | "init"
  | "list"
  | "block";

interface Scope {
  kind: ScopeKind;
  /** The behaviour or library it is in, "" outside any. */
  unit: string;
  /** Inside `bindings { }`, where binding words (`level`, `idle`, `wakes`...) are keywords. */
  bindings: boolean;
  parent: Scope | undefined;
  /** The statement's tokens before its `{`. */
  header: readonly BehaviourLexToken[];
}

/** Words of a binding declaration: `effect level T f() draws(1);`, `run T r { idle void stop(); }`. */
const BINDING_WORDS = new Set([
  "level",
  "draws",
  "leaves",
  "writes",
  "idle",
  "holds_still",
  "wakes",
  "push",
  "solve",
  "const",
]);

/** A run's words that are no mode or field (syntax.py's run): its flags, `idle` and `resolve`. */
const RUN_WORDS = new Set([
  "holds_still",
  "movement",
  "keeps_target",
  "lookout",
  "idle",
  "resolve",
]);
const isRunBlock = (scope: Scope | undefined) =>
  scope?.kind === "block" && scope.bindings && isWord(scope.header[0], "run");

/** What a `{` opens, from the statement's tokens before it. */
function scopeKind(header: readonly BehaviourLexToken[], parent: Scope | undefined): ScopeKind {
  if (parent?.kind === "init") return "init";
  // An initializer `T name = { ... }`; a `=` in parentheses is a parameter's default.
  let depth = 0;
  for (const token of header) {
    if (isOp(token, "(")) depth++;
    else if (isOp(token, ")")) depth--;
    else if (depth === 0 && isOp(token, "=")) return "init";
  }
  const first = header[0];
  if (!first) return "block";
  const word = first.kind === "name" ? first.text : "";
  if (word === "behaviour" || word === "library") return "unit";
  if (word === "params" && header.length === 1) return "params";
  if (word === "memory" && header.length === 1) return "memory";
  if (word === "bindings" && header.length === 1) return "bindings";
  if (word === "enum") return "enum";
  if (word === "state" || (word === "initial" && isWord(header[1], "state"))) return "state";
  if (word === "on") return "handler";
  if (word === "defer") return "defer";
  if ((word === "failure" || word === "refusal" || word === "input") && header.length === 1)
    return "list";
  // `input for tests { Position from sim_behaviour_tests };`
  if (word === "input" && isWord(header[1], "for") && isWord(header[2], "tests")) return "list";
  if (header.some((token, i) => isWord(token, "await") && isWord(header[i + 1], "any")))
    return "awaitAny";
  if (
    (parent === undefined || parent.kind === "unit" || parent.kind === "bindings") &&
    header.length >= 3 &&
    header[0]!.kind === "name" &&
    !CONTROL.has(word) &&
    isOp(header[header.length - 1], ")")
  )
    return "fn";
  return "block";
}

/** The name a scope's header defines: the unit, state or function name. */
function headerName(header: readonly BehaviourLexToken[], kind: ScopeKind): string | null {
  if (kind === "unit") return header[1]?.kind === "name" ? header[1].text : null;
  if (kind === "state") {
    const at = header.findIndex((token) => isWord(token, "state"));
    return header[at + 1]?.kind === "name" ? header[at + 1]!.text : null;
  }
  if (kind === "fn") {
    const open = header.findIndex((token) => isOp(token, "("));
    const name = header[open - 1];
    return name?.kind === "name" ? name.text : null;
  }
  return null;
}

function typedField(code: readonly BehaviourLexToken[], start: number, delimiters = ["=", ";"]) {
  if (code[start]?.kind !== "name") return undefined;
  let field = start + 1;
  if (isOp(code[field], "<")) {
    let depth = 0;
    do {
      const token = code[field++];
      if (!token || isOp(token, ";") || isOp(token, "{")) return undefined;
      if (isOp(token, "<")) depth++;
      if (isOp(token, ">")) depth--;
    } while (depth > 0);
  }
  if (isOp(code[field], "?")) field++;
  const token = code[field];
  const after = code[field + 1];
  return token?.kind === "name" &&
    (!after || (after.kind === "op" && delimiters.includes(after.text)))
    ? token
    : undefined;
}

const isInclude = (token: BehaviourLexToken | undefined) =>
  token?.kind === "directive" && /^#[ \t]*include$/.test(token.text);

/**
 * The index of an include's path when `index` is its `#include`: the compiler reads
 * `#include "file.beh"` and `#include bindings "file.beh"` (only the file's bindings).
 */
function includePathIndex(code: readonly BehaviourLexToken[], index: number): number | undefined {
  if (!isInclude(code[index])) return undefined;
  const path = isWord(code[index + 1], "bindings") ? index + 2 : index + 1;
  return code[path]?.kind === "str" ? path : undefined;
}

/** Whether the string token at `index` is an include's path. */
function isIncludePath(code: readonly BehaviourLexToken[], index: number) {
  return (
    code[index]?.kind === "str" &&
    (includePathIndex(code, index - 1) === index || includePathIndex(code, index - 2) === index)
  );
}

const includePath = (token: BehaviourLexToken) => token.text.replace(/^"|"$/g, "");

/** Walks a token stream keeping the brace scopes and where the current statement starts. */
function walkScopes(
  code: readonly BehaviourLexToken[],
  visit: (index: number, statement: number, scope: Scope | undefined) => void,
  onOpen?: (header: readonly BehaviourLexToken[], kind: ScopeKind, scope: Scope) => void,
  onStatement?: (header: readonly BehaviourLexToken[], scope: Scope | undefined) => void,
) {
  const scopes: Scope[] = [];
  let statement = 0;
  // Parentheses open in the statement, and the braces of literals inside them: a binding's
  // default `q = (TargetQuery){}` is part of its statement, no block.
  let parens = 0;
  let literal = 0;
  for (let i = 0; i < code.length; i++) {
    const token = code[i]!;
    const top = scopes[scopes.length - 1];
    if (isOp(token, "(")) parens++;
    else if (isOp(token, ")")) parens = Math.max(0, parens - 1);
    if (parens > 0 && (isOp(token, "{") || (literal > 0 && isOp(token, "}")))) {
      literal += isOp(token, "{") ? 1 : -1;
      visit(i, statement, top);
    } else if (isOp(token, "{")) {
      const header = code.slice(statement, i);
      const kind = scopeKind(header, top);
      const scope = {
        kind,
        unit: kind === "unit" ? (headerName(header, kind) ?? "") : (top?.unit ?? ""),
        bindings: kind === "bindings" || (top?.bindings ?? false),
        parent: top,
        header,
      };
      onOpen?.(header, kind, scope);
      scopes.push(scope);
      statement = i + 1;
    } else if (isOp(token, "}")) {
      scopes.pop();
      statement = i + 1;
      parens = 0;
    } else if (isOp(token, ";")) {
      onStatement?.(code.slice(statement, i), top);
      statement = i + 1;
    } else if (token.kind === "directive") {
      // `#include "x.beh"` and `#include bindings "x.beh"` end at the path, with no `;`.
      const path = includePathIndex(code, i);
      statement = (path ?? i) + 1;
    } else visit(i, statement, top);
  }
}

// Classification.

/**
 * Colours every token and marks every waiting line of a source or a fragment of one (a diff
 * hunk, a search result, a chat code fence). A fragment that starts inside a block reads as
 * statements.
 */
export function analyzeBehaviour(source: string): BehaviourAnalysis {
  if (isFlatBehaviour(source)) return analyzeFlatBehaviour(source);
  const lexed = tokenizeBehaviour(source);
  const kinds = new Map<BehaviourLexToken, BehaviourTokenKind>();
  const lineKinds = new Map<number, BehaviourLineKind>();
  const set: Setter = (token, kind) => {
    if (token && !kinds.has(token)) kinds.set(token, kind);
  };

  const code: BehaviourLexToken[] = [];
  for (const token of lexed) {
    if (token.kind === "comment") kinds.set(token, "comment");
    else {
      if (token.kind === "str") kinds.set(token, "string");
      else if (token.kind === "num") kinds.set(token, "number");
      else if (token.kind === "directive") kinds.set(token, "keyword");
      code.push(token);
    }
  }

  // What the file declares that colours a name where it is used (check.py resolves the same):
  // its variables, which stay uncoloured, and its states, which a request helper takes.
  const context: Context = {
    variables: collectVariables(code),
    states: new Set(
      code.flatMap((token, i) =>
        isWord(code[i - 1], "state") && token.kind === "name" ? [token.text] : [],
      ),
    ),
    values: new Set(),
    objects: new Set(),
    opens: enclosingOpens(code),
  };
  walkScopes(code, (i, statement, scope) => {
    const token = code[i]!;
    if (token.kind !== "name") return;
    if (scope?.kind === "enum" || scope?.kind === "list") context.values.add(token.text);
    // `HomeBurrow::Object home;`: the library's memory, which `o.home.x` reaches.
    if (i === statement && scope?.kind === "memory" && token.text.endsWith("::Object")) {
      const field = typedField(code, i);
      if (field) context.objects.add(field.text);
    }
  });
  walkScopes(code, (i, statement, scope) => {
    if (code[i]!.kind === "name") classifyName(code, i, statement, scope, set, context);
  });

  // Waiting lines: the lines of the wait itself, from its keyword to the end of its call
  // (`await Mating::contact(mate,\n    distance)` is two), and the whole of an `await any { }`.
  // A wait never reaches past the statement it is in.
  const ends = (token: BehaviourLexToken | undefined) =>
    token === undefined || isOp(token, ";") || isOp(token, "{") || isOp(token, "}");
  for (let i = 0; i < code.length; i++) {
    if (kinds.get(code[i]!) !== "wait" || isWord(code[i - 1], "await")) continue;
    let end = i;
    if (isWord(code[i + 1], "any")) {
      let open = i + 2;
      while (open < code.length && !isOp(code[open], "{") && !isOp(code[open], ";")) open++;
      if (isOp(code[open], "{")) {
        let braces = 0;
        for (end = open; end < code.length; end++) {
          if (isOp(code[end], "{")) braces++;
          else if (isOp(code[end], "}") && --braces === 0) break;
        }
      }
    } else {
      // The first bracket after the keyword opens the call that waits: `wait_for(d)`,
      // `await HangStill(d)`, `await climb.done()`, `await event(Ping)`.
      let open = i + 1;
      while (!ends(code[open]) && !isOp(code[open], "(")) open++;
      if (isOp(code[open], "(")) {
        let depth = 0;
        for (end = open; !ends(code[end]); end++) {
          if (isOp(code[end], "(")) depth++;
          else if (isOp(code[end], ")") && --depth === 0) break;
        }
        if (ends(code[end])) end--;
      }
    }
    const last = code[Math.min(end, code.length - 1)]!;
    for (let line = code[i]!.line; line <= last.line; line++) lineKinds.set(line, "wait");
  }

  const result: BehaviourSemanticToken[] = [];
  for (const token of lexed) {
    const kind = kinds.get(token);
    if (!kind) continue;
    if (token.kind === "name" && token.text.includes("::")) {
      // `Lib::name`: the qualifier, then the name in its own colour.
      const qualifierEnd = token.start + token.text.lastIndexOf("::") + 2;
      result.push({ start: token.start, end: qualifierEnd, line: token.line, kind: "qualifier" });
      if (kind !== "qualifier")
        result.push({ start: qualifierEnd, end: token.end, line: token.line, kind });
      continue;
    }
    result.push({ start: token.start, end: token.end, line: token.line, kind });
  }
  return { tokens: result, lines: lineKinds };
}

type Setter = (token: BehaviourLexToken | undefined, kind: BehaviourTokenKind) => void;

interface Context {
  variables: BehaviourVariables;
  states: ReadonlySet<string>;
  /** Enum values and listed names (failures, refusals) the file declares. */
  values: Set<string>;
  /** Memory fields that hold a library's Object. */
  objects: Set<string>;
  /** Each token's enclosing `(` within its statement (enclosingOpens). */
  opens: Int32Array;
}

const FLAT_KEYWORDS = new Set(["routine", "activity", "step"]);
const FLAT_CONTROL = new Set([
  "if",
  "unless",
  "end",
  "do",
  "start",
  "then",
  "with",
  "guard",
  "else",
  "goto",
  "require",
  "refuse",
  "finish",
  "fail",
]);
const FLAT_WAITS = new Set(["wait", "wait_for", "await", "follow"]);

/**
 * A flat file (`routine` and `activity` sections: the Capybara's and the first Sloth's), which the
 * compiler reads with its own line-based reader: `#` comments, one statement a line.
 */
function isFlatBehaviour(source: string): boolean {
  for (const raw of source.split("\n")) {
    const code = raw.replace(/#.*$/, "").trim();
    if (code) return /^(?:routine|activity)\b/.test(code);
  }
  return false;
}

function analyzeFlatBehaviour(source: string): BehaviourAnalysis {
  const tokens: BehaviourSemanticToken[] = [];
  const lines = new Map<number, BehaviourLineKind>();
  let lineStart = 0;
  source.split("\n").forEach((raw, index) => {
    const line = index + 1;
    const text = raw.replace(/\r$/, "");
    const hash = text.indexOf("#");
    const code = hash < 0 ? text : text.slice(0, hash);
    const words = [...code.matchAll(/[A-Za-z_]\w*:?|\d+t?\b/g)];
    const first = words[0]?.[0] ?? "";
    words.forEach((match, i) => {
      const word = match[0];
      const at = lineStart + match.index;
      const push = (kind: BehaviourTokenKind) =>
        tokens.push({ start: at, end: at + word.length, line, kind });
      if (/^\d/.test(word)) push("number");
      else if (word.endsWith(":") && i === 0) push("constant"); // a label
      else if (i === 0 && FLAT_WAITS.has(word)) push("wait");
      else if (i === 0 && FLAT_KEYWORDS.has(word)) push("keyword");
      else if (FLAT_CONTROL.has(word)) push("control");
      else if (first === "activity" || (first === "start" && i === 1)) push("state");
      else if (first === "step" && i === 1) push("constant");
      else if (FLAT_WAITS.has(first) && first !== "follow" && i === 2) push("constant"); // the step
      else if ((first === "do" || first === "require") && i === 1) push("function");
      else if (first === "start" && i === 3) push("function"); // start A with effect
      else if (["goto", "fail", "refuse"].includes(words[i - 1]?.[0] ?? "")) push("constant");
    });
    if (hash >= 0)
      tokens.push({ start: lineStart + hash, end: lineStart + text.length, line, kind: "comment" });
    if (FLAT_WAITS.has(first)) lines.set(line, "wait");
    lineStart += raw.length + 1;
  });
  return { tokens, lines };
}

function classifyName(
  code: readonly BehaviourLexToken[],
  i: number,
  statement: number,
  scope: Scope | undefined,
  set: Setter,
  context: Context,
) {
  const token = code[i]!;
  const text = token.text;
  const previous = code[i - 1];
  const next = code[i + 1];
  // A local, a parameter or a handler's binding has no colour of its own, whatever its name.
  const declaration = context.variables.uses.get(token);
  if (declaration && context.variables.types.has(declaration)) return;

  // `@pz(mating.searchDistance)`: a key of Polyzonia's data, read in place as `shows key` is.
  if (inPolyzoniaKey(code, i, context.opens[i]!)) {
    set(token, text === "pz" && isOp(previous, "@") ? "keyword" : "string");
    return;
  }
  // A binding's declared name, whatever its word: `resolve void solve();`, `void finish();`.
  if (
    scope?.bindings &&
    isOp(next, "(") &&
    previous?.kind === "name" &&
    !BINDING_WORDS.has(previous.text) &&
    !IN_PLACE.has(previous.text) &&
    !isOp(code[i - 2], ".")
  ) {
    set(token, "function");
    return;
  }
  // `wakes push(host.Life)`: the condition's parameter, then an input the engine fires
  // (`input { Life from module }`). `writes walk`: the movement run a binding writes.
  if (scope?.bindings) {
    const open = context.opens[i]!;
    if (open > 0 && isWakePush(code, open)) {
      if (isOp(previous, ".")) set(token, "constant");
      return;
    }
    if (isWord(previous, "writes")) {
      set(token, "qualifier");
      return;
    }
    // A run's flags (`keeps_target;`, `movement record;`, `resolve void solve();`), `wakes any_wake`.
    if (
      (RUN_WORDS.has(text) && !isOp(next, "(") && isRunBlock(scope)) ||
      (text === "any_wake" && isWord(previous, "wakes"))
    ) {
      set(token, "keyword");
      return;
    }
  }
  // `router { handle, interrupt };`: hooks the program's C defines.
  if (scope?.bindings && scope.kind === "block" && isWord(scope.header[0], "router")) {
    set(token, "function");
    return;
  }
  if (scope?.bindings && text === "router" && i === statement && isOp(next, "{")) {
    set(token, "keyword");
    return;
  }
  // `answer handle_request(request req) { }`: a request helper.
  if (text === "answer" && i === statement && next?.kind === "name" && isOp(code[i + 2], "(")) {
    set(token, "keyword");
    return;
  }
  // `input { Course from sim_motion }`: the engine module that fires it.
  if (scope?.kind === "list" && text === "from") {
    set(token, "keyword");
    set(next, "qualifier");
    return;
  }

  if (i === statement && (scope?.kind === "params" || scope?.kind === "memory")) {
    const field = typedField(code, i);
    if (field) {
      set(token, "type");
      set(field, scope.kind === "params" ? "param" : "memory");
      return;
    }
  }

  // A field or a method: `climb.done()`, `x.position`, a designated argument `.on = x`. A
  // designator in a params block's initializer names a param (`.partner_pause_duration = 30s`).
  if (isOp(previous, ".")) {
    if (isOp(next, "(")) set(token, "function");
    else if (scope?.kind === "init" && inParams(scope)) {
      let first = i - 1;
      while (isOp(code[first - 2], ".") && code[first - 1]?.kind === "name") first -= 2;
      const before = code[first - 1];
      if (!before || isOp(before, ",") || isOp(before, "{")) set(token, "param");
    }
    return;
  }
  // A run: the name before its mode or field (`walk.start()`, `walk.gap`), the runs a library
  // requires, and `on failed(walk)`. Only a run has members a name reaches without a variable.
  if (
    isOp(next, ".") &&
    code[i + 2]?.kind === "name" &&
    !isOp(previous, ".") &&
    !CONSTANTS.has(text) &&
    text !== "request" &&
    text !== "p" &&
    text !== "o" &&
    (isOp(code[i + 3], "(") || !/^[A-Z]/.test(text))
  ) {
    set(token, "qualifier");
    return;
  }
  const open = context.opens[i]!;
  if (
    open > 0 &&
    (isWord(code[open - 1], "requires") ||
      (isWord(code[open - 1], "failed") && isWord(code[open - 2], "on")))
  ) {
    set(token, "qualifier");
    return;
  }
  // `p.name` and `o.name`: the unit's params and memory.
  if ((text === "p" || text === "o") && isOp(next, ".") && code[i + 2]?.kind === "name") {
    const kind = text === "p" ? "param" : "memory";
    set(token, kind);
    set(code[i + 2], kind);
    // p.dung.stop_above_ground_cells: a parameter path is all params. o.home.burrow: a library
    // Object's fields are its memory.
    if (kind === "param")
      for (let j = i + 3; isOp(code[j], ".") && code[j + 1]?.kind === "name"; j += 2)
        set(code[j + 1], kind);
    else if (context.objects.has(code[i + 2]!.text) && isOp(code[i + 3], "."))
      set(code[i + 4], kind);
    return;
  }

  // Waits: `await X`, `wait_for(d)`, `wait(t)`. `requests(wait)` is a request policy.
  if (text === "await" && next && !isOp(next, ";") && !isOp(next, ")")) {
    set(token, "wait");
    if (next.kind === "name" && AWAIT_CONDITIONS.has(next.text)) {
      set(next, next.text === "any" ? "wait" : "keyword");
      if (next.text === "event" && isOp(code[i + 2], "(")) set(code[i + 3], "event");
    } else if (next.kind === "name" && isPascal(next.text) && isOp(code[i + 2], "(")) {
      set(next, "state"); // a state call: `await HangStill(d, false)`
    }
    return;
  }
  if (WAIT_CALLS.has(text) && isOp(next, "(") && !isWord(code[i - 2], "requests")) {
    set(token, "wait");
    return;
  }

  if (CONSTANTS.has(text)) {
    set(token, "constant");
    return;
  }

  // Sections and handlers.
  if (text === "on" && next?.kind === "name") {
    set(token, "keyword");
    const kind = next.text;
    if (kind === "failed" || kind === "event" || kind === "request" || kind === "end") {
      set(next, "keyword");
      const subject = code[i + 2];
      if (kind === "event") set(subject, "event");
      else if (kind === "request") {
        set(subject, "constant");
        // `on request GiveBirth inline { }`, `on request Mate(req) inline { }`: answered in place.
        const after = isOp(code[i + 3], "(") ? closing(code, i + 3) + 1 : i + 3;
        if (after > i && isWord(code[after], "inline")) set(code[after], "keyword");
      }
    }
    return;
  }
  if ((text === "availability" || text === "exact") && next?.kind === "name") {
    set(token, "keyword");
    set(next, "constant"); // the action
    return;
  }
  if (text === "requests" && isOp(next, "(")) {
    // `requests(wait)` a policy, `requests(Mate: wait, Poop: park)` each action and its policy.
    set(token, "keyword");
    const close = closing(code, i + 1);
    for (let j = i + 2; j < (close < 0 ? code.length : close); j++)
      if (code[j]!.kind === "name") set(code[j], isOp(code[j + 1], ":") ? "constant" : "keyword");
    return;
  }
  if ((text === "behaviour" || text === "library") && next?.kind === "name") {
    set(token, "keyword");
    set(next, "qualifier");
    return;
  }
  if (text === "use" && next?.kind === "name" && isOp(code[i + 2], ";")) {
    set(token, "keyword");
    set(next, "qualifier");
    return;
  }
  if (text === "state" && next?.kind === "name") {
    set(token, "keyword");
    set(next, "state");
    return;
  }
  if (text === "enum" && next?.kind === "name") {
    set(token, "keyword");
    set(next, "type");
    return;
  }
  // A name list: `failure { A, B };`, `refusal { ... };`, `use { M };`, `input { Life };`.
  if (i === statement && isOp(next, "{") && ["failure", "refusal", "use", "input"].includes(text)) {
    set(token, "keyword");
    return;
  }
  if (i === statement && text === "input" && isWord(next, "for") && isWord(code[i + 2], "tests")) {
    set(token, "keyword");
    set(next, "keyword");
    set(code[i + 2], "keyword");
    return;
  }
  // A condition of `await any { }`: `until(t);`, `after(d);`, `E m = event(E);`.
  if (scope?.kind === "awaitAny" && AWAIT_CONDITIONS.has(text) && isOp(next, "(")) {
    set(token, "keyword");
    if (text === "event") set(code[i + 2], "event");
    return;
  }
  // A type's argument: `range<T>`, `list<entity, 16>`.
  if (isOp(previous, "<") && BUILTIN_TYPES.has(code[i - 2]?.text ?? "")) {
    set(token, "type");
    return;
  }
  if (scope?.bindings && BINDING_WORDS.has(text)) {
    set(token, "keyword");
    return;
  }
  // `shows key`: the player text while it waits, a localization key.
  if (text === "shows" && next?.kind === "name") {
    set(token, "keyword");
    set(next, "string");
    return;
  }
  if (text === "struct" && next?.kind === "name") {
    set(token, "keyword");
    set(next, "type");
    return;
  }
  if (scope?.kind === "enum" || scope?.kind === "list") {
    set(token, "constant");
    return;
  }
  if (IN_PLACE.has(text)) {
    // A section word only where one stands: at a statement's start (`event Ping(int n);`), or
    // `requires` in a library header, `initial` before `state`.
    if (
      (text === "requires" && code.slice(statement, i).some((t) => isWord(t, "library"))) ||
      (text === "initial" && isWord(next, "state")) ||
      (i === statement &&
        text !== "requires" &&
        text !== "initial" &&
        (next?.kind === "name" || (isOp(next, "{") && (text === "failure" || text === "input"))))
    ) {
      set(token, "keyword");
      if (text === "event") set(next, "event");
      return;
    }
  } else if (STRUCTURE.has(text)) {
    set(token, "keyword");
    return;
  }

  // Control flow, and what it names.
  if (CONTROL.has(text)) {
    set(token, "control");
    if (text === "transition" || text === "accept") {
      // `accept activity`: a request helper's state parameter, a variable first (check.py's accept).
      const variable = next && context.variables.uses.get(next);
      if (isWord(next, "initial")) set(next, "keyword");
      else if (next?.kind === "name" && !(variable && context.variables.types.has(variable)))
        set(next, "state");
    } else if ((text === "fail" || text === "refuse") && next?.kind === "name") {
      set(next, "constant");
    } else if (text === "discard" && isOp(next, "(")) {
      set(code[i + 2], "event");
    } else if (text === "send" && isOp(next, "(")) {
      // `send(to, E, .field = e)`: the event is the second argument.
      const event = code[argumentStarts(code, i + 1)[1] ?? -1];
      if (event?.kind === "name") set(event, "event");
    }
    return;
  }
  // A compound literal's type: `(TargetQuery){ .free = false }`.
  if (isOp(previous, "(") && isOp(next, ")") && isOp(code[i + 2], "{")) {
    set(token, "type");
    return;
  }

  // Declarations: `Type name`, `Lib::Params dung`, `refusal availability`. In params and memory
  // the declared name is the unit's param or memory field.
  const declares =
    next?.kind === "name" &&
    !CONTROL.has(next.text) &&
    (!CONSTANTS.has(next.text) || isOp(code[i + 2], "=")) &&
    next.text !== "await";
  if (BUILTIN_TYPES.has(text) || declares || isOp(previous, "->")) {
    set(token, "type");
    if (declares && (scope?.kind === "params" || scope?.kind === "memory"))
      set(next, scope.kind === "params" ? "param" : "memory");
    return;
  }
  // `list<entity, 16> xs`, `Lib::Map<T> m`: a generic type before its declared name.
  if (isOp(next, "<") && scope && (scope.kind === "params" || scope.kind === "memory")) {
    set(token, "type");
    return;
  }

  if (isOp(next, "(")) {
    set(token, "function");
    return;
  }
  // A state of the file passed to a request helper (`handle_request(req, Burrowing)`), where no
  // value of its file has the name. Other PascalCase names are catalog values: actions,
  // attributes, failures, refusals, enum values.
  if (
    context.states.has(text) &&
    !context.values.has(text) &&
    (isOp(next, ",") || isOp(next, ")")) &&
    !(isOp(previous, "(") && isWord(code[i - 2], "perform"))
  )
    set(token, "state");
  else if (isPascal(text)) set(token, "constant");
}

/** Whether an initializer stands in a params block: `Lib::Params mating = { .a = 1 };`. */
function inParams(scope: Scope): boolean {
  for (let current: Scope | undefined = scope; current; current = current.parent)
    if (current.kind !== "init") return current.kind === "params";
  return false;
}

/**
 * For each token, the `(` it stands in, or -1: never past a statement's `;` or a brace. One pass,
 * so a long list (an enum's thousands of values) costs no more than its length.
 */
function enclosingOpens(code: readonly BehaviourLexToken[]): Int32Array {
  const opens = new Int32Array(code.length);
  const stack: number[] = [];
  for (let i = 0; i < code.length; i++) {
    opens[i] = stack.length ? stack[stack.length - 1]! : -1;
    const token = code[i]!;
    if (isOp(token, "(")) stack.push(i);
    else if (isOp(token, ")")) stack.pop();
    else if (isOp(token, ";") || isOp(token, "{") || isOp(token, "}")) stack.length = 0;
  }
  return opens;
}

/** Whether the name at `index` is part of a param's Polyzonia key, `@pz(key)` (pz.py). */
function inPolyzoniaKey(code: readonly BehaviourLexToken[], index: number, open: number) {
  return (
    (isWord(code[index], "pz") && isOp(code[index - 1], "@")) ||
    (open > 1 && isWord(code[open - 1], "pz") && isOp(code[open - 2], "@"))
  );
}

// Per-line views for renderers that paint row by row.

export interface BehaviourLineSemantics {
  /** 1-based line → its tokens, with offsets relative to the line's start. */
  tokens: Map<number, BehaviourSemanticToken[]>;
  lines: Map<number, BehaviourLineKind>;
}

const MAX_ANALYZED = 2_000_000;

export function behaviourLineSemantics(source: string): BehaviourLineSemantics {
  const tokens = new Map<number, BehaviourSemanticToken[]>();
  if (source.length > MAX_ANALYZED) return { tokens, lines: new Map() };
  const offsets = [0];
  for (let i = 0; i < source.length; i++) if (source[i] === "\n") offsets.push(i + 1);
  const analysis = analyzeBehaviour(source);
  for (const token of analysis.tokens) {
    const lineStart = offsets[token.line - 1]!;
    const list = tokens.get(token.line) ?? [];
    list.push({ ...token, start: token.start - lineStart, end: token.end - lineStart });
    tokens.set(token.line, list);
  }
  return { tokens, lines: analysis.lines };
}

/**
 * Analyze each complete revision once, then align its tokens to displayed diff rows, which may be
 * a fragment whose omitted lines would change how a line reads (inside a block comment, inside an
 * `await any { }` block, a statement continued from an omitted line).
 */
export function createBehaviourRevisionSemantics(contents: {
  oldContents: string;
  newContents: string;
}) {
  const sides = [contents.oldContents, contents.newContents].map((source) => ({
    lines: source.length <= MAX_ANALYZED ? source.split("\n").map(stripCr) : [],
    semantics: behaviourLineSemantics(source),
  }));
  return (side: "additions" | "deletions", line: number, displayed: string) => {
    const entry = sides[side === "additions" ? 1 : 0]!;
    const actual = entry.lines[line - 1];
    if (actual === undefined || stripCr(displayed.replace(/\n$/, "")) !== actual) return null;
    return {
      tokens: entry.semantics.tokens.get(line) ?? [],
      lineKind: entry.semantics.lines.get(line) ?? null,
    };
  };
}

function stripCr(text: string) {
  return text.endsWith("\r") ? text.slice(0, -1) : text;
}

// Colours. Light colours stay readable on the darkest light code surface (a changed word on a
// deleted line), as upstream's readable light theme does.

export interface BehaviourPalette extends Record<BehaviourTokenKind, string> {
  /** A waiting line's gutter stripe. */
  waitStripe: string;
}

export const behaviourColors: Record<"light" | "dark", BehaviourPalette> = {
  light: {
    comment: "#5c5c5c",
    string: "#106b2c",
    number: "#11657d",
    keyword: "#8c2b9e",
    control: "#b02450",
    wait: "#6b4a00",
    type: "#146673",
    constant: "#8a4e21",
    state: "#1259a8",
    function: "#6545a0",
    param: "#814578",
    memory: "#8e460e",
    qualifier: "#4a6073",
    event: "#a23c19",
    waitStripe: "#d49b00",
  },
  dark: {
    comment: "#8a8a8a",
    string: "#5ecc71",
    number: "#68cdf2",
    keyword: "#d58cf0",
    control: "#ff678d",
    wait: "#ffd25e",
    type: "#7dcbd4",
    constant: "#e9af78",
    state: "#78b6ff",
    function: "#c6a5ed",
    param: "#e0a3d6",
    memory: "#ffa359",
    qualifier: "#93aec4",
    event: "#ff8a66",
    waitStripe: "#e5b53a",
  },
};

/** Split syntax tokens at semantic boundaries and colour them, preserving all original text. */
export function colorBehaviourTokens<
  T extends { content: string; color?: string | null; fontStyle?: number | null },
>(
  tokens: readonly T[],
  semantics: readonly BehaviourSemanticToken[],
  theme: "light" | "dark",
): T[] {
  const palette = behaviourColors[theme];
  const result: T[] = [];
  let offset = 0;
  for (const token of tokens) {
    const end = offset + token.content.length;
    let cursor = offset;
    for (const semantic of semantics) {
      if (semantic.end <= cursor || semantic.start >= end) continue;
      const start = Math.max(cursor, semantic.start);
      const stop = Math.min(end, semantic.end);
      if (cursor < start)
        result.push({ ...token, content: token.content.slice(cursor - offset, start - offset) });
      result.push({
        ...token,
        content: token.content.slice(start - offset, stop - offset),
        color: palette[semantic.kind],
        // Bold for the wait word itself; italics for comments.
        ...(semantic.kind === "wait"
          ? { fontStyle: (token.fontStyle ?? 0) | 2 }
          : semantic.kind === "comment"
            ? { fontStyle: (token.fontStyle ?? 0) | 1 }
            : {}),
      });
      cursor = stop;
    }
    if (cursor < end) result.push({ ...token, content: token.content.slice(cursor - offset) });
    offset = end;
  }
  return result;
}

export interface BehaviourHighlightedLine {
  tokens: Array<{ content: string; kind: BehaviourTokenKind | null }>;
  lineKind: BehaviourLineKind | null;
}

/** A whole snippet as coloured lines, for surfaces without a syntax highlighter (chat code fences). */
export function highlightBehaviour(source: string): BehaviourHighlightedLine[] {
  const semantics = behaviourLineSemantics(source);
  return source.split("\n").map((raw, index) => {
    const text = stripCr(raw);
    const lineTokens = semantics.tokens.get(index + 1) ?? [];
    const tokens: BehaviourHighlightedLine["tokens"] = [];
    let cursor = 0;
    for (const token of lineTokens) {
      if (token.start > cursor)
        tokens.push({ content: text.slice(cursor, token.start), kind: null });
      tokens.push({ content: text.slice(token.start, token.end), kind: token.kind });
      cursor = token.end;
    }
    if (cursor < text.length) tokens.push({ content: text.slice(cursor), kind: null });
    return { tokens, lineKind: semantics.lines.get(index + 1) ?? null };
  });
}

// Go to definition: units, states, functions, enums and events in this file and the files it
// includes.

export interface BehaviourDefinitionSite {
  name: string;
  /** The library or behaviour the definition belongs to, "" at file level (bindings). */
  unit: string;
  kind: "unit" | "state" | "fn" | "enum" | "event" | "constant" | "type";
  line: number;
}

export function behaviourDefinitions(source: string): BehaviourDefinitionSite[] {
  const sites: BehaviourDefinitionSite[] = [];
  if (isFlatBehaviour(source)) {
    // Activities are the flat form's states; steps and labels are where it jumps.
    source.split("\n").forEach((raw, index) => {
      const words = raw.replace(/#.*$/, "").trim().split(/\s+/);
      const line = index + 1;
      if (words[0] === "activity")
        for (const name of words.slice(1)) sites.push({ name, unit: "", kind: "state", line });
      else if (words[0] === "step" && words[1])
        sites.push({ name: words[1], unit: "", kind: "state", line });
      else if (words.length === 1 && words[0]!.endsWith(":"))
        sites.push({ name: words[0]!.slice(0, -1), unit: "", kind: "state", line });
    });
    return sites;
  }
  const code = tokenizeBehaviour(source).filter((token) => token.kind !== "comment");
  walkScopes(
    code,
    (i, statement, scope) => {
      const token = code[i]!;
      if (!scope || token.kind !== "name") return;
      if (
        (scope.kind === "enum" || scope.kind === "list") &&
        (i === statement || isOp(code[i - 1], ","))
      ) {
        sites.push({ name: token.text, unit: scope.unit, kind: "constant", line: token.line });
      }
    },
    (header, kind, scope) => {
      const name = headerName(header, kind);
      const at = name ? header.find((entry) => entry.text === name) : undefined;
      if (
        name &&
        at &&
        (kind === "unit" || kind === "state" || (kind === "fn" && !isHandlerHeader(header)))
      )
        sites.push({ name, unit: kind === "unit" ? "" : scope.unit, kind, line: at.line });
      if (kind === "enum" && header[1]?.kind === "name")
        sites.push({ name: header[1].text, unit: scope.unit, kind: "enum", line: header[1].line });
      if (isWord(header[0], "struct") && header[1]?.kind === "name")
        sites.push({ name: header[1].text, unit: scope.unit, kind: "type", line: header[1].line });
    },
    (header, scope) => {
      // A declaration with no body: a binding (`query int distance(pos a, pos b);`) or an
      // event (`event Ping(int n);`, `event Moved;`).
      const unit = scope?.kind === "unit" ? scope.unit : "";
      if (scope && scope.kind !== "unit" && scope.kind !== "bindings") return;
      if (isWord(header[0], "event") && header[1]?.kind === "name") {
        sites.push({ name: header[1].text, unit, kind: "event", line: header[1].line });
        return;
      }
      if (isWord(header[0], "const")) {
        const name = typedField(header, 1);
        if (name) sites.push({ name: name.text, unit, kind: "constant", line: name.line });
        return;
      }
      const open = header.findIndex((entry) => isOp(entry, "("));
      const named = header[open - 1];
      if (
        open >= 2 &&
        named?.kind === "name" &&
        header.slice(0, open).every((entry) => entry.kind === "name" || isOp(entry, "?")) &&
        !CONTROL.has(header[0]!.text) &&
        header[0]!.text !== "await" &&
        !WAIT_CALLS.has(header[0]!.text)
      )
        sites.push({ name: named.text, unit, kind: "fn", line: named.line });
    },
  );
  return sites;
}

function directBehaviourField(
  tokens: readonly BehaviourLexToken[],
  index: number,
): "params" | "memory" | undefined {
  if (
    tokens[index]?.kind !== "name" ||
    !isOp(tokens[index - 1], ".") ||
    isOp(tokens[index - 3], ".")
  )
    return undefined;
  if (isWord(tokens[index - 2], "p")) return "params";
  if (isWord(tokens[index - 2], "o")) return "memory";
  return undefined;
}

/** The index of the bracket that closes the one at `open`, or -1. */
function closing(code: readonly BehaviourLexToken[], open: number) {
  const pairs: Record<string, string> = { "(": ")", "{": "}", "[": "]" };
  const close = pairs[code[open]!.text]!;
  let depth = 0;
  for (let i = open; i < code.length; i++) {
    if (isOp(code[i], code[open]!.text)) depth++;
    else if (isOp(code[i], close) && --depth === 0) return i;
  }
  return -1;
}

/**
 * The entries of a parenthesized list: `(T a, T b = e, req)`, each its name token and the type it
 * is declared with ("" for an untyped binding such as a handler's `req`).
 */
function parameterList(code: readonly BehaviourLexToken[], open: number) {
  const entries: Array<{ name: BehaviourLexToken; type: string }> = [];
  const close = closing(code, open);
  if (close < 0) return entries;
  let piece: BehaviourLexToken[] = [];
  let depth = 0;
  const flush = () => {
    const equals = piece.findIndex((token) => isOp(token, "="));
    const declared = equals < 0 ? piece : piece.slice(0, equals);
    const names = declared.filter((token) => token.kind === "name");
    const name = names[names.length - 1];
    if (name) entries.push({ name, type: names.length > 1 ? names[0]!.text : "" });
    piece = [];
  };
  for (let i = open + 1; i < close; i++) {
    const token = code[i]!;
    if (isOp(token, "(") || isOp(token, "{") || isOp(token, "[")) depth++;
    else if (isOp(token, ")") || isOp(token, "}") || isOp(token, "]")) depth--;
    // A list's or a range's type argument: `list<entity, 16> xs`.
    else if (isOp(token, "<") && (isWord(code[i - 1], "list") || isWord(code[i - 1], "range")))
      depth++;
    else if (isOp(token, ">") && depth > 0 && piece.some((t) => isOp(t, "<"))) depth--;
    if (depth === 0 && isOp(token, ",")) flush();
    else piece.push(token);
  }
  flush();
  return entries;
}

/** `on request A(req)`, `on event E(m)`, `refusal availability A()`, `refusal exact A(req)`. */
function isHandlerHeader(header: readonly BehaviourLexToken[]) {
  return (
    isWord(header[0], "on") ||
    (isWord(header[0], "refusal") &&
      (isWord(header[1], "availability") || isWord(header[1], "exact")))
  );
}

interface BehaviourVariables {
  /** Each use of a variable (and each declaration) → its declaration. */
  uses: Map<BehaviourLexToken, BehaviourLexToken>;
  /** A declaration → the type it is declared with ("" when the language gives it none). */
  types: Map<BehaviourLexToken, string>;
}

const variableCache = new WeakMap<readonly BehaviourLexToken[], BehaviourVariables>();

function behaviourVariables(code: readonly BehaviourLexToken[]): BehaviourVariables {
  const cached = variableCache.get(code);
  if (cached) return cached;
  const variables = collectVariables(code);
  variableCache.set(code, variables);
  return variables;
}

function collectVariables(code: readonly BehaviourLexToken[]): BehaviourVariables {
  const names = new Map<Scope, Map<string, BehaviourLexToken>>();
  const uses = new Map<BehaviourLexToken, BehaviourLexToken>();
  const types = new Map<BehaviourLexToken, string>();
  const fields = new Map<string, BehaviourLexToken>();
  const fieldUses = new Map<BehaviourLexToken, string>();
  const fieldKey = (unit: string, kind: "params" | "memory", name: string) =>
    `${unit}:${kind}:${name}`;
  const register = (scope: Scope, token: BehaviourLexToken) => {
    let local = names.get(scope);
    if (!local) {
      local = new Map();
      names.set(scope, local);
    }
    const previous = local.get(token.text);
    local.set(token.text, token);
    return previous;
  };
  const add = (scope: Scope, token: BehaviourLexToken, type: string) => {
    uses.set(token, token);
    types.set(token, type);
    return register(scope, token);
  };
  // A local is in scope after its statement (`int count = count;` reads an outer count), and a
  // loop's variable until the loop's end.
  const pending: Array<{ scope: Scope; token: BehaviourLexToken; statement: number }> = [];
  const loops: Array<{
    scope: Scope;
    token: BehaviourLexToken;
    previous?: BehaviourLexToken;
    end: number;
  }> = [];
  walkScopes(
    code,
    (i, statement, scope) => {
      while (pending.length && pending[0]!.statement !== statement) {
        const { scope: owner, token: local } = pending.shift()!;
        register(owner, local);
      }
      while (loops.length && i > loops[loops.length - 1]!.end) {
        const loop = loops.pop()!;
        const local = names.get(loop.scope)!;
        if (loop.previous) local.set(loop.token.text, loop.previous);
        else local.delete(loop.token.text);
      }
      const token = code[i]!;
      if (!scope || scope.bindings || token.kind !== "name") return;
      if (i === statement && (scope.kind === "params" || scope.kind === "memory")) {
        const field = typedField(code, i);
        if (field) {
          fields.set(fieldKey(scope.unit, scope.kind, field.text), field);
          uses.set(field, field);
        }
      }
      if (isOp(code[i - 1], ".")) {
        // `p.x` and `o.x`, unless a local is named p or o.
        const kind = directBehaviourField(code, i);
        if (kind && !uses.has(code[i - 2]!))
          fieldUses.set(token, fieldKey(scope.unit, kind, token.text));
        return;
      }
      // `for (int i = a; ...)` and `for (T v : xs)`: the loop's variable, to the end of its body.
      if (isWord(token, "for") && isOp(code[i + 1], "(")) {
        const local = typedField(code, i + 2, ["=", ":", ";"]);
        const close = closing(code, i + 1);
        if (!local || close < 0) return;
        let end = isOp(code[close + 1], "{") ? closing(code, close + 1) : close + 1;
        while (end >= 0 && end < code.length && !isOp(code[end], ";") && !isOp(code[end], "}"))
          end++;
        const previous = add(scope, local, code[i + 2]!.text);
        loops.push({
          scope,
          token: local,
          end: end < 0 ? code.length : end,
          ...(previous ? { previous } : {}),
        });
        return;
      }
      // A call names a fn, a binding or a state, never a local (check.py's call), and so do
      // `transition S`, `fail F` and `refuse R`. `accept S` takes a request helper's state
      // parameter first (check.py's accept), arguments or none.
      const accepted = isWord(code[i - 1], "accept");
      if (isOp(code[i + 1], "(") && !accepted) return;
      if (["transition", "fail", "refuse"].some((word) => isWord(code[i - 1], word))) return;
      if (
        i === statement &&
        ["state", "fn", "handler", "defer", "awaitAny", "block"].includes(scope.kind) &&
        !CONTROL.has(token.text) &&
        !STRUCTURE.has(token.text) &&
        !IN_PLACE.has(token.text)
      ) {
        const local = typedField(code, i);
        // `E m = event(E);` and `bool b = until(t);` in `await any { }` are the enclosing
        // scope's after the wait (check.py's wait).
        if (local) {
          uses.set(local, local);
          types.set(local, token.text);
          const owner = scope.kind === "awaitAny" ? (scope.parent ?? scope) : scope;
          pending.push({ scope: owner, token: local, statement });
        }
      }
      if (uses.get(token) === token) return;
      for (let current: Scope | undefined = scope; current; current = current.parent) {
        const declaration = names.get(current)?.get(token.text);
        if (!declaration) continue;
        uses.set(token, declaration);
        break;
      }
    },
    (header, kind, scope) => {
      if (scope.bindings) return;
      const open = header.findIndex((token) => isOp(token, "("));
      if (open < 0) return;
      if (kind === "state" || (kind === "fn" && !isHandlerHeader(header))) {
        for (const entry of parameterList(header, open))
          if (entry.type) add(scope, entry.name, entry.type);
        return;
      }
      // A handler's binding: `on request A(req)`, `refusal exact A(req)`, `on event E(m)`; never
      // `on failed(run)`, which names a run.
      if (!isHandlerHeader(header) || isWord(header[1], "failed")) return;
      const [entry] = parameterList(header, open);
      if (!entry || entry.type) return;
      add(scope, entry.name, isWord(header[1], "event") ? (header[2]?.text ?? "") : "request");
    },
  );
  for (const [token, key] of fieldUses) {
    const field = fields.get(key);
    if (field) uses.set(token, field);
  }
  return { uses, types };
}

/** Exact in-file occurrences for variables, with distinct identities for sibling scopes. */
export function createBehaviourReferences(source: string) {
  const tokens = codeOf(source);
  const variables = behaviourVariables(tokens).uses;
  const occurrences = new Map<BehaviourLexToken, BehaviourNavigationTarget[]>();
  for (const token of tokens) {
    const declaration = variables.get(token);
    if (!declaration) continue;
    const ranges = occurrences.get(declaration) ?? [];
    ranges.push({ line: token.line, start: token.start, end: token.end });
    occurrences.set(declaration, ranges);
  }
  return (offset: number) => {
    const token = tokens.find((token) => token.start <= offset && offset < token.end);
    const declaration = token && variables.get(token);
    return declaration ? (occurrences.get(declaration) ?? []) : [];
  };
}

/** The `#include "file"` paths of a source, in order, `#include bindings "file"` included. */
export function behaviourIncludes(source: string): string[] {
  return behaviourIncludeForms(source).map((include) => include.path);
}

/**
 * Each include's path, and whether it is `#include bindings "file"`: a file included so (or only
 * through such includes) gives the program its bindings, never its units (syntax.py's parse_file).
 */
export function behaviourIncludeForms(source: string): Array<{ path: string; bindings: boolean }> {
  const includes: Array<{ path: string; bindings: boolean }> = [];
  const tokens = codeOf(source);
  for (let i = 0; i < tokens.length; i++) {
    const path = includePathIndex(tokens, i);
    if (path !== undefined)
      includes.push({ path: includePath(tokens[path]!), bindings: path === i + 2 });
  }
  return includes;
}

export interface BehaviourNavigationTarget {
  line: number;
  start: number;
  end: number;
}

export interface BehaviourTreeEntry extends BehaviourNavigationTarget {
  name: string;
  /** The library an unqualified entry is called from (its nearest qualified ancestor's), else "". */
  scope: string;
}

const TREE_NAME = /^[A-Za-z_]\w*(?:::[A-Za-z_]\w*)*/;

/**
 * The state names of a `// State tree` comment: a root at the first entry's indent (2 spaces or
 * more, past the prose), a child after `|-- ` or `` `-- `` (4 columns a level), a list `A, B`, each
 * name before its markers and words. It ends at a code line or a blank `//` after an entry.
 */
export function behaviourStateTree(source: string): BehaviourTreeEntry[] {
  const entries: BehaviourTreeEntry[] = [];
  if (!source.includes("State tree")) return entries;
  let active = false;
  let base = -1;
  const parents: BehaviourTreeEntry[] = [];
  let lineStart = 0;
  for (const [n, text] of source.split("\n").entries()) {
    const at = lineStart;
    lineStart += text.length + 1;
    if (/^\s*\/\/\s*State tree\b/.test(text)) {
      [active, base, parents.length] = [true, -1, 0];
      continue;
    }
    if (!active) continue;
    const comment = /^(\s*)\/\/(.*?)\r?$/.exec(text);
    if (!comment || (!comment[2]!.trim() && base >= 0)) {
      active = false;
      continue;
    }
    const body = comment[2]!;
    const prefix = /^[ |`-]*/.exec(body)![0];
    const root =
      /^ *$/.test(prefix) && (prefix.length === base || (base < 0 && prefix.length >= 2));
    if (!root && !prefix.endsWith("-- ")) continue;
    let name = TREE_NAME.exec(body.slice(prefix.length));
    if (!name) continue;
    if (base < 0) base = prefix.length;
    const depth = Math.round((prefix.length - base) / 4);
    const parent = depth > 0 ? parents[depth - 1] : undefined;
    const scope = !parent
      ? ""
      : parent.name.includes("::")
        ? parent.name.slice(0, parent.name.lastIndexOf("::"))
        : parent.scope;
    let column = prefix.length;
    while (name) {
      const start = at + comment[1]!.length + 2 + column;
      const entry = { name: name[0], scope, line: n + 1, start, end: start + name[0].length };
      entries.push(entry);
      parents[depth] = entry;
      parents.length = depth + 1;
      column += name[0].length;
      const comma = /^,\s*/.exec(body.slice(column));
      if (!comma) break;
      column += comma[0].length;
      name = TREE_NAME.exec(body.slice(column));
    }
  }
  return entries;
}

/** Ranges a click may follow: every name that can have a definition, and include paths. */
export function behaviourNavigationTargets(
  source: string,
  partial = false,
): BehaviourNavigationTarget[] {
  const targets: BehaviourNavigationTarget[] = [];
  const semantic = analyzeBehaviour(source).tokens;
  const tokens = codeOf(source);
  if (isFlatBehaviour(source)) {
    const followed = new Set<BehaviourTokenKind>([
      "state",
      "function",
      "event",
      "type",
      "constant",
      "qualifier",
    ]);
    for (const token of semantic)
      if (followed.has(token.kind))
        targets.push({ line: token.line, start: token.start, end: token.end });
    // A hunk may omit a label's declaration: its names resolve against the full revision.
    const classified = new Set(semantic.map((token) => token.start));
    if (partial)
      for (const [i, { line, start, end, kind }] of tokens.entries())
        if (kind === "name" && !classified.has(start) && !isOp(tokens[i - 1], "."))
          targets.push({ line, start, end });
    return targets;
  }
  // Words the language reads in place have nothing to go to: keywords, waits, builtin types and
  // constants, a `shows` key.
  const inert = new Set<number>();
  for (const token of semantic)
    if (["keyword", "control", "wait", "string", "number", "comment"].includes(token.kind))
      inert.add(token.start);
  const variables = behaviourVariables(tokens);
  const units: string[] = [];
  walkScopes(tokens, (i, _statement, scope) => {
    units[i] = scope?.unit ?? "";
  });
  const index = behaviourIndex("", source);
  const valueType = localTypes(tokens, variables, index, units);
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]!;
    const { line, start, end } = token;
    const at = includePathIndex(tokens, i);
    const path = at === undefined ? undefined : tokens[at];
    if (path) targets.push({ line: path.line, start: path.start + 1, end: path.end - 1 });
    if (token.kind !== "name") continue;
    if (!variables.uses.has(token)) {
      // `requests(Mate: wait)` names an action; `requests(wait)` a policy. A unit's `params {`
      // and `memory {` declare its Lib::Params and Lib::Object.
      const block = unitBlockAt(tokens, i, index.units.get(units[i] ?? ""));
      if (inert.has(start) && !isOp(tokens[i + 1], ":") && !block) continue;
      if (BUILTIN_TYPES.has(token.text) || CONSTANTS.has(token.text)) continue;
      if (token.text === "request" || token.text === "self") continue;
      if (isBuiltin(tokens, i, variables, valueType)) continue;
    }
    // Each part of `Lib::name` is its own link, as behaviourSymbolAt reads a click: clients
    // resolve a link at its start.
    let partStart = start;
    // `enum Water::Phase`: the namespace an engine enum declares is no unit to open.
    const declaresEnum = isWord(tokens[i - 1], "enum");
    for (const part of token.text.split("::").slice(0, -1)) {
      if (!declaresEnum) targets.push({ line, start: partStart, end: partStart + part.length + 2 });
      partStart += part.length + 2;
    }
    targets.push({ line, start: partStart, end });
  }
  for (const { line, start, end } of behaviourStateTree(source)) targets.push({ line, start, end });
  if (partial) for (const entry of partialStateTree(source)) targets.push(entry);
  return targets.sort((a, b) => a.start - b.start);
}

/**
 * A hunk that starts inside a State tree, below its heading: the entries of its first comment
 * block, read as if the heading stood above it, where the block draws a tree (`|-- `). Each
 * resolves against the full revision, which has the heading.
 */
function partialStateTree(source: string): BehaviourNavigationTarget[] {
  const first = /^(?:[ \t]*\r?\n)*/.exec(source)![0];
  const rest = source.slice(first.length);
  if (/^\s*\/\/\s*State tree\b/.test(rest) || !/^\s*\/\//.test(rest)) return [];
  const block: string[] = [];
  for (const text of rest.split("\n")) {
    if (!/^\s*\/\//.test(text)) break;
    block.push(text);
  }
  if (!block.some((text) => /^\s*\/\/[ |`]*-- /.test(text))) return [];
  const heading = "// State tree\n";
  const lines = first.split("\n").length - 1;
  return behaviourStateTree(heading + rest)
    .filter((entry) => entry.line - 1 <= block.length)
    .map(({ line, start, end }) => ({
      line: line - 1 + lines,
      start: start - heading.length + first.length,
      end: end - heading.length + first.length,
    }));
}

/** The calls check.py's builtin answers before any fn or binding of the name. */
const BUILTIN_CALLS = new Set(["min", "max", "clamp", "abs", "pos", "claim", "can_perform"]);
/** The members of the language's own values (check.py's field), by type, with their types. */
const BUILTIN_MEMBERS: Record<string, Record<string, string>> = {
  entity: { position: "pos" },
  range: { lo: "", hi: "" },
  pos: { x: "int", y: "int" },
  cell: { row: "int", column: "int", valid: "bool" },
  list: { count: "int", push: "void" },
  request: {
    target: "entity",
    action: "Action",
    site: "pos",
    has_site: "bool",
    exact: "bool",
    held: "bool",
    taking_over: "bool",
  },
};
/** What every run reads, and waits on (`walk.done()`), with no declaration (check.py's run_status). */
const RUN_STATUS = new Set(["running", "succeeded", "failed", "done"]);

/**
 * The type of the value before the `.` at `dot`, as far as the file alone says: a variable's, a
 * param's or memory field's, a builtin member's (`mate.position` a pos), a field of a struct the
 * file declares. Undefined where an include would have to say.
 */
function localTypes(
  code: readonly BehaviourLexToken[],
  variables: BehaviourVariables,
  local: BehaviourIndex,
  units: readonly string[],
) {
  const typeAt = (dot: number, depth = 0): string | undefined => {
    const head = code[dot - 1];
    if (head?.kind !== "name" || depth > 32) return undefined;
    if (isOp(code[dot - 2], ".")) {
      const base = typeAt(dot - 2, depth + 1);
      if (!base) return undefined;
      const unit = local.units.get(units[dot - 1] ?? "");
      if (base === "#p" || base === "#o")
        return (base === "#p" ? unit?.params : unit?.memory)?.get(head.text)?.type;
      if (BUILTIN_MEMBERS[base]) return BUILTIN_MEMBERS[base][head.text];
      return typeMembers(base, [local])?.get(head.text)?.type;
    }
    const declaration = variables.uses.get(head);
    if (declaration) return variables.types.get(declaration) || undefined;
    if (head.text === "self") return "entity";
    if (head.text === "request") return "request";
    if (head.text === "p" || head.text === "o") return `#${head.text}`;
    return undefined;
  };
  return typeAt;
}

/**
 * Whether the name at `i` is one the language builds in, with no declaration to open: a builtin
 * call (`min(a, b)`, `claim(x)`), a member of a builtin value (`mate.position.x`, `req.site`,
 * `xs.count`) or what every run has (`walk.failed`, `await walk.done()`).
 */
function isBuiltin(
  code: readonly BehaviourLexToken[],
  i: number,
  variables: BehaviourVariables,
  valueType: (dot: number) => string | undefined,
) {
  const token = code[i]!;
  // A generic binding's `T` (check.py's type_of, generic), a run's movement record.
  if (token.text === "T" || isWord(code[i - 1], "movement")) return true;
  if (!isOp(code[i - 1], ".")) return isOp(code[i + 1], "(") && BUILTIN_CALLS.has(token.text);
  // `perform(Hunt, .on = prey)` and `accept S(.at = p)`: what the statement itself takes.
  const before = code[i - 2];
  if (!before || isOp(before, ",") || isOp(before, "(")) {
    const open = enclosing(code, i);
    if (open > 0 && isOp(code[open], "(")) {
      const callee = code[open - 1];
      if (isWord(callee, "perform") || isWord(code[open - 2], "accept")) return true;
    }
  }
  // `wakes push(self.Life)`: an input, whoever fires it.
  const open = enclosing(code, i);
  if (open > 0 && isWakePush(code, open)) return false;
  const base = valueType(i - 1);
  if (base && (BUILTIN_TYPES.has(base) || base === "request")) return true;
  // A message's sender, `m.source` (check.py's message_source): a handler's `on event E(m)` or
  // `E m = event(E);`.
  if (token.text === "source" && code[i - 2]?.kind === "name" && !isOp(code[i - 3], ".")) {
    const declaration = variables.uses.get(code[i - 2]!);
    const at = declaration ? code.indexOf(declaration) : -1;
    if (
      at > 0 &&
      ((isOp(code[at - 1], "(") && isWord(code[at - 3], "event") && isWord(code[at - 4], "on")) ||
        (isOp(code[at + 1], "=") && isWord(code[at + 2], "event")))
    )
      return true;
  }
  const head = code[i - 2];
  return (
    RUN_STATUS.has(token.text) &&
    (token.text === "done") === isOp(code[i + 1], "(") &&
    head?.kind === "name" &&
    !isOp(code[i - 3], ".") &&
    !variables.uses.has(head) &&
    !["p", "o", "self", "request"].includes(head.text)
  );
}

// What a file declares, as the compiler reads it (tools/behc/syntax.py, check.py).

interface BehaviourSite {
  path: string;
  line: number;
}

interface MemberSite extends BehaviourSite {
  /** Its declared type's name: `int`, `Mating::Params`, `WalkPlan`, "" for none. */
  type: string;
}

interface CallableSite extends BehaviourSite {
  params: Map<string, MemberSite>;
  /** Its result's type, "" for none. */
  returns: string;
}

interface RunSite extends BehaviourSite {
  modes: Map<string, CallableSite>;
  fields: Map<string, MemberSite>;
  /** `keeps_target;`: the run reads `target` and `target_at` (check.py's run_target). */
  keepsTarget?: BehaviourSite;
}

interface FieldsSite extends BehaviourSite {
  fields: Map<string, MemberSite>;
}

interface EnumSite extends BehaviourSite {
  values: Map<string, BehaviourSite>;
}

interface UnitSite extends BehaviourSite {
  /** `params { }` and `memory { }`: the library's `Lib::Params` and `Lib::Object`. */
  paramsBlock: BehaviourSite | undefined;
  memoryBlock: BehaviourSite | undefined;
  params: Map<string, MemberSite>;
  memory: Map<string, MemberSite>;
  states: Map<string, CallableSite>;
  fns: Map<string, CallableSite>;
  enums: Map<string, EnumSite>;
}

interface BehaviourIndex {
  path: string;
  units: Map<string, UnitSite>;
  /** A bindings section's queries, effects and conditions. */
  bindings: Map<string, CallableSite>;
  runs: Map<string, RunSite>;
  structs: Map<string, FieldsSite>;
  events: Map<string, FieldsSite>;
  enums: Map<string, EnumSite>;
  consts: Map<string, BehaviourSite>;
  failure: Map<string, BehaviourSite>;
  refusal: Map<string, BehaviourSite>;
  use: Map<string, BehaviourSite>;
  /** `input { Life from sim_behaviour_rt }`: each input, and the engine module that fires it. */
  input: Map<string, BehaviourSite>;
  modules: Map<number, string>;
  /** Where each name the file declares stands (its token's start): a declaration opens itself. */
  declared: Set<number>;
}

const RUN_FLAGS = new Set(["holds_still", "keeps_target", "lookout", "movement"]);
const NAME_LISTS = new Set(["failure", "refusal", "use", "input"]);

const indexes = new Map<string, { contents: string; index: BehaviourIndex }>();

const unitless = new WeakMap<BehaviourIndex, BehaviourIndex>();

/** A file's index as the program sees it: without its units when it is included for its bindings. */
function indexOf(file: BehaviourFile): BehaviourIndex {
  const index = behaviourIndex(file.path, file.contents);
  if (!file.bindingsOnly) return index;
  if (!unitless.has(index)) unitless.set(index, { ...index, units: new Map() });
  return unitless.get(index)!;
}

/** A file of a program: its path and text, and whether only its bindings are included. */
export interface BehaviourFile {
  path: string;
  contents: string;
  bindingsOnly?: boolean;
}

function behaviourIndex(path: string, contents: string): BehaviourIndex {
  const cached = indexes.get(path);
  if (cached?.contents === contents) {
    indexes.delete(path);
    indexes.set(path, cached);
    return cached.index;
  }
  const index = buildBehaviourIndex(path, contents);
  indexes.delete(path);
  indexes.set(path, { contents, index });
  // A small cache: a click reads the same includes again and again.
  if (indexes.size > 96) indexes.delete(indexes.keys().next().value!);
  return index;
}

function buildBehaviourIndex(path: string, contents: string): BehaviourIndex {
  const index: BehaviourIndex = {
    path,
    units: new Map(),
    bindings: new Map(),
    runs: new Map(),
    structs: new Map(),
    events: new Map(),
    enums: new Map(),
    consts: new Map(),
    failure: new Map(),
    refusal: new Map(),
    use: new Map(),
    input: new Map(),
    modules: new Map(),
    declared: new Set(),
  };
  const code = codeOf(contents);
  const site = (token: BehaviourLexToken): BehaviourSite => ({ path, line: token.line });
  const member = (token: BehaviourLexToken, type: string): MemberSite => ({
    path,
    line: token.line,
    type,
  });
  const params = (header: readonly BehaviourLexToken[], open: number) =>
    new Map(
      parameterList(header, open).map(({ name, type }) => {
        index.declared.add(name.start);
        return [name.text, member(name, type)];
      }),
    );
  // A declaration `T name`, `T name = e`, `const T name`: its name and type.
  const declared = (header: readonly BehaviourLexToken[]) => {
    const equals = header.findIndex((token) => isOp(token, "=") || isOp(token, "@"));
    const names = (equals < 0 ? header : header.slice(0, equals)).filter(
      (token) => token.kind === "name" && token.text !== "const",
    );
    const name = names[names.length - 1];
    if (name && names.length > 1) index.declared.add(name.start);
    return name && names.length > 1 ? { name, type: names[0]!.text } : undefined;
  };
  const callable = (header: readonly BehaviourLexToken[], open: number): CallableSite => {
    const before = header[open - 2];
    index.declared.add(header[open - 1]!.start);
    return {
      ...site(header[open - 1]!),
      params: params(header, open),
      returns: before?.kind === "name" ? before.text : "",
    };
  };
  const unitOf = (scope: Scope | undefined) => {
    for (let s = scope; s; s = s.parent) if (s.kind === "unit") return index.units.get(s.unit);
    return undefined;
  };
  const enums = new Map<Scope, EnumSite>();
  const lists = new Map<Scope, Map<string, BehaviourSite>>();
  const runs = new Map<Scope, RunSite>();
  const records = new Map<Scope, FieldsSite>();
  walkScopes(
    code,
    (i, statement, scope) => {
      const token = code[i]!;
      if (!scope || token.kind !== "name") return;
      const values = enums.get(scope)?.values ?? lists.get(scope);
      if (values && (i === statement || isOp(code[i - 1], ",")) && !values.has(token.text)) {
        values.set(token.text, site(token));
        index.declared.add(token.start);
      }
      // `input { Course from sim_motion }`: the module, a C file of the engine's.
      if (values && isWord(code[i - 1], "from")) index.modules.set(token.start, token.text);
      // A label, `Chewing: await ...`: the resume point it names (syntax.py's labelled).
      if (i === statement && isOp(code[i + 1], ":") && !isOp(code[i + 2], ":"))
        index.declared.add(token.start);
    },
    (header, kind, scope) => {
      const parent = scope.parent;
      const unit = unitOf(parent);
      const first = header[0];
      const open = header.findIndex((token) => isOp(token, "("));
      if (kind === "unit" && header[1]?.kind === "name") {
        index.declared.add(header[1].start);
        index.units.set(header[1].text, {
          ...site(header[1]),
          paramsBlock: undefined,
          memoryBlock: undefined,
          params: new Map(),
          memory: new Map(),
          states: new Map(),
          fns: new Map(),
          enums: new Map(),
        });
      } else if (kind === "params" && unit && parent?.kind === "unit") {
        unit.paramsBlock = site(first!);
      } else if (kind === "memory" && unit && parent?.kind === "unit") {
        unit.memoryBlock = site(first!);
      } else if (kind === "init" && parent?.kind === "params" && unit) {
        // `Lib::Params name = { .field = e, ... };`
        const entry = declared(header);
        if (entry) unit.params.set(entry.name.text, member(entry.name, entry.type));
      } else if (kind === "state" && unit && open > 0) {
        unit.states.set(header[open - 1]!.text, callable(header, open));
      } else if (kind === "fn" && unit && open > 0 && !isHandlerHeader(header)) {
        unit.fns.set(header[open - 1]!.text, callable(header, open));
      } else if (kind === "enum" && header[1]?.kind === "name") {
        index.declared.add(header[1].start);
        const decl: EnumSite = { ...site(header[1]), values: new Map() };
        enums.set(scope, decl);
        (unit && parent?.kind === "unit" ? unit.enums : index.enums).set(header[1].text, decl);
      } else if (
        first?.kind === "name" &&
        NAME_LISTS.has(first.text) &&
        (header.length === 1 || (isWord(first, "input") && isWord(header[1], "for")))
      ) {
        // A bindings file's lists, and a unit's own `failure { }` (its sites, for a click on one).
        const list = scope.bindings
          ? index[first.text as "failure" | "refusal" | "use" | "input"]
          : new Map<string, BehaviourSite>();
        lists.set(scope, list);
      } else if (scope.bindings && isWord(first, "run") && header[2]?.kind === "name") {
        index.declared.add(header[2].start);
        index.declared.add(header[1]!.start);
        const run: RunSite = { ...site(header[2]), modes: new Map(), fields: new Map() };
        runs.set(scope, run);
        index.runs.set(header[2].text, run);
      } else if (
        scope.bindings &&
        (isWord(first, "struct") || isWord(first, "event")) &&
        header[1]?.kind === "name"
      ) {
        index.declared.add(header[1].start);
        const record: FieldsSite = { ...site(header[1]), fields: new Map() };
        records.set(scope, record);
        (isWord(first, "struct") ? index.structs : index.events).set(header[1].text, record);
      }
    },
    (header, scope) => {
      if (!scope || header.length === 0) return;
      const unit = unitOf(scope);
      const first = header[0]!;
      if ((scope.kind === "params" || scope.kind === "memory") && unit) {
        const entry = declared(header);
        if (entry) unit[scope.kind].set(entry.name.text, member(entry.name, entry.type));
        return;
      }
      const run = runs.get(scope);
      if (run) {
        const open = header.findIndex((token) => isOp(token, "("));
        if (open > 0) run.modes.set(header[open - 1]!.text, callable(header, open));
        else if (isWord(first, "keeps_target")) run.keepsTarget = site(first);
        else if (!RUN_FLAGS.has(first.text)) {
          const entry = declared(header);
          if (entry) run.fields.set(entry.name.text, member(entry.name, entry.type));
        }
        return;
      }
      const record = records.get(scope);
      if (record) {
        const entry = declared(header);
        if (entry) record.fields.set(entry.name.text, member(entry.name, entry.type));
        return;
      }
      if (scope.kind !== "bindings") return;
      const open = header.findIndex((token) => isOp(token, "("));
      if (isWord(first, "event") && header[1]?.kind === "name") {
        index.declared.add(header[1].start);
        index.events.set(header[1].text, {
          ...site(header[1]),
          fields: open > 0 ? params(header, open) : new Map(),
        });
      } else if (isWord(first, "const")) {
        const entry = declared(header);
        if (entry) index.consts.set(entry.name.text, site(entry.name));
      } else if (open > 0 && header[open - 1]?.kind === "name" && first.kind === "name") {
        // `query T name(...)`, `effect level T name(...) draws(1)`, `condition name(...) wakes ...`.
        index.bindings.set(header[open - 1]!.text, callable(header, open));
      }
    },
  );
  return index;
}

// Resolution.

type Found = { site: BehaviourSite; rank: number };

/** What a declared type names: the fields of a struct, an event, a library's Params or Object. */
function typeMembers(
  type: string,
  indexes: readonly BehaviourIndex[],
): Map<string, MemberSite> | undefined {
  for (const index of indexes) {
    const record = index.structs.get(type) ?? index.events.get(type);
    if (record) return record.fields;
  }
  const split = type.lastIndexOf("::");
  if (split < 0) return undefined;
  const library = type.slice(0, split);
  const last = type.slice(split + 2);
  for (const index of indexes) {
    const unit = index.units.get(library);
    if (unit && last === "Params") return unit.params;
    if (unit && last === "Object") return unit.memory;
  }
  return undefined;
}

type Kind =
  | "state"
  | "fn"
  | "binding"
  | "run"
  | "struct"
  | "event"
  | "enum"
  | "value"
  | "const"
  | "failure"
  | "refusal"
  | "use"
  | "unit";

// An event names a message's type, `send`'s, `event(E)`'s and a handler's, never a value.
const EXPRESSION: ReadonlySet<Kind> = new Set<Kind>([
  "state",
  "fn",
  "binding",
  "run",
  "struct",
  "enum",
  "value",
  "const",
  "refusal",
  "unit",
]);
const TYPE: ReadonlySet<Kind> = new Set<Kind>(["struct", "event", "enum"]);
const VALUE: ReadonlySet<Kind> = new Set<Kind>([
  "run",
  "enum",
  "value",
  "const",
  "refusal",
  "unit",
]);

/**
 * A name in the clicked unit's terms (check.py's binding_named, resolve_state, type_of and name):
 * the unit's own first, then the program's bindings, then another unit's. `Lib::x` names library
 * Lib's own (its Params and Object are its `params` and `memory`), or a binding its file declares.
 */
function lookup(
  name: string,
  here: string,
  indexes: readonly BehaviourIndex[],
  kinds: ReadonlySet<Kind>,
  enumName?: string,
): Found[] {
  if (enumName && kinds.has("value")) {
    // A bare value where a type is expected is that enum's (check.py's enum_value_named): an
    // Action and an Attribute of one name are told apart so.
    const found = lookup(name, here, indexes, new Set<Kind>(["value"])).filter(({ site }) =>
      indexes.some(
        (index) =>
          [...index.enums].some(
            ([key, decl]) => enumNamed(key, enumName) && [...decl.values.values()].includes(site),
          ) ||
          [...index.units].some(([unitName, unit]) =>
            [...unit.enums].some(
              ([key, decl]) =>
                (key === enumName || `${unitName}::${key}` === enumName) &&
                [...decl.values.values()].includes(site),
            ),
          ),
      ),
    );
    if (found.length) return found;
  }
  const found: Found[] = [];
  const add = (site: BehaviourSite | undefined, rank: number) => {
    if (site) found.push({ site, rank });
  };
  const split = name.lastIndexOf("::");
  const qualifier = split < 0 ? "" : name.slice(0, split);
  const last = split < 0 ? name : name.slice(split + 2);
  const own = (unit: UnitSite, rank: number) => {
    if (kinds.has("state")) add(unit.states.get(last), rank);
    if (kinds.has("fn")) add(unit.fns.get(last), rank);
    // A bindings enum of the name comes before the unit's own (check.py's type_of).
    if (kinds.has("enum")) add(unit.enums.get(last), rank === 0 && !qualifier ? 1.5 : rank);
    if (kinds.has("value"))
      for (const decl of unit.enums.values()) add(decl.values.get(last), rank);
  };
  if (qualifier) {
    const libraries = indexes.filter((index) => index.units.has(qualifier));
    for (const index of libraries) {
      const unit = index.units.get(qualifier)!;
      if (kinds.has("struct") && last === "Params") add(unit.paramsBlock ?? unit, 0);
      if (kinds.has("struct") && last === "Object") add(unit.memoryBlock ?? unit, 0);
      const before = found.length;
      own(unit, 0);
      // Else a binding the library's own file declares (binding_named's `b.file == lib.path`),
      // or one declared by the qualified name (`effect void SlothBaby::ride();`).
      if (found.length === before && (kinds.has("binding") || kinds.has("fn")))
        add(index.bindings.get(last) ?? index.bindings.get(name), 0);
    }
    if (libraries.length) return found;
  }
  for (const [position, index] of indexes.entries()) {
    const unit = index.units.get(here);
    if (unit && position === 0 && !qualifier) own(unit, 0);
    if (kinds.has("binding") || kinds.has("fn")) add(index.bindings.get(name), 1);
    if (kinds.has("run")) add(index.runs.get(name), 1);
    if (kinds.has("struct")) add(index.structs.get(name), 1);
    if (kinds.has("event")) add(index.events.get(name), 1);
    if (kinds.has("enum")) add(index.enums.get(name), 1);
    if (kinds.has("const")) add(index.consts.get(name), 1);
    for (const list of ["failure", "refusal", "use"] as const)
      if (kinds.has(list)) add(index[list].get(name), 1);
    if (kinds.has("value"))
      for (const [enumName, decl] of index.enums) {
        const namespace = enumName.includes("::")
          ? enumName.slice(0, enumName.lastIndexOf("::"))
          : "";
        // `Water::High` of `enum Water::Level`; `Action::Mate`, `Attribute::Flushed` of the catalogs;
        // a bare value of an engine namespace's enum where a parameter's type says which.
        if (qualifier && qualifier !== namespace && qualifier !== enumName) continue;
        add(decl.values.get(last), qualifier || !namespace ? 1 : 2);
      }
    for (const [unitName, other] of index.units) {
      if (unitName === here && position === 0) continue;
      if (!qualifier) own(other, 2);
      if (kinds.has("unit") && unitName === name) add(other, 3);
    }
  }
  return found;
}

const enumNamed = (key: string, type: string) => key === type || key.endsWith(`::${type}`);

/** The enum a value at `index` must be of, where the code says: an argument's, a field's, a type's. */
function expectedEnum(r: Resolution, index: number): string | undefined {
  const { code } = r;
  const previous = code[index - 1];
  const before = code[index - 2];
  if (
    (isWord(previous, "request") && isWord(before, "on")) ||
    ((isWord(previous, "availability") || isWord(previous, "exact")) &&
      isWord(before, "refusal")) ||
    (isOp(previous, "(") && isWord(before, "perform"))
  )
    return "Action";
  if (isOp(code[index + 1], ":")) {
    const open = enclosing(code, index);
    if (open > 0 && isWord(code[open - 1], "requests")) return "Action";
  }
  const typeOfMember = (at: number) => {
    const [found] = resolveMember(r, at);
    return (found?.site as Partial<MemberSite> | undefined)?.type;
  };
  if (isOp(previous, "=") && before?.kind === "name") {
    // `T name = X;` and `o.field = X;`, `.field = X` in a literal or a call.
    if (isOp(code[index - 3], ".")) return typeOfMember(index - 2);
    if (code[index - 3]?.kind === "name") return code[index - 3]!.text;
  }
  if ((isOp(previous, "==") || isOp(previous, "!=")) && before?.kind === "name") {
    // The right of a comparison takes the left's type: `request.action == Mate`.
    if (isOp(code[index - 3], ".")) {
      const head = code[index - 4];
      if (
        before.text === "action" &&
        (isWord(head, "request") ||
          r.variables.types.get(r.variables.uses.get(head!)!) === "request")
      )
        return "Action";
      return typeOfMember(index - 2);
    }
    const declaration = r.variables.uses.get(before);
    return declaration ? r.variables.types.get(declaration) : undefined;
  }
  const open = enclosing(code, index);
  if (
    open > 0 &&
    isOp(code[open], "(") &&
    (isOp(code[index + 1], ",") || isOp(code[index + 1], ")"))
  ) {
    const position = argumentStarts(code, open).indexOf(index);
    const params = position < 0 ? undefined : calleeMembers(r, open);
    return params ? [...params.values()][position]?.type : undefined;
  }
  return undefined;
}

/** The token before `index` that opens the bracket `index` stands in, or -1. */
function enclosing(code: readonly BehaviourLexToken[], index: number) {
  let depth = 0;
  for (let i = index - 1; i >= 0; i--) {
    const token = code[i]!;
    if (isOp(token, ")") || isOp(token, "}") || isOp(token, "]")) depth++;
    else if (isOp(token, "(") || isOp(token, "{") || isOp(token, "[")) {
      if (depth === 0) return i;
      depth--;
    } else if (depth === 0 && isOp(token, ";")) return -1;
  }
  return -1;
}

/** The top-level arguments of the call whose `(` is at `open`: each its first token's index. */
function argumentStarts(code: readonly BehaviourLexToken[], open: number) {
  const starts = [open + 1];
  const close = closing(code, open);
  let depth = 0;
  for (let i = open + 1; i < close; i++) {
    const token = code[i]!;
    if (isOp(token, "(") || isOp(token, "{") || isOp(token, "[")) depth++;
    else if (isOp(token, ")") || isOp(token, "}") || isOp(token, "]")) depth--;
    else if (depth === 0 && isOp(token, ",")) starts.push(i + 1);
  }
  return starts;
}

interface Resolution {
  code: readonly BehaviourLexToken[];
  variables: BehaviourVariables;
  /** The clicked unit. */
  here: string;
  indexes: readonly BehaviourIndex[];
}

/** The members of what a callee names: a fn's, a binding's, a state's or a run mode's parameters. */
function calleeMembers(r: Resolution, open: number): Map<string, MemberSite> | undefined {
  const { code } = r;
  const callee = code[open - 1];
  if (callee?.kind !== "name") return undefined;
  if (callee.text === "send") {
    // `send(to, E, .field = e)`: the event's fields.
    const event = code[argumentStarts(code, open)[1] ?? -1];
    if (event?.kind !== "name") return undefined;
    for (const index of r.indexes) {
      const decl = index.events.get(event.text);
      if (decl) return decl.fields;
    }
    return undefined;
  }
  if (isOp(code[open - 2], ".")) {
    const run = runOf(r, open - 3);
    return run?.modes.get(callee.text)?.params;
  }
  // `await S(...)` a state first, else a fn, a binding or a struct first (as the callee resolves).
  const awaited = isWord(code[open - 2], "await");
  for (const kinds of awaited
    ? [new Set<Kind>(["state"]), new Set<Kind>(["fn", "binding", "struct"])]
    : [new Set<Kind>(["fn", "binding", "struct"]), new Set<Kind>(["state"])])
    for (const { site } of best(lookup(callee.text, r.here, r.indexes, kinds))) {
      const params = (site as Partial<CallableSite>).params ?? (site as Partial<FieldsSite>).fields;
      if (params) return params;
    }
  return undefined;
}

/** The run a name before `.` drives: `walk.move_to(x)`, `climb.done()`. */
function runOf(r: Resolution, index: number): RunSite | undefined {
  const token = r.code[index];
  if (token?.kind !== "name" || r.variables.uses.has(token)) return undefined;
  for (const decl of r.indexes) {
    const run = decl.runs.get(token.text);
    if (run) return run;
  }
  return undefined;
}

/**
 * The members the value before a `.` at `dot` has: `p.` and `o.` the unit's params and memory, a
 * variable's or a field's declared type, a call's result, a run's modes and fields.
 */
function membersBefore(r: Resolution, dot: number, depth = 0): Map<string, MemberSite> | undefined {
  const { code } = r;
  const head = code[dot - 1];
  if (!head || depth > 32) return undefined;
  if (isOp(head, ")")) {
    // `walk_plan(who).at`: the callee's result.
    let depth = 0;
    let open = dot - 1;
    for (; open >= 0; open--) {
      if (isOp(code[open], ")")) depth++;
      else if (isOp(code[open], "(") && --depth === 0) break;
    }
    const callee = code[open - 1];
    if (callee?.kind !== "name") return undefined;
    // A struct's constructor `Pair(.x = 1).x` gives the struct.
    const kinds = new Set<Kind>(["fn", "binding", "struct"]);
    for (const { site } of best(lookup(callee.text, r.here, r.indexes, kinds))) {
      const returns = (site as Partial<CallableSite>).returns;
      if (returns) return typeMembers(returns, r.indexes);
      const fields = (site as Partial<FieldsSite>).fields;
      if (fields && !(site as Partial<CallableSite>).params) return fields;
    }
    return undefined;
  }
  if (head.kind !== "name") return undefined;
  if (isOp(code[dot - 2], ".")) {
    const outer = membersBefore(r, dot - 2, depth + 1);
    const field = outer?.get(head.text);
    if (field) return typeMembers(field.type, r.indexes);
    const run = runOf(r, dot - 3);
    const runField = run?.fields.get(head.text);
    return runField ? typeMembers(runField.type, r.indexes) : undefined;
  }
  const declaration = r.variables.uses.get(head);
  if (declaration && r.variables.types.has(declaration))
    return typeMembers(r.variables.types.get(declaration)!, r.indexes);
  if (head.text === "p" || head.text === "o") {
    const unit = r.indexes[0]?.units.get(r.here);
    return unit ? (head.text === "p" ? unit.params : unit.memory) : undefined;
  }
  return undefined;
}

/**
 * A designator's container: `{ .a.b = e }` in `Lib::Params name = { ... }` or `(T){ ... }`, and
 * `f(x, .name = e)`, a call's named argument. `dot` is the designator's first `.`.
 */
function designatorMembers(r: Resolution, dot: number): Map<string, MemberSite> | undefined {
  const { code } = r;
  const open = enclosing(code, dot);
  if (open < 0) return undefined;
  if (isOp(code[open], "(")) return calleeMembers(r, open);
  if (!isOp(code[open], "{")) return undefined;
  if (isOp(code[open - 1], ")")) {
    // `(T){ .field = e }`.
    const type = code[open - 2];
    return type?.kind === "name" ? typeMembers(type.text, r.indexes) : undefined;
  }
  if (isOp(code[open - 1], "=") && code[open - 3]?.kind === "name") {
    // A params entry `Lib::Params name = { ... }`, or a local `T name = { ... }`.
    return typeMembers(code[open - 3]!.text, r.indexes);
  }
  return undefined;
}

/** What a name after a `.` names: a field, a run's mode or field, or a designator's field. */
function resolveMember(r: Resolution, index: number): Found[] {
  const { code } = r;
  const name = code[index]!.text;
  // The path `.a.b` back to its first `.`.
  let first = index - 1;
  while (isOp(code[first - 2], ".") && code[first - 1]?.kind === "name") first -= 2;
  const before = code[first - 1];
  const designator = !before || isOp(before, ",") || isOp(before, "(") || isOp(before, "{");
  let members: Map<string, MemberSite> | undefined;
  if (designator) {
    members = designatorMembers(r, first);
    for (let i = first + 1; i < index && members; i += 2)
      members = typeMembers(members.get(code[i]!.text)?.type ?? "", r.indexes);
  } else {
    const run = runOf(r, index - 2);
    if (run) {
      // `walk.step()` a mode, `walk.step` a field, where a run has both. A run that keeps its
      // target reads `target` and `target_at` by its `keeps_target` (check.py's run_target).
      const mode = run.modes.get(name);
      const field = run.fields.get(name);
      const kept = name === "target" || name === "target_at" ? run.keepsTarget : undefined;
      const site = isOp(code[index + 1], "(") ? (mode ?? field) : (kept ?? field ?? mode);
      return site ? [{ site, rank: 0 }] : [];
    }
    members = membersBefore(r, index - 1);
  }
  const site = members?.get(name);
  return site ? [{ site, rank: 0 }] : [];
}

/** The kinds a name may be where it stands: `fail F`, `on event E`, `on request A` and the like. */
function kindsAt(code: readonly BehaviourLexToken[], index: number): ReadonlySet<Kind> {
  const one = (...kinds: Kind[]) => new Set<Kind>(kinds);
  const previous = code[index - 1];
  const before = code[index - 2];
  if (isWord(previous, "fail")) return one("failure");
  if (isWord(previous, "refuse")) return one("refusal");
  if (isWord(previous, "transition") || isWord(previous, "accept")) return one("state");
  if (isWord(previous, "state") && isWord(before, "initial")) return one("state");
  // Handlers and checks name an action of the catalog.
  if (
    (isWord(previous, "request") && isWord(before, "on")) ||
    ((isWord(previous, "availability") || isWord(previous, "exact")) && isWord(before, "refusal"))
  )
    return one("value");
  if (isWord(previous, "event") && isWord(before, "on")) return one("event");
  if (isOp(previous, "(")) {
    if (isWord(before, "failed") && isWord(code[index - 3], "on")) return one("run");
    if (isWord(before, "event") || isWord(before, "discard")) return one("event");
    if (isWord(before, "perform")) return one("value");
  }
  // `requests(Mate: wait, ...)`.
  if (isOp(code[index + 1], ":")) {
    const open = enclosing(code, index);
    if (open > 0 && isWord(code[open - 1], "requests")) return one("value");
  }
  if (isWord(previous, "use") && isOp(code[index + 1], ";")) return one("use");
  // `library Name requires(a, b)`: the runs it drives.
  const open = enclosing(code, index);
  if (open > 0 && isWord(code[open - 1], "requires")) return one("run");
  // A declaration's type: `Pong m`, `Lib::Params name`, `list<Lib::Kind, 4> xs`.
  const next = code[index + 1];
  const after = code[index + 2];
  if (
    next?.kind === "name" ||
    // `tick? next_try;`, not `c ? a : b`.
    (isOp(next, "?") &&
      after?.kind === "name" &&
      [";", "=", ",", ")"].some((text) => isOp(code[index + 3], text))) ||
    // `list<T, 4>` and `range<T>`, not `1 < limit`.
    (isOp(previous, "<") && (isWord(before, "list") || isWord(before, "range"))) ||
    // A compound literal `(T){ .field = e }`.
    (isOp(previous, "(") && isOp(next, ")") && isOp(after, "{"))
  )
    return TYPE;
  // `send(to, E, ...)`: the event.
  if (open > 0 && isWord(code[open - 1], "send") && argumentStarts(code, open)[1] === index)
    return one("event");
  return EXPRESSION;
}

function best(found: readonly Found[]): Found[] {
  if (!found.length) return [];
  const rank = Math.min(...found.map((entry) => entry.rank));
  return found.filter((entry) => entry.rank === rank);
}

/**
 * The name a click at `offset` follows: in `Lib::name`, a click on `Lib` names the library
 * (`unit`) and a click on `name` names `name` qualified by `Lib`. A click on an include's path
 * names the file.
 */
function behaviourSymbolAt(
  source: string,
  offset: number,
): {
  name: string;
  qualifier: string;
  unit?: boolean;
  include?: string;
  variable?: BehaviourLexToken;
} | null {
  const lexed = codeOf(source);
  const index = lexed.findIndex((entry) => entry.start <= offset && offset < entry.end);
  const token = lexed[index];
  if (!token) return null;
  if (token.kind === "str") {
    return isIncludePath(lexed, index)
      ? { name: "", qualifier: "", include: includePath(token) }
      : null;
  }
  if (token.kind !== "name") return null;
  const variable = isFlatBehaviour(source) ? undefined : behaviourVariables(lexed).uses.get(token);
  if (variable) return { name: token.text, qualifier: "", variable };
  const parts = token.text.split("::");
  let partStart = token.start;
  for (let i = 0; i < parts.length; i++) {
    const last = i === parts.length - 1;
    // A qualifier's `::` belongs to the qualifier.
    const partEnd = partStart + parts[i]!.length + (last ? 0 : 2);
    if (offset < partEnd || last) {
      const qualifier = parts.slice(0, i).join("::");
      if (!last) return { name: parts[i]!, qualifier, unit: true };
      return { name: parts[i]!, qualifier };
    }
    partStart = partEnd;
  }
  return null;
}

/** The unit (behaviour or library) whose braces contain `offset`. */
function unitAt(source: string, offset: number) {
  const all = codeOf(source);
  const end = all.findIndex((token) => token.start >= offset);
  const code = end < 0 ? all : all.slice(0, end);
  let unit = "";
  walkScopes(code, (_i, _statement, scope) => {
    unit = scope?.unit ?? "";
  });
  return unit;
}

/**
 * Definitions of the symbol at `offset` among `files` (the source first, then what it includes),
 * resolved as the compiler resolves it: the clicked unit's own names first, then the bindings, then
 * any other unit's.
 */
export function resolveBehaviourDefinitions(
  files: readonly BehaviourFile[],
  offset: number,
): Array<{ path: string; line: number }> {
  return rankBehaviourDefinitions(files, offset).definitions;
}

/**
 * A state tree entry names a state as `transition` would where it is called (check.py's
 * resolve_state): `Lib::S` the library's, `S` its scope's, a root or a local state's child the
 * file's own unit's (the first one after the tree).
 */
function rankTreeEntry(
  files: readonly BehaviourFile[],
  entry: BehaviourTreeEntry,
): BehaviourRanked {
  const split = entry.name.lastIndexOf("::");
  let unit = split < 0 ? entry.scope : entry.name.slice(0, split);
  if (!unit) {
    const code = codeOf(files[0]!.contents);
    const at = code.findIndex(
      (token, i) =>
        token.start > entry.end &&
        (isWord(token, "behaviour") || isWord(token, "library")) &&
        code[i + 1]?.kind === "name" &&
        isOp(code[i + 2], "{"),
    );
    unit = at < 0 ? "" : code[at + 1]!.text;
  }
  const name = split < 0 ? entry.name : entry.name.slice(split + 2);
  const definitions = files.flatMap((file) => {
    const state = indexOf(file).units.get(unit)?.states.get(name);
    return state ? [{ path: state.path, line: state.line }] : [];
  });
  return definitions.length
    ? { definitions, rank: 0, settled: true }
    : { definitions, rank: Infinity, settled: false };
}

interface BehaviourRanked {
  definitions: Array<{ path: string; line: number }>;
  /** A sound's name (a `sound` argument): its files are in the sound list, assets/external.txt. */
  sound?: string;
  /** An input's engine module (`input { Life from sim_behaviour_rt }`): a C file of src/. */
  module?: string;
  /** 0 the clicked unit's own or a qualified name's, 1 a binding, 2 another unit's, 4 a fallback. */
  rank: number;
  /** Nothing an included file holds can change it: a variable, the clicked unit's own state or
   * fn, a qualified name, a field, the include. A value or a type may be a binding's instead. */
  settled: boolean;
}

/** As `resolveBehaviourDefinitions`, with the rank of what was found and whether it is settled. */
export function rankBehaviourDefinitions(
  files: readonly BehaviourFile[],
  offset: number,
): BehaviourRanked {
  const none = { definitions: [], rank: Number.POSITIVE_INFINITY, settled: false };
  const source = files[0];
  if (!source) return none;
  const tree = isFlatBehaviour(source.contents)
    ? undefined
    : behaviourStateTree(source.contents).find(
        (entry) => entry.start <= offset && offset < entry.end,
      );
  if (tree) return rankTreeEntry(files, tree);
  const symbol = behaviourSymbolAt(source.contents, offset);
  if (!symbol) return none;
  if (symbol.include !== undefined) {
    const path = joinBehaviourPath(source.path, symbol.include);
    return files.some((file) => file.path === path)
      ? { definitions: [{ path, line: 1 }], rank: 0, settled: true }
      : none;
  }
  if (symbol.variable)
    return {
      definitions: [{ path: source.path, line: symbol.variable.line }],
      rank: 0,
      settled: true,
    };
  if (isFlatBehaviour(source.contents)) return rankFlatDefinitions(files, symbol);
  const code = codeOf(source.contents);
  const index = code.findIndex((token) => token.start <= offset && offset < token.end);
  const r: Resolution = {
    code,
    variables: behaviourVariables(code),
    here: unitAt(source.contents, offset + 1),
    indexes: files.map(indexOf),
  };
  const qualified = symbol.qualifier ? `${symbol.qualifier}::${symbol.name}` : symbol.name;
  const token = code[index]!;
  const local = r.indexes[0]!;
  const self = { definitions: [{ path: source.path, line: token.line }], rank: 0, settled: true };
  const module = local.modules.get(token.start);
  if (module) return { definitions: [], rank: 0, settled: true, module };
  // `wakes push(host.Life)`: the condition's parameter, then an input of the program's.
  const open = enclosing(code, index);
  if (open > 0 && isWakePush(code, open) && !symbol.unit) {
    if (!isOp(code[index - 1], ".")) return pushParameter(code, open, token, source.path);
    return rankSites(r.indexes.flatMap((decl) => [decl.input.get(token.text) ?? []].flat()));
  }
  // A declaration opens itself: a binding's parameter, a field, a listed name, a unit's block.
  if (local.declared.has(token.start) && !symbol.unit) return self;
  if (unitBlockAt(code, index, local.units.get(r.here))) return self;
  let found: Found[];
  let settles = true;
  if (symbol.unit) {
    found = r.indexes.flatMap((decl) => {
      const unit = decl.units.get(symbol.name);
      return unit ? [{ site: unit, rank: 0 }] : [];
    });
    // `Water::Phase`: no unit, the namespace of an engine enum (`enum Water::Phase { ... }`).
    // `Attribute::Poop`: an enum of its own name, the catalogs.
    const namespace = `${qualified}::`;
    if (!found.length)
      found = r.indexes.flatMap((decl) =>
        [...decl.enums].flatMap(([name, site]) =>
          name === qualified || name.startsWith(namespace) ? [{ site, rank: 1 }] : [],
        ),
      );
  } else if (isOp(code[index - 1], ".")) {
    found = resolveMember(r, index);
  } else if (code[index]!.text === "p" || code[index]!.text === "o") {
    const unit = r.indexes[0]?.units.get(r.here);
    const block = code[index]!.text === "p" ? unit?.paramsBlock : unit?.memoryBlock;
    found = block && isOp(code[index + 1], ".") ? [{ site: block, rank: 0 }] : [];
  } else {
    const kinds = kindsAt(code, index);
    const enumName = kinds.has("value") ? expectedEnum(r, index) : undefined;
    // A name where a `sound` goes is a sound of the catalog, never a value (check.py's sound_key).
    if (enumName === "sound" && !symbol.qualifier)
      return { definitions: [], rank: 0, settled: true, sound: symbol.name };
    // A value's enum and a type may come from an include (an argument's type, a bindings enum).
    settles = !kinds.has("value") && !kinds.has("enum");
    const called = isOp(code[index + 1], "(");
    if (kinds === EXPRESSION && called) {
      // `f(...)` calls a fn or a binding and `await S(...)` a state, or waits on a condition
      // (check.py's call and resolve_awaits), where a library has both of one name.
      const awaited = isWord(code[index - 1], "await");
      settles = true;
      const first = new Set<Kind>(awaited ? ["state"] : ["fn", "binding", "struct"]);
      const then = new Set<Kind>(awaited ? ["fn", "binding"] : ["state"]);
      found = lookup(qualified, r.here, r.indexes, first);
      if (!found.length)
        found = lookup(qualified, r.here, r.indexes, then).map((entry) => ({
          ...entry,
          rank: entry.rank + 4,
        }));
    } else if (kinds === EXPRESSION) {
      // A name that is not called is a value: an enum's (by the parameter's or the operand's
      // type in check.py), a const, a refusal. Only a request helper's argument names a state,
      // and only where nothing else answers to the name, so never with certainty.
      found = lookup(qualified, r.here, r.indexes, VALUE, enumName);
      if (!found.length)
        found = lookup(qualified, r.here, r.indexes, new Set<Kind>(["state"])).map((entry) => ({
          ...entry,
          rank: entry.rank + 4,
        }));
    } else found = lookup(qualified, r.here, r.indexes, kinds, enumName);
  }
  const ranked = best(found);
  if (!ranked.length) return none;
  const seen = new Set<string>();
  const definitions = ranked.flatMap(({ site }) => {
    const key = `${site.path}:${site.line}`;
    if (seen.has(key)) return [];
    seen.add(key);
    return [{ path: site.path, line: site.line }];
  });
  return { definitions, rank: ranked[0]!.rank, settled: settles && ranked[0]!.rank === 0 };
}

/** The sites found, deduplicated, as one rank-0 answer. */
function rankSites(sites: readonly BehaviourSite[]): BehaviourRanked {
  const seen = new Set<string>();
  const definitions = sites.flatMap((site) => {
    const key = `${site.path}:${site.line}`;
    if (seen.has(key)) return [];
    seen.add(key);
    return [{ path: site.path, line: site.line }];
  });
  return definitions.length
    ? { definitions, rank: 0, settled: true }
    : { definitions, rank: Number.POSITIVE_INFINITY, settled: false };
}

/** Whether the `(` at `open` is a condition's `wakes push(`, not a list's `xs.push(`. */
function isWakePush(code: readonly BehaviourLexToken[], open: number) {
  if (!isWord(code[open - 1], "push") || isOp(code[open - 2], ".")) return false;
  for (let i = open - 2; i >= 0 && !isOp(code[i], ";") && !isOp(code[i], "{"); i--)
    if (isWord(code[i], "wakes")) return true;
  return false;
}

/** `who` in `condition c(entity who) wakes push(who.Life)`: the condition's parameter. */
function pushParameter(
  code: readonly BehaviourLexToken[],
  push: number,
  token: BehaviourLexToken,
  path: string,
): BehaviourRanked {
  let start = push;
  while (start > 0 && !["{", "}", ";"].some((text) => isOp(code[start - 1], text))) start--;
  const open = code.findIndex((entry, i) => i >= start && isOp(entry, "("));
  const entry = parameterList(code, open).find(({ name }) => name.text === token.text);
  return entry
    ? { definitions: [{ path, line: entry.name.line }], rank: 0, settled: true }
    : { definitions: [], rank: Number.POSITIVE_INFINITY, settled: false };
}

/** The flat form's activities, steps and labels, by name. */
function rankFlatDefinitions(
  files: readonly BehaviourFile[],
  symbol: { name: string },
): BehaviourRanked {
  const definitions = files.flatMap((file) =>
    behaviourDefinitions(file.contents)
      .filter((site) => site.name === symbol.name)
      .map((site) => ({ path: file.path, line: site.line })),
  );
  return definitions.length
    ? { definitions, rank: 0, settled: true }
    : { definitions: [], rank: Number.POSITIVE_INFINITY, settled: false };
}

/** `#include "../engine.beh"` relative to the including file, normalized. */
export function joinBehaviourPath(from: string, include: string): string {
  const parts = from.split("/").slice(0, -1);
  for (const part of include.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") {
      if (parts.length && parts[parts.length - 1] !== "..") parts.pop();
      else parts.push("..");
    } else parts.push(part);
  }
  return parts.join("/");
}

export type BehaviourRevisionSemantics = ReturnType<typeof createBehaviourRevisionSemantics>;

// Native code: the C function the engine implements a binding with.

/** The C spelling of a .beh name (tools/behc/behtypes.py's snake). */
function snake(name: string): string {
  return name
    .replaceAll("::", "_")
    .replace(/(?<=[a-z0-9])(?=[A-Z])/g, "_")
    .replace(/(?<=[A-Z])(?=[A-Z][a-z])/g, "_")
    .toLowerCase();
}

/** A .beh file's stem as the build names its C (tools/beh_layout.py's stem): `capybara_baby`. */
export function behaviourStem(fileName: string): string {
  return snake(fileName.replace(/\.[^.]*$/, ""));
}

/**
 * The C function behind the binding declaration at `offset` (tools/behc/emit_c.py's
 * binding_symbol): `beh_<name>` for behaviours/engine.beh's, `beh_<file>_<name>` for another
 * file's, `cond_<name>` for a condition, `solve_<solver>` for its solvers and `<run type>_<mode>`
 * for a run's mode or field. Only a declaration's own name crosses over, as an API's does.
 */
export function behaviourNativeSymbol(source: { path: string; contents: string }, offset: number) {
  if (isFlatBehaviour(source.contents)) return null;
  const code = codeOf(source.contents);
  const at = code.findIndex((token) => token.start <= offset && offset < token.end);
  if (code[at]?.kind !== "name") return null;
  const stem = behaviourStem(source.path.split("/").at(-1)!);
  const scope = /(?:^|\/)behaviours\/engine\.beh$/.test(source.path) ? "" : `${stem}_`;
  const symbol = (name: string) => `beh_${scope}${name}`;
  let found: string | null = null;
  walkScopes(code, (i, statement, current) => {
    if (i !== at || !current?.bindings) return;
    const first = code[statement];
    const name = code[i]!.text;
    if (current.kind === "bindings") {
      // `query T f(...)`, `effect level T f(...)`, `condition c(...) wakes solve(A, B)`.
      const open = code.findIndex((token, j) => j >= statement && isOp(token, "("));
      const declared = open === i + 1;
      if (declared && (isWord(first, "query") || isWord(first, "effect")))
        found = symbol(snake(name));
      else if (declared && isWord(first, "condition")) found = symbol(`cond_${snake(name)}`);
      else if (isWord(first, "condition") && isWord(code[enclosing(code, i) - 1], "solve"))
        found = symbol(`solve_${snake(name)}`);
      return;
    }
    // `router { handle, exact };`: the glue the program's C defines (check.py's declare_router).
    const header = current.header;
    if (isWord(header[0], "router") && header.length === 1) {
      found = `beh_${stem}_route_${name}`;
      return;
    }
    // `run GroundMovement walk { idle void stop(); int gap; const pos at; }`.
    if (current.kind === "block" && isWord(header[0], "run") && header[1]?.kind === "name") {
      const mode = isOp(code[i + 1], "(") && isWord(code[i - 1], "void");
      const field = isOp(code[i + 1], ";") && i > statement && !isWord(first, "movement");
      if (mode || field) found = symbol(`${snake(header[1].text)}_${snake(name)}`);
    }
  });
  // Set in the walk's callback, which narrowing does not see.
  return found as string | null;
}

// Outline: what a file declares, for a reader to jump to.

export type BehaviourOutlineKind =
  | "behaviour"
  | "library"
  | "params"
  | "memory"
  | "param"
  | "field"
  | "state"
  | "fn"
  | "enum"
  | "binding"
  | "run"
  | "run mode"
  | "struct"
  | "event"
  | "const";

export interface BehaviourOutlineEntry {
  name: string;
  kind: BehaviourOutlineKind;
  /** 1-based line of its name. */
  line: number;
  /** 0 for a unit and a file's bindings, 1 for what a unit or run holds, 2 for a block's fields. */
  depth: number;
}

/**
 * A file's outline, by line: each unit (its params and memory with their fields, its states,
 * fns and enums) and the bindings (queries, effects, conditions, runs and their modes,
 * structs, events, enums and constants).
 */
export function behaviourOutline(path: string, source: string): BehaviourOutlineEntry[] {
  if (isFlatBehaviour(source)) return [];
  const index = behaviourIndex(path, source);
  const code = codeOf(source);
  const entries: BehaviourOutlineEntry[] = [];
  const add = (name: string, kind: BehaviourOutlineKind, line: number, depth: number) =>
    entries.push({ name, kind, line, depth });
  for (const [name, unit] of index.units) {
    add(name, isWord(unitWord(code, unit), "library") ? "library" : "behaviour", unit.line, 0);
    if (unit.paramsBlock) add("params", "params", unit.paramsBlock.line, 1);
    for (const [field, site] of unit.params) add(field, "param", site.line, 2);
    if (unit.memoryBlock) add("memory", "memory", unit.memoryBlock.line, 1);
    for (const [field, site] of unit.memory) add(field, "field", site.line, 2);
    for (const [state, site] of unit.states) add(state, "state", site.line, 1);
    for (const [fn, site] of unit.fns) add(fn, "fn", site.line, 1);
    for (const [name, site] of unit.enums) add(name, "enum", site.line, 1);
  }
  for (const [name, site] of index.bindings) add(name, "binding", site.line, 0);
  for (const [name, run] of index.runs) {
    add(name, "run", run.line, 0);
    for (const [mode, site] of run.modes) add(mode, "run mode", site.line, 1);
  }
  for (const [name, site] of index.structs) add(name, "struct", site.line, 0);
  for (const [name, site] of index.events) add(name, "event", site.line, 0);
  for (const [name, site] of index.enums) add(name, "enum", site.line, 0);
  for (const [name, site] of index.consts) add(name, "const", site.line, 0);
  // A unit's members sit inside it, so its line order nests them under it.
  return entries.sort((a, b) => a.line - b.line);
}

// Uses: from a library's state or fn back to where programs call it.

/**
 * The library state or fn whose declaration's name is at `offset`: `state WalkToMate(` or
 * `bool due()` in `library Mating { }`. Null elsewhere.
 */
export function behaviourLibraryDeclaration(
  source: string,
  offset: number,
): { unit: string; name: string; line: number } | null {
  if (isFlatBehaviour(source)) return null;
  const code = codeOf(source);
  const at = code.findIndex((token) => token.start <= offset && offset < token.end);
  const token = code[at];
  if (token?.kind !== "name" || !isOp(code[at + 1], "(")) return null;
  let found: { unit: string; name: string; line: number } | null = null;
  walkScopes(
    code,
    () => {},
    (header, kind, scope) => {
      if (found || (kind !== "state" && kind !== "fn") || isHandlerHeader(header)) return;
      if (!header.includes(token) || header[header.indexOf(token) + 1] !== code[at + 1]) return;
      const unit = scope.parent;
      if (unit?.kind === "unit" && isWord(unit.header[0], "library"))
        found = { unit: scope.unit, name: token.text, line: token.line };
    },
  );
  return found;
}

/**
 * The name declared at `offset`, for find references: its bare name (`Params` and `Object` for
 * a unit's `params {` and `memory {`), its line, its unit, and whether only its own file can
 * name it (a variable, a state's parameter). Null when `offset` is no declaration's name.
 */
export function behaviourDeclarationAt(
  path: string,
  source: string,
  offset: number,
): { name: string; line: number; start: number; unit: string; local: boolean } | null {
  if (isFlatBehaviour(source)) return null;
  const code = codeOf(source);
  const at = code.findIndex((entry) => entry.start <= offset && offset < entry.end);
  const token = code[at];
  if (token?.kind !== "name") return null;
  const name = token.text.split("::").at(-1)!;
  const start = token.end - name.length;
  if (offset < start) return null;
  const unit = unitAt(source, token.start + 1);
  const index = behaviourIndex(path, source);
  const site = index.units.get(unit);
  const found = (bare: string, local: boolean) => ({
    name: bare,
    line: token.line,
    start,
    unit,
    local,
  });
  // `params {` and `memory {`: the unit's `Lib::Params` and `Lib::Object`.
  if (unitBlockAt(code, at, site)) return found(BLOCK_TYPES[name]!, false);
  // A unit's params and memory fields are named by other files (`Lib::Params x = { .f = 1 }`),
  // and a library callable's parameters by its callers (`Lib::f(.reach = 3)`).
  const library = site !== undefined && isWord(unitWord(code, site), "library");
  const callables = library ? [...site.states.values(), ...site.fns.values()] : [];
  const named = [
    site?.params.get(name),
    site?.memory.get(name),
    ...callables.map((callable) => callable.params.get(name)),
  ].some((member) => member?.line === token.line);
  if (behaviourVariables(code).uses.get(token) === token) return found(name, !named);
  if (index.declared.has(token.start)) return found(name, false);
  return null;
}

/** `params {` and `memory {` of a unit: the names its includers give them. */
const BLOCK_TYPES: Record<string, string> = { params: "Params", memory: "Object" };

/** Whether `code[at]` is the word of a unit's own `params {` or `memory {` block. */
function unitBlockAt(
  code: readonly BehaviourLexToken[],
  at: number,
  site: UnitSite | undefined,
): boolean {
  const token = code[at];
  if (!site || !token || !Object.hasOwn(BLOCK_TYPES, token.text)) return false;
  const block = token.text === "params" ? site.paramsBlock : site.memoryBlock;
  return block?.line === token.line && isOp(code[at + 1], "{");
}

/** The word that opens a unit (`behaviour` or `library`), before its name, on any line. */
function unitWord(code: readonly BehaviourLexToken[], site: BehaviourSite) {
  const at = code.findIndex(
    (token, i) =>
      token.line === site.line &&
      i > 0 &&
      (isWord(code[i - 1], "behaviour") || isWord(code[i - 1], "library")),
  );
  return at > 0 ? code[at - 1] : undefined;
}

/**
 * Where a source names `name`, as a click would follow it: each token `name`, each part of
 * `Lib::name` or `name::Value` that is the name, and each State tree entry of the name, by offset.
 */
export function behaviourNameOccurrences(source: string, name: string): number[] {
  if (isFlatBehaviour(source)) return [];
  const offsets = codeOf(source).flatMap((token) => {
    if (token.kind !== "name" || !token.text.includes(name)) return [];
    // Each part of `Lib::name` or `Enum::Value`, its qualifier too.
    const found: number[] = [];
    let at = token.start;
    for (const part of token.text.split("::")) {
      if (part === name) found.push(at);
      at += part.length + 2;
    }
    return found;
  });
  for (const entry of behaviourStateTree(source))
    if (entry.name === name || entry.name.endsWith(`::${name}`)) offsets.push(entry.start); // An entry is one link, `Lib::S` and all.
  return offsets.sort((a, b) => a - b);
}
