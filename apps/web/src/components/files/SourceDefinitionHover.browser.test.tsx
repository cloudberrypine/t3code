import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import { SourceDefinitionHover } from "./SourceDefinitionHover";

it("shows a definition's comment, declaration and place above the hovered name", async () => {
  const rect = new DOMRect(200, 300, 60, 16);
  const previews = [
    {
      path: "libraries/home.beh",
      line: 3,
      comment: ["// Back to the burrow."],
      code: ["state Return(entity burrow,", "             int tries)"],
    },
  ];
  await using screen = await render(
    <SourceDefinitionHover hover={{ open: true, rect, previews }} />,
  );
  const popup = page.getByText("libraries/home.beh:3");
  await expect.element(popup).toBeVisible();
  await expect.element(page.getByText("// Back to the burrow.")).toBeVisible();
  const code = page.getByText(/state Return\(entity burrow,/);
  // The declaration keeps its lines and their indentation.
  expect(code.element().textContent).toBe("state Return(entity burrow,\n             int tries)");
  // Above the name, starting at it, once placed.
  await vi.waitFor(() => {
    const box = code.element().closest("[data-source-definition-hover]")!.getBoundingClientRect();
    expect(box.bottom).toBeLessThanOrEqual(rect.top);
    expect(Math.abs(box.left - rect.left)).toBeLessThan(2);
  });

  await screen.rerender(<SourceDefinitionHover hover={{ open: false, rect, previews }} />);
  await expect.element(popup).not.toBeInTheDocument();
});
