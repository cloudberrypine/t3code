import "~/index.css";
import { useEffect, useSyncExternalStore, type ReactNode } from "react";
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

/**
 * The engine's answer: the generation asked, framed on itself at the size asked. The plant is
 * 5 cm wide and 10 cm tall a generation, from its base at the picture's bottom middle, and grows
 * no more past generation 20.
 */
function grown(request: PlantGrowthRequest, engine = ""): PlantGrowth {
  const g = request.generation;
  const reached = Math.min(g, 20);
  // A window is drawn at the whole plant's shape, as the engine's --view draws it.
  const view = request.view;
  const pxPerCm = view ? request.size / 2 / view.width : request.size / (10 * (reached + 1));
  return {
    status: "rendered",
    command: `build/polyzonia plant-render ${request.species} --generation ${g}`,
    root: "/repo",
    species: request.species,
    engine,
    timings: { build: 0, compile: 2, render: 60, read: 0.1 },
    seconds: 0.07,
    picture: {
      asked: g,
      generation: reached,
      seed: request.seed,
      ticks: 31 * g,
      alive: true,
      done: g >= 20,
      bounds: { left: -reached, right: reached, height: 10 * reached, depth: 2 },
      segments: reached,
      branches: 1,
      leaves: reached > 1 ? 2 : 0,
      flowers: 0,
      fruit: 0,
      width: request.size / 2,
      height: request.size,
      pxPerCm,
      baseX: view ? request.size / 4 - view.x * pxPerCm : request.size / 4,
      baseY: view ? request.size / 2 - view.y * pxPerCm : request.size,
      image: view
        ? `data:image/png;base64,${btoa(`view ${g} ${view.x} ${view.y} ${view.width}`)}`
        : `data:image/png;base64,${btoa(`picture ${g} ${request.draft.length}`)}`,
      ...(view ? { view: { ...view, height: 2 * view.width } } : {}),
    },
  };
}
const imageOf = (request: Pick<PlantGrowthRequest, "generation" | "draft">) =>
  `data:image/png;base64,${btoa(`picture ${request.generation} ${request.draft.length}`)}`;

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
    // A panel as the file preview gives it: a column of a set size.
    element: (next: Partial<LsystemEditorBinding> = {}) => (
      <div style={{ display: "flex", flexDirection: "column", width: 400, height: 600 }}>
        <LsystemPreview editor={{ ...editor, ...next }} />
      </div>
    ),
  };
}

/** A growth that answers only when the test says. */
function heldGrowth() {
  const calls: {
    readonly request: PlantGrowthRequest;
    readonly signal: AbortSignal;
    readonly answer: (result?: PlantGrowth) => Promise<void>;
  }[] = [];
  const grow = vi.fn(
    (request: PlantGrowthRequest, signal: AbortSignal) =>
      new Promise<PlantGrowth>((resolve) => {
        calls.push({
          request,
          signal,
          answer: async (result = grown(request)) => {
            resolve(result);
            await settle();
          },
        });
      }),
  );
  return { grow, calls };
}

/** The picture's room in the panel, CSS pixels: the panel less its padding. */
const panelRoom = (screen: Screen) => {
  const panel = screen.container.querySelector<HTMLElement>(".min-h-40")!;
  return { width: panel.clientWidth - 16, height: panel.clientHeight - 16, panel };
};

/** The generations the view asked for, in order. */
const generationsAsked = (editor: LsystemEditorBinding) =>
  vi.mocked(editor.grow).mock.calls.map(([request]) => request.generation);
/** The texts the view asked to grow, each once, in order. */
const textsAsked = (editor: LsystemEditorBinding) => [
  ...new Set(vi.mocked(editor.grow).mock.calls.map(([request]) => request.draft)),
];

/** Lets the server calls' answers arrive, a few promise turns deep. */
const settle = () =>
  act(async () => {
    for (let turn = 0; turn < 10; turn++) await Promise.resolve();
  });

/** Waits until no growth is asked for between two looks: the neighbours' prefetch is done. */
const idle = async (grow: LsystemEditorBinding["grow"]) => {
  let last = -1;
  await vi.waitFor(async () => {
    await settle();
    const now = vi.mocked(grow).mock.calls.length;
    const was = last;
    last = now;
    expect(now).toBe(was);
  });
};

/** Opens the view: its panel's size arrives from a resize observer, and then its first growth. */
const opened = async (grow: LsystemEditorBinding["grow"]) => {
  await vi.waitFor(() => expect(grow).toHaveBeenCalled());
  await settle();
};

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

it("draws the generation shown at the panel's size, then the slider's neighbours behind it", async () => {
  selects.clear();
  resetEditSessionsForTest();
  const { editor, element } = editorFor();
  await using screen = await render(element(), { router: false });
  await opened(editor.grow);
  const ui = controls(screen);
  // The slider's end first, 30 where the file names no limit, at the file's preview seed and
  // the panel's device pixels: the panel's longer side with no window yet.
  const first = vi.mocked(editor.grow).mock.calls[0]![0];
  expect(first).toMatchObject({ species: "Fern", seed: 1000, generation: 30, draft: fern() });
  const panel = screen.container.querySelector<HTMLElement>(".min-h-40")!;
  const longer = Math.max(panel.clientWidth, panel.clientHeight) - 16;
  expect(first.size).toBe(Math.ceil((longer * devicePixelRatio) / 64) * 64);
  // Then its neighbours, never past the slider's end.
  expect(generationsAsked(editor)).toEqual([30, 29, 28, 27]);
  expect(ui.slider().max).toBe("30");
  expect(ui.image()!.src).toBe(imageOf({ generation: 30, draft: fern() }));
  expect(ui.text()).toContain("Generation 20 (grows no more)");
  expect(ui.text()).toContain("Drawn in");
  // A neighbour drawn already shows at once, and only its new neighbour is drawn behind it.
  await ui.set(ui.slider(), "29");
  expect(ui.image()!.src).toBe(imageOf({ generation: 29, draft: fern() }));
  expect(generationsAsked(editor)).toEqual([30, 29, 28, 27, 26]);
  // Another generation asks once, then its own neighbours.
  await ui.set(ui.slider(), "10");
  expect(generationsAsked(editor).slice(5)).toEqual([10, 9, 11, 8, 12, 7, 13]);
  expect(ui.text()).toContain("Generation 10");
  expect(ui.text()).toContain("10 segments, 1 branch, 2 leaves, 0 flowers, 0 fruit");
  expect(ui.text()).toContain("20 cm wide, 100 cm tall, roots 2 cm deep");
  // Laid in the slider's last generation's window, so the plant keeps its scale: generation 10
  // is 55 by 110 cm of the window's 105 by 210 (generation 20's, which 30 reached), whose
  // middle is 105 cm above the base.
  const room = panelRoom(screen);
  const s = Math.min(room.width / 105, room.height / 210);
  const placed = ui.image()!.style;
  expect(Number.parseFloat(placed.width)).toBeCloseTo(55 * s, 3);
  expect(Number.parseFloat(placed.height)).toBeCloseTo(110 * s, 3);
  expect(Number.parseFloat(placed.left)).toBeCloseTo(room.width / 2 - 27.5 * s, 3);
  expect(Number.parseFloat(placed.top)).toBeCloseTo(room.height / 2 - 5 * s, 3);
  // A plant, a host or a seed draws again at once.
  await ui.select("Plant", "TreeFern");
  expect(vi.mocked(editor.grow).mock.lastCall![0]).toMatchObject({ species: "TreeFern" });
  await ui.select("Host plant", "Cecropia");
  expect(vi.mocked(editor.grow).mock.lastCall![0]).toMatchObject({ host: "Cecropia" });
  const [seed, generations] = [
    ...screen.container.querySelectorAll<HTMLInputElement>('input[inputmode="numeric"]'),
  ];
  await ui.set(seed!, "7");
  expect(vi.mocked(editor.grow).mock.lastCall![0]).toMatchObject({ seed: 7 });
  // Fewer generations bring the slider back to its new end.
  await ui.set(generations!, "3");
  expect(ui.slider().max).toBe("3");
  expect(ui.slider().value).toBe("3");
});

it("asks one growth at a time, the newest wish next, and stops one drawn behind for the one shown", async () => {
  selects.clear();
  resetEditSessionsForTest();
  const { grow, calls } = heldGrowth();
  const { element } = editorFor({ grow });
  await using screen = await render(element(), { router: false });
  await opened(grow);
  const ui = controls(screen);
  expect(calls.map((call) => call.request.generation)).toEqual([30]);
  expect(ui.text()).toContain("Growing with the engine…");
  await calls[0]!.answer();
  expect(ui.image()!.src).toBe(imageOf({ generation: 30, draft: fern() }));
  // Behind it, a neighbour; a new generation shown stops it, on the server too.
  expect(calls.map((call) => call.request.generation)).toEqual([30, 29]);
  await ui.set(ui.slider(), "5");
  expect(calls[1]!.signal.aborted).toBe(true);
  expect(calls.map((call) => call.request.generation)).toEqual([30, 29, 5]);
  // A drag while it grows asks nothing more until it answers, then only where it stopped.
  await ui.set(ui.slider(), "6");
  await ui.set(ui.slider(), "7");
  expect(calls).toHaveLength(3);
  await calls[2]!.answer();
  // The picture drawn shows until the one asked is drawn.
  expect(ui.image()!.src).toBe(imageOf({ generation: 30, draft: fern() }));
  expect(calls.map((call) => call.request.generation)).toEqual([30, 29, 5, 7]);
  await calls[3]!.answer();
  expect(ui.image()!.src).toBe(imageOf({ generation: 7, draft: fern() }));
  expect(calls.map((call) => call.request.generation)).toEqual([30, 29, 5, 7, 6]);
  // A closed view stops its growth.
  await screen.unmount();
  expect(calls[4]!.signal.aborted).toBe(true);
});

it("grows each edit as typed, and keeps the last picture with the error for a text that does not grow", async () => {
  selects.clear();
  resetEditSessionsForTest();
  const grow = vi.fn(async (request: PlantGrowthRequest): Promise<PlantGrowth> =>
    request.draft.includes("Q")
      ? {
          status: "failed",
          command: "python3 tools/gen_lsystems.py --one Fern.json",
          reason: "Fern.json (as edited):6:20: error: unknown symbol Q",
        }
      : grown(request),
  );
  const { editor, element } = editorFor({ grow });
  await using screen = await render(element(), { router: false });
  await opened(grow);
  const ui = controls(screen);
  // An edit after a pause grows at once, unsaved.
  await ui.set(ui.rules()[1]!, "A = F[+A]");
  await settle();
  expect(textsAsked(editor)).toEqual([fern(), fern("A = F[+A]")]);
  expect(ui.image()!.src).toBe(imageOf({ generation: 30, draft: fern("A = F[+A]") }));
  expect(ui.text()).toContain("Grown from your unsaved edits.");
  // Edits close together grow the last of them, once they pause.
  await ui.set(ui.rules()[1]!, "A = F1");
  await ui.set(ui.rules()[1]!, "A = F12");
  await ui.set(ui.rules()[1]!, "A = F123");
  await vi.waitFor(() => expect(textsAsked(editor).at(-1)).toBe(fern("A = F123")));
  await settle();
  expect(textsAsked(editor)).not.toContain(fern("A = F12"));
  expect(ui.image()!.src).toBe(imageOf({ generation: 30, draft: fern("A = F123") }));
  // A text that does not grow keeps the last picture and says why, and draws nothing behind it.
  const before = grow.mock.calls.length;
  await ui.set(ui.rules()[1]!, "A = Q");
  await vi.waitFor(() => expect(textsAsked(editor).at(-1)).toBe(fern("A = Q")));
  await settle();
  expect(grow.mock.calls.length).toBe(before + 1);
  expect(ui.image()!.src).toBe(imageOf({ generation: 30, draft: fern("A = F123") }));
  expect(screen.container.querySelector('[role="alert"]')!.textContent).toBe(
    "The growth failed (python3 tools/gen_lsystems.py --one Fern.json): Fern.json (as edited):6:20: error: unknown symbol Q",
  );
  expect(ui.text()).not.toContain("Grown from your unsaved edits.");
  // Asked again only when asked, from the button or the keyboard.
  await ui.click("Grow again");
  expect(grow.mock.calls.length).toBe(before + 2);
  await ui.key(ui.rules()[1]!, { key: "Enter", metaKey: true });
  expect(grow.mock.calls.length).toBe(before + 3);
  // Mended, it grows again and the note goes.
  await ui.set(ui.rules()[1]!, "A = F");
  await vi.waitFor(() =>
    expect(ui.image()!.src).toBe(imageOf({ generation: 30, draft: fern("A = F") })),
  );
  expect(screen.container.querySelector('[role="alert"]')).toBeNull();
});

it("saves an edited rule in place, and a save of what was grown grows nothing again", async () => {
  selects.clear();
  resetEditSessionsForTest();
  const { editor, element } = editorFor();
  await using screen = await render(element(), { router: false });
  await opened(editor.grow);
  const ui = controls(screen);
  expect(ui.rules().map((rule) => rule.value)).toEqual(["angle = 25", "A = F[+A][-A]"]);
  expect(ui.button("Save").disabled).toBe(true);
  await ui.set(ui.rules()[1]!, "A = F[+A]");
  await settle();
  expect(editor.onDirtyChange).toHaveBeenLastCalledWith(true);
  expect(ui.text()).toContain("Unsaved edits");
  await idle(editor.grow);
  const grown = vi.mocked(editor.grow).mock.calls.length;
  await ui.click("Save");
  // Written only while the file still holds the text the edit began on.
  expect(vi.mocked(editor.save).mock.calls[0]).toEqual([fern("A = F[+A]"), fern()]);
  expect(ui.text()).toContain("Saved");
  expect(editor.onDirtyChange).toHaveBeenLastCalledWith(false);
  // The save's own echo from disk grows nothing again.
  await screen.rerender(element({ contents: fern("A = F[+A]") }));
  await settle();
  expect(vi.mocked(editor.grow).mock.calls.length).toBe(grown);
  // The keyboard saves from the rule's field.
  await ui.set(ui.rules()[1]!, "A = F");
  await ui.key(ui.rules()[1]!, { key: "s", metaKey: true });
  expect(vi.mocked(editor.save).mock.calls[1]).toEqual([fern("A = F"), fern("A = F[+A]")]);
});

it("follows the file on disk, growing it again, and asks before dropping unsaved edits", async () => {
  selects.clear();
  resetEditSessionsForTest();
  const { editor, element } = editorFor();
  await using screen = await render(element(), { router: false });
  await opened(editor.grow);
  const ui = controls(screen);
  // An agent changes the rule: the view reads it and grows it.
  await screen.rerender(element({ contents: fern("A = FF") }));
  await settle();
  expect(ui.rules()[1]!.value).toBe("A = FF");
  expect(textsAsked(editor)).toEqual([fern(), fern("A = FF")]);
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
  await vi.waitFor(() => expect(textsAsked(editor).at(-1)).toBe(fern("A = H")));
  expect(textsAsked(editor)).not.toContain(fern("A = G"));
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
  await opened(editor.grow);
  const ui = controls(screen);
  await ui.set(ui.rules()[1]!, "A = Y");
  await ui.click("Save");
  expect(ui.text()).toContain("Not saved: the file changed on disk");
  expect(ui.text()).toContain("The file changed on disk");
  expect(ui.rules()[1]!.value).toBe("A = Y");
});

it("says why it grows nothing, and what a failed growth ran", async () => {
  selects.clear();
  resetEditSessionsForTest();
  const outside =
    "Fern is not in the engine yet, so it cannot be grown here. Its rules can still be edited and saved.";
  const unavailable = editorFor({
    info: vi.fn(async (): Promise<LsystemInfo> => ({ status: "unavailable", reason: outside })),
  });
  {
    await using screen = await render(unavailable.element(), { router: false });
    await settle();
    expect(screen.container.textContent).toContain(`Not grown: ${outside}`);
    // The rules stay editable and saveable, and nothing tries a growth.
    const ui = controls(screen);
    expect(ui.rules()).toHaveLength(2);
    await ui.set(ui.rules()[1]!, "A = F[+A]");
    await ui.key(ui.rules()[1]!, { key: "Enter", metaKey: true });
    await ui.click("Save");
    expect(vi.mocked(unavailable.editor.save).mock.calls[0]).toEqual([fern("A = F[+A]"), fern()]);
    expect(ui.text()).toContain("Saved");
    expect(unavailable.editor.grow).not.toHaveBeenCalled();
  }
  resetEditSessionsForTest();
  const failing = editorFor({
    grow: vi.fn(async (): Promise<PlantGrowth> => ({
      status: "failed",
      command: "build/polyzonia plant-render Fern --generation 30",
      reason: "rule 2: unknown symbol Q.",
    })),
  });
  await using screen = await render(failing.element(), { router: false });
  await opened(failing.editor.grow);
  expect(screen.container.textContent).toContain(
    "The growth failed (build/polyzonia plant-render Fern --generation 30): rule 2: unknown symbol Q.",
  );
  // Nothing behind a text that does not grow.
  expect(failing.editor.grow).toHaveBeenCalledTimes(1);
});

it("opens at the file's preview generation, and lets go of the pictures of an older CLI", async () => {
  selects.clear();
  resetEditSessionsForTest();
  let engine = "head-1";
  const grow = vi.fn(async (request: PlantGrowthRequest) => grown(request, engine));
  const { editor, element } = editorFor({ contents: fern("A = F[+A][-A]", 12), grow });
  await using screen = await render(element(), { router: false });
  await opened(grow);
  const ui = controls(screen);
  expect(generationsAsked(editor)).toEqual([12, 30, 11, 13, 10, 14, 9, 15]);
  // The checkout's CLI is built anew: what it draws next lets the older pictures go.
  engine = "head-2";
  await ui.set(ui.slider(), "20");
  const before = grow.mock.calls.length;
  await ui.set(ui.slider(), "12");
  expect(grow.mock.calls.length).toBeGreaterThan(before);
  expect(grow.mock.calls[before]![0].generation).toBe(12);
});

it("says when the checkout's CLI did not build and its last build grew the picture", async () => {
  selects.clear();
  resetEditSessionsForTest();
  const warning = "The checkout's CLI did not build, so its last build grew this: ninja: error";
  const { editor, element } = editorFor({
    grow: vi.fn(async (request: PlantGrowthRequest) => ({ ...grown(request), warning })),
  });
  await using screen = await render(element(), { router: false });
  await opened(editor.grow);
  expect(controls(screen).image()).not.toBeNull();
  expect(screen.container.textContent).toContain(warning);
});

it("zooms about the pointer and pans as the game does, easing, then draws the window sharp once it rests", async () => {
  selects.clear();
  resetEditSessionsForTest();
  const { editor, element } = editorFor();
  await using screen = await render(element(), { router: false });
  await opened(editor.grow);
  const ui = controls(screen);
  const room = panelRoom(screen);
  const s = Math.min(room.width / 105, room.height / 210);
  const box = room.panel.getBoundingClientRect();
  const middle = { clientX: box.left + box.width / 2, clientY: box.top + box.height / 2 };
  const width = () => Number.parseFloat(ui.image()!.style.width);
  const asks = () => vi.mocked(editor.grow).mock.calls.length;
  const before = asks();
  // Five notches up, about the pointer (here the middle): the target 1 + 5 x 0.075, eased to on
  // the next frames, the picture moving every frame with no engine call.
  await act(() => {
    room.panel.dispatchEvent(
      new WheelEvent("wheel", { deltaY: -500, bubbles: true, cancelable: true, ...middle }),
    );
  });
  const zoom = 1.375;
  // (Each frame's step is the camera's unit test: here only where it ends, at any load.)
  await vi.waitFor(() => expect(width()).toBeCloseTo(105 * s * zoom, 3));
  // Where it came to rest: the panel's window alone, at the panel's device pixels.
  await vi.waitFor(() => expect(vi.mocked(editor.grow).mock.lastCall![0].view).toBeDefined());
  await settle();
  const views = vi
    .mocked(editor.grow)
    .mock.calls.slice(before)
    .filter(([request]) => request.view);
  // Asked once, for where the ease ends, not on its way there.
  expect(views).toHaveLength(1);
  const asked = views[0]![0];
  expect(asked.generation).toBe(30);
  expect(asked.view!.x).toBeCloseTo(0, 0);
  expect(asked.view!.y).toBeCloseTo(-105, 0);
  // The window's shape is the whole plant's (1 by 2), widened to cover the panel's.
  const shownWidth = room.width / (s * zoom);
  const shownHeight = room.height / (s * zoom);
  expect(asked.view!.width).toBeCloseTo(Math.max(shownWidth, shownHeight / 2), 2);
  expect(asked.size % 64).toBe(0);
  const sharp = () => screen.container.querySelector<HTMLImageElement>("img[data-view]");
  await vi.waitFor(() => expect(sharp()).not.toBeNull());
  expect(sharp()!.src).toContain(btoa(`view 30 ${asked.view!.x}`).slice(0, 8));
  expect(Number.parseFloat(sharp()!.style.width)).toBeCloseTo(asked.view!.width * s * zoom, 2);
  // A flick: 30 px in one sample takes 0.4 of it, then glides on, each frame 0.9 of the last,
  // both pictures together: 12 / (1 - 0.9) more.
  const left = Number.parseFloat(ui.image()!.style.left);
  const at = (dx: number) => ({ clientX: middle.clientX + dx, clientY: middle.clientY });
  await act(() => {
    room.panel.dispatchEvent(
      new PointerEvent("pointerdown", { bubbles: true, pointerId: 1, button: 0, ...at(0) }),
    );
    room.panel.dispatchEvent(
      new PointerEvent("pointermove", { bubbles: true, pointerId: 1, ...at(30) }),
    );
    room.panel.dispatchEvent(
      new PointerEvent("pointerup", { bubbles: true, pointerId: 1, ...at(30) }),
    );
  });
  // At least the sample's 12 px at once (a frame may already have glided on).
  expect(Number.parseFloat(ui.image()!.style.left)).toBeGreaterThan(left + 12 - 1e-3);
  // It glides to 12 / (1 - 0.9) past the release, the window there drawn sharp: the world moved
  // right, so the window left.
  await vi.waitFor(() =>
    expect(Number.parseFloat(ui.image()!.style.left) - left).toBeCloseTo(132, 3),
  );
  await vi.waitFor(() => {
    const next = vi.mocked(editor.grow).mock.lastCall![0];
    expect(next.view!.x).toBeCloseTo(-132 / (s * zoom), 2);
    expect(atob(sharp()!.src.split(",")[1]!)).toBe(
      `view 30 ${next.view!.x} ${next.view!.y} ${next.view!.width}`,
    );
  });
  // A double-click shows the whole plant again, with no window over it.
  await act(() => {
    room.panel.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
  });
  expect(sharp()).toBeNull();
  expect(width()).toBeCloseTo(105 * s, 3);
});

/** A fuller file: its growth's own fields and a branch type with every kind of field. */
const fullFern = (maxLength = "40.5") =>
  `{
    "ruleContexts": [
        {
            "rule": "A = F[+A][-A]",
            "stepLengthRange": {
                "x": 20,
                "y": 20
            },
            "evaluateRightAway": false
        }
    ],
    "branchTypes": [
        {
            "name": "Stem",
            "meshes": [],
            "attributes": [
                "LeafBranch"
            ],
            "underground": false,
            "dimension": {
                "maxLength": ${maxLength},
                "taper": true
            },
            "color": {
                "color1": {
                    "x": 0.5,
                    "y": 0.25,
                    "z": 0,
                    "w": 1
                }
            },
            "leaf": {
                "tipMesh": {
                    "filePath": "meshes/FernLeaf.json",
                    "filePathSentinel": true
                }
            }
        }
    ],
    "initialGeneration": 2,
    "maxGeneration": 0,
    "previewSeed": 1000,
    "previewGeneration": 0,
    "generationDuration": 1.5,
    "initialForwardDirection": {
        "x": 0,
        "y": -1
    }
}`;

it("shows every field of the file in tabs, and each change writes its value in place and grows", async () => {
  selects.clear();
  resetEditSessionsForTest();
  const { editor, element } = editorFor({ contents: fullFern() });
  await using screen = await render(element(), { router: false });
  await opened(editor.grow);
  const ui = controls(screen);
  const tab = async (name: string) => {
    const button = [...screen.container.querySelectorAll('[role="tab"]')].find(
      (node) => node.textContent === name,
    ) as HTMLButtonElement;
    await act(() => button.click());
  };
  const field = (label: string) =>
    screen.container.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;
  const grownAfter = async (text: string) => {
    await vi.waitFor(() => expect(textsAsked(editor).at(-1)).toBe(text));
    await settle();
  };
  // The rule context's other fields beside its rule.
  expect(ui.text()).toContain("stepLengthRange");
  expect(ui.text()).toContain("evaluateRightAway");
  // The growth's own fields: typed in place, in the file's form.
  await tab("Growth");
  expect(ui.text()).toContain("initialForwardDirection");
  await ui.set(field("generationDuration"), "2.25");
  let text = fullFern().replace('"generationDuration": 1.5', '"generationDuration": 2.25');
  await grownAfter(text);
  // A number that is no number yet is kept as typed, and grows nothing.
  await ui.set(field("generationDuration"), "2.");
  expect(field("generationDuration").getAttribute("aria-invalid")).toBe("true");
  await settle();
  expect(textsAsked(editor).at(-1)).toBe(text);
  // Nor one the file's ten decimals cannot hold, or one too large to write: refused as typed.
  for (const typed of ["1e-11", "1e309"]) {
    await ui.set(field("generationDuration"), typed);
    expect(field("generationDuration").getAttribute("aria-invalid")).toBe("true");
    await settle();
    expect(textsAsked(editor).at(-1)).toBe(text);
  }
  await ui.set(field("generationDuration"), "2.25");
  // A branch type's card: a flag, a color, a dragged number, a mesh file's path.
  await tab("Branch types");
  const card = screen.container.querySelector("details")!;
  expect(card.textContent).toContain("Stem");
  await act(() => {
    card.open = true;
  });
  for (const group of card.querySelectorAll("details")) await act(() => void (group.open = true));
  expect(card.textContent).toContain("attributes");
  expect(card.textContent).toContain("None. Add entries in the JSON tab.");
  const flag = [...card.querySelectorAll('[role="checkbox"]')].find((node) =>
    node.closest("label")?.textContent?.includes("underground"),
  ) as HTMLElement;
  await act(() => flag.click());
  text = text.replace('"underground": false', '"underground": true');
  await grownAfter(text);
  const color = card.querySelector<HTMLInputElement>('input[type="color"]')!;
  expect(color.value).toBe("#804000");
  await ui.set(color, "#ff0000");
  text = text.replace(
    '"x": 0.5,\n                    "y": 0.25',
    '"x": 1,\n                    "y": 0',
  );
  await grownAfter(text);
  const drag = [...card.querySelectorAll("span")].find((node) => node.textContent === "maxLength")!;
  const box = drag.getBoundingClientRect();
  // A made pointer is no active one to capture.
  drag.setPointerCapture = () => undefined;
  await act(() => {
    drag.dispatchEvent(
      new PointerEvent("pointerdown", {
        bubbles: true,
        pointerId: 3,
        button: 0,
        clientX: box.left,
        clientY: box.top,
      }),
    );
    drag.dispatchEvent(
      new PointerEvent("pointermove", {
        bubbles: true,
        pointerId: 3,
        clientX: box.left + 40,
        clientY: box.top,
      }),
    );
    drag.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, pointerId: 3 }));
  });
  // Ten steps of a tenth: 40.5 to 41.5.
  text = text.replace('"maxLength": 40.5', '"maxLength": 41.5');
  await grownAfter(text);
  await ui.set(field("tipMesh"), "meshes/OtherLeaf.json");
  text = text.replace("meshes/FernLeaf.json", "meshes/OtherLeaf.json");
  await grownAfter(text);
  // The save writes those tokens and every other byte as the file had it.
  await ui.click("Save");
  expect(vi.mocked(editor.save).mock.calls[0]).toEqual([text, fullFern()]);
});

it("edits the same draft in the JSON tab, and says why a text that is no L-system does not grow", async () => {
  selects.clear();
  resetEditSessionsForTest();
  const { editor, element } = editorFor({ contents: fullFern() });
  await using screen = await render(element(), { router: false });
  await opened(editor.grow);
  const ui = controls(screen);
  const json = async () => {
    const button = [...screen.container.querySelectorAll('[role="tab"]')].find(
      (node) => node.textContent === "JSON",
    ) as HTMLButtonElement;
    await act(() => button.click());
    return screen.container.querySelector<HTMLTextAreaElement>(
      'textarea[aria-label="The L-system\'s JSON"]',
    )!;
  };
  const area = await json();
  expect(area.value).toBe(fullFern());
  // A field added there grows, and the other tabs show it.
  const added = fullFern().replace(
    '"maxGeneration": 0,',
    '"maxGeneration": 0,\n    "allowSamePrefabClimbingSupport": true,',
  );
  await ui.set(area, added);
  await vi.waitFor(() => expect(textsAsked(editor).at(-1)).toBe(added));
  // Half typed, it says why and the last text keeps the picture.
  await ui.set(area, `${added.slice(0, 40)}`);
  expect(screen.container.querySelector('[role="alert"]')!.textContent).toMatch(
    /^Not grown, it is no L-system yet: /,
  );
  // Nor saved: the draft is not the text it shows.
  expect(ui.button("Save").disabled).toBe(true);
  expect(area.value).toBe(added.slice(0, 40));
  await settle();
  expect(textsAsked(editor).at(-1)).toBe(added);
  // Back in the fields, the text is the last L-system's.
  const growth = [...screen.container.querySelectorAll('[role="tab"]')].find(
    (node) => node.textContent === "Growth",
  ) as HTMLButtonElement;
  await act(() => growth.click());
  expect(ui.text()).toContain("allowSamePrefabClimbingSupport");
  expect((await json()).value).toBe(added);
});

it("shows a value the compiler refuses at its field, its card opened", async () => {
  selects.clear();
  resetEditSessionsForTest();
  const line =
    fullFern()
      .split("\n")
      .findIndex((text) => text.includes('"maxLength"')) + 1;
  const grow = vi.fn(async (request: PlantGrowthRequest): Promise<PlantGrowth> =>
    request.draft.includes('"maxLength": 99')
      ? {
          status: "failed",
          command: "python3 tools/gen_lsystems.py --one Fern.json",
          reason: `Fern.json (as edited):${line}: error: maxLength is longer than the engine allows`,
        }
      : grown(request),
  );
  const { element } = editorFor({ contents: fullFern(), grow });
  await using screen = await render(element(), { router: false });
  await opened(grow);
  const ui = controls(screen);
  const branches = [...screen.container.querySelectorAll('[role="tab"]')].find(
    (node) => node.textContent === "Branch types",
  ) as HTMLButtonElement;
  await act(() => branches.click());
  const card = screen.container.querySelector("details")!;
  await act(() => void (card.open = true));
  for (const group of card.querySelectorAll("details")) await act(() => void (group.open = true));
  await ui.set(
    screen.container.querySelector<HTMLInputElement>('input[aria-label="maxLength"]')!,
    "99",
  );
  await vi.waitFor(() =>
    expect(card.textContent).toContain("maxLength is longer than the engine allows"),
  );
  // Its group stays open, and the picture is the last that grew.
  const group = [...card.querySelectorAll("details")].find((node) =>
    node.querySelector("summary")?.textContent?.startsWith("dimension"),
  )!;
  expect(group.open).toBe(true);
  expect(ui.image()!.src).toBe(imageOf({ generation: 30, draft: fullFern() }));
});

it("keeps the picture's room as the tabs change, so no picture grows again", async () => {
  selects.clear();
  resetEditSessionsForTest();
  const { editor, element } = editorFor({ contents: fullFern() });
  await using screen = await render(element(), { router: false });
  await opened(editor.grow);
  await idle(editor.grow);
  const room = panelRoom(screen);
  const grown = vi.mocked(editor.grow).mock.calls.length;
  for (const name of ["Growth", "Branch types", "JSON", "Rules"]) {
    const button = [...screen.container.querySelectorAll('[role="tab"]')].find(
      (node) => node.textContent === name,
    ) as HTMLButtonElement;
    await act(() => button.click());
    expect(panelRoom(screen)).toMatchObject({ width: room.width, height: room.height });
  }
  await idle(editor.grow);
  expect(vi.mocked(editor.grow).mock.calls.length).toBe(grown);
});

/** A file whose branch type draws an inline mesh, its leaf a mesh file, beside one empty mesh. */
const square = [
  { x: 0, y: 0 },
  { x: 10, y: 0 },
  { x: 10, y: 10 },
  { x: 0, y: 10 },
];
const meshFern = () =>
  `${JSON.stringify(
    {
      ruleContexts: [{ rule: "A = F[+A][-A]", evaluateRightAway: false }],
      branchTypes: [
        {
          name: "Frond",
          meshes: [
            {
              mirrorX: false,
              mesh: {
                vertices: square,
                layers: [
                  {
                    triangles: [
                      { indices: [0, 1, 2], color: { x: 0.2, y: 0.6, z: 0.2, w: 1 } },
                      { indices: [0, 2, 3], color: { x: 0.2, y: 0.5, z: 0.2, w: 1 } },
                    ],
                  },
                ],
              },
            },
            { mirrorX: true, mesh: { vertices: [], layers: [] } },
          ],
          leaf: { tipMesh: { filePath: "meshes/FernLeaf.json", filePathSentinel: true } },
        },
      ],
      maxGeneration: 0,
      previewSeed: 1000,
      previewGeneration: 0,
    },
    null,
    4,
  )}\n`;

/** Files on a fake disk, followed as the Files panel follows them: a change reads again. */
function fakeDisk(files: Record<string, string>) {
  const texts = new Map(Object.entries(files));
  const listeners = new Set<() => void>();
  const watched: string[] = [];
  function Watch(props: { path: string; onRead: (text: string | null) => void }) {
    const text = useSyncExternalStore(
      (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      () => texts.get(props.path) ?? null,
    );
    const { onRead } = props;
    useEffect(() => onRead(text), [text, onRead]);
    return null;
  }
  return {
    watched,
    renderFileWatch: (path: string, onRead: (text: string | null) => void) => {
      watched.push(path);
      return <Watch path={path} onRead={onRead} />;
    },
    write: (path: string, text: string | null) =>
      act(() => {
        if (text === null) texts.delete(path);
        else texts.set(path, text);
        for (const listener of listeners) listener();
      }),
  };
}

const splitMesh = (triangles: number) =>
  JSON.stringify({
    vertices: square,
    layers: [
      {
        triangles: [
          { indices: [0, 1, 2], color: { x: 0.2, y: 0.6, z: 0.2, w: 1 } },
          { indices: [0, 2, 3], color: { x: 0.2, y: 0.5, z: 0.2, w: 1 } },
        ].slice(0, triangles),
      },
    ],
  });

it("draws each split mesh from its file as it is on disk, grows with it, and opens that file", async () => {
  selects.clear();
  resetEditSessionsForTest();
  const openFile = vi.fn();
  const disk = fakeDisk({
    "assets/meshes/Fern/Frond.0.json": splitMesh(2),
    "assets/meshes/Fern/Frond.tip.json": splitMesh(0),
  });
  const split = (file: string) => ({ mirrorX: false, mesh: { inlineFile: file } });
  const contents = `${JSON.stringify(
    {
      ruleContexts: [{ rule: "A = F[+A][-A]", evaluateRightAway: false }],
      branchTypes: [
        {
          name: "Frond",
          meshes: [split("Fern/Frond.0.json"), split("Fern/Frond.1.json"), split("../x.json")],
          leaf: { tipMesh: { inlineFile: "Fern/Frond.tip.json" } },
        },
      ],
      maxGeneration: 0,
      previewSeed: 1000,
      previewGeneration: 0,
    },
    null,
    4,
  )}\n`;
  const { editor, element } = editorFor({
    contents,
    openFile,
    renderFileWatch: disk.renderFileWatch,
    // The list the view opened with says nothing of the split meshes: their reads do.
    info: vi.fn(async (): Promise<LsystemInfo> => ({
      ...ready,
      meshes: { prefab: [], files: [] },
    })),
  });
  await using screen = await render(element(), { router: false });
  await opened(editor.grow);
  const grownTimes = () => vi.mocked(editor.grow).mock.calls.length;
  const tab = [...screen.container.querySelectorAll('[role="tab"]')].find(
    (node) => node.textContent === "Branch types",
  ) as HTMLButtonElement;
  await act(() => tab.click());
  const card = screen.container.querySelector("details")!;
  await act(() => void (card.open = true));
  const byLabel = (label: string) =>
    [...card.querySelectorAll("button")].find((node) => node.getAttribute("aria-label") === label);
  // Each split mesh drawn from its file under assets/meshes, a click opens that file.
  const first = byLabel("Open the mesh meshes 1")!;
  expect(first.querySelectorAll("polygon")).toHaveLength(2);
  await act(() => first.click());
  expect(openFile).toHaveBeenLastCalledWith("assets/meshes/Fern/Frond.0.json");
  // A file of no triangles says so and opens, one not there is named, a name out of its folder is never read.
  expect(card.textContent).toContain("A mesh of no triangles");
  expect(card.textContent).toContain("Not in this checkout");
  expect(card.textContent).toContain("Not a split mesh's name");
  expect(new Set(disk.watched)).toEqual(
    new Set([
      "assets/meshes/Fern/Frond.0.json",
      "assets/meshes/Fern/Frond.1.json",
      "assets/meshes/Fern/Frond.tip.json",
    ]),
  );
  // A mesh edited on disk: drawn anew, and the plant grows again from the same text.
  const before = grownTimes();
  await disk.write("assets/meshes/Fern/Frond.0.json", splitMesh(1));
  await settle();
  expect(byLabel("Open the mesh meshes 1")!.querySelectorAll("polygon")).toHaveLength(1);
  await vi.waitFor(() => expect(grownTimes()).toBeGreaterThan(before));
  expect(textsAsked(editor)).toEqual([contents]);
  // One that comes back is drawn, with no reopening.
  await disk.write("assets/meshes/Fern/Frond.1.json", splitMesh(2));
  expect(byLabel("Open the mesh meshes 2")!.querySelectorAll("polygon")).toHaveLength(2);
});

it("draws a branch type's meshes in its card, edits one in the mesh editor into the draft, and links the mesh files", async () => {
  selects.clear();
  resetEditSessionsForTest();
  const openFile = vi.fn();
  const { editor, element } = editorFor({
    contents: meshFern(),
    openFile,
    info: vi.fn(async (): Promise<LsystemInfo> => ({
      ...ready,
      meshes: {
        prefab: [{ species: "Fern", path: "assets/meshes/Fern/Fern.json", exists: true }],
        files: ["meshes/FernLeaf.json"],
      },
    })),
  });
  await using screen = await render(element(), { router: false });
  await opened(editor.grow);
  const ui = controls(screen);
  const byLabel = (label: string) =>
    [...screen.container.querySelectorAll("button")].find(
      (node) => node.getAttribute("aria-label") === label || node.textContent === label,
    );
  const tab = [...screen.container.querySelectorAll('[role="tab"]')].find(
    (node) => node.textContent === "Branch types",
  ) as HTMLButtonElement;
  await act(() => tab.click());
  // The plant's own mesh, linked.
  expect(ui.text()).toContain("Fern's own mesh:assets/meshes/Fern/Fern.json");
  const own = [...screen.container.querySelectorAll("button")].find(
    (node) => node.textContent === "Open" && node.parentElement?.textContent?.includes("own mesh"),
  )!;
  await act(() => own.click());
  expect(openFile).toHaveBeenLastCalledWith("assets/meshes/Fern/Fern.json");
  const card = screen.container.querySelector("details")!;
  await act(() => void (card.open = true));
  // The card's meshes: the inline one drawn, the leaf's file named and linked, the empty one left out.
  const thumbnail = byLabel("Edit the mesh meshes 1")!;
  expect(thumbnail.querySelectorAll("polygon")).toHaveLength(2);
  expect(byLabel("Edit the mesh meshes 2")).toBeUndefined();
  expect(card.textContent).toContain("meshes/FernLeaf.json");
  const leaf = [...card.querySelectorAll("button")].find((node) => node.textContent === "Open")!;
  await act(() => leaf.click());
  expect(openFile).toHaveBeenLastCalledWith("assets/meshes/FernLeaf.json");
  // A click opens it in the mesh editor, where a vertex moved and saved goes into the draft.
  await act(() => thumbnail.click());
  const canvas = screen.container.querySelector("canvas")!;
  expect(canvas).not.toBeNull();
  expect(screen.container.querySelector('[role="tablist"]')!.closest(".hidden")).not.toBeNull();
  expect(ui.text()).toContain("Frond, meshes 1");
  const moveTo = vi.spyOn(CanvasRenderingContext2D.prototype, "moveTo");
  // A synthetic pointer has no active pointer to capture.
  using _capture = vi.spyOn(Element.prototype, "setPointerCapture").mockImplementation(() => {});
  // The mesh editor: the canvas's nearest holder of its own toolbar (the pane also has the file's Save).
  let mesh: Element = canvas;
  while (![...mesh.querySelectorAll("button")].some((node) => node.textContent === "Fit"))
    mesh = mesh.parentElement!;
  const inMesh = (label: string) =>
    [...mesh.querySelectorAll("button")].find(
      (node) => node.textContent === label || node.getAttribute("aria-label") === label,
    )!;
  await act(() => inMesh("Edit").click());
  await settle();
  // Vertex 0 is where the last drawing's first triangle starts: each of its two triangles is one moveTo.
  const [x, y] = moveTo.mock.calls.at(-2)!;
  moveTo.mockRestore();
  const box = canvas.getBoundingClientRect();
  const pointer = (type: string, dx = 0) =>
    act(() => {
      canvas.dispatchEvent(
        new PointerEvent(type, {
          bubbles: true,
          cancelable: true,
          button: 0,
          pointerId: 1,
          pointerType: "mouse",
          clientX: box.left + x + dx,
          clientY: box.top + y,
        }),
      );
    });
  await pointer("pointerdown");
  await pointer("pointermove", -30);
  await pointer("pointerup", -30);
  expect(ui.text()).toContain("The mesh's edits reach the plant when the mesh is saved.");
  expect(editor.onDirtyChange).toHaveBeenLastCalledWith(true);
  await act(() => inMesh("Save").click());
  // The draft holds the moved vertex, every other byte the file's, and the plant grows from it.
  await vi.waitFor(() => expect(textsAsked(editor).at(-1)).not.toBe(meshFern()));
  const draft = textsAsked(editor).at(-1)!;
  const before = JSON.parse(meshFern());
  const after = JSON.parse(draft);
  expect(after.branchTypes[0].meshes[0].mesh.vertices[0].x).toBeLessThan(0);
  after.branchTypes[0].meshes[0].mesh.vertices[0] =
    before.branchTypes[0].meshes[0].mesh.vertices[0];
  expect(after).toEqual(before);
  const line = (text: string) => text.split("\n").findIndex((row) => row.includes('"x": 0,'));
  expect(draft.split("\n").length).toBe(meshFern().split("\n").length);
  expect(line(draft)).toBeGreaterThan(0);
  expect(ui.text()).toContain("Unsaved edits");
  // Back in the cards, the thumbnail draws the moved mesh, and the file saves with it.
  await act(() => byLabel("Back to the branch types")!.click());
  expect(screen.container.querySelector("canvas")).toBeNull();
  expect(screen.container.querySelector('[role="tablist"]')!.closest(".hidden")).toBeNull();
  const tableau = [...screen.container.querySelectorAll("button")].filter(
    (node) => node.textContent === "Save",
  );
  await act(() => tableau[0]!.click());
  expect(vi.mocked(editor.save).mock.calls[0]).toEqual([draft, meshFern()]);
});

it("keeps a file's CRLF line ends through the JSON tab", async () => {
  selects.clear();
  resetEditSessionsForTest();
  const crlf = fullFern().replace(/\n/g, "\r\n");
  const { editor, element } = editorFor({ contents: crlf });
  await using screen = await render(element(), { router: false });
  await opened(editor.grow);
  const ui = controls(screen);
  const button = [...screen.container.querySelectorAll('[role="tab"]')].find(
    (node) => node.textContent === "JSON",
  ) as HTMLButtonElement;
  await act(() => button.click());
  const area = screen.container.querySelector<HTMLTextAreaElement>(
    'textarea[aria-label="The L-system\'s JSON"]',
  )!;
  // A textarea gives its text back with LF alone.
  await ui.set(area, fullFern().replace('"maxGeneration": 0', '"maxGeneration": 4'));
  await settle();
  await ui.click("Save");
  expect(vi.mocked(editor.save).mock.calls[0]![0]).toBe(
    crlf.replace('"maxGeneration": 0', '"maxGeneration": 4'),
  );
});

it("shows a refused part of a direction at its row", async () => {
  selects.clear();
  resetEditSessionsForTest();
  const line =
    fullFern()
      .split("\n")
      .findIndex((text) => text.includes('"y": -1')) + 1;
  const grow = vi.fn(async (request: PlantGrowthRequest): Promise<PlantGrowth> =>
    request.draft.includes('"y": -2')
      ? {
          status: "failed",
          command: "python3 tools/gen_lsystems.py --one Fern.json",
          reason: `Fern.json (as edited):${line}: error: the direction is no unit vector`,
        }
      : grown(request),
  );
  const { element } = editorFor({ contents: fullFern(), grow });
  await using screen = await render(element(), { router: false });
  await opened(grow);
  const ui = controls(screen);
  const growth = [...screen.container.querySelectorAll('[role="tab"]')].find(
    (node) => node.textContent === "Growth",
  ) as HTMLButtonElement;
  await act(() => growth.click());
  const y = [...screen.container.querySelectorAll<HTMLInputElement>('input[aria-label="y"]')].at(
    -1,
  )!;
  await ui.set(y, "-2");
  await vi.waitFor(() => expect(ui.text()).toContain("the direction is no unit vector"));
});

it("stops a sharp window no longer wanted for the generation the slider shows", async () => {
  selects.clear();
  resetEditSessionsForTest();
  const { grow, calls } = heldGrowth();
  const { element } = editorFor({ grow });
  await using screen = await render(element(), { router: false });
  await opened(grow);
  const ui = controls(screen);
  await calls[0]!.answer();
  const room = panelRoom(screen);
  const box = room.panel.getBoundingClientRect();
  await act(() => {
    room.panel.dispatchEvent(
      new WheelEvent("wheel", {
        deltaY: -500,
        bubbles: true,
        cancelable: true,
        clientX: box.left + box.width / 2,
        clientY: box.top + box.height / 2,
      }),
    );
  });
  // Rested, the window is asked: it holds the engine while it draws.
  await vi.waitFor(() => expect(calls.some((call) => call.request.view)).toBe(true));
  const sharp = calls.find((call) => call.request.view)!;
  expect(sharp.request.generation).toBe(30);
  // Generation 5 on the slider: the window of 30 is no longer wanted, and stops for it.
  await ui.set(ui.slider(), "5");
  expect(sharp.signal.aborted).toBe(true);
  expect(calls.at(-1)!.request.generation).toBe(5);
  expect(calls.at(-1)!.request.view).toBeUndefined();
});
