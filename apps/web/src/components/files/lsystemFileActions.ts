/** Polyzonia: the L-system view's server calls, its plants and their growth by the checkout's engine. */
import type {
  PolyzoniaLsystemInfo,
  PolyzoniaPlantRenderInput,
  PolyzoniaPlantRenderResult,
} from "@t3tools/contracts";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";

import { appAtomRegistry } from "~/rpc/atomRegistry";
import { projectEnvironment } from "~/state/projects";
import { formatEnvironmentQueryError } from "~/state/query";

import type { MeshFileTarget } from "./meshFileActions";

export type LsystemInfo =
  | PolyzoniaLsystemInfo
  | { readonly status: "error"; readonly reason: string };
export type PlantGrowth =
  | PolyzoniaPlantRenderResult
  | { readonly status: "error"; readonly reason: string };
export type PlantGrowthRequest = Omit<PolyzoniaPlantRenderInput, "cwd" | "relativePath">;

export async function readLsystemInfo(target: MeshFileTarget): Promise<LsystemInfo> {
  const result = await runAtomCommand(
    appAtomRegistry,
    projectEnvironment.polyzoniaLsystemInfo,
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

/** Aborting `signal` stops the growth, on the server too. */
export async function growPlant(
  target: MeshFileTarget,
  request: PlantGrowthRequest,
  signal?: AbortSignal,
): Promise<PlantGrowth> {
  const result = await runAtomCommand(
    appAtomRegistry,
    projectEnvironment.renderPolyzoniaPlant,
    {
      environmentId: target.environmentId,
      input: { cwd: target.cwd, relativePath: target.relativePath, ...request },
    },
    { reportFailure: false, signal },
  );
  return result._tag === "Success"
    ? result.value
    : { status: "error", reason: formatEnvironmentQueryError(result.cause) };
}
