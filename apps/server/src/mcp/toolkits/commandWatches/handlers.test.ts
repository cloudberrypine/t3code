import { expect, it } from "@effect/vitest";
import * as NodePath from "@effect/platform-node/NodePath";
import { EnvironmentId, ThreadId, type OrchestrationV2ThreadShell } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as CommandWatchService from "../../../commandWatch/CommandWatchService.ts";
import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../../../project/ProjectService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { liveThreadShell } from "../../McpToolAccess.testkit.ts";
import * as Handlers from "./handlers.ts";
import { CommandWatchesToolkit } from "./tools.ts";

const threadId = ThreadId.make("watch-caller");
const live = liveThreadShell(threadId);

const invoke = (caller: OrchestrationV2ThreadShell | undefined) =>
  Effect.gen(function* () {
    const dependencies = Layer.mergeAll(
      NodePath.layer,
      Layer.succeed(McpInvocationContext.McpInvocationContext, {
        environmentId: EnvironmentId.make("environment"),
        requestNamespace: "session",
        thread: caller
          ? { threadId, providerSessionId: "session", providerInstanceId: live.providerInstanceId! }
          : undefined,
        client: caller
          ? undefined
          : { sessionId: "session", label: "external", access: "full-access" },
        issuedAt: 0,
        capabilities: new Set(["orchestration" as const]),
      }),
      Layer.mock(ThreadManagement.ThreadManagementService)({
        getThreadShell: () => Effect.succeed(caller ?? null),
      }),
      Layer.mock(ProjectService.ProjectService)({}),
      // A refusal must happen before either command-running service method is reached.
      Layer.mock(CommandWatchService.CommandWatchService)({}),
    );
    const toolkit = yield* CommandWatchesToolkit.pipe(
      Effect.provide(
        McpToolAccess.HandlersLayer.layer(Handlers.layer).pipe(Layer.provide(dependencies)),
      ),
    );
    for (const name of ["watch_command", "unwatch_command"] as const) {
      const result = yield* toolkit
        .handle(name, { label: "events", command: "unused" })
        .pipe(Stream.unwrap, Stream.runCollect, Effect.provide(dependencies));
      expect(result.at(-1)?.result).toMatchObject({
        code:
          caller === undefined
            ? "thread_credential_required"
            : caller.activeRunId === null
              ? "parent_not_active"
              : "capability_denied",
      });
    }
  });

it.effect("refuses watch commands from supervised threads", () =>
  invoke({ ...live, runtimeMode: "approval-required" }),
);
it.effect("refuses watch commands from plan threads", () =>
  invoke({ ...live, interactionMode: "plan" }),
);
it.effect("refuses watch commands after the calling run ends", () =>
  invoke({ ...live, activeRunId: null }),
);
it.effect("refuses watch commands from an external MCP client without a thread", () =>
  invoke(undefined),
);
