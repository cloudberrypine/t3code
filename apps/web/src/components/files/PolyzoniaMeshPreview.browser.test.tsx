import type { ComponentProps, ReactNode } from "react";
import { expect, it, vi } from "vite-plus/test";
import { parsePolyzoniaMesh } from "@t3tools/client-runtime/polyzonia-mesh";

import { act, render, stubGlobal, type Screen } from "../../../test/render";
import { PolyzoniaMeshPreview, type MeshEditorBinding } from "./PolyzoniaMeshPreview";
import { resetMeshEditSessionsForTest } from "./meshEditSession";
import type { MeshSaveOutcome } from "./meshFileActions";

vi.mock("~/components/ui/button", () => ({
  Button: (props: ComponentProps<"button">) => <button type="button" {...props} />,
}));
vi.mock("~/components/ui/toggle", () => ({
  Toggle: ({
    pressed,
    onPressedChange,
    ...props
  }: ComponentProps<"button"> & {
    pressed: boolean;
    onPressedChange: (pressed: boolean) => void;
  }) => (
    <button
      type="button"
      {...props}
      aria-pressed={pressed}
      onClick={() => onPressedChange(!pressed)}
    />
  ),
}));

// Keep the canvas/playback test independent of the shared dropdown's DOM portal: each Select
// reports its latest props under its trigger's label.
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

/** Canvas spies and a fixed 264px viewport for one test: `using fixture = canvasFixture()`. */
function canvasFixture() {
  selects.clear();
  const disposables: Disposable[] = [
    stubGlobal(
      "ResizeObserver",
      class {
        constructor(private callback: (entries: unknown[]) => void) {}
        observe(target: Element) {
          this.callback([{ target, contentRect: { width: 264, height: 264 } }]);
        }
        unobserve() {}
        disconnect() {}
      },
    ),
  ];
  const proto = CanvasRenderingContext2D.prototype;
  const context = {
    moveTo: vi.spyOn(proto, "moveTo"),
    lineTo: vi.spyOn(proto, "lineTo"),
    arc: vi.spyOn(proto, "arc"),
  };
  disposables.push(
    context.moveTo,
    context.lineTo,
    context.arc,
    vi
      .spyOn(HTMLCanvasElement.prototype, "getBoundingClientRect")
      .mockReturnValue(new DOMRect(0, 0, 264, 264)),
    // A synthetic pointer id has no active pointer to capture.
    vi.spyOn(Element.prototype, "setPointerCapture").mockImplementation(() => {}),
  );
  return {
    context,
    [Symbol.dispose]() {
      for (const disposable of disposables.toReversed()) disposable[Symbol.dispose]();
    },
  };
}

/** Waits out the camera's ease and glide: the drawing the same over a few frames. */
async function eased(context: ReturnType<typeof canvasFixture>["context"]) {
  let last = "";
  await vi.waitFor(
    () => {
      const now = JSON.stringify([context.moveTo.mock.lastCall, context.lineTo.mock.lastCall]);
      const same = now === last;
      last = now;
      if (!same) throw new Error("the camera still moves");
    },
    { timeout: 3000, interval: 60 },
  );
}

function controls(screen: Screen) {
  const canvas = () => screen.container.querySelector("canvas")!;
  const pointer = (
    type: string,
    clientX: number,
    clientY: number,
    modifiers: { shiftKey?: boolean; altKey?: boolean } = {},
  ) =>
    act(() => {
      canvas().dispatchEvent(
        new PointerEvent(type, {
          bubbles: true,
          cancelable: true,
          button: 0,
          pointerId: 1,
          pointerType: "mouse",
          clientX,
          clientY,
          ...modifiers,
        }),
      );
    });
  const button = (text: string) =>
    [...screen.container.querySelectorAll("button")].find(
      (node) => node.textContent === text || node.getAttribute("aria-label") === text,
    )!;
  const click = (text: string) =>
    act(() => {
      button(text).click();
    });
  const select = (label: string, value: unknown) =>
    act(() => {
      selects.get(label)!.onValueChange(value);
    });
  return { canvas, pointer, button, click, select };
}

const triangle = [
  { x: 0, y: 0 },
  { x: 20, y: 0 },
  { x: 0, y: 20 },
];
const red = { x: 1, y: 0, z: 0, w: 1 };

it("draws deformed geometry through pointer interaction, hides overlays, and resets the pose", async () => {
  using fixture = canvasFixture();
  const { context } = fixture;
  const mesh = parsePolyzoniaMesh(
    "mesh.json",
    JSON.stringify({
      vertices: triangle,
      layers: [{ triangles: [{ indices: [0, 1, 2], color: red }] }],
      joints: [{ name: "Root", parentI: -1, position: { x: 0, y: 0 } }],
      weights: [0, 1, 2].map(() => ({ jointWeights: [{ jointI: 0, value: 1 }] })),
    }),
  )!;
  await using screen = await render(<PolyzoniaMeshPreview mesh={mesh} />, { router: false });
  const ui = controls(screen);
  // A 20-unit mesh fits in the 200px area inside 32px margins.
  expect(context.moveTo).toHaveBeenLastCalledWith(32, 32);
  await ui.pointer("pointerdown", 32, 32);
  await ui.pointer("pointermove", 72, 62);
  expect(context.moveTo).toHaveBeenLastCalledWith(72, 62);
  await ui.pointer("pointerup", 72, 62);
  await ui.click("Joints");
  context.arc.mockClear();
  await ui.click("Fit");
  expect(context.arc).not.toHaveBeenCalled();
  await ui.click("Vertices");
  expect(context.arc).toHaveBeenCalledTimes(3);
  await ui.click("Reset pose");
  expect(context.moveTo).toHaveBeenLastCalledWith(32, 32);
  expect(mesh.vertices[0]).toEqual({ x: 0, y: 0 });
});

it("bends a leg when dragging its IK handle and restores direct rotation when IK is disabled", async () => {
  using fixture = canvasFixture();
  const { context } = fixture;
  const mesh = parsePolyzoniaMesh(
    "leg.json",
    JSON.stringify({
      vertices: triangle,
      layers: [{ triangles: [{ indices: [0, 1, 2], color: red }] }],
      joints: [
        { name: "Hip", parentI: -1, position: { x: 0, y: 0 } },
        { name: "Knee", parentI: 0, position: { x: 10, y: 0 } },
        { name: "Foot", parentI: 1, position: { x: 20, y: 0 } },
      ],
      weights: [1, 2, 1].map((jointI) => ({ jointWeights: [{ jointI, value: 1 }] })),
      ikHandles: [
        {
          startJointI: 0,
          midJointI: 1,
          endJointI: 2,
          rootToMidLength: 10,
          midToTipLength: 10,
          midJointIsLeftOfLine: true,
        },
      ],
    }),
  )!;
  await using screen = await render(<PolyzoniaMeshPreview mesh={mesh} />, { router: false });
  const ui = controls(screen);
  const dragFoot = async () => {
    await ui.pointer("pointerdown", 232, 32);
    context.lineTo.mockClear();
    await ui.pointer("pointermove", 132, 132);
    await ui.pointer("pointerup", 132, 132);
  };
  await dragFoot();
  // The third vertex belongs to the upper leg, which rotates 90° under IK.
  expect(context.lineTo.mock.calls[1]![0]).toBeCloseTo(-168);
  expect(context.lineTo.mock.calls[1]![1]).toBeCloseTo(32);
  await ui.click("Reset pose");
  await ui.click("Inverse kinematics");
  await dragFoot();
  // Direct foot rotation leaves the upper leg's vertex in its original position.
  expect(context.lineTo.mock.calls[1]).toEqual([32, 232]);
});

it("scrubs and plays animation geometry, stops at the end, and does no background or paused work", async () => {
  using fixture = canvasFixture();
  const { context } = fixture;
  let hidden = false;
  Object.defineProperty(document, "hidden", { configurable: true, get: () => hidden });
  let sequence = 0;
  const callbacks = new Map<number, FrameRequestCallback>();
  using _requestFrame = stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    callbacks.set(++sequence, callback);
    return sequence;
  });
  using _cancelFrame = stubGlobal("cancelAnimationFrame", (id: number) => callbacks.delete(id));
  const tick = async (now: number) => {
    const pending = [...callbacks.values()];
    callbacks.clear();
    await act(() => {
      pending.forEach((callback) => callback(now));
    });
  };
  const mesh = parsePolyzoniaMesh(
    "swim.json",
    JSON.stringify({
      vertices: triangle,
      layers: [{ triangles: [{ indices: [0, 1, 2], color: red }] }],
      vertexAnimations: [
        {
          name: "Swim",
          duration: 2,
          keyframes: [
            { t: 0, vertices: triangle },
            { t: 1, vertices: triangle.map((p) => ({ x: p.x + 10, y: p.y })) },
          ],
        },
      ],
    }),
  )!;
  try {
    await using screen = await render(<PolyzoniaMeshPreview mesh={mesh} />, { router: false });
    const ui = controls(screen);
    await ui.select("Mesh animation", "vertex:0");
    expect(callbacks.size).toBe(0);
    const position = screen.container.querySelector<HTMLInputElement>(
      'input[aria-label="Animation position"]',
    )!;
    await act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
        position,
        "0.5",
      );
      position.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(context.moveTo).toHaveBeenLastCalledWith(82, 32);
    await ui.click("Play");
    await tick(0);
    // Both 120Hz and 60Hz display frames must update the same geometry as scrubbing.
    for (const now of [1000 / 120, 1000 / 60, 25, 1000 / 30]) {
      context.moveTo.mockClear();
      await tick(now);
      expect(context.moveTo).toHaveBeenCalledTimes(1);
      expect(context.moveTo.mock.calls[0]![0]).toBeCloseTo(82 + now / 10);
      expect(context.moveTo.mock.calls[0]![1]).toBe(32);
    }
    await tick(250);
    expect(context.moveTo.mock.lastCall![0]).toBeCloseTo(107);
    expect(context.moveTo.mock.lastCall![1]).toBe(32);
    await ui.click("Pause");
    expect(callbacks.size).toBe(0);
    await ui.click("Loop");
    await ui.click("Play");
    await tick(1000);
    await tick(4000);
    expect(context.moveTo).toHaveBeenLastCalledWith(132, 32);
    expect(callbacks.size).toBe(0);
    expect(ui.button("Play")).toBeDefined();
    await ui.select("Playback speed", 2);
    await ui.click("Play");
    await tick(5000);
    await act(() => {
      hidden = true;
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(callbacks.size).toBe(0);
    await act(() => {
      hidden = false;
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await tick(50000);
    await tick(50250);
    // Resuming does not count the hidden time; 0.25 seconds at 2× advances 0.5 seconds.
    expect(context.moveTo).toHaveBeenLastCalledWith(82, 32);
    await ui.select("Mesh animation", "");
    expect(context.moveTo).toHaveBeenLastCalledWith(32, 32);
    expect(callbacks.size).toBe(0);
    await ui.select("Mesh animation", "vertex:0");
    await ui.click("Play");
    // The file read again (an agent's edit) keeps the clip playing while its clips stay.
    await screen.rerender(<PolyzoniaMeshPreview mesh={{ ...mesh }} />);
    expect(callbacks.size).toBe(1);
    expect(selects.get("Mesh animation")!.value).toBe("vertex:0");
    // Other clips start over at the rest pose: no clip, so no animation controls.
    selects.clear();
    await screen.rerender(<PolyzoniaMeshPreview mesh={{ ...mesh, vertexAnimations: [] }} />);
    expect(callbacks.size).toBe(0);
    expect(selects.get("Mesh animation")).toBeUndefined();
  } finally {
    // The page's own property comes back once the override is removed.
    delete (document as { hidden?: boolean }).hidden;
  }
});

it("leaves the wheel to the page when embedded and zooms with its buttons", async () => {
  using fixture = canvasFixture();
  const { context } = fixture;
  const mesh = parsePolyzoniaMesh(
    "mesh.json",
    JSON.stringify({
      vertices: triangle,
      layers: [{ triangles: [{ indices: [0, 1, 2], color: red }] }],
    }),
  )!;
  await using screen = await render(<PolyzoniaMeshPreview mesh={mesh} wheelZoom={false} />, {
    router: false,
  });
  const ui = controls(screen);
  expect(context.moveTo).toHaveBeenLastCalledWith(32, 32);
  await act(() => {
    ui.canvas().dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY: -500 }));
  });
  expect(context.moveTo).toHaveBeenLastCalledWith(32, 32);
  await ui.click("Zoom in");
  await vi.waitFor(() => expect(context.moveTo).not.toHaveBeenLastCalledWith(32, 32));
});

// Editing. The 20-unit square below fills the same 200px area: world (x, y) is at
// (32 + 10x, 32 + 10y) on screen.
const square = (corner = { x: 0, y: 0 }) =>
  `${JSON.stringify(
    {
      vertices: [corner, { x: 20, y: 0 }, { x: 0, y: 20 }, { x: 20, y: 20 }, corner],
      layers: [
        {
          triangles: [
            { indices: [0, 1, 2], color: red },
            { indices: [1, 3, 2], color: { x: 0, y: 0, z: 1, w: 1 } },
          ],
        },
      ],
      joints: [
        { name: "Root", parentI: -1, position: { x: 10, y: 10 } },
        { name: "Tip", parentI: 0, position: { x: 20, y: 10 } },
      ],
      weights: [0, 1, 2, 3, 4].map(() => ({ jointWeights: [{ jointI: 0, value: 1 }] })),
    },
    null,
    4,
  )}\n`;

function editorFor(contents: string, overrides: Partial<MeshEditorBinding> = {}) {
  const editor: MeshEditorBinding = {
    sessionKey: `test:${Math.random()}`,
    path: "Square.json",
    contents,
    canSave: true,
    save: vi.fn(async (): Promise<MeshSaveOutcome> => ({ status: "saved" })),
    validate: vi.fn(async () => ({
      status: "checked" as const,
      command: "./dev mesh check Square.json --format json",
      root: "/repo",
      findings: [{ severity: "warning" as const, code: "t-junction", message: "split the edge" }],
    })),
    onDirtyChange: vi.fn(),
    ...overrides,
  };
  return {
    editor,
    element: (next: Partial<MeshEditorBinding> = {}) => {
      const binding = { ...editor, ...next };
      return (
        <PolyzoniaMeshPreview
          mesh={parsePolyzoniaMesh("Square.json", binding.contents)!}
          editor={binding}
        />
      );
    },
  };
}

it("moves a vertex with its twin, undoes and redoes it, saves only that and shows the check", async () => {
  using fixture = canvasFixture();
  resetMeshEditSessionsForTest();
  const { context } = fixture;
  const { editor, element } = editorFor(square());
  await using screen = await render(element(), { router: false });
  const ui = controls(screen);
  await ui.click("Edit");
  await ui.pointer("pointerdown", 32, 32);
  await ui.pointer("pointermove", 82, 42);
  await ui.pointer("pointerup", 82, 42);
  // The first triangle starts at vertex 0, which moved with its twin, vertex 4.
  expect(context.moveTo.mock.calls.some(([x, y]) => x === 82 && y === 42)).toBe(true);
  expect(editor.onDirtyChange).toHaveBeenLastCalledWith(true);
  expect(screen.container.textContent).toContain("Unsaved edits");
  await ui.click("Undo");
  expect(context.moveTo).toHaveBeenCalledWith(32, 32);
  expect(editor.onDirtyChange).toHaveBeenLastCalledWith(false);
  await ui.click("Redo");
  await ui.click("Save");
  expect(editor.save).toHaveBeenCalledTimes(1);
  // Written only while the file still holds the text the edit began on.
  expect(vi.mocked(editor.save).mock.calls[0]).toEqual([square({ x: 5, y: 1 }), square()]);
  expect(editor.validate).toHaveBeenCalledTimes(1);
  expect(screen.container.textContent).toContain("Mesh check: 0 errors, 1 warning, 0 notes");
  expect(screen.container.textContent).toContain("t-junction");
  expect(screen.container.textContent).toContain("Saved");
  expect(editor.onDirtyChange).toHaveBeenLastCalledWith(false);
  // The save's own echo from disk changes nothing.
  await screen.rerender(element({ contents: square({ x: 5, y: 1 }) }));
  expect(screen.container.textContent).not.toContain("changed on disk");
});

it("recolours a selection, takes a triangle's colour and saves with the keyboard", async () => {
  using _fixture = canvasFixture();
  resetMeshEditSessionsForTest();
  const { editor, element } = editorFor(square());
  await using screen = await render(element(), { router: false });
  const ui = controls(screen);
  await ui.click("Edit");
  await ui.click("Colour triangles");
  const picker = () =>
    screen.container.querySelector<HTMLInputElement>('input[aria-label="Triangle colour"]')!;
  // Option-click takes the blue triangle's colour; a plain click selects the red one.
  await ui.pointer("pointerdown", 202, 202, { altKey: true });
  await ui.pointer("pointerup", 202, 202, { altKey: true });
  expect(picker().value).toBe("#0000ff");
  expect(ui.button("Apply colour").disabled).toBe(true);
  await ui.pointer("pointerdown", 52, 52);
  await ui.pointer("pointerup", 52, 52);
  await ui.click("Apply colour");
  // Shift-click adds the second; both are then selected.
  await ui.pointer("pointerdown", 202, 202, { shiftKey: true });
  await ui.pointer("pointerup", 202, 202, { shiftKey: true });
  expect(ui.button("Apply to 2")).toBeDefined();
  await act(() => {
    ui.canvas().dispatchEvent(
      new KeyboardEvent("keydown", { key: "s", metaKey: true, bubbles: true, cancelable: true }),
    );
  });
  const saved = JSON.parse(vi.mocked(editor.save).mock.calls[0]![0]);
  expect(saved.layers[0].triangles.map((t: { color: unknown }) => t.color)).toEqual([
    { x: 0, y: 0, z: 1, w: 1 },
    { x: 0, y: 0, z: 1, w: 1 },
  ]);
});

it("moves a joint's rest position", async () => {
  using _fixture = canvasFixture();
  resetMeshEditSessionsForTest();
  const { editor, element } = editorFor(square());
  await using screen = await render(element(), { router: false });
  const ui = controls(screen);
  await ui.click("Edit");
  await ui.click("Move joints");
  await ui.pointer("pointerdown", 232, 132);
  await ui.pointer("pointermove", 232, 162);
  await ui.pointer("pointerup", 232, 162);
  await ui.click("Save");
  const saved = JSON.parse(vi.mocked(editor.save).mock.calls[0]![0]);
  expect(saved.joints[1].position).toEqual({ x: 20, y: 13 });
  expect(saved.vertices).toEqual(JSON.parse(square()).vertices);
});

it("follows the file on disk, keeping the view, and asks before dropping unsaved edits", async () => {
  using fixture = canvasFixture();
  resetMeshEditSessionsForTest();
  const { context } = fixture;
  const { element } = editorFor(square());
  await using screen = await render(element(), { router: false });
  const ui = controls(screen);
  // Bones are drawn with moveTo too: hide them so only triangles start paths.
  await ui.click("Joints");
  await ui.click("Zoom in");
  await eased(context);
  const zoomed = context.lineTo.mock.lastCall!;
  // An agent moves vertex 0: the view keeps its zoom, so the far corner stays put.
  context.moveTo.mockClear();
  await screen.rerender(element({ contents: square({ x: 1, y: 0 }) }));
  expect(context.lineTo.mock.lastCall).toEqual(zoomed);
  expect(screen.container.textContent).not.toContain("changed on disk");
  // With an unsaved edit, the next change waits for the user. The first triangle starts at
  // vertex 0, drawn second to last (the second triangle is last).
  const vertex0 = () => context.moveTo.mock.calls.at(-2) as [number, number];
  const [x, y] = vertex0();
  await ui.click("Edit");
  await ui.pointer("pointerdown", x, y);
  await ui.pointer("pointermove", x + 25, y + 25);
  await ui.pointer("pointerup", x + 25, y + 25);
  expect(vertex0()).toEqual([x + 25, y + 25]);
  await screen.rerender(element({ contents: square({ x: 2, y: 0 }) }));
  expect(screen.container.textContent).toContain("The file changed on disk");
  expect(vertex0()).toEqual([x + 25, y + 25]);
  await ui.click("Keep my edits");
  expect(screen.container.textContent).not.toContain("changed on disk");
  expect(screen.container.textContent).toContain("Unsaved edits");
  // Another change asks again; reloading takes the file as it is on disk (x 3, 12.5px a unit).
  await screen.rerender(element({ contents: square({ x: 3, y: 0 }) }));
  await ui.click("Reload from disk");
  expect(screen.container.textContent).not.toContain("Unsaved edits");
  expect(vertex0()).toEqual([x + 25, y]);
});

const saveKey = (screen: Screen) =>
  act(() => {
    controls(screen)
      .canvas()
      .dispatchEvent(
        new KeyboardEvent("keydown", { key: "s", metaKey: true, bubbles: true, cancelable: true }),
      );
  });

it("saves nothing mid-drag, only the move once it ends", async () => {
  using _fixture = canvasFixture();
  resetMeshEditSessionsForTest();
  const { editor, element } = editorFor(square());
  await using screen = await render(element(), { router: false });
  const ui = controls(screen);
  await ui.click("Edit");
  await ui.pointer("pointerdown", 32, 32);
  await ui.pointer("pointermove", 82, 42);
  await saveKey(screen);
  expect(editor.save).not.toHaveBeenCalled();
  await ui.pointer("pointerup", 82, 42);
  await saveKey(screen);
  expect(editor.save).toHaveBeenCalledTimes(1);
});

it("keeps the edits when a save finds the file changed on disk", async () => {
  using _fixture = canvasFixture();
  resetMeshEditSessionsForTest();
  const onDisk = square({ x: 2, y: 0 });
  const save = vi
    .fn<MeshEditorBinding["save"]>()
    .mockResolvedValueOnce({ status: "changed", contents: onDisk })
    .mockResolvedValue({ status: "saved" });
  const { editor, element } = editorFor(square(), { save });
  await using screen = await render(element(), { router: false });
  const ui = controls(screen);
  await ui.click("Edit");
  await ui.pointer("pointerdown", 32, 32);
  await ui.pointer("pointermove", 82, 42);
  await ui.pointer("pointerup", 82, 42);
  await ui.click("Save");
  expect(screen.container.textContent).toContain("Not saved: the file changed on disk");
  expect(screen.container.textContent).toContain("The file changed on disk");
  expect(editor.validate).not.toHaveBeenCalled();
  // Saving waits for the choice; keeping the edits saves over the text now on disk.
  expect(ui.button("Save").disabled).toBe(true);
  await ui.click("Keep my edits");
  await ui.click("Save");
  expect(save).toHaveBeenCalledTimes(2);
  expect(save.mock.calls[1]![1]).toBe(onDisk);
  expect(screen.container.textContent).toContain("Saved");
});

it("applies a taken colour exactly, and takes shortcuts after a click on its buttons", async () => {
  using _fixture = canvasFixture();
  resetMeshEditSessionsForTest();
  const { editor, element } = editorFor(square());
  await using screen = await render(element(), { router: false });
  const ui = controls(screen);
  await ui.click("Edit");
  await ui.click("Colour triangles");
  // The blue triangle's own colour, applied back to it, is no edit.
  await ui.pointer("pointerdown", 202, 202, { altKey: true });
  await ui.pointer("pointerup", 202, 202, { altKey: true });
  await ui.pointer("pointerdown", 202, 202);
  await ui.pointer("pointerup", 202, 202);
  await ui.click("Apply colour");
  expect(screen.container.textContent).not.toContain("Unsaved edits");
  // Painted onto the red one, then saved with the keyboard while the button has focus.
  await ui.pointer("pointerdown", 52, 52);
  await ui.pointer("pointerup", 52, 52);
  const apply = ui.button("Apply colour");
  await ui.click("Apply colour");
  apply.focus();
  await act(() => {
    apply.dispatchEvent(
      new KeyboardEvent("keydown", { key: "s", metaKey: true, bubbles: true, cancelable: true }),
    );
  });
  expect(editor.save).toHaveBeenCalledTimes(1);
});

it("zooms about the pointer and pans with the game's glide, and a drag on a vertex still edits", async () => {
  using fixture = canvasFixture();
  resetMeshEditSessionsForTest();
  const { context } = fixture;
  const { editor, element } = editorFor(square());
  await using screen = await render(element(), { router: false });
  const ui = controls(screen);
  await ui.click("Joints");
  // The first triangle starts at vertex 0, drawn second to last (the second triangle is last).
  const vertex0 = () => context.moveTo.mock.calls.at(-2) as [number, number];
  expect(vertex0()).toEqual([32, 32]);
  // A wheel notch over vertex 3, at (232, 232): the target zoom is 1.075 times, eased there over
  // frames, and vertex 3 stays under the pointer while vertex 0 moves away from it.
  await act(() => {
    ui.canvas().dispatchEvent(
      new WheelEvent("wheel", {
        bubbles: true,
        cancelable: true,
        deltaY: -100,
        clientX: 232,
        clientY: 232,
      }),
    );
  });
  expect(vertex0()).toEqual([32, 32]);
  await eased(context);
  expect(vertex0()[0]).toBeCloseTo(232 - 200 * 1.075, 6);
  expect(vertex0()[1]).toBeCloseTo(232 - 200 * 1.075, 6);
  const zoomed = vertex0();
  // A flick on empty space in edit mode: 30 px moved and let go in one frame pans 12 px at
  // once (the game's filter), then glides on to 132 px.
  await ui.click("Edit");
  const flick = (type: string, clientX: number) =>
    new PointerEvent(type, {
      bubbles: true,
      cancelable: true,
      button: 0,
      pointerId: 1,
      pointerType: "mouse",
      clientX,
      clientY: 132,
    });
  await act(() => {
    ui.canvas().dispatchEvent(flick("pointerdown", 132));
    ui.canvas().dispatchEvent(flick("pointermove", 162));
    ui.canvas().dispatchEvent(flick("pointerup", 162));
  });
  await eased(context);
  expect(vertex0()[0]).toBeCloseTo(zoomed[0] + 132, 6);
  expect(vertex0()[1]).toBeCloseTo(zoomed[1], 6);
  expect(screen.container.textContent).not.toContain("Unsaved edits");
  // A drag on vertex 0 moves the vertex, not the view.
  const [x, y] = vertex0();
  await ui.pointer("pointerdown", x, y);
  await ui.pointer("pointermove", x + 20, y);
  await ui.pointer("pointerup", x + 20, y);
  await eased(context);
  // Within the file's decimals.
  expect(vertex0()[0]).toBeCloseTo(x + 20, 1);
  expect(vertex0()[1]).toBeCloseTo(y, 1);
  expect(screen.container.textContent).toContain("Unsaved edits");
  expect(editor.save).not.toHaveBeenCalled();
  // A double-click on empty space frames the mesh whole again, at once.
  await act(() => {
    ui.canvas().dispatchEvent(flick("pointerdown", 132));
    ui.canvas().dispatchEvent(flick("pointerup", 132));
    ui.canvas().dispatchEvent(
      new MouseEvent("dblclick", { bubbles: true, clientX: 132, clientY: 132 }),
    );
  });
  await eased(context);
  const [fitX, fitY] = vertex0();
  expect(fitX).toBeGreaterThanOrEqual(31);
  expect(fitY).toBeGreaterThanOrEqual(31);
  expect(fitX).toBeLessThan(60);
});

it("pinches with the point between the fingers kept there, and a cancelled pan glides nowhere", async () => {
  using fixture = canvasFixture();
  const { context } = fixture;
  const mesh = parsePolyzoniaMesh(
    "mesh.json",
    JSON.stringify({
      vertices: triangle,
      layers: [{ triangles: [{ indices: [0, 1, 2], color: red }] }],
    }),
  )!;
  await using screen = await render(<PolyzoniaMeshPreview mesh={mesh} />, { router: false });
  const ui = controls(screen);
  expect(context.moveTo).toHaveBeenLastCalledWith(32, 32);
  const touch = (type: string, pointerId: number, clientX: number) =>
    new PointerEvent(type, {
      bubbles: true,
      cancelable: true,
      button: 0,
      pointerId,
      pointerType: "touch",
      clientX,
      clientY: 132,
    });
  // Fingers 50 px either side of the middle, the right one 50 px farther: 1.5 times, and the
  // point that was between them, (132, 132), lies between them still, at (157, 132).
  await act(() => {
    ui.canvas().dispatchEvent(touch("pointerdown", 1, 82));
    ui.canvas().dispatchEvent(touch("pointerdown", 2, 182));
    ui.canvas().dispatchEvent(touch("pointermove", 2, 232));
  });
  const [x, y] = context.moveTo.mock.lastCall! as [number, number];
  expect(x).toBeCloseTo((32 - 132) * 1.5 + 157, 6);
  expect(y).toBeCloseTo((32 - 132) * 1.5 + 132, 6);
  await act(() => {
    ui.canvas().dispatchEvent(touch("pointerup", 2, 232));
    ui.canvas().dispatchEvent(touch("pointerup", 1, 82));
  });
  await eased(context);
  const pinched = context.moveTo.mock.lastCall! as [number, number];
  // A pan the system cancels mid-move lets go where it was: no glide after it.
  await act(() => {
    ui.canvas().dispatchEvent(touch("pointerdown", 3, 100));
    ui.canvas().dispatchEvent(touch("pointermove", 3, 160));
    ui.canvas().dispatchEvent(touch("pointercancel", 3, 160));
  });
  await eased(context);
  expect(context.moveTo.mock.lastCall).toEqual(pinched);
});

it("holds the view still while a vertex is dragged, the wheel too", async () => {
  using fixture = canvasFixture();
  resetMeshEditSessionsForTest();
  const { context } = fixture;
  const { element } = editorFor(square());
  await using screen = await render(element(), { router: false });
  const ui = controls(screen);
  await ui.click("Joints");
  await ui.click("Edit");
  const vertex0 = () => context.moveTo.mock.calls.at(-2) as [number, number];
  await ui.pointer("pointerdown", 32, 32);
  await act(() => {
    ui.canvas().dispatchEvent(
      new WheelEvent("wheel", {
        bubbles: true,
        cancelable: true,
        deltaY: -300,
        clientX: 232,
        clientY: 232,
      }),
    );
  });
  await ui.pointer("pointermove", 52, 32);
  await eased(context);
  // The vertex is where the pointer took it, in the view it was grabbed in.
  expect(vertex0()[0]).toBeCloseTo(52, 1);
  expect(vertex0()[1]).toBeCloseTo(32, 1);
  await ui.pointer("pointerup", 52, 32);
  // Let go, the wheel zooms again.
  await act(() => {
    ui.canvas().dispatchEvent(
      new WheelEvent("wheel", {
        bubbles: true,
        cancelable: true,
        deltaY: -100,
        clientX: 232,
        clientY: 232,
      }),
    );
  });
  await eased(context);
  expect(vertex0()[0]).toBeCloseTo(232 - (232 - 52) * 1.075, 1);
});
