import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vite-plus/test";
import { behaviourColors } from "@t3tools/shared/behaviour";
import { highlightPolyzoniaText } from "@t3tools/shared/polyzonia-text";

import { BehaviourCodeBlock } from "./BehaviourCodeBlock";
import { extractFenceLanguage } from "./MarkdownCodeBlock.logic";

const CODE = `state HangStill(tick duration, bool take_nap) {
  tick rest_until = now + duration;
  if (take_nap) await after(p.settle_before_sleep);
  await until(rest_until);
}
`;

it("colours a beh fence and marks its waiting lines in both themes", () => {
  expect(extractFenceLanguage("language-beh")).toBe("beh");
  for (const [themeName, theme] of [
    ["t3-light", "light"],
    ["pierre-dark", "dark"],
  ] as const) {
    const html = renderToStaticMarkup(<BehaviourCodeBlock code={CODE} themeName={themeName} />);
    const palette = behaviourColors[theme];
    const lines = html.match(/<span class="line"[^>]*>/g) ?? [];
    expect(lines).toHaveLength(5);
    expect(lines.map((line) => line.includes('data-beh-line="wait"'))).toEqual([
      false,
      false,
      true,
      true,
      false,
    ]);
    expect(html).toContain(`color:${palette.wait}`);
    expect(html).toContain(`color:${palette.state}`);
    expect(html).toContain(`inset 3px 0 0 ${palette.waitStripe}`);
    expect(html).not.toContain("background-color");
    // The text survives as written, with a newline between lines and none after the last.
    expect(html.replace(/<[^>]+>/g, "")).toBe(
      CODE.trimEnd().replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;"),
    );
  }
});

it("colours a fence of the engine's text data format with its own analyzer", () => {
  const code = "level P00 {\n  plants = {Cecropia};\n  startingBp = 200bp;\n}\n";
  const palette = behaviourColors.dark;
  const html = renderToStaticMarkup(
    <BehaviourCodeBlock code={code} themeName="pierre-dark" highlight={highlightPolyzoniaText} />,
  );
  expect(html).toContain(`color:${palette.keyword}">level</span>`);
  expect(html).toContain(`color:${palette.event}">Cecropia</span>`);
  expect(html).toContain(`color:${palette.number}">200bp</span>`);
  expect(html).not.toContain("data-beh-line");
  expect(html.replace(/<[^>]+>/g, "")).toBe(code.trimEnd());
});
