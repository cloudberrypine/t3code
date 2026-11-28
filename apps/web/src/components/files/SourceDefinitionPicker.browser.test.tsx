import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import { SourceDefinitionPicker } from "./SourceDefinitionPicker";

it("lists several results under the clicked name and opens the one chosen", async () => {
  // The clicked name moves (a scroll) before the menu opens: it opens where the name is now.
  let rect = new DOMRect(120, 900, 50, 16);
  const anchor = { getBoundingClientRect: () => rect };
  rect = new DOMRect(120, 200, 50, 16);
  const choose = vi.fn();
  const onClose = vi.fn();
  const definitions = [
    { path: "src/sim/sim_walk.c", line: 40 },
    { path: "species/Fox/Fox.beh", line: 12, text: "if (tired(self)) await Rest();" },
  ];
  await using screen = await render(
    <SourceDefinitionPicker
      picker={{ open: true, anchor, definitions, choose }}
      onClose={onClose}
    />,
  );
  const use = page.getByRole("menuitem", { name: /tired\(self\)/ });
  await expect.element(use).toBeVisible();
  await expect.element(page.getByText("species/Fox/Fox.beh:12")).toBeVisible();
  // A result without a line's text shows its place alone.
  await expect.element(page.getByRole("menuitem", { name: "src/sim/sim_walk.c:40" })).toBeVisible();
  const box = use.element().closest("[data-source-definition-picker]")!;
  await vi.waitFor(() => {
    const placed = box.getBoundingClientRect();
    expect(placed.top).toBeGreaterThanOrEqual(rect.bottom);
    expect(Math.abs(placed.left - rect.left)).toBeLessThan(2);
  });
  await userEvent.click(use);
  expect(choose).toHaveBeenCalledWith(definitions[1]);

  await screen.rerender(
    <SourceDefinitionPicker
      picker={{ open: true, anchor, definitions, choose }}
      onClose={onClose}
    />,
  );
  await userEvent.keyboard("{Escape}");
  await vi.waitFor(() => expect(onClose).toHaveBeenCalled());
});
