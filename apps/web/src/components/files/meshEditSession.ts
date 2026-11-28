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
  /**
   * Texts this session wrote whose echo from disk has not come yet: that echo is no outside
   * change. Once one comes, it and the older ones are dropped, so the file going back to one
   * later is.
   */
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
  const echo = state.saved.indexOf(contents);
  if (echo >= 0) return { ...seen, saved: state.saved.slice(echo + 1), conflict: null };
  // Back to the text the edits are based on: no outside change.
  if (contents === state.source.text) return { ...seen, conflict: null };
  if (isDirty(state)) {
    if (contents === state.overridden) return seen;
    return { ...seen, conflict: contents };
  }
  const reloaded = createMeshEditState(path, contents);
  return reloaded && { ...reloaded, saved: state.saved };
}

/** The text on disk a save must find there: the one the edits began on, or the one kept over. */
export const expectedOnDisk = (state: MeshEditState) => state.overridden ?? state.source.text;

/** A save found `contents` on disk instead (null: the file is gone) and wrote nothing. */
export function saveRefused(state: MeshEditState, contents: string | null): MeshEditState {
  return { ...state, conflict: contents ?? "" };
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

/** Unsaved edits, or a change on disk waiting for the user: the session must outlive the view. */
const holdsWork = (state: MeshEditState) => isDirty(state) || state.conflict !== null;

/** Drops a session that holds nothing unsaved, so a closed file costs no memory. */
function releaseMeshEditSession(key: string) {
  const state = sessions.get(key);
  if (state && !holdsWork(state)) sessions.delete(key);
}

export const meshEditSessionKey = (environmentId: string, cwd: string, path: string) =>
  JSON.stringify([environmentId, cwd, path]);

export function resetMeshEditSessionsForTest() {
  sessions.clear();
  listeners.clear();
}

/**
 * The session for `key`, following `contents` (the file view's latest text). `update` runs a
 * transition against the latest state. The state is null when the file is not an editable mesh.
 */
function subscribeTo(key: string, listener: () => void) {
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
}

/**
 * The edited mesh of a session that holds work, else null. The file panel keeps the editor open
 * with it while the file on disk is no mesh (broken JSON, deleted), so the user can still decide.
 */
export function useHeldMeshEdit(key: string): PolyzoniaMesh | null {
  // The React Compiler keeps this function's identity while `key` stays.
  const subscribe = (listener: () => void) => subscribeTo(key, listener);
  const state = useSyncExternalStore(subscribe, () => sessions.get(key) ?? null);
  return state && holdsWork(state) ? state.current : null;
}

export function useMeshEditSession(key: string, path: string, contents: string) {
  // The React Compiler keeps this function's identity while `key` stays.
  const subscribe = (listener: () => void) => subscribeTo(key, listener);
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
