import type { ReactNode } from "react";
import { expect, it, vi } from "vite-plus/test";

import { act, render, type Screen } from "../../../test/render";
import { resetEditSessionsForTest } from "./editSession";
import type { LsystemInfo, PlantGrowth, PlantGrowthRequest } from "./lsystemFileActions";
import { LsystemPreview, type LsystemEditorBinding } from "./LsystemPreview";
import type { MeshSaveOutcome } from "./meshFileActions";

// Each Select reports its latest props under its trigger's label, away from the dropdown's portal.
interface SelectProps {
  readonly value: unknown;
  readonly onValueChange: (value: unknown) => void;
  readonly children?: ReactNode;
}
const selects = vi.hoisted(() => new Map<string, SelectProps>());
vi.mock("~/components/ui/select", async () => {
  const { createContext, use } = await import("react");
  const Current = createContext<SelectProps | null>(null);
  return {
    Select: (props: SelectProps) => <Current value={props}>{props.children}</Current>,
    SelectTrigger: (props: { "aria-label"?: string; children?: ReactNode }) => {
      const select = use(Current);
      if (select && props["aria-label"]) selects.set(props["aria-label"], select);
      return <button type="button">{props.children}</button>;
    },
    SelectValue: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
    SelectPopup: () => null,
    SelectItem: () => null,
  };
});

const PATH = "data/lsystems/Fern.json";
const fern = (rule = "A = F[+A][-A]", previewGeneration = 0) =>
  `${JSON.stringify(
    {
      ruleContexts: [
        { rule: "angle = 25", evaluateRightAway: true },
        { rule, evaluateRightAway: false },
      ],
      maxGeneration: 0,
      previewSeed: 1000,
      previewGeneration,
    },
    null,
    4,
  )}\n`;

const ready: LsystemInfo = {
  status: "ready",
  root: "/repo",
  species: ["Fern", "TreeFern"],
  plants: ["Cecropia", "Fern", "TreeFern"],
};

/** The engine's answer: a picture a generation, each one segment longer. */
function grown(request: PlantGrowthRequest): PlantGrowth {
  return {
    status: "rendered",
    command: `python3 dev plant render ${request.species} --seed ${request.seed}`,
    root: "/repo",
    species: request.species,
    buildSeconds: 0.7,
    seconds: 2.1,
    pictures: Array.from({ length: request.generations + 1 }, (_, g) => ({
      asked: g,
      // The plant starts at generation 2 and stops at generation 4.
      generation: Math.max(2, Math.min(g, 4)),
      seed: request.seed,
      ticks: 31 * g,
      alive: true,
      done: g >= 4,
      bounds: { left: -g, right: g, height: 10 * g, depth: 2 },
      segments: g,
      branches: 1,
      leaves: g > 1 ? 2 : 0,
      flowers: 0,
      fruit: 0,
      width: 100,
      height: 200,
      image: `data:image/png;base64,${btoa(`picture ${g}`)}`,
    })),
  };
}

function editorFor(overrides: Partial<LsystemEditorBinding> = {}) {
  const editor: LsystemEditorBinding = {
    sessionKey: `test:${Math.random()}`,
    path: PATH,
    contents: fern(),
    canSave: true,
    save: vi.fn(async (): Promise<MeshSaveOutcome> => ({ status: "saved" })),
    info: vi.fn(async () => ready),
    grow: vi.fn(async (request: PlantGrowthRequest) => grown(request)),
    onDirtyChange: vi.fn(),
    ...overrides,
  };
  return {
    editor,
    element: (next: Partial<LsystemEditorBinding> = {}) => (
      <LsystemPreview editor={{ ...editor, ...next }} />
    ),
  };
}

/** What the view last asked the engine to grow. */
const asked = (editor: LsystemEditorBinding) => {
  const { draft: _draft, ...settings } = vi.mocked(editor.grow).mock.lastCall![0];
  return settings;
};
/** The text the view last asked the engine to grow. */
const grownText = (editor: LsystemEditorBinding) => vi.mocked(editor.grow).mock.lastCall![0].draft;

/** Lets the server calls' answers arrive, a few promise turns deep. */
const settle = () =>
  act(async () => {
    for (let turn = 0; turn < 10; turn++) await Promise.resolve();
  });

function controls(screen: Screen) {
  const text = () => screen.container.textContent ?? "";
  const button = (label: string) =>
    [...screen.container.querySelectorAll("button")].find((node) => node.textContent === label)!;
  const click = async (label: string) => {
    await act(() => button(label).click());
    await settle();
  };
  const select = async (label: string, value: unknown) => {
    await act(() => selects.get(label)!.onValueChange(value));
    await settle();
  };
  const set = async (element: HTMLInputElement | HTMLTextAreaElement, value: string) => {
    const proto = Object.getPrototypeOf(element) as object;
    await act(() => {
      Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(element, value);
      element.dispatchEvent(new Event("input", { bubbles: true }));
    });
  };
  const rules = () => [...screen.container.querySelectorAll("textarea")];
  const slider = () => screen.container.querySelector<HTMLInputElement>('input[type="range"]')!;
  const image = () => screen.container.querySelector("img");
  const key = async (target: Element, init: KeyboardEventInit) => {
    await act(() => {
      target.dispatchEvent(
        new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init }),
      );
    });
    await settle();
  };
  return { text, button, click, select, set, rules, slider, image, key };
}

it("grows the first plant on open and shows each generation on the slider", async () => {
  selects.clear();
  resetEditSessionsForTest();
  const { editor, element } = editorFor();
  await using screen = await render(element(), { router: false });
  await settle();
  const ui = controls(screen);
  // The file's preview seed, and 30 generations where the file names no limit.
  expect(editor.grow).toHaveBeenCalledTimes(1);
  expect(asked(editor)).toEqual({ species: "Fern", seed: 1000, generations: 30 });
  expect(ui.text()).toContain("Grown in 2.1 s (build 0.7 s)");
  // The last picture first: the plant stopped growing at generation 4. It starts at generation
  // 2, so generations 0 and 1 (the same picture) are left out: 2 to 30 on the slider.
  expect(ui.slider().max).toBe("28");
  expect(ui.text()).toContain("Generation 4 (grows no more)");
  await ui.set(ui.slider(), "0");
  expect(ui.image()!.src).toBe(`data:image/png;base64,${btoa("picture 2")}`);
  expect(ui.text()).toContain("Generation 2");
  expect(ui.text()).not.toContain("grows no more");
  expect(ui.text()).toContain("2 segments, 1 branch, 2 leaves, 0 flowers, 0 fruit");
  expect(ui.text()).toContain("4 cm wide, 20 cm tall, roots 2 cm deep");
  // A plant or a host grows at once; a new seed on Enter.
  await ui.select("Plant", "TreeFern");
  expect(asked(editor)).toEqual({
    species: "TreeFern",
    seed: 1000,
    generations: 30,
  });
  await ui.select("Host plant", "Cecropia");
  expect(asked(editor)).toEqual({
    species: "TreeFern",
    seed: 1000,
    generations: 30,
    host: "Cecropia",
  });
  const [seed, generations] = [
    ...screen.container.querySelectorAll<HTMLInputElement>('input[inputmode="numeric"]'),
  ];
  await ui.set(seed!, "7");
  await ui.set(generations!, "3");
  expect(editor.grow).toHaveBeenCalledTimes(3);
  await ui.key(generations!, { key: "Enter" });
  expect(asked(editor)).toEqual({
    species: "TreeFern",
    seed: 7,
    generations: 3,
    host: "Cecropia",
  });
  // A seed that is no whole number grows nothing.
  await ui.set(seed!, "x");
  expect(ui.button("Grow").disabled).toBe(true);
});

it("saves an edited rule in place and grows the file as saved", async () => {
  selects.clear();
  resetEditSessionsForTest();
  const { editor, element } = editorFor();
  await using screen = await render(element(), { router: false });
  await settle();
  const ui = controls(screen);
  expect(ui.rules().map((rule) => rule.value)).toEqual(["angle = 25", "A = F[+A][-A]"]);
  expect(ui.button("Save").disabled).toBe(true);
  await ui.set(ui.rules()[1]!, "A = F[+A]");
  expect(editor.onDirtyChange).toHaveBeenLastCalledWith(true);
  expect(ui.text()).toContain("Unsaved edits");
  // Unsaved text is not grown.
  expect(editor.grow).toHaveBeenCalledTimes(1);
  await ui.click("Save");
  // Written only while the file still holds the text the edit began on.
  expect(vi.mocked(editor.save).mock.calls[0]).toEqual([fern("A = F[+A]"), fern()]);
  expect(ui.text()).toContain("Saved");
  expect(editor.onDirtyChange).toHaveBeenLastCalledWith(false);
  expect(editor.grow).toHaveBeenCalledTimes(2);
  // The save's own echo from disk grows nothing again.
  await screen.rerender(element({ contents: fern("A = F[+A]") }));
  await settle();
  expect(editor.grow).toHaveBeenCalledTimes(2);
  // The keyboard saves from the rule's field.
  await ui.set(ui.rules()[1]!, "A = F");
  await ui.key(ui.rules()[1]!, { key: "s", metaKey: true });
  expect(vi.mocked(editor.save).mock.calls[1]).toEqual([fern("A = F"), fern("A = F[+A]")]);
  expect(editor.grow).toHaveBeenCalledTimes(3);
});

it("follows the file on disk, growing it again, and asks before dropping unsaved edits", async () => {
  selects.clear();
  resetEditSessionsForTest();
  const { editor, element } = editorFor();
  await using screen = await render(element(), { router: false });
  await settle();
  const ui = controls(screen);
  // An agent changes the rule: the view reads it and grows it.
  await screen.rerender(element({ contents: fern("A = FF") }));
  await settle();
  expect(ui.rules()[1]!.value).toBe("A = FF");
  expect(editor.grow).toHaveBeenCalledTimes(2);
  // Over an unsaved edit, the change waits for the user.
  await ui.set(ui.rules()[1]!, "A = FFF");
  await screen.rerender(element({ contents: fern("A = G") }));
  await settle();
  expect(ui.text()).toContain("The file changed on disk");
  expect(ui.rules()[1]!.value).toBe("A = FFF");
  expect(ui.button("Save").disabled).toBe(true);
  await ui.click("Keep my edits");
  expect(ui.text()).not.toContain("changed on disk");
  expect(ui.text()).toContain("Unsaved edits");
  await screen.rerender(element({ contents: fern("A = H") }));
  await settle();
  await ui.click("Reload from disk");
  expect(ui.rules()[1]!.value).toBe("A = H");
  expect(editor.grow).toHaveBeenCalledTimes(3);
});

it("keeps the edits when a save finds the file changed on disk", async () => {
  selects.clear();
  resetEditSessionsForTest();
  const save = vi.fn(async (): Promise<MeshSaveOutcome> => ({
    status: "changed",
    contents: fern("A = Z"),
  }));
  const { editor, element } = editorFor({ save });
  await using screen = await render(element(), { router: false });
  await settle();
  const ui = controls(screen);
  await ui.set(ui.rules()[1]!, "A = Y");
  await ui.click("Save");
  expect(ui.text()).toContain("Not saved: the file changed on disk");
  expect(ui.text()).toContain("The file changed on disk");
  expect(ui.rules()[1]!.value).toBe("A = Y");
  expect(editor.grow).toHaveBeenCalledTimes(1);
});

it("says why it grows nothing, and what a failed growth ran", async () => {
  selects.clear();
  resetEditSessionsForTest();
  const unavailable = editorFor({
    info: vi.fn(async (): Promise<LsystemInfo> => ({
      status: "unavailable",
      reason: "No prefab in data/prefabs grows this L-system.",
    })),
  });
  {
    await using screen = await render(unavailable.element(), { router: false });
    await settle();
    expect(screen.container.textContent).toContain(
      "Not grown: No prefab in data/prefabs grows this L-system.",
    );
    expect(unavailable.editor.grow).not.toHaveBeenCalled();
    // The rules stay editable.
    expect(controls(screen).rules()).toHaveLength(2);
  }
  resetEditSessionsForTest();
  const failing = editorFor({
    grow: vi.fn(async (): Promise<PlantGrowth> => ({
      status: "failed",
      command: "python3 dev plant render Fern --seed 1000",
      reason: "rule 2: unknown symbol Q.",
    })),
  });
  await using screen = await render(failing.element(), { router: false });
  await settle();
  expect(screen.container.textContent).toContain(
    "The growth failed (python3 dev plant render Fern --seed 1000): rule 2: unknown symbol Q.",
  );
});

it("stops a growth that a newer one replaces, and opens at the file's preview generation", async () => {
  selects.clear();
  resetEditSessionsForTest();
  const signals: AbortSignal[] = [];
  const grow = vi.fn((request: PlantGrowthRequest, signal: AbortSignal) => {
    signals.push(signal);
    // The first growth never answers by itself.
    return signals.length === 1
      ? new Promise<PlantGrowth>(() => {})
      : Promise.resolve(grown(request));
  });
  const { element } = editorFor({ contents: fern(undefined, 3), grow });
  await using screen = await render(element(), { router: false });
  await settle();
  const ui = controls(screen);
  expect(ui.text()).toContain("Growing…");
  await ui.select("Plant", "TreeFern");
  expect(signals[0]!.aborted).toBe(true);
  expect(signals[1]!.aborted).toBe(false);
  // Generation 3 is the second picture: the plant starts at 2.
  expect(ui.slider().value).toBe("1");
  expect(ui.text()).toContain("Generation 3");
  // Rules typed since the picture say so.
  await ui.set(ui.rules()[1]!, "A = F");
  expect(ui.text()).toContain("Your latest edits are not grown yet. Grow shows them.");
  await screen.unmount();
  expect(signals[1]!.aborted).toBe(true);
});

it("grows the rules as typed, before a save, and a save of what was grown grows nothing again", async () => {
  selects.clear();
  resetEditSessionsForTest();
  const { editor, element } = editorFor();
  await using screen = await render(element(), { router: false });
  await settle();
  const ui = controls(screen);
  expect(grownText(editor)).toBe(fern());
  await ui.set(ui.rules()[1]!, "A = F[+A]");
  await ui.click("Grow");
  expect(grownText(editor)).toBe(fern("A = F[+A]"));
  expect(ui.text()).toContain("Grown from your unsaved edits.");
  // The keyboard grows from the rules too.
  await ui.set(ui.rules()[1]!, "A = FF");
  await ui.key(ui.rules()[1]!, { key: "Enter", metaKey: true });
  expect(grownText(editor)).toBe(fern("A = FF"));
  expect(editor.grow).toHaveBeenCalledTimes(3);
  await ui.click("Save");
  expect(vi.mocked(editor.save).mock.calls[0]![0]).toBe(fern("A = FF"));
  expect(editor.grow).toHaveBeenCalledTimes(3);
  expect(ui.text()).not.toContain("unsaved edits");
  // An agent's change still regrows, its text.
  await screen.rerender(element({ contents: fern("A = G") }));
  await settle();
  expect(grownText(editor)).toBe(fern("A = G"));
});

it("grows edits typed while a save of the grown text runs only when asked", async () => {
  selects.clear();
  resetEditSessionsForTest();
  let finishSave: (outcome: MeshSaveOutcome) => void = () => {};
  const save = vi.fn(
    () =>
      new Promise<MeshSaveOutcome>((resolve) => {
        finishSave = resolve;
      }),
  );
  const { editor, element } = editorFor({ save });
  await using screen = await render(element(), { router: false });
  await settle();
  const ui = controls(screen);
  await ui.set(ui.rules()[1]!, "A = F[+A]");
  await ui.click("Grow");
  await ui.click("Save");
  await ui.set(ui.rules()[1]!, "A = FFF");
  await act(() => finishSave({ status: "saved" }));
  await settle();
  expect(grownText(editor)).toBe(fern("A = F[+A]"));
  expect(editor.grow).toHaveBeenCalledTimes(2);
  expect(ui.text()).toContain("Your latest edits are not grown yet. Grow shows them.");
});

it("grows a text again on save when its growth failed", async () => {
  selects.clear();
  resetEditSessionsForTest();
  let fail = true;
  const grow = vi.fn(async (request: PlantGrowthRequest) =>
    request.draft === fern("A = F[+A]") && fail
      ? ({ status: "error", reason: "the build failed" } as PlantGrowth)
      : grown(request),
  );
  const { editor, element } = editorFor({ grow });
  await using screen = await render(element(), { router: false });
  await settle();
  const ui = controls(screen);
  await ui.set(ui.rules()[1]!, "A = F[+A]");
  await ui.click("Grow");
  expect(ui.text()).toContain("Not grown: the build failed");
  fail = false;
  await ui.click("Save");
  expect(editor.grow).toHaveBeenCalledTimes(3);
  expect(grownText(editor)).toBe(fern("A = F[+A]"));
  expect(ui.image()).not.toBeNull();
});

it("says the picture is of an older text while the latest edits grow", async () => {
  selects.clear();
  resetEditSessionsForTest();
  const grow = vi.fn((request: PlantGrowthRequest) =>
    request.draft === fern() ? Promise.resolve(grown(request)) : new Promise<PlantGrowth>(() => {}),
  );
  const { element } = editorFor({ grow });
  await using screen = await render(element(), { router: false });
  await settle();
  const ui = controls(screen);
  await ui.set(ui.rules()[1]!, "A = F");
  await ui.click("Grow");
  expect(ui.image()).not.toBeNull();
  expect(ui.text()).toContain("The picture is of an older text. Your latest edits are growing.");
});

it("says when the checkout's CLI did not build and its last build grew the picture", async () => {
  selects.clear();
  resetEditSessionsForTest();
  const warning = "The checkout's CLI did not build, so its last build grew this: ninja: error";
  const { element } = editorFor({
    grow: vi.fn(async (request: PlantGrowthRequest) => ({ ...grown(request), warning })),
  });
  await using screen = await render(element(), { router: false });
  await settle();
  expect(controls(screen).image()).not.toBeNull();
  expect(screen.container.textContent).toContain(warning);
});
