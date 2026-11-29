import type { CodeViewHandle } from "@pierre/diffs/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import "~/index.css";

import { act, render } from "../../test/render";

let appearance: "light" | "dark" = "light";
vi.mock(import("~/hooks/useTheme"), async (original) => ({
  ...(await original()),
  useRenderedAppearance: (() => appearance) as never,
}));
// The pool starts its workers before showing any code, which can outlast a cold CI browser.
vi.mock(import("~/components/DiffWorkerPoolProvider"), () => ({
  DiffWorkerPoolProvider: ({ children }: { children?: ReactNode }) => <>{children}</>,
}));

import ReadOnlySourcePreview from "~/components/files/ReadOnlySourcePreview";
import { StyledDiffCodeView } from "~/components/diffs/StyledDiffCodeView";
import { textRange } from "~/components/diffs/diffSearch";
import { createAngelScriptClickNavigation } from "./angelScriptNavigation";
import { createBehaviourPainter } from "./behaviourRendering";
import { buildFileDiffEntries, getRenderablePatch } from "./diffRendering";
import { getSyntaxHighlighterPromise } from "./syntaxHighlighting";

// The Sloth's DungInHollow, in the C-like syntax.
const DUNG_IN_HOLLOW = `state DungInHollow(entity tree) {
  wait_for(p.dig_duration);
  if (!SlothDung::has_dung()) fail EmptyStomach;
  perform(DungAtTree, .at = self.position);   // 100 bp
  await Cover(tree);
}
`;

function rowsOf(container: HTMLElement) {
  const root = container.querySelector("diffs-container")?.shadowRoot;
  return [...(root?.querySelectorAll<HTMLElement>("[data-code] [data-line]") ?? [])];
}

describe("behaviour language rendering", () => {
  it.each(["light", "dark"] as const)(
    "paints a .beh file preview's tokens and its waiting rows in %s",
    async (theme) => {
      appearance = theme;
      await getSyntaxHighlighterPromise("text");
      const painter = createBehaviourPainter();
      await using screen = await render(
        <div className="flex h-[400px] w-[900px] flex-col">
          <ReadOnlySourcePreview
            name="behaviours/drafts/sloth_full.beh"
            text={DUNG_IN_HOLLOW}
            wordWrap={false}
            onPostRender={(node, instance, phase) => painter.paint(node, instance.file, phase)}
          />
        </div>,
        { router: false },
      );
      // Six lines and the empty one after the final newline.
      await vi.waitFor(() => expect(rowsOf(screen.container).length).toBe(7));
      const rows = rowsOf(screen.container);
      expect(rows.map((row) => row.getAttribute("data-beh-line"))).toEqual([
        null,
        "wait",
        null,
        null,
        "wait",
        null,
        null,
      ]);
      // A gutter stripe, and no tint over the line.
      const waiting = getComputedStyle(rows[1]!);
      expect(waiting.boxShadow).toContain("inset");
      expect(waiting.backgroundImage).toBe("none");
      expect(waiting.backgroundColor).toBe(getComputedStyle(rows[0]!).backgroundColor);
      expect(getComputedStyle(rows[0]!).boxShadow).toBe("none");
      expect(CSS.highlights.get("beh-wait")?.size).toBe(2);
      expect(CSS.highlights.get("beh-state")?.size).toBe(2);
      painter.dispose();
    },
  );

  it("paints an .environment file preview in the text format's colours", async () => {
    appearance = "light";
    await getSyntaxHighlighterPromise("text");
    const painter = createBehaviourPainter();
    // AndeanBackground.environment's head, as the engine's import writes it.
    const text = [
      "// AndeanBackground.environment: a background, its sky, layers and rivers.",
      "background AndeanBackground {",
      "  skyGradientZDepth = 3.478;",
      "  skyBottomColor = #5BB9C0;",
      "}",
      "",
    ].join("\n");
    await using screen = await render(
      <div className="flex h-[400px] w-[900px] flex-col">
        <ReadOnlySourcePreview
          name="data/campaign/environments/AndeanBackground.environment"
          text={text}
          wordWrap={false}
          onPostRender={(node, instance, phase) => painter.paint(node, instance.file, phase)}
        />
      </div>,
      { router: false },
    );
    const texts = (kind: string) =>
      [...((CSS.highlights.get(`beh-${kind}`) as Set<Range> | undefined) ?? [])]
        .map((range) => range.toString())
        .sort();
    await vi.waitFor(() => expect(texts("keyword")).toEqual(["background"]));
    expect(texts("type")).toEqual(["AndeanBackground"]);
    expect(texts("number")).toContain("3.478");
    expect(texts("comment")).toHaveLength(1);
    expect(screen.container).toBeTruthy();
    painter.dispose();
  });

  it("paints a .species diff through the shared diff viewer", async () => {
    appearance = "light";
    const parsed = getRenderablePatch(
      [
        "diff --git a/species/A/A.species b/species/A/A.species",
        "--- a/species/A/A.species",
        "+++ b/species/A/A.species",
        "@@ -1,3 +1,3 @@",
        " species Armadillo {",
        "-  cost = 150bp;",
        "+  cost = 175bp; // dearer",
        " }",
        "",
      ].join("\n"),
    );
    if (parsed?.kind !== "files") throw new Error("Expected file diffs");
    const entries = buildFileDiffEntries(parsed.files);
    let viewer: CodeViewHandle<undefined, undefined> | null = null;
    await using screen = await render(
      <StyledDiffCodeView
        viewerRef={(value) => {
          viewer = value;
        }}
        className="h-[400px] w-[800px]"
        items={entries.map(({ fileDiff, fileKey, fileVersion }) => ({
          type: "diff",
          id: fileKey,
          fileDiff,
          version: fileVersion,
        }))}
        options={{ theme: "pierre-light", diffStyle: "unified" }}
      />,
      { router: false },
    );
    await act(async () => viewer?.getInstance()?.render(true));
    const texts = (kind: string) =>
      [...((CSS.highlights.get(`beh-${kind}`) as Set<Range> | undefined) ?? [])]
        .map((range) => range.toString())
        .sort();
    await vi.waitFor(() => expect(texts("number")).toEqual(["150bp", "175bp"]));
    expect(texts("keyword")).toEqual(["species"]);
    expect(texts("type")).toEqual(["Armadillo"]);
    expect(texts("state")).toEqual(["cost", "cost"]);
    expect(texts("comment")).toEqual(["// dearer"]);
    expect(screen.container).toBeTruthy();
  });

  it("marks a waiting row in a diff through the shared diff viewer", async () => {
    appearance = "dark";
    const parsed = getRenderablePatch(
      [
        "diff --git a/sloth.beh b/sloth.beh",
        "--- a/sloth.beh",
        "+++ b/sloth.beh",
        "@@ -1,3 +1,3 @@",
        " state Dig() {",
        "-  wait_for(p.dig_duration);",
        "+  await after(p.dig_duration);",
        " }",
        "",
      ].join("\n"),
    );
    if (parsed?.kind !== "files") throw new Error("Expected file diffs");
    const entries = buildFileDiffEntries(parsed.files);
    let viewer: CodeViewHandle<undefined, undefined> | null = null;
    await using screen = await render(
      <StyledDiffCodeView
        viewerRef={(value) => {
          viewer = value;
        }}
        className="h-[400px] w-[800px]"
        items={entries.map(({ fileDiff, fileKey, fileVersion }) => ({
          type: "diff",
          id: fileKey,
          fileDiff,
          version: fileVersion,
        }))}
        options={{ theme: "pierre-dark", diffStyle: "unified" }}
      />,
      { router: false },
    );
    await act(async () => viewer?.getInstance()?.render(true));
    await vi.waitFor(() => {
      const marked = rowsOf(screen.container).filter(
        (row) => row.getAttribute("data-beh-line") === "wait",
      );
      expect(marked.map((row) => row.textContent?.trim())).toEqual([
        "wait_for(p.dig_duration);",
        "await after(p.dig_duration);",
      ]);
    });
  });
});

it.each([
  {
    name: "src/app/app_ui.c",
    language: "c",
    source:
      "chunk_api void\napp_screen_to_world(float sx) {}\nvoid click(void) { float x = 0; app_screen_to_world(x); }",
    symbol: "app_screen_to_world",
    reference: "x",
  },
  {
    name: "behaviours/species/capybara.beh",
    language: "text",
    source:
      "behaviour Capybara {\n  params { tick nap = 1s; }\n  state Rest() { await after(p.nap); }\n}",
    symbol: "nap",
    reference: "nap",
  },
] as const)(
  "follows a modified click on a rendered symbol in $name",
  async ({ name, language, source, symbol, reference }) => {
    await getSyntaxHighlighterPromise(language);
    const jump = vi.fn();
    const navigation = createAngelScriptClickNavigation(jump);
    await using screen = await render(
      <div className="flex h-[400px] w-[900px] flex-col">
        <ReadOnlySourcePreview
          name={name}
          text={source}
          wordWrap={false}
          onPostRender={(node, instance, phase) => navigation.attach(node, instance.file, phase)}
        />
      </div>,
      { router: false },
    );
    await vi.waitFor(() => expect(rowsOf(screen.container).length).toBeGreaterThanOrEqual(3));
    if (language === "c") {
      await vi.waitFor(() => {
        const row = rowsOf(screen.container)[2]!;
        const keyword = [...row.querySelectorAll("span")].find(
          (span) => span.textContent === "void",
        );
        expect(keyword).toBeDefined();
        expect(getComputedStyle(keyword!).color).not.toBe(getComputedStyle(row).color);
      });
    }
    const row = rowsOf(screen.container)[2]!;
    const column = source.split("\n")[2]!.lastIndexOf(symbol);
    const rect = textRange(row, column, column + symbol.length)!.getBoundingClientRect();
    const click = { bubbles: true, composed: true, clientX: rect.x + 1, clientY: rect.y + 1 };
    row.dispatchEvent(new MouseEvent("click", click));
    expect(jump).not.toHaveBeenCalled();
    row.dispatchEvent(new MouseEvent("click", { ...click, metaKey: true }));
    // The row clicked comes too: the picker of several definitions opens beside it.
    expect(jump).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ name, contents: source }),
      source.lastIndexOf(symbol),
      expect.any(Function),
      expect.objectContaining({ contextElement: expect.any(Element) }),
    );
    const referenceColumn = source.split("\n")[2]!.lastIndexOf(reference);
    const referenceRange = textRange(row, referenceColumn, referenceColumn + reference.length)!;
    window.getSelection()?.collapse(referenceRange.startContainer, referenceRange.startOffset);
    await vi.waitFor(() => expect(CSS.highlights.get("as-reference")?.size).toBe(2));
    const background = getComputedStyle(row, "::highlight(as-reference)").backgroundColor;
    expect(background).toBe(appearance === "dark" ? "rgb(55, 76, 104)" : "rgb(214, 229, 247)");
    navigation.dispose();
  },
);
