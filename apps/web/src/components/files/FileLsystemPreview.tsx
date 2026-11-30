/** Polyzonia: the Files panel's L-system view, saved and grown through the environment. */
import type { EnvironmentId, ScopedThreadRef } from "@t3tools/contracts";
import { useEffect } from "react";

import { useRightPanelStore } from "~/rightPanelStore";

import { lsystemEditSessionKey } from "./lsystemEditSession";
import { growPlant, readLsystemInfo } from "./lsystemFileActions";
import { LsystemPreview } from "./LsystemPreview";
import { saveMeshFile } from "./meshFileActions";
import { useProjectFileQuery } from "./projectFilesQueryState";

/**
 * A file of the workspace followed on disk (an edit in its own preview, or an agent's): `onRead`
 * gets its text each time it changes, null while it is not there. It draws nothing.
 */
function FileWatch(props: {
  environmentId: EnvironmentId;
  cwd: string;
  relativePath: string;
  onRead: (text: string | null) => void;
}) {
  const file = useProjectFileQuery(
    props.environmentId,
    props.cwd,
    props.relativePath,
    true,
    undefined,
    true,
  );
  const text = file.data ? file.data.contents : file.isPending ? undefined : null;
  const { onRead } = props;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the file lives on disk; the live query says when it changes, and the view keeps what it read.
  useEffect(() => {
    if (text !== undefined) onRead(text);
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- keyed by the text read; the callback is the view's newest.
  }, [text]);
  return null;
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
        renderFileWatch: (relativePath, onRead) => (
          <FileWatch
            environmentId={props.environmentId}
            cwd={props.cwd}
            relativePath={relativePath}
            onRead={onRead}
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
