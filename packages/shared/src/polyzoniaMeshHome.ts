/**
 * Polyzonia: where the rewrite keeps its meshes, all under assets/meshes (its text-formats,
 * section 10). An L-system's branch mesh is split out as `{"inlineFile": "<Plant>/<file>"}`, the
 * file assets/meshes/<Plant>/<file>, and the engine reads it only from there.
 */

/** A split mesh's name as the engine takes it: one folder and a .json file in it, never `..`. */
export function isSplitMeshName(name: string): boolean {
  const parts = name.split("/");
  return (
    parts.length === 2 &&
    parts.every((part) => part !== "" && part !== "." && part !== ".." && !part.includes("\\")) &&
    name.endsWith(".json")
  );
}

const INLINE_FILE = /"inlineFile"\s*:\s*("(?:[^"\\]|\\.)*")/g;

function collect(value: unknown, into: Set<string>) {
  if (Array.isArray(value)) for (const item of value) collect(item, into);
  else if (value && typeof value === "object")
    for (const [key, item] of Object.entries(value)) {
      if (key === "inlineFile" && typeof item === "string") into.add(item);
      else collect(item, into);
    }
}

/**
 * Each split mesh an L-system's text names, as JSON reads it (escapes and all), sorted. A text
 * that is no JSON yet is read loosely, by its `"inlineFile": "..."` entries.
 */
export function splitMeshNames(text: string): string[] {
  const names = new Set<string>();
  try {
    collect(JSON.parse(text), names);
  } catch {
    for (const found of text.matchAll(INLINE_FILE)) {
      try {
        const name: unknown = JSON.parse(found[1]!);
        if (typeof name === "string") names.add(name);
      } catch {
        // A string the text has not finished names nothing yet.
      }
    }
  }
  return [...names].sort();
}
