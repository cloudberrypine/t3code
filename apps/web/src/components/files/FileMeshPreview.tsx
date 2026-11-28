/** Polyzonia: the Files panel's mesh preview, editable and saved through the environment. */
import type { EnvironmentId } from "@t3tools/contracts";
import type { PolyzoniaMesh } from "@t3tools/client-runtime/polyzonia-mesh";

import { meshEditSessionKey } from "./meshEditSession";
import { saveMeshFile, validateMeshFile } from "./meshFileActions";
import { PolyzoniaMeshPreview } from "./PolyzoniaMeshPreview";

export function FileMeshPreview(props: {
  environmentId: EnvironmentId;
  cwd: string;
  relativePath: string;
  contents: string;
  mesh: PolyzoniaMesh;
  canSave: boolean;
  onPendingChange: (relativePath: string, pending: boolean) => void;
}) {
  const target = {
    environmentId: props.environmentId,
    cwd: props.cwd,
    relativePath: props.relativePath,
  };
  return (
    <PolyzoniaMeshPreview
      mesh={props.mesh}
      editor={{
        sessionKey: meshEditSessionKey(props.environmentId, props.cwd, props.relativePath),
        path: props.relativePath,
        contents: props.contents,
        canSave: props.canSave,
        save: (contents, expected) => saveMeshFile(target, contents, expected),
        validate: () => validateMeshFile(target),
        onDirtyChange: (dirty) => props.onPendingChange(props.relativePath, dirty),
      }}
    />
  );
}
