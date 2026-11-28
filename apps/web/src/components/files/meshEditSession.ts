/** Polyzonia: a mesh file's edits in the preview, as an edit session (editSession.ts). */
import { parsePolyzoniaMesh, type PolyzoniaMesh } from "@t3tools/client-runtime/polyzonia-mesh";
import { saveMeshEdits } from "@t3tools/client-runtime/polyzonia-mesh-edit";

import {
  createEditState,
  editSessionKey,
  useEditSession,
  useHeldEdit,
  type EditKind,
  type EditState,
} from "./editSession";

export {
  applyEdit,
  commitEdit,
  expectedOnDisk,
  isDirty,
  keepEditing,
  receiveContents,
  redoEdit,
  reloadFromDisk,
  resetEditSessionsForTest as resetMeshEditSessionsForTest,
  saveRefused,
  savedEdit,
  showEdit,
  textToSave,
  undoEdit,
} from "./editSession";

export type MeshEditState = EditState<PolyzoniaMesh>;

const meshEditKind: EditKind<PolyzoniaMesh> = {
  load: (path, contents) => parsePolyzoniaMesh(path, contents),
  save: saveMeshEdits,
};

export const createMeshEditState = (path: string, contents: string) =>
  createEditState(meshEditKind, path, contents);

export const meshEditSessionKey = (environmentId: string, cwd: string, path: string) =>
  editSessionKey("mesh", environmentId, cwd, path);

export const useHeldMeshEdit = (key: string) => useHeldEdit(meshEditKind, key);

export const useMeshEditSession = (key: string, path: string, contents: string) =>
  useEditSession(meshEditKind, key, path, contents);
