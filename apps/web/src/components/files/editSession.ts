/**
 * Polyzonia: one file's edits in a preview (a mesh, an L-system). A session lives in memory per
 * file, so switching tabs or to the JSON source keeps unsaved edits, and follows the file on disk:
 * a save's own echo is ignored, a change while nothing is unsaved reloads it, and a change over
 * unsaved edits waits for the user (`conflict`).
 */
import { useSyncExternalStore } from "react";
import { parseMeshSource, type MeshSource } from "@t3tools/client-runtime/polyzonia-mesh-source";

/** What a kind of file is to its editor: how it reads, and how edits are written onto it. */
export interface EditKind<T> {
  readonly load: (path: string, contents: string) => T | null;
  /** The file's new text: `source` with the edits from `base` to `edited` written in place. */
  readonly save: (source: MeshSource, base: T, edited: T) => string;
}

export interface EditState<T> {
  readonly kind: EditKind<T>;
  /** The file as last read or saved; edits are written onto it. */
  readonly source: MeshSource;
  readonly base: T;
  readonly current: T;
  readonly undo: readonly T[];
  readonly redo: readonly T[];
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

export function createEditState<T>(
  kind: EditKind<T>,
  path: string,
  contents: string,
): EditState<T> | null {
  const source = parseMeshSource(contents);
  const base = source && kind.load(path, contents);
  if (!source || base === null) return null;
  return {
    kind,
    source,
    base,
    current: base,
    undo: [],
    redo: [],
    seen: contents,
    saved: [],
    conflict: null,
    overridden: null,
  };
}

/** Unsaved: edited, or kept over a change on disk that a save has not replaced yet. */
export const isDirty = <T>(state: EditState<T>) =>
  state.current !== state.base || state.overridden !== null;

/** The file view reported `contents`. Null when the new contents are no longer of the kind. */
export function receiveContents<T>(
  state: EditState<T>,
  path: string,
  contents: string,
): EditState<T> | null {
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
  const reloaded = createEditState(state.kind, path, contents);
  return reloaded && { ...reloaded, saved: state.saved };
}

/** The text on disk a save must find there: the one the edits began on, or the one kept over. */
export const expectedOnDisk = <T>(state: EditState<T>) => state.overridden ?? state.source.text;

/** A save found `contents` on disk instead (null: the file is gone) and wrote nothing. */
export function saveRefused<T>(state: EditState<T>, contents: string | null): EditState<T> {
  return { ...state, conflict: contents ?? "" };
}

/** The user dropped their edits for the file on disk. */
export function reloadFromDisk<T>(state: EditState<T>, path: string): EditState<T> | null {
  return createEditState(state.kind, path, state.conflict ?? state.seen);
}

export function keepEditing<T>(state: EditState<T>): EditState<T> {
  return state.conflict === null ? state : { ...state, overridden: state.conflict, conflict: null };
}

/** Shows `next` without an undo step, as a drag does until it ends. */
export function showEdit<T>(state: EditState<T>, next: T): EditState<T> {
  return next === state.current ? state : { ...state, current: next };
}

/** Records one undo step from `before` (the document when the edit began) to the current one. */
export function commitEdit<T>(state: EditState<T>, before: T): EditState<T> {
  if (state.current === before) return state;
  return { ...state, undo: [...state.undo, before].slice(-HISTORY_LIMIT), redo: [] };
}

export function applyEdit<T>(state: EditState<T>, next: T): EditState<T> {
  return commitEdit(showEdit(state, next), state.current);
}

export function undoEdit<T>(state: EditState<T>): EditState<T> {
  const previous = state.undo.at(-1);
  if (previous === undefined) return state;
  return {
    ...state,
    current: previous,
    undo: state.undo.slice(0, -1),
    redo: [...state.redo, state.current],
  };
}

export function redoEdit<T>(state: EditState<T>): EditState<T> {
  const next = state.redo.at(-1);
  if (next === undefined) return state;
  return {
    ...state,
    current: next,
    redo: state.redo.slice(0, -1),
    undo: [...state.undo, state.current],
  };
}

/** The text a save writes, or null when it would write the file as it is. */
export function textToSave<T>(state: EditState<T>): string | null {
  const text = state.kind.save(state.source, state.base, state.current);
  return text === state.source.text && state.overridden === null ? null : text;
}

/** The save of `text`, made from `saved` (the document it was written from), reached the disk. */
export function savedEdit<T>(state: EditState<T>, text: string, saved: T): EditState<T> {
  const source = parseMeshSource(text);
  if (!source) return state;
  // Undo steps stay: every document in them has the same shape, so a later save writes them too.
  return {
    ...state,
    source,
    base: saved,
    // An echo the file view reported before the save's answer came is no longer to come.
    saved: state.seen === text ? state.saved : [...state.saved, text].slice(-8),
    overridden: null,
    conflict: state.conflict === text ? null : state.conflict,
  };
}

// The store: sessions outlive the preview while they hold edits. Keys name the file and the kind.
const sessions = new Map<string, EditState<unknown>>();
const listeners = new Map<string, Set<() => void>>();

function setSession(key: string, state: EditState<unknown> | null) {
  if (state) sessions.set(key, state);
  else sessions.delete(key);
  for (const listener of listeners.get(key) ?? []) listener();
}

/** Unsaved edits, or a change on disk waiting for the user: the session must outlive the view. */
const holdsWork = <T>(state: EditState<T>) => isDirty(state) || state.conflict !== null;

/** Drops a session that holds nothing unsaved, so a closed file costs no memory. */
function releaseSession(key: string) {
  const state = sessions.get(key);
  if (state && !holdsWork(state)) sessions.delete(key);
}

/** One session key a file: its environment, workspace and path, and the kind's own name. */
export const editSessionKey = (kind: string, environmentId: string, cwd: string, path: string) =>
  JSON.stringify([kind, environmentId, cwd, path]);

export function resetEditSessionsForTest() {
  sessions.clear();
  listeners.clear();
}

function subscribeTo(key: string, listener: () => void) {
  const set = listeners.get(key) ?? new Set();
  set.add(listener);
  listeners.set(key, set);
  return () => {
    set.delete(listener);
    if (!set.size) {
      listeners.delete(key);
      releaseSession(key);
    }
  };
}

function stored<T>(kind: EditKind<T>, key: string): EditState<T> | null {
  const state = sessions.get(key);
  return state?.kind === kind ? (state as EditState<T>) : null;
}

/**
 * The edited document of a session that holds work, else null. The file panel keeps the editor
 * open with it while the file on disk is no longer of the kind (broken JSON, deleted), so the user
 * can still decide.
 */
export function useHeldEdit<T>(kind: EditKind<T>, key: string): T | null {
  // The React Compiler keeps this function's identity while `key` stays.
  const subscribe = (listener: () => void) => subscribeTo(key, listener);
  const state = useSyncExternalStore(subscribe, () => stored(kind, key));
  return state && holdsWork(state) ? state.current : null;
}

/**
 * The session for `key`, following `contents` (the file view's latest text). `update` runs a
 * transition against the latest state. The state is null when the file is not of the kind.
 */
export function useEditSession<T>(kind: EditKind<T>, key: string, path: string, contents: string) {
  // The React Compiler keeps this function's identity while `key` stays.
  const subscribe = (listener: () => void) => subscribeTo(key, listener);
  const kept = useSyncExternalStore(subscribe, () => stored(kind, key));
  // Follow the file during render, so the first paint after a change already shows it. The
  // transition depends only on the stored state and the contents, so repeating it is harmless.
  let state = kept;
  if (!state) state = createEditState(kind, path, contents);
  else if (state.seen !== contents) state = receiveContents(state, path, contents);
  if (state !== kept) {
    if (state) sessions.set(key, state as EditState<unknown>);
    else sessions.delete(key);
  }
  const update = (transition: (state: EditState<T>) => EditState<T> | null) => {
    const latest = stored(kind, key);
    if (latest) setSession(key, transition(latest) as EditState<unknown> | null);
  };
  return { state, update };
}
