/** Polyzonia: the Files panel's L-system view, saved and grown through the environment. */
import type { EnvironmentId, ScopedThreadRef } from "@t3tools/contracts";
import { parsePolyzoniaMesh } from "@t3tools/client-runtime/polyzonia-mesh";

import { useRightPanelStore } from "~/rightPanelStore";

import { lsystemEditSessionKey } from "./lsystemEditSession";
import { growPlant, readLsystemInfo } from "./lsystemFileActions";
import { LsystemPreview } from "./LsystemPreview";
import { saveMeshFile } from "./meshFileActions";
import { MeshThumbnail } from "./MeshThumbnail";
import { useProjectFileQuery } from "./projectFilesQueryState";

/**
 * A mesh file of the workspace drawn small, kept up with the disk (an edit in its own preview or
 * an agent's), nothing while it reads or when it holds no mesh with triangles.
 */
function WorkspaceMeshThumbnail(props: {
  environmentId: EnvironmentId;
  cwd: string;
  relativePath: string;
  size: number;
}) {
  const file = useProjectFileQuery(
    props.environmentId,
    props.cwd,
    props.relativePath,
    true,
    undefined,
    true,
  );
  const contents = file.data?.contents;
  const mesh = contents === undefined ? null : parsePolyzoniaMesh(props.relativePath, contents);
  return mesh ? <MeshThumbnail mesh={mesh} size={props.size} /> : null;
}

export function FileLsystemPreview(props: {
  environmentId: EnvironmentId;
  cwd: string;
  relativePath: string;
  contents: string;
  canSave: boolean;
  onPendingChange: (relativePath: string, pending: boolean) => void;
  /** The thread whose Files panel opens the plant's mesh files. */
  threadRef?: ScopedThreadRef;
}) {
  const { threadRef } = props;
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
        onDirtyChange: (dirty) => props.onPendingChange(props.relativePath, dirty),
        renderMeshThumbnail: (relativePath, size) => (
          <WorkspaceMeshThumbnail
            environmentId={props.environmentId}
            cwd={props.cwd}
            relativePath={relativePath}
            size={size}
          />
        ),
        ...(threadRef
          ? {
              openFile: (relativePath: string) =>
                useRightPanelStore.getState().openFile(threadRef, relativePath),
            }
          : {}),
      }}
    />
  );
}
