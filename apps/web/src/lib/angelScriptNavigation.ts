import type { FileContents } from "@pierre/diffs";
import type { AngelScriptApi } from "@t3tools/shared/angelscript";
import { navigationTargets } from "@t3tools/shared/angelscriptNavigation";
import { createAngelScriptReferenceHighlights } from "./angelScriptReferences";
import { textRange } from "~/components/diffs/diffSearch";

interface NavigationToken {
  start: number;
  end: number;
  offset: number;
}

export type NavigationSource =
  | FileContents
  | ((row: HTMLElement) => {
      file: FileContents;
      line: number;
      partial?: boolean;
    } | null);

/** A link the pointer rests on, for a hover: its token's rectangle anchors the popup. */
export interface NavigationHover {
  file: FileContents;
  offset: number;
  rect: DOMRect;
  isCurrent: () => boolean;
}

/** Where a link stands now: its text rectangle, measured again each time, while its row lives. */
export interface NavigationAnchor {
  getBoundingClientRect: () => DOMRect;
  contextElement?: Element;
}

/** How long the pointer rests on a link before its hover asks for the definition. */
export const HOVER_DELAY_MS = 450;

/** Hit-test actual text rectangles, including wrapped lines and Pierre's shadow DOM. */
export function createAngelScriptClickNavigation(
  navigate: (
    file: FileContents,
    offset: number,
    isCurrent: () => boolean,
    /** The clicked name, where a choice of results opens. */
    anchor: NavigationAnchor,
  ) => void,
  api: AngelScriptApi | null = null,
  options: {
    /** Called with a link the pointer rested on without a modifier, and null when it leaves.
     * Only files `hovers(path)` accepts get one. */
    hover?: (target: NavigationHover | null) => void;
    hovers?: (path: string) => boolean;
  } = {},
) {
  let requestId = 0;
  let hoverId = 0;
  let hoverTimer: ReturnType<typeof setTimeout> | undefined;
  let hovering: { file: FileContents; offset: number } | undefined;
  let hoverShown = false;
  const endHover = () => {
    clearTimeout(hoverTimer);
    hoverTimer = undefined;
    hovering = undefined;
    hoverId++;
    if (hoverShown) options.hover?.(null);
    hoverShown = false;
  };
  const references = createAngelScriptReferenceHighlights(api);
  const attached = new Map<
    HTMLElement,
    { file: NavigationSource; contents: string | undefined; dispose: () => void }
  >();
  const cache = new WeakMap<
    FileContents,
    { contents: string; partial: boolean; lines: Map<number, NavigationToken[]> }
  >();
  function linesFor(file: FileContents, partial = false) {
    const previous = cache.get(file);
    if (previous?.contents === file.contents && previous.partial === partial) return previous.lines;
    const lines = new Map<number, NavigationToken[]>();
    const offsets = [0];
    for (let i = 0; i < file.contents.length; i++)
      if (file.contents[i] === "\n") offsets.push(i + 1);
    for (const target of navigationTargets({ path: file.name, contents: file.contents }, partial)) {
      const line = lines.get(target.line) ?? [];
      const lineStart = offsets[target.line - 1]!;
      line.push({
        start: target.start - lineStart,
        end: target.end - lineStart,
        offset: target.start,
      });
      lines.set(target.line, line);
    }
    cache.set(file, { contents: file.contents, partial, lines });
    return lines;
  }
  return {
    beginRequest() {
      const request = ++requestId;
      return () => request === requestId;
    },
    currentLine(path: string, fallback: number) {
      for (const [node, entry] of attached) {
        if (typeof entry.file === "function" || entry.file.name !== path) continue;
        const root = node.shadowRoot ?? node;
        const selection = node.ownerDocument.getSelection();
        const range = selection?.getComposedRanges?.({
          shadowRoots: node.shadowRoot ? [node.shadowRoot] : [],
        })[0];
        const anchor = range?.startContainer ?? selection?.anchorNode;
        const element = anchor instanceof HTMLElement ? anchor : anchor?.parentElement;
        const row = element?.closest<HTMLElement>("[data-line]");
        if (row?.getRootNode() === root) {
          const line = Number(row?.dataset.line);
          if (line > 0) return line;
        }
      }
      return fallback;
    },
    cancelPending() {
      requestId++;
    },
    attach(node: HTMLElement, file: NavigationSource | undefined, phase?: string) {
      references.attach(node, phase !== "unmount" && typeof file !== "function" ? file : undefined);
      const existing = attached.get(node);
      if (phase === "unmount" || !file) {
        requestId++;
        existing?.dispose();
        attached.delete(node);
        return;
      }
      const contents = typeof file === "function" ? undefined : file.contents;
      if (existing) {
        if (
          existing.contents !== contents ||
          (typeof file === "function" && existing.file !== file) ||
          (typeof file !== "function" &&
            typeof existing.file !== "function" &&
            existing.file.name !== file.name)
        ) {
          requestId++;
          endHover();
        }
        existing.file = file;
        existing.contents = contents;
        return;
      }
      const root = node.shadowRoot ?? node;
      let hovered: HTMLElement | undefined;
      let originalCursor = "";
      const clearCursor = () => {
        if (hovered) hovered.style.cursor = originalCursor;
        hovered = undefined;
      };
      const clear = () => {
        clearCursor();
        endHover();
        references.clear();
      };
      const hit = (event: MouseEvent, modifier = true) => {
        if (modifier && ((!event.metaKey && !event.ctrlKey) || event.altKey || event.shiftKey))
          return null;
        const source = attached.get(node)?.file;
        if (!source) return null;
        const row = event
          .composedPath()
          .find(
            (part): part is HTMLElement =>
              part instanceof HTMLElement &&
              part.hasAttribute("data-line") &&
              part.closest("[data-code]") !== null,
          );
        if (!row) return null;
        const location =
          typeof source === "function"
            ? source(row)
            : { file: source, line: Number(row.dataset.line), partial: false };
        if (!location || location.file.contents.length > 2_000_000) return null;
        const current = location.file;
        for (const token of linesFor(current, location.partial).get(location.line) ?? []) {
          const range = textRange(row, token.start, token.end);
          if (!range) continue;
          for (const [part, rect] of [...range.getClientRects()].entries()) {
            if (
              rect.left <= event.clientX &&
              event.clientX < rect.right &&
              rect.top <= event.clientY &&
              event.clientY < rect.bottom
            ) {
              const anchor: NavigationAnchor = {
                // The row may scroll or leave: its rectangle now, else the one clicked.
                getBoundingClientRect: () =>
                  (row.isConnected
                    ? textRange(row, token.start, token.end)?.getClientRects()[part]
                    : undefined) ?? rect,
                contextElement: row,
              };
              return { row, file: current, offset: token.offset, rect, anchor };
            }
          }
        }
        return null;
      };
      const rest = (mouse: MouseEvent) => {
        const target =
          options.hover && mouse.buttons === 0 && !mouse.metaKey && !mouse.ctrlKey
            ? hit(mouse, false)
            : null;
        if (!target || !(options.hovers?.(target.file.name) ?? true)) {
          endHover();
          return;
        }
        if (hovering?.file === target.file && hovering.offset === target.offset) return;
        endHover();
        hovering = { file: target.file, offset: target.offset };
        const request = hoverId;
        hoverTimer = setTimeout(() => {
          hoverShown = true;
          options.hover?.({
            file: target.file,
            offset: target.offset,
            rect: target.rect,
            isCurrent: () => request === hoverId,
          });
        }, HOVER_DELAY_MS);
      };
      const move = (event: Event) => {
        clearCursor();
        const target = hit(event as MouseEvent);
        if (target) {
          hovered = target.row;
          originalCursor = hovered.style.cursor;
          hovered.style.cursor = "pointer";
        }
        rest(event as MouseEvent);
      };
      const leave = () => {
        clearCursor();
        endHover();
      };
      const down = (event: Event) => {
        endHover();
        const mouse = event as MouseEvent;
        if (mouse.button !== 0 || !hit(mouse)) return;
        // Keep the editor from starting a selection or comment while following a symbol.
        event.preventDefault();
        event.stopImmediatePropagation();
      };
      const click = (event: Event) => {
        const mouse = event as MouseEvent;
        if (mouse.button !== 0) return;
        const target = hit(mouse);
        if (!target) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        clear();
        const request = ++requestId;
        navigate(target.file, target.offset, () => request === requestId, target.anchor);
      };
      root.addEventListener("pointermove", move);
      node.addEventListener("pointerleave", leave);
      // A scroll moves the link from under its popup.
      root.addEventListener("scroll", endHover, true);
      window.addEventListener("scroll", endHover, true);
      window.addEventListener("keydown", endHover);
      root.addEventListener("pointerdown", down, true);
      root.addEventListener("mousedown", down, true);
      root.addEventListener("click", click, true);
      window.addEventListener("keyup", clearCursor);
      window.addEventListener("blur", clear);
      attached.set(node, {
        file,
        contents,
        dispose: () => {
          clear();
          root.removeEventListener("pointermove", move);
          node.removeEventListener("pointerleave", leave);
          root.removeEventListener("scroll", endHover, true);
          window.removeEventListener("scroll", endHover, true);
          window.removeEventListener("keydown", endHover);
          root.removeEventListener("pointerdown", down, true);
          root.removeEventListener("mousedown", down, true);
          root.removeEventListener("click", click, true);
          window.removeEventListener("keyup", clearCursor);
          window.removeEventListener("blur", clear);
        },
      });
    },
    dispose() {
      requestId++;
      endHover();
      for (const entry of attached.values()) entry.dispose();
      attached.clear();
      references.dispose();
    },
  };
}
