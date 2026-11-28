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

/** The save's outcome: written, refused because the file changed on disk, or failed. */
export type MeshSaveOutcome =
  | { readonly status: "saved" }
  | { readonly status: "changed"; readonly contents: string | null }
  | { readonly status: "error"; readonly message: string };

/** Writes `contents` only while the file on disk still holds `expected`. */
export async function saveMeshFile(
  target: MeshFileTarget,
  contents: string,
  expected: string,
): Promise<MeshSaveOutcome> {
  const result = await runAtomCommand(
    appAtomRegistry,
    projectEnvironment.savePolyzoniaMesh,
    {
      environmentId: target.environmentId,
      input: { cwd: target.cwd, relativePath: target.relativePath, contents, expected },
    },
    { reportFailure: false },
  );
  return result._tag === "Success"
    ? result.value
    : { status: "error", message: formatEnvironmentQueryError(result.cause) };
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
