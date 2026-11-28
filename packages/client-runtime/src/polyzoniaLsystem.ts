/**
 * Polyzonia L-system JSON (data/lsystems in a polyzonia-rewrite checkout): what the L-system view
 * shows and edits. Growth is never computed here: the view asks the checkout's own
 * `./dev plant render` (the server's polyzonia.plantRender). This module reads the file's rule
 * texts and preview defaults, and saves edited rules in place (polyzoniaMeshSource.ts).
 */
import { writeMeshSource, type MeshSource, type MeshValueEdit } from "./polyzoniaMeshSource.ts";

export interface PolyzoniaLsystem {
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

/** Null when the text is not an L-system: an object whose `ruleContexts` each hold a `rule` text. */
export function parsePolyzoniaLsystem(path: string, text: string): PolyzoniaLsystem | null {
  if (!isPolyzoniaLsystemPath(path)) return null;
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const contexts = record.ruleContexts;
  if (!Array.isArray(contexts) || contexts.length === 0) return null;
  const rules: string[] = [];
  for (const context of contexts) {
    const rule = (context as { rule?: unknown } | null)?.rule;
    if (typeof rule !== "string") return null;
    rules.push(rule);
  }
  return {
    rules,
    previewSeed: wholeNumber(record.previewSeed),
    previewGeneration: wholeNumber(record.previewGeneration),
    maxGeneration: wholeNumber(record.maxGeneration),
  };
}

/** `base` with these rules, or `base` itself when they are its own, so an edit typed back is none. */
export function withLsystemRules(
  base: PolyzoniaLsystem,
  current: PolyzoniaLsystem,
  index: number,
  rule: string,
): PolyzoniaLsystem {
  const rules = current.rules.map((item, i) => (i === index ? rule : item));
  return rules.every((item, i) => item === base.rules[i]) ? base : { ...current, rules };
}

/** The file's new text: `source` with only the edited rules rewritten. */
export function saveLsystemEdits(
  source: MeshSource,
  base: PolyzoniaLsystem,
  edited: PolyzoniaLsystem,
): string {
  const edits: MeshValueEdit[] = [];
  edited.rules.forEach((rule, i) => {
    if (rule !== base.rules[i]) edits.push({ path: ["ruleContexts", i, "rule"], value: rule });
  });
  return writeMeshSource(source, edits);
}
