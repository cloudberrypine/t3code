/** Polyzonia: an L-system file's rule edits, as an edit session (editSession.ts). */
import {
  parsePolyzoniaLsystem,
  saveLsystemEdits,
  type PolyzoniaLsystem,
} from "@t3tools/client-runtime/polyzonia-lsystem";

import { editSessionKey, useEditSession, useHeldEdit, type EditKind } from "./editSession";

const lsystemEditKind: EditKind<PolyzoniaLsystem> = {
  load: parsePolyzoniaLsystem,
  save: saveLsystemEdits,
};

export const lsystemEditSessionKey = (environmentId: string, cwd: string, path: string) =>
  editSessionKey("lsystem", environmentId, cwd, path);

export const useHeldLsystemEdit = (key: string) => useHeldEdit(lsystemEditKind, key);

export const useLsystemEditSession = (key: string, path: string, contents: string) =>
  useEditSession(lsystemEditKind, key, path, contents);
