// Polyzonia: an editable file's editor has its own find panel, which mod+f opens only while the
// caret is in its text, so `openEditorFind` opens it from anywhere in the file view.
import type { Editor } from "@pierre/diffs/edit";
import type { KeyboardEvent as ReactKeyboardEvent } from "react";

import { isMacPlatform } from "~/lib/utils";

/** mod+f: Cmd+F on macOS, Ctrl+F elsewhere. */
export function isFindShortcut(event: KeyboardEvent | ReactKeyboardEvent): boolean {
  const mac = isMacPlatform(navigator.platform);
  return (
    event.key.toLowerCase() === "f" &&
    (mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey) &&
    !event.altKey &&
    !event.shiftKey
  );
}

/**
 * Opens an editable file's own find panel, as mod+f in its text does, from wherever the file view
 * has focus. Returns false when nothing in the file answered, as when it has no editor.
 */
export function openEditorFind(
  editor: { focus: Editor<"file">["focus"]; getViewState: Editor<"file">["getViewState"] } | null,
  surface: HTMLElement | null,
): boolean {
  const content = surface
    ?.querySelector("diffs-container")
    ?.shadowRoot?.querySelector<HTMLElement>("[data-content]");
  if (!content) return false;
  // The panel opens from the caret: with none yet, it starts on the first line in view.
  if (editor) {
    const hasCaret = (editor.getViewState().selections?.length ?? 0) > 0;
    editor.focus(
      hasCaret ? { preventScroll: true } : { lineNumber: "first-visible", preventScroll: true },
    );
  } else content.focus({ preventScroll: true });
  const mac = isMacPlatform(navigator.platform);
  const event = new KeyboardEvent("keydown", {
    key: "f",
    code: "KeyF",
    metaKey: mac,
    ctrlKey: !mac,
    bubbles: true,
    composed: true,
    cancelable: true,
  });
  content.dispatchEvent(event);
  // The editor claims the shortcut when it opens its panel.
  return event.defaultPrevented;
}

/** Whether a key event comes from an editor's own text, which answers mod+f itself. */
export function isFromEditorText(event: ReactKeyboardEvent): boolean {
  const origin = event.nativeEvent.composedPath()[0];
  return origin instanceof HTMLElement && origin.closest("[data-content]") !== null;
}
