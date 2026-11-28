import { describe, expect, it } from "vite-plus/test";
import { moveMeshVertices } from "@t3tools/client-runtime/polyzonia-mesh-edit";

import {
  applyEdit,
  commitEdit,
  createMeshEditState,
  expectedOnDisk,
  isDirty,
  keepEditing,
  receiveContents,
  redoEdit,
  reloadFromDisk,
  saveRefused,
  savedEdit,
  showEdit,
  textToSave,
  undoEdit,
  type MeshEditState,
} from "./meshEditSession";

const PATH = "assets/meshes/Tri.json";
const file = (x: number) =>
  `${JSON.stringify(
    {
      vertices: [
        { x, y: 0 },
        { x: 20, y: 0 },
        { x: 0, y: 20 },
      ],
      layers: [{ triangles: [{ indices: [0, 1, 2], color: { x: 1, y: 0, z: 0, w: 1 } }] }],
    },
    null,
    4,
  )}\n`;

const start = () => createMeshEditState(PATH, file(0))!;
const moved = (state: MeshEditState, x: number) =>
  applyEdit(state, moveMeshVertices(state.current, [0], { x, y: 0 }, state.source.style));

describe("mesh edit session", () => {
  it("is not editable when the file is not a mesh", () => {
    expect(createMeshEditState(PATH, "{}")).toBeNull();
    expect(createMeshEditState(PATH, "[")).toBeNull();
  });

  it("undoes and redoes edits, and a drag is one step", () => {
    let state = moved(start(), 5);
    expect(isDirty(state)).toBe(true);
    const before = state.current;
    state = showEdit(state, moveMeshVertices(before, [0], { x: 6, y: 0 }, "fixed"));
    state = showEdit(state, moveMeshVertices(before, [0], { x: 7, y: 0 }, "fixed"));
    state = commitEdit(state, before);
    expect(state.undo).toHaveLength(2);
    state = undoEdit(state);
    expect(state.current.vertices[0]!.x).toBe(5);
    state = undoEdit(state);
    expect(isDirty(state)).toBe(false);
    expect(undoEdit(state)).toBe(state);
    state = redoEdit(redoEdit(state));
    expect(state.current.vertices[0]!.x).toBe(7);
    // A new edit drops what could be redone.
    state = moved(undoEdit(state), 9);
    expect(state.redo).toHaveLength(0);
  });

  it("saves only edits, and its own save's echo is no outside change", () => {
    const clean = start();
    expect(textToSave(clean)).toBeNull();
    let state = moved(clean, 5);
    const text = textToSave(state)!;
    expect(text).toBe(file(5));
    state = savedEdit(state, text, state.current);
    expect(isDirty(state)).toBe(false);
    expect(textToSave(state)).toBeNull();
    // The file view still shows the old text, then the saved one: neither is a conflict.
    expect(receiveContents(state, PATH, file(0))).toMatchObject({ conflict: null });
    const echoed = receiveContents(state, PATH, text)!;
    expect(echoed.conflict).toBeNull();
    expect(echoed.current).toBe(state.current);
  });

  it("reloads a change on disk while nothing is unsaved", () => {
    const state = receiveContents(start(), PATH, file(3))!;
    expect(state.current.vertices[0]!.x).toBe(3);
    expect(state.conflict).toBeNull();
    expect(receiveContents(start(), PATH, "{}")).toBeNull();
  });

  it("waits for the user when the file changes under unsaved edits", () => {
    const edited = moved(start(), 5);
    const conflicted = receiveContents(edited, PATH, file(3))!;
    expect(conflicted.conflict).toBe(file(3));
    expect(conflicted.current).toBe(edited.current);
    // Reload drops the edits for the file on disk.
    const reloaded = reloadFromDisk(conflicted, PATH)!;
    expect(reloaded.current.vertices[0]!.x).toBe(3);
    expect(isDirty(reloaded)).toBe(false);
    // Keeping them saves over the change, and the same text does not ask again.
    const kept = keepEditing(conflicted);
    expect(kept.conflict).toBeNull();
    expect(receiveContents(kept, PATH, file(3))!.conflict).toBeNull();
    const text = textToSave(kept)!;
    expect(text).toBe(file(5));
    // The change on disk going back to what the edits started from settles it too.
    expect(receiveContents(conflicted, PATH, file(0))!.conflict).toBeNull();
  });

  it("saves over the disk once kept, even with the edits undone", () => {
    const kept = keepEditing(receiveContents(moved(start(), 5), PATH, file(3))!);
    expect(textToSave(undoEdit(kept))).toBe(file(0));
  });

  it("takes a save's echo once, so the file going back to an older save is a change", () => {
    let state = moved(start(), 5);
    state = savedEdit(state, textToSave(state)!, state.current);
    state = moved(state, 7);
    state = savedEdit(state, textToSave(state)!, state.current);
    // The echoes come in order and change nothing.
    state = receiveContents(state, PATH, file(5))!;
    state = receiveContents(state, PATH, file(7))!;
    expect(state.current.vertices[0]!.x).toBe(7);
    expect(state.saved).toEqual([]);
    // Someone restores the first save: the preview follows it.
    state = receiveContents(state, PATH, file(5))!;
    expect(state.current.vertices[0]!.x).toBe(5);
  });

  it("takes an echo that came before the save's answer, so a later return to it is a change", () => {
    let state = moved(start(), 5);
    const text = textToSave(state)!;
    // The file view reports the save before the save answers: a change, held as a conflict.
    state = receiveContents(state, PATH, text)!;
    state = savedEdit(state, text, state.current);
    expect(state.conflict).toBeNull();
    expect(isDirty(state)).toBe(false);
    // An agent writes another text, then the saved one again: both are followed.
    state = receiveContents(state, PATH, file(9))!;
    expect(state.current.vertices[0]!.x).toBe(9);
    state = receiveContents(state, PATH, text)!;
    expect(state.current.vertices[0]!.x).toBe(5);
  });

  it("holds the edits when a save finds another text on disk, and saves over it once kept", () => {
    const edited = moved(start(), 5);
    expect(expectedOnDisk(edited)).toBe(file(0));
    const refused = saveRefused(edited, file(3));
    expect(refused.conflict).toBe(file(3));
    expect(refused.current).toBe(edited.current);
    expect(expectedOnDisk(keepEditing(refused))).toBe(file(3));
    // A deleted file is an empty one to save over.
    expect(saveRefused(edited, null).conflict).toBe("");
  });
});
