import { assert, it as effectIt } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { OrchestrationProjectShell } from "./orchestrationProject.ts";

import { ProjectFaviconPath, ProjectReadFileInput, ReceivedProjectIcon } from "./project.ts";

const decodeFaviconPath = Schema.decodeUnknownEffect(ProjectFaviconPath);

effectIt.effect("project favicon paths accept only supported image files", () =>
  Effect.gen(function* () {
    assert.strictEqual(yield* decodeFaviconPath("brand/icon.svg"), "brand/icon.svg");
    assert.strictEqual(
      yield* decodeFaviconPath("Resources/AppIcon.icns"),
      "Resources/AppIcon.icns",
    );
    assert.strictEqual((yield* Effect.exit(decodeFaviconPath(".env")))._tag, "Failure");
  }),
);
const decodeReceivedIcon = Schema.decodeUnknownEffect(ReceivedProjectIcon);
const decodeProjectShell = Schema.decodeUnknownEffect(OrchestrationProjectShell);

effectIt.effect("an icon kind from a newer server shows the default icon", () =>
  Effect.gen(function* () {
    assert.isNull(yield* decodeReceivedIcon({ kind: "image", url: "https://example.com/a.png" }));
    const shell = yield* decodeProjectShell({
      id: "project-1",
      title: "Project",
      workspaceRoot: "/tmp/project",
      defaultModelSelection: null,
      scripts: [],
      projectIcon: { kind: "image", url: "https://example.com/a.png" },
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    });
    assert.isNull(shell.projectIcon);
    const broken = yield* Effect.exit(decodeReceivedIcon({ kind: "emoji" }));
    assert.strictEqual(broken._tag, "Failure");
  }),
);

effectIt("structured preview reads accept legacy input and bound explicit byte limits", () => {
  const decode = Schema.decodeUnknownSync(ProjectReadFileInput);
  const input = { cwd: "/workspace", relativePath: "mesh.json" };
  assert.deepStrictEqual(decode(input), input);
  assert.strictEqual(decode({ ...input, maxBytes: 4 * 1024 * 1024 }).maxBytes, 4 * 1024 * 1024);
  for (const maxBytes of [0, -1, 1.5, 4 * 1024 * 1024 + 1, Infinity])
    assert.throws(() => decode({ ...input, maxBytes }));
});
