import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import { SourceOutlineMenu } from "./SourceOutlineMenu";

const contents = `library Home {
  params {
    int reach = 3;
  }
  state Return() { wait_for(1t); }
}
behaviour Fox {
  initial state Main() { await Home::Return(); }
}
`;

it("lists a .beh file's symbols, filters them by name and reveals the one chosen", async () => {
  const onReveal = vi.fn();
  await using _screen = await render(
    <SourceOutlineMenu path="species/Fox/Fox.beh" contents={contents} onReveal={onReveal} />,
  );
  await userEvent.click(page.getByRole("button", { name: "Outline" }));
  const items = page.getByRole("menuitem");
  await expect.element(items.first()).toBeVisible();
  expect(items.elements().map((item) => item.textContent)).toEqual([
    "Homelibrary",
    "paramsparams",
    "reachparam",
    "Returnstate",
    "Foxbehaviour",
    "Mainstate",
  ]);
  await userEvent.type(page.getByRole("textbox", { name: "Filter symbols" }), "re");
  await vi.waitFor(() =>
    expect(items.elements().map((item) => item.textContent)).toEqual(["reachparam", "Returnstate"]),
  );
  await userEvent.click(page.getByRole("menuitem", { name: /Return/ }));
  expect(onReveal).toHaveBeenCalledWith(5);
});

it("offers no outline for a file that declares nothing", async () => {
  await using screen = await render(
    <SourceOutlineMenu path="notes.beh" contents="// nothing here" onReveal={() => {}} />,
  );
  expect(screen.container.querySelector("button")).toBeNull();
});
