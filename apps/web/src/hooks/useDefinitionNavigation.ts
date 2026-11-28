import type { FileJumpLocation } from "~/lib/fileJumpHistory";
import type { DiffPanelSelection } from "~/diffPanelStore";
import type { FileContents } from "@pierre/diffs";
import type { ScopedThreadRef } from "@t3tools/contracts";
import type { AngelScriptApi } from "@t3tools/shared/angelscript";
import {
  resolveDefinitionPreviews,
  resolveDefinitions,
  type Definition,
  type DefinitionPreview,
  type DefinitionReader,
} from "@t3tools/client-runtime/definition-navigation";

/** A result to choose from: a use carries its line's text. */
export type DefinitionChoice = Definition & { text?: string };
import { revisionLine } from "~/lib/revisionLine";
import type { NavigationAnchor } from "~/lib/angelScriptNavigation";
import type { AngelScriptWorkspace } from "./useAngelScript";
import { projectEnvironment, projectContentSearch } from "~/state/projects";
import { useAtomQueryRunner } from "~/state/use-atom-query-runner";
import { useRightPanelStore } from "~/rightPanelStore";
import { m } from "~/i18n/messages";
import { msg } from "gt-react";
import { stackedThreadToast, toastManager } from "~/components/ui/toast";

/** The selected environment's reads a definition lookup makes, or null without one. */
function useDefinitionReader(
  environmentId: AngelScriptWorkspace["environmentId"] | undefined,
  cwd: string | undefined,
) {
  const readDefinitionFile = useAtomQueryRunner(projectEnvironment.readFile, {
    refresh: true,
    reportFailure: false,
  });
  const searchDefinitionContents = useAtomQueryRunner(projectContentSearch, {
    refresh: true,
    reportFailure: false,
  });
  const findDefinitionFiles = useAtomQueryRunner(projectEnvironment.searchEntries, {
    refresh: true,
    reportFailure: false,
  });
  if (!environmentId || !cwd) return null;
  const reader: DefinitionReader = {
    read: async (path) => {
      const result = await readDefinitionFile({
        environmentId,
        input: { cwd, relativePath: path },
      });
      return result._tag === "Success" ? result.value : null;
    },
    search: async (query, options) => {
      const result = await searchDefinitionContents({
        environmentId,
        input: {
          cwd,
          query,
          limit: 500,
          caseSensitive: true,
          wholeWord: false,
          useRegex: true,
          ...(options?.fileExtensions ? { fileExtensions: [...options.fileExtensions] } : {}),
        },
      });
      return result._tag === "Success" ? result.value : null;
    },
    findFiles: async (exactFileName) => {
      const result = await findDefinitionFiles({
        environmentId,
        input: { cwd, query: exactFileName, exactFileName, kind: "file", limit: 200 },
      });
      return result._tag === "Success" ? result.value : null;
    },
  };
  return reader;
}

/** Hover: previews of what a click on the name at `offset` would open, empty when nothing. */
export function useDefinitionPreview(
  workspace: AngelScriptWorkspace | undefined,
  api: AngelScriptApi | null,
) {
  const reader = useDefinitionReader(workspace?.environmentId, workspace?.cwd);
  return async (current: FileContents, offset: number): Promise<DefinitionPreview[]> => {
    if (!reader) return [];
    return resolveDefinitionPreviews({
      source: { path: current.name, contents: current.contents },
      offset,
      api,
      ...reader,
    });
  };
}

/** All code surfaces resolve against the selected environment and open results in Files. */
export function useDefinitionNavigation(
  workspace: AngelScriptWorkspace | undefined,
  threadRef: ScopedThreadRef | undefined,
  api: AngelScriptApi | null,
  fromRevision = false,
  diffSelection?: DiffPanelSelection,
  /** Shows several results to choose from: a declaration's uses (find references) and
   * equal-ranked overloads. Without it, several results find nothing. */
  choose?: (
    definitions: DefinitionChoice[],
    open: (definition: Definition) => void,
    anchor: NavigationAnchor | undefined,
  ) => void,
) {
  const environmentId = workspace?.environmentId;
  const cwd = workspace?.cwd;
  const reader = useDefinitionReader(environmentId, cwd);
  return (
    current: FileContents,
    offset: number,
    isCurrent: () => boolean,
    side?: "additions" | "deletions",
    /** The clicked name, where a choice of results opens. */
    anchor?: NavigationAnchor,
  ) => {
    if (!reader || !cwd || !threadRef) return;
    const from: FileJumpLocation = {
      path: current.name,
      line: current.contents.slice(0, offset).split("\n").length,
      ...(diffSelection && side ? { diff: { selection: diffSelection, side } } : {}),
    };
    const source = { path: current.name, contents: current.contents };
    const { read } = reader;
    const open = ({ path, line }: Definition) =>
      useRightPanelStore.getState().jumpToFile(threadRef, cwd, from, { path, line });
    const choosing = choose && !fromRevision;
    const resolve = async () => {
      const definitions = await resolveDefinitions({
        source,
        offset,
        api,
        uses: Boolean(choosing),
        ...reader,
      });
      if (definitions.length > 1 && choosing) {
        if (isCurrent()) choose(definitions, open, anchor);
        return "chosen" as const;
      }
      return definitions.length === 1 ? definitions[0]! : null;
    };
    void resolve()
      .then(async (definition) => {
        if (!isCurrent() || !definition || definition === "chosen") return definition;
        if (!fromRevision) return definition;
        const currentFile = await read(source.path);
        if (!isCurrent()) return null;
        if (currentFile && !currentFile.truncated) {
          if (!from.diff)
            from.line = revisionLine(source.contents, currentFile.contents, from.line) ?? from.line;
          if (definition.path !== source.path) return definition;
          const line = revisionLine(source.contents, currentFile.contents, definition.line);
          return line === null ? null : { ...definition, line };
        }
        return definition.path === source.path ? null : definition;
      })
      .then((definition) => {
        if (!isCurrent() || definition === "chosen") return;
        if (definition) {
          open(definition);
        } else {
          toastManager.add(
            stackedThreadToast({ type: "info", title: m(msg("No definition found")) }),
          );
        }
      })
      .catch(() => {
        if (!isCurrent()) return;
        toastManager.add(
          stackedThreadToast({ type: "error", title: m(msg("Unable to open definition")) }),
        );
      });
  };
}
