import { diffJumpExpansion } from "~/lib/diffJumpReveal";
import { useAtomValue } from "@effect/atom-react";
import { primaryServerKeybindingsAtom } from "~/state/server";
import { fileNavigationAction } from "~/lib/fileJumpHistory";
import { useRightPanelStore } from "~/rightPanelStore";
import type { DiffPanelSelection, DiffJumpReveal } from "~/diffPanelStore";
/* oxlint-disable eslint/no-restricted-imports -- This is the single styled adapter around Pierre's raw viewer. */
import {
  CodeView,
  type CodeViewHandle,
  type CodeViewProps,
  type ControlledCodeViewProps,
  type UncontrolledCodeViewProps,
} from "@pierre/diffs/react";
/* oxlint-enable eslint/no-restricted-imports */
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useImperativeHandle,
  useState,
  type Ref,
} from "react";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { isCppPath } from "@t3tools/shared/cppNavigation";
import { useDefinitionNavigation } from "~/hooks/useDefinitionNavigation";
import { createDiffDefinitionNavigation } from "~/lib/diffDefinitionNavigation";
import { stackedThreadToast, toastManager } from "~/components/ui/toast";
import type { CodeViewItem } from "@pierre/diffs";

import { DiffWorkerPoolProvider } from "../DiffWorkerPoolProvider";
import { isAngelScriptPath, usesAngelScript } from "@t3tools/shared/angelscript";
import { useAngelScript, type AngelScriptWorkspace } from "~/hooks/useAngelScript";
import {
  ANGELSCRIPT_CSS,
  createAngelScriptPainter,
  withAngelScriptLanguage,
} from "~/lib/angelScriptRendering";

import { usePaneFindShortcut } from "~/hooks/usePaneFindShortcut";
import { findAnchoredDiffItem } from "./diffScrollAnchor";
import { createDiffScrollMemory } from "./diffScrollMemory";

import {
  DIFF_SURFACE_THEME_UNSAFE_CSS,
  getDiffLineStat,
  resolveFileDiffPath,
} from "~/lib/diffRendering";

/** React owns counts because Pierre can retain cached header HTML when an item updates. */
function renderDiffHeaderMetadata(item: CodeViewItem<unknown>) {
  if (item.type !== "diff") return null;
  const { additions, deletions } = getDiffLineStat([item.fileDiff]);
  return (
    <span className="inline-flex items-center gap-2 font-mono text-2xs leading-none tabular-nums">
      {(deletions > 0 || additions === 0) && <span className="text-destructive">-{deletions}</span>}
      {(additions > 0 || deletions === 0) && (
        <span className="text-diff-addition">+{additions}</span>
      )}
    </span>
  );
}

/** The app's diff stylesheet, shared by single-file renderers so their separators match. */
export const DIFF_VIEW_UNSAFE_CSS = `${DIFF_SURFACE_THEME_UNSAFE_CSS}
:is(
  [data-line],
  [data-line-annotation],
  [data-merge-conflict],
  [data-merge-conflict-actions],
  [data-no-newline]
)[data-selected-line] {
  --diffs-line-bg: light-dark(
    color-mix(
      in lab,
      var(--code-background) 88%,
      color-mix(in srgb, var(--code-background) 50%, var(--diffs-modified-base))
    ),
    color-mix(
      in lab,
      var(--code-background) 80%,
      color-mix(in srgb, var(--code-background) 70%, var(--diffs-modified-base))
    )
  ) !important;
}

:is([data-gutter-buffer], [data-column-number])[data-selected-line] {
  --diffs-line-bg: light-dark(
    color-mix(
      in lab,
      var(--code-background) 91%,
      color-mix(in srgb, var(--code-background) 35%, var(--diffs-modified-base))
    ),
    color-mix(
      in lab,
      var(--code-background) 85%,
      color-mix(in srgb, var(--code-background) 60%, var(--diffs-modified-base))
    )
  ) !important;
}

[data-indicators="bars"]
  :is([data-column-number], [data-gutter-buffer="annotation"])[data-selected-line] {
  position: relative;
}

[data-indicators="bars"]
  :is([data-column-number], [data-gutter-buffer="annotation"])[data-selected-line]::before {
  position: absolute !important;
  inset-block: 0 !important;
  inset-inline-start: 0 !important;
  display: block !important;
  width: 4px !important;
  min-width: 4px !important;
  max-width: 4px !important;
  height: auto !important;
  padding: 0 !important;
  content: "" !important;
  background-color: var(--diffs-modified-base) !important;
  background-image: none !important;
}

[data-file-info] {
  background-color: var(--code-background) !important;
  border-block-color: transparent !important;
  color: var(--code-foreground) !important;
}

[data-diffs-header] {
  position: sticky !important;
  top: 0;
  z-index: 4;
  background-color: var(--code-background) !important;
  border-bottom-color: transparent !important;
  align-items: center !important;
  font-family: var(--font-sans) !important;
  font-size: 12px !important;
  line-height: 1 !important;
  min-height: 32px !important;
  padding-block: 6px !important;
  padding-inline: 8px 12px !important;
}

[data-diffs-header]:hover {
  /* A native scrollbar gutter cannot be painted by descendants. Use an inset edge cue instead
     of a full-width band that would look accidentally clipped at the gutter. */
  background-color: var(--code-background) !important;
  box-shadow: inset 3px 0 color-mix(in srgb, var(--code-foreground) 24%, transparent);
}

/* Hunk separators are the way to the unchanged lines between hunks. They keep the library's
   layout, with the expand button in its own cell, but sit one step off the code surface so they
   read as quiet controls; hover brings them forward. */
:is([data-separator="line-info"], [data-separator="line-info-basic"]) {
  /* Exact and margin-free: the virtualizer places rows from hunkSeparatorHeight below. */
  height: 24px !important;
  margin-block: 0 !important;
  --diffs-bg-separator: color-mix(in srgb, var(--code-background) 97%, var(--code-foreground));
}

:is([data-separator="line-info"], [data-separator="line-info-basic"]) [data-separator-content] {
  color: color-mix(in srgb, var(--code-foreground) 50%, var(--code-background)) !important;
  font-family: var(--font-sans) !important;
  font-size: 11px !important;
  text-decoration: none !important;
}

:is([data-separator="line-info"], [data-separator="line-info-basic"]) [data-expand-button] {
  color: color-mix(in srgb, var(--code-foreground) 50%, var(--code-background)) !important;
}

:is([data-separator="line-info"], [data-separator="line-info-basic"])[data-expand-index]
  :is([data-separator-content], [data-expand-button]):hover {
  color: var(--code-foreground) !important;
  background-color: color-mix(
    in srgb,
    var(--code-background) 92%,
    var(--code-foreground)
  ) !important;
}

[data-diffs-header] [data-header-content] {
  align-items: center !important;
  line-height: 1 !important;
}

/* Pierre clips file names with overflow: hidden for its start ellipsis. A 1em line box cuts off
   descenders. Only the clipped names get room: 16px plus the header's 12px of padding stays
   inside its 32px min-height, which diffHeaderHeight assumes. */
[data-diffs-header] :is([data-title], [data-prev-name]) {
  line-height: 16px !important;
}

[data-diffs-header] [data-metadata] {
  align-items: center !important;
  line-height: 1 !important;
  font-variant-numeric: tabular-nums;
}

[data-diffs-header] [data-additions-count],
[data-diffs-header] [data-deletions-count] {
  font-family: var(--font-mono) !important;
  font-size: 11px !important;
  font-variant-numeric: tabular-nums;
  line-height: 1 !important;
}

[data-diffs-header] [data-change-icon],
[data-diffs-header] [data-rename-icon] {
  display: block;
  flex-shrink: 0;
}

[data-title] {
  cursor: pointer;
  transition: color 120ms ease;
  font-family: var(--font-sans) !important;
}

[data-title]:hover {
  color: color-mix(in srgb, var(--code-foreground) 84%, var(--primary)) !important;
}

/* Expanding a file mounts its body all at once; easing it in matches the 200ms the app's
   collapsibles take. Appearance only — the viewer owns geometry, so height cannot animate.
   Departing content cuts, the same one-way rule the pull request chrome fold follows. */
[data-diff],
[data-file] {
  transition: opacity 200ms ease-out;
}

@starting-style {
  [data-diff],
  [data-file] {
    opacity: 0;
  }
}

@media (prefers-reduced-motion: reduce) {
  [data-diff],
  [data-file] {
    transition: none;
  }
}
`;

export type StyledDiffCodeViewOptions<LAnnotation> = Omit<
  NonNullable<CodeViewProps<LAnnotation, undefined>["options"]>,
  "unsafeCSS" | "itemMetrics" | "layout"
>;

type StyledDiffCodeViewProps<LAnnotation> = (
  | Omit<ControlledCodeViewProps<LAnnotation, undefined>, "options">
  | Omit<UncontrolledCodeViewProps<LAnnotation, undefined>, "options">
) & {
  readonly options?: StyledDiffCodeViewOptions<LAnnotation>;
  readonly viewerRef?: Ref<CodeViewHandle<LAnnotation, undefined>>;
  readonly onRevealItem?: (id: string) => void;
  readonly onActiveFileChange?: (path: string | null) => void;
  /**
   * Appended to the shared stylesheet inside the viewer's shadow root, for a surface that has
   * to restyle chrome the viewer owns — such as replacing its per-file line counts.
   */
  readonly unsafeCSSExtra?: string;
  readonly workspace?: AngelScriptWorkspace;
  readonly navigationThread?: ScopedThreadRef;
  readonly navigationSelection?: DiffPanelSelection;
  readonly navigationReveal?: DiffJumpReveal;
  readonly onNavigationRestored?: () => void;
  readonly scrollMemoryKey?: string;
};

/** The shared web CodeView surface: app styling and virtualized geometry stay paired here. */
export function StyledDiffCodeView<LAnnotation = undefined>({
  options,
  viewerRef,
  onRevealItem,
  onActiveFileChange,
  onScroll,
  className,
  unsafeCSSExtra,
  workspace,
  navigationThread,
  navigationSelection,
  navigationReveal,
  onNavigationRestored,
  scrollMemoryKey,
  ...props
}: StyledDiffCodeViewProps<LAnnotation>) {
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const originalItems = props.items ?? props.initialItems ?? [];
  const hasScripts = originalItems.some((item) =>
    isAngelScriptPath(item.type === "file" ? item.file.name : item.fileDiff.name),
  );
  const api = useAngelScript(hasScripts ? workspace : undefined);
  const painter = useMemo(
    () => createAngelScriptPainter(api, options?.loadDiffFiles),
    [api, options?.loadDiffFiles],
  );
  useEffect(() => () => painter.dispose(), [painter]);
  const items = useMemo(
    () =>
      originalItems.map((item) => {
        if (item.type === "file" && usesAngelScript(item.file.name, item.file.contents, api))
          return {
            ...item,
            file: withAngelScriptLanguage(item.file),
            version: (item.version ?? 0) + 1,
          };
        if (
          item.type === "diff" &&
          usesAngelScript(
            item.fileDiff.name,
            item.fileDiff.additionLines.slice(0, 100).join("") +
              item.fileDiff.deletionLines.slice(0, 100).join(""),
            api,
          )
        )
          return {
            ...item,
            fileDiff: withAngelScriptLanguage(item.fileDiff),
            version: (item.version ?? 0) + 1,
          };
        return item;
      }),
    [originalItems, api],
  );
  const navigate = useDefinitionNavigation(
    workspace,
    navigationThread,
    api,
    true,
    navigationSelection,
  );
  const navigation = useMemo(
    () =>
      createDiffDefinitionNavigation(navigate, options?.loadDiffFiles, () =>
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: "Unable to load definition source. Refresh the diff and try again.",
          }),
        ),
      ),
    [navigate, options?.loadDiffFiles],
  );
  useEffect(() => () => navigation.dispose(), [navigation]);
  const internalRef = useRef<CodeViewHandle<LAnnotation, undefined>>(null);
  const [viewer, setViewer] = useState<CodeViewHandle<LAnnotation, undefined> | null>(null);
  const attachViewer = useCallback((handle: CodeViewHandle<LAnnotation, undefined> | null) => {
    internalRef.current = handle;
    setViewer(handle);
  }, []);
  useImperativeHandle(viewerRef, () => viewer!, [viewer]);
  const scrollMemory = useMemo(() => createDiffScrollMemory(scrollMemoryKey), [scrollMemoryKey]);
  const restoreFrame = useRef<number | null>(null);
  const restoreScroll = useCallback(() => {
    if (navigationReveal) {
      scrollMemory.cancel();
      return;
    }
    if (restoreFrame.current !== null) return;
    restoreFrame.current = requestAnimationFrame(() => {
      restoreFrame.current = null;
      const instance = internalRef.current?.getInstance();
      if (instance) {
        const restoring = scrollMemory.isRestoring();
        scrollMemory.restore(instance, items, onRevealItem);
        if (!restoring) scrollMemory.save(instance, items);
      }
    });
  }, [scrollMemory, navigationReveal, items, onRevealItem]);
  useEffect(() => {
    if (viewer) restoreScroll();
    return () => {
      if (restoreFrame.current !== null) cancelAnimationFrame(restoreFrame.current);
      restoreFrame.current = null;
    };
  }, [restoreScroll, viewer]);
  const activeFile = useRef<string | null | undefined>(undefined);
  const activeFrame = useRef<number | null>(null);
  const updateActiveFile = useCallback(() => {
    if (!onActiveFileChange || activeFrame.current !== null) return;
    activeFrame.current = requestAnimationFrame(() => {
      activeFrame.current = null;
      const viewer = internalRef.current?.getInstance();
      if (!viewer) return;
      const item = findAnchoredDiffItem(items, viewer.getScrollTop(), (id) =>
        viewer.getTopForItem(id),
      );
      const path =
        item?.type === "diff" ? resolveFileDiffPath(item.fileDiff) : (item?.file.name ?? null);
      if (path === activeFile.current) return;
      activeFile.current = path;
      onActiveFileChange(path);
    });
  }, [items, onActiveFileChange]);
  useEffect(() => {
    updateActiveFile();
    return () => {
      if (activeFrame.current !== null) cancelAnimationFrame(activeFrame.current);
      activeFrame.current = null;
    };
  }, [updateActiveFile]);
  const pane = useRef<HTMLDivElement>(null);
  const findShortcut = usePaneFindShortcut(() => internalRef.current?.getInstance()?.openSearch());
  const revealFrame = useRef<number | null>(null);
  const expandedJump = useRef<DiffJumpReveal | undefined>(undefined);
  const handledJump = useRef<DiffJumpReveal | undefined>(undefined);
  useEffect(() => {
    if (!navigationReveal) return;
    return () => {
      if (revealFrame.current !== null) cancelAnimationFrame(revealFrame.current);
      revealFrame.current = null;
    };
  }, [navigationReveal]);
  useEffect(() => {
    if (!navigationReveal || !viewer?.getInstance() || handledJump.current === navigationReveal)
      return;
    const item = items.find(
      (entry) =>
        entry.type === "diff" && resolveFileDiffPath(entry.fileDiff) === navigationReveal.path,
    );
    if (!item || item.collapsed) return;
    viewer.scrollTo({ type: "item", id: item.id, align: "start" });
  }, [items, navigationReveal, viewer]);
  return (
    <DiffWorkerPoolProvider>
      <div
        ref={pane}
        {...findShortcut}
        onWheelCapture={() => scrollMemory.cancel()}
        onPointerDownCapture={(event) => {
          scrollMemory.cancel();
          findShortcut.onPointerDownCapture(event);
        }}
        onKeyDownCapture={(event) => {
          scrollMemory.cancel();
          findShortcut.onKeyDownCapture(event);
          if (event.defaultPrevented) return;
          if (!navigationThread || !workspace) return;
          const action = fileNavigationAction(event.nativeEvent, keybindings);
          if (action !== "back" && action !== "forward") return;
          event.preventDefault();
          event.stopPropagation();
          navigation.cancelPending();
          useRightPanelStore
            .getState()
            .traverseFileJumpHistory(navigationThread, workspace.cwd, action);
        }}
        className="relative flex h-full min-h-0 min-w-0 flex-1 flex-col outline-none"
      >
        <CodeView<LAnnotation>
          {...(props.items !== undefined ? { ...props, items } : { ...props, initialItems: items })}
          onRevealSearchMatch={props.onRevealSearchMatch ?? ((item) => onRevealItem?.(item.id))}
          renderHeaderMetadata={props.renderHeaderMetadata ?? renderDiffHeaderMetadata}
          onScroll={(scrollTop, viewer) => {
            restoreScroll();
            updateActiveFile();
            onScroll?.(scrollTop, viewer);
          }}
          ref={attachViewer}
          // The custom element itself is focusable for keyboard scrolling. Its native outline sits
          // outside the panel clipping boundary; actual controls inside retain their own indicators.
          className={
            className
              ? `diff-render-surface [--code-background:var(--background)] outline-none ${className}`
              : "diff-render-surface [--code-background:var(--background)] outline-none"
          }
          options={{
            ...options,
            lineDiffType: "none",
            onPostRender(node, instance, phase, itemContext) {
              if (phase !== "unmount") restoreScroll();
              updateActiveFile();
              painter.paint(
                node,
                itemContext.type === "diff"
                  ? itemContext.instance.fileDiff
                  : itemContext.instance.file,
                phase,
              );
              if (itemContext.type === "diff") {
                const diff = itemContext.instance.fileDiff;
                navigation.attach(
                  node,
                  workspace &&
                    navigationThread &&
                    diff &&
                    (isCppPath(diff.name) ||
                      usesAngelScript(
                        diff.name,
                        diff.additionLines.slice(0, 100).join("") +
                          diff.deletionLines.slice(0, 100).join(""),
                        api,
                      ))
                    ? diff
                    : undefined,
                  phase,
                );
                if (
                  navigationReveal &&
                  phase !== "unmount" &&
                  diff &&
                  !itemContext.item.collapsed &&
                  resolveFileDiffPath(diff) === navigationReveal.path &&
                  handledJump.current !== navigationReveal &&
                  revealFrame.current === null
                ) {
                  const expansion = diffJumpExpansion(
                    diff,
                    navigationReveal.line,
                    navigationReveal.side,
                  );
                  if (expansion && expandedJump.current !== navigationReveal) {
                    expandedJump.current = navigationReveal;
                    itemContext.instance.expandHunk(
                      expansion.index,
                      expansion.direction,
                      expansion.count,
                    );
                  } else if (!expansion || !diff.isPartial) {
                    const id = itemContext.item.id;
                    revealFrame.current = requestAnimationFrame(() => {
                      revealFrame.current = null;
                      handledJump.current = navigationReveal;
                      pane.current?.focus({ preventScroll: true });
                      internalRef.current?.scrollTo({
                        type: "line",
                        id,
                        lineNumber: navigationReveal.line,
                        side: navigationReveal.side,
                        align: "center",
                      });
                      onNavigationRestored?.();
                    });
                  }
                }
                options?.onPostRender?.(node, itemContext.instance, phase, itemContext);
              } else {
                options?.onPostRender?.(node, itemContext.instance, phase, itemContext);
              }
            },
            unsafeCSS: `${DIFF_VIEW_UNSAFE_CSS}\n${ANGELSCRIPT_CSS}\n${unsafeCSSExtra ?? ""}`,
            itemMetrics: {
              diffHeaderHeight: 32,
              hunkSeparatorHeight: 24,
              // Pierre uses its general file spacing as a fallback in expanded-file layout paths.
              // Keep it zero alongside the explicit paddingTop or expanding the first file can
              // reintroduce the library's default 8px gap above its header.
              spacing: 0,
              paddingTop: 0,
              // Unlike the gap above, the 8px under a file's last line is painted
              // unconditionally by Pierre's stylesheet (`--diffs-gap-fallback`), so the metric has
              // to count it: at zero every expanded file's virtual height ran 8px short of its
              // rendered height, and the end of the list sat past the reachable scroll range —
              // one clipped file row per expanded file above it.
              paddingBottom: 8,
            },
            layout: { paddingTop: 0, paddingBottom: 0, gap: 0 },
          }}
        />
      </div>
    </DiffWorkerPoolProvider>
  );
}
