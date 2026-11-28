/** Polyzonia: the mesh preview's save and check, through the environment's file and mesh RPCs. */
import type { EnvironmentId } from "@t3tools/contracts";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";

import { appAtomRegistry } from "~/rpc/atomRegistry";
import { projectEnvironment } from "~/state/projects";
import { formatEnvironmentQueryError } from "~/state/query";

import type { MeshValidation } from "./MeshEditControls";

export interface MeshFileTarget {
  readonly environmentId: EnvironmentId;
  readonly cwd: string;
  readonly relativePath: string;
}

/** Null once the file is on disk, else why it is not. */
export async function saveMeshFile(
  target: MeshFileTarget,
  contents: string,
): Promise<string | null> {
  const result = await runAtomCommand(
    appAtomRegistry,
    projectEnvironment.writeFile,
    {
      environmentId: target.environmentId,
      input: { cwd: target.cwd, relativePath: target.relativePath, contents },
    },
    { reportFailure: false },
  );
  return result._tag === "Success" ? null : formatEnvironmentQueryError(result.cause);
}

export async function validateMeshFile(target: MeshFileTarget): Promise<MeshValidation> {
  const result = await runAtomCommand(
    appAtomRegistry,
    projectEnvironment.validatePolyzoniaMesh,
    {
      environmentId: target.environmentId,
      input: { cwd: target.cwd, relativePath: target.relativePath },
    },
    { reportFailure: false },
  );
  return result._tag === "Success"
    ? result.value
    : { status: "error", reason: formatEnvironmentQueryError(result.cause) };
}
