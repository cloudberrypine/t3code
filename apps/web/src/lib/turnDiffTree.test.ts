import { describe, expect, it } from "vite-plus/test";

import { buildTurnDiffTree } from "./turnDiffTree";

describe("buildTurnDiffTree", () => {
  it("builds nested directory nodes with aggregated stats", () => {
    const tree = buildTurnDiffTree([
      { path: "src/index.ts", kind: "modified", additions: 2, deletions: 1 },
      { path: "src/components/Button.tsx", kind: "modified", additions: 4, deletions: 2 },
      { path: "README.md", kind: "modified", additions: 1, deletions: 0 },
    ]);

    expect(tree).toEqual([
      {
        kind: "directory",
        name: "src",
        path: "src",
        stat: { additions: 6, deletions: 3 },
        children: [
          {
            kind: "file",
            name: "components/Button.tsx",
            path: "src/components/Button.tsx",
            stat: { additions: 4, deletions: 2 },
          },
          {
            kind: "file",
            name: "index.ts",
            path: "src/index.ts",
            stat: { additions: 2, deletions: 1 },
          },
        ],
      },
      {
        kind: "file",
        name: "README.md",
        path: "README.md",
        stat: { additions: 1, deletions: 0 },
      },
    ]);
  });

  it("compacts single-child chains into file paths and stops at branch points", () => {
    expect(
      buildTurnDiffTree([
        { path: "src/a/b/first.ts", kind: "modified", additions: 1, deletions: 0 },
        { path: "src/c/d/second.ts", kind: "modified", additions: 2, deletions: 0 },
      ]),
    ).toMatchObject([
      {
        name: "src",
        children: [
          { kind: "file", name: "a/b/first.ts", path: "src/a/b/first.ts" },
          { kind: "file", name: "c/d/second.ts", path: "src/c/d/second.ts" },
        ],
      },
    ]);

    const tree = buildTurnDiffTree([
      { path: "apps/server/src/index.ts", kind: "modified", additions: 2, deletions: 1 },
      { path: "apps/server/main.ts", kind: "modified", additions: 4, deletions: 0 },
    ]);

    expect(tree).toEqual([
      {
        kind: "directory",
        name: "apps/server",
        path: "apps/server",
        stat: { additions: 6, deletions: 1 },
        children: [
          {
            kind: "file",
            name: "src/index.ts",
            path: "apps/server/src/index.ts",
            stat: { additions: 2, deletions: 1 },
          },
          {
            kind: "file",
            name: "main.ts",
            path: "apps/server/main.ts",
            stat: { additions: 4, deletions: 0 },
          },
        ],
      },
    ]);
  });
});
