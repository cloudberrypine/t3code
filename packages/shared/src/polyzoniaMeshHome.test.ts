import { describe, expect, it } from "vite-plus/test";

import { isSplitMeshName, splitMeshNames } from "./polyzoniaMeshHome.ts";

describe("split meshes", () => {
  it("are named by one folder and a .json file in it, never leaving assets/meshes", () => {
    expect(isSplitMeshName("AguajePalm/Leaf.0.json")).toBe(true);
    expect(isSplitMeshName("AguajePalm/Leaf.tip.json")).toBe(true);
    for (const name of [
      "../preview.json",
      "AguajePalm/../Leaf.0.json",
      "./Leaf.0.json",
      "Leaf.0.json",
      "a/b/Leaf.0.json",
      "/abs/Leaf.0.json",
      "AguajePalm\\..\\Leaf.0.json",
      "AguajePalm/Leaf.0.txt",
    ])
      expect(isSplitMeshName(name), name).toBe(false);
  });

  it("are read from the text as JSON reads it, escapes and all, or loosely from a draft", () => {
    const text = JSON.stringify({
      branchTypes: [
        {
          meshes: [
            { mesh: { inlineFile: "B/Leaf.1.json" } },
            { mesh: { inlineFile: "B/Leaf.0.json" } },
          ],
        },
        { leaf: { tipMesh: { inlineFile: "B/Leaf.1.json" } } },
      ],
    });
    expect(splitMeshNames(text)).toEqual(["B/Leaf.0.json", "B/Leaf.1.json"]);
    expect(splitMeshNames('{"mesh": {"inlineFile": "B/\\u004ceaf.0.json"}}')).toEqual([
      "B/Leaf.0.json",
    ]);
    // A draft mid-edit: no JSON yet, its entries still named, an unfinished one not.
    expect(
      splitMeshNames('{"a": {"inlineFile": "B/\\u004ceaf.0.json"}, "b": {"inlineFile": "B/x'),
    ).toEqual(["B/Leaf.0.json"]);
  });
});
