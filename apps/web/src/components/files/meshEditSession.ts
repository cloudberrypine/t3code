/**
 * Polyzonia: one mesh file's edits in the preview. A session lives in memory per file, so
 * switching tabs or to the JSON source keeps unsaved edits, and follows the file on disk:
 * a save's own echo is ignored, a change while nothing is unsaved reloads it, and a change
 * over unsaved edits waits for the user (`conflict`).
 */
import { useSyncExternalStore } from "react";
import { parsePolyzoniaMesh, type PolyzoniaMesh } from "@t3tools/client-runtime/polyzonia-mesh";
import { saveMeshEdits } from "@t3tools/client-runtime/polyzonia-mesh-edit";
import { parseMeshSource, type MeshSource } from "@t3tools/client-runtime/polyzonia-mesh-source";

export interface MeshEditState {
  /** The file as last read or saved; edits are written onto it. */
  readonly source: MeshSource;
  readonly base: PolyzoniaMesh;
  readonly current: PolyzoniaMesh;
  readonly undo: readonly PolyzoniaMesh[];
  readonly redo: readonly PolyzoniaMesh[];
  /** The contents the file view last reported, so only a new report counts as a change. */
  readonly seen: string;
  /** Texts this session wrote: their echo from disk is not an outside change. */
  readonly saved: readonly string[];
  /** The file changed on disk over unsaved edits: its new text, until the user decides. */
  readonly conflict: string | null;
  /** The disk text the user chose to keep editing over; saving replaces it. */
  readonly overridden: string | null;
}

const HISTORY_LIMIT = 200;

function load(path: string, contents: string): Pick<MeshEditState, "source" | "base"> | null {
  const source = parseMeshSource(contents);
  const base = parsePolyzoniaMesh(path, contents);
  return source && base ? { source, base } : null;
}

export function createMeshEditState(path: string, contents: string): MeshEditState | null {
  const loaded = load(path, contents);
  if (!loaded) return null;
  return {
    ...loaded,
    current: loaded.base,
    undo: [],
    redo: [],
    seen: contents,
    saved: [],
    conflict: null,
    overridden: null,
  };
}

/** Unsaved: edited, or kept over a change on disk that a save has not replaced yet. */
export const isDirty = (state: MeshEditState) =>
  state.current !== state.base || state.overridden !== null;

/** The file view reported `contents`. Null when the new contents are no longer a mesh. */
export function receiveContents(
  state: MeshEditState,
  path: string,
  contents: string,
): MeshEditState | null {
  if (contents === state.seen) return state;
  const seen = { ...state, seen: contents };
  // Back to the text the edits are based on (or one this session wrote): no outside change.
  if (contents === state.source.text || state.saved.includes(contents))
    return { ...seen, conflict: null };
  if (isDirty(state)) {
    if (contents === state.overridden) return seen;
    return { ...seen, conflict: contents };
  }
  const reloaded = createMeshEditState(path, contents);
  return reloaded && { ...reloaded, saved: state.saved };
}

/** The user dropped their edits for the file on disk. */
export function reloadFromDisk(state: MeshEditState, path: string): MeshEditState | null {
  const contents = state.conflict ?? state.seen;
  return createMeshEditState(path, contents);
}

export function keepEditing(state: MeshEditState): MeshEditState {
  return state.conflict === null ? state : { ...state, overridden: state.conflict, conflict: null };
}

/** Shows `next` without an undo step, as a drag does until it ends. */
export function showEdit(state: MeshEditState, next: PolyzoniaMesh): MeshEditState {
  return next === state.current ? state : { ...state, current: next };
}

/** Records one undo step from `before` (the mesh when the edit began) to the current mesh. */
export function commitEdit(state: MeshEditState, before: PolyzoniaMesh): MeshEditState {
  if (state.current === before) return state;
  return { ...state, undo: [...state.undo, before].slice(-HISTORY_LIMIT), redo: [] };
}

export function applyEdit(state: MeshEditState, next: PolyzoniaMesh): MeshEditState {
  return commitEdit(showEdit(state, next), state.current);
}

export function undoEdit(state: MeshEditState): MeshEditState {
  const previous = state.undo.at(-1);
  if (!previous) return state;
  return {
    ...state,
    current: previous,
    undo: state.undo.slice(0, -1),
    redo: [...state.redo, state.current],
  };
}

export function redoEdit(state: MeshEditState): MeshEditState {
  const next = state.redo.at(-1);
  if (!next) return state;
  return {
    ...state,
    current: next,
    redo: state.redo.slice(0, -1),
    undo: [...state.undo, state.current],
  };
}

/** The text a save writes, or null when it would write the file as it is. */
export function textToSave(state: MeshEditState): string | null {
  const text = saveMeshEdits(state.source, state.base, state.current);
  return text === state.source.text && state.overridden === null ? null : text;
}

/** The save of `text`, made from `saved` (the mesh it was written from), reached the disk. */
export function savedEdit(state: MeshEditState, text: string, saved: PolyzoniaMesh): MeshEditState {
  const source = parseMeshSource(text);
  if (!source) return state;
  // Undo steps stay: every mesh in them has the same shape, so a later save writes them too.
  return {
    ...state,
    source,
    base: saved,
    saved: [...state.saved, text].slice(-8),
    overridden: null,
    conflict: state.conflict === text ? null : state.conflict,
  };
}

// The store: sessions outlive the preview while they hold edits.
const sessions = new Map<string, MeshEditState>();
const listeners = new Map<string, Set<() => void>>();

function setSession(key: string, state: MeshEditState | null) {
  if (state) sessions.set(key, state);
  else sessions.delete(key);
  for (const listener of listeners.get(key) ?? []) listener();
}

/** Drops a session that holds nothing unsaved, so a closed file costs no memory. */
function releaseMeshEditSession(key: string) {
  const state = sessions.get(key);
  if (state && !isDirty(state) && state.conflict === null) sessions.delete(key);
}

export function resetMeshEditSessionsForTest() {
  sessions.clear();
  listeners.clear();
}

/**
 * The session for `key`, following `contents` (the file view's latest text). `update` runs a
 * transition against the latest state. The state is null when the file is not an editable mesh.
 */
export function useMeshEditSession(key: string, path: string, contents: string) {
  // The React Compiler keeps this function's identity while `key` stays.
  const subscribe = (listener: () => void) => {
    const set = listeners.get(key) ?? new Set();
    set.add(listener);
    listeners.set(key, set);
    return () => {
      set.delete(listener);
      if (!set.size) {
        listeners.delete(key);
        releaseMeshEditSession(key);
      }
    };
  };
  const stored = useSyncExternalStore(subscribe, () => sessions.get(key) ?? null);
  // Follow the file during render, so the first paint after a change already shows it. The
  // transition depends only on the stored state and the contents, so repeating it is harmless.
  let state = stored;
  if (!state) state = createMeshEditState(path, contents);
  else if (state.seen !== contents) state = receiveContents(state, path, contents);
  if (state !== stored) {
    if (state) sessions.set(key, state);
    else sessions.delete(key);
  }
  const update = (transition: (state: MeshEditState) => MeshEditState | null) => {
    const latest = sessions.get(key);
    if (latest) setSession(key, transition(latest));
  };
  return { state, update };
}
