/** Polyzonia: the Files panel's L-system view, saved and grown through the environment. */
import type { EnvironmentId } from "@t3tools/contracts";

import { lsystemEditSessionKey } from "./lsystemEditSession";
import { growPlant, readLsystemInfo } from "./lsystemFileActions";
import { LsystemPreview } from "./LsystemPreview";
import { saveMeshFile } from "./meshFileActions";

export function FileLsystemPreview(props: {
  environmentId: EnvironmentId;
  cwd: string;
  relativePath: string;
  contents: string;
  canSave: boolean;
  onPendingChange: (relativePath: string, pending: boolean) => void;
}) {
  const target = {
    environmentId: props.environmentId,
    cwd: props.cwd,
    relativePath: props.relativePath,
  };
  return (
    <LsystemPreview
      editor={{
        sessionKey: lsystemEditSessionKey(props.environmentId, props.cwd, props.relativePath),
        path: props.relativePath,
        contents: props.contents,
        canSave: props.canSave,
        // The mesh preview's guarded save: written only while the file holds what was edited.
        save: (contents, expected) => saveMeshFile(target, contents, expected),
        info: () => readLsystemInfo(target),
        grow: (request, signal) => growPlant(target, request, signal),
        sharpen: (request, signal) => growPlant(target, request, signal),
        onDirtyChange: (dirty) => props.onPendingChange(props.relativePath, dirty),
      }}
    />
  );
}
