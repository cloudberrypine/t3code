// @effect-diagnostics nodeBuiltinImport:off -- one short run of a checkout's script, with execFile's timeout and output cap.
/**
 * Fork: the mesh preview's check on save. A polyzonia-rewrite checkout (`./dev`, `tools/mesh`) runs
 * `./dev mesh check <file> --format json` from its root, a Polyzonia checkout its
 * `scripts/validate_mesh.py`. No validator, or one that cannot start, answers `unavailable`.
 */
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import type { PolyzoniaMeshFinding, PolyzoniaMeshValidateResult } from "@t3tools/contracts";

const TIMEOUT_MS = 120_000;
const MAX_OUTPUT_BYTES = 16 * 1024 * 1024;

export interface MeshValidatorRun {
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
  /** Set when the command could not start (ENOENT) or was stopped by the timeout. */
  readonly error?: { readonly code?: unknown; readonly killed?: boolean; readonly message: string };
}

export type RunCommand = (
  command: string,
  args: readonly string[],
  cwd: string,
) => Promise<MeshValidatorRun>;

const runCommand: RunCommand = (command, args, cwd) =>
  new Promise((resolve) => {
    NodeChildProcess.execFile(
      command,
      args,
      { cwd, timeout: TIMEOUT_MS, maxBuffer: MAX_OUTPUT_BYTES, windowsHide: true },
      (error, stdout, stderr) => {
        const code = error ? (typeof error.code === "number" ? error.code : null) : 0;
        // A non-zero exit is an answer (errors found), not a failure to run.
        const failed = error && (typeof error.code !== "number" || error.killed);
        const run: MeshValidatorRun = { code, stdout: String(stdout), stderr: String(stderr) };
        resolve(failed ? { ...run, error } : run);
      },
    );
  });

const exists = (path: string) =>
  NodeFSP.stat(path).then(
    () => true,
    () => false,
  );

/** The nearest folder above the file that holds `.git` (a folder or a worktree's file). */
async function checkoutRoot(file: string): Promise<string | null> {
  let dir = NodePath.dirname(file);
  for (;;) {
    if (await exists(NodePath.join(dir, ".git"))) return dir;
    const parent = NodePath.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

const SEVERITIES = new Set(["error", "warning", "note"]);

function readFindings(value: unknown): PolyzoniaMeshFinding[] | null {
  if (!Array.isArray(value)) return null;
  const findings: PolyzoniaMeshFinding[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object") return null;
    const { severity, code, message } = item as Record<string, unknown>;
    if (typeof severity !== "string" || !SEVERITIES.has(severity)) return null;
    findings.push({
      severity: severity as PolyzoniaMeshFinding["severity"],
      code: String(code ?? ""),
      message: String(message ?? ""),
    });
  }
  return findings;
}

/** `./dev`'s result line: the last line of stdout, `{"ok":…,"meshes":[{"findings":[…]}]}`. */
export function parseDevMeshCheck(stdout: string): PolyzoniaMeshFinding[] | string {
  const line = stdout.trim().split("\n").at(-1) ?? "";
  try {
    const result = JSON.parse(line) as { meshes?: { findings?: unknown }[]; error?: unknown };
    const findings = readFindings(result.meshes?.[0]?.findings);
    if (findings) return findings;
    return typeof result.error === "string" ? result.error : "no findings in its result line";
  } catch {
    return "its result line is not JSON";
  }
}

/** validate_mesh.py's answer: `[{"mesh":…,"findings":[…]}]` over all of stdout. */
export function parseValidateMeshPy(stdout: string): PolyzoniaMeshFinding[] | string {
  try {
    const result = JSON.parse(stdout) as { findings?: unknown }[];
    return readFindings(Array.isArray(result) ? result[0]?.findings : undefined) ?? "no findings";
  } catch {
    return "its output is not JSON";
  }
}

function tail(text: string) {
  const lines = text.trim().split("\n");
  return lines.slice(-6).join("\n").slice(-1200);
}

/** `file` is the mesh's real path, already checked to be inside a known workspace. */
export async function validatePolyzoniaMesh(
  file: string,
  run: RunCommand = runCommand,
): Promise<PolyzoniaMeshValidateResult> {
  const real = await NodeFSP.realpath(file).catch(() => null);
  if (!real) return { status: "unavailable", reason: "The file is not on disk." };
  const root = await checkoutRoot(real);
  if (!root) return { status: "unavailable", reason: "The file is not in a Polyzonia checkout." };
  const relative = NodePath.relative(root, real);
  const rewrite = await exists(NodePath.join(root, "dev"));
  let command: string;
  let args: string[];
  let parse: (stdout: string) => PolyzoniaMeshFinding[] | string;
  if (rewrite && (await exists(NodePath.join(root, "tools", "mesh")))) {
    command = "./dev";
    args = ["mesh", "check", relative, "--format", "json"];
    parse = parseDevMeshCheck;
  } else if (await exists(NodePath.join(root, "scripts", "validate_mesh.py"))) {
    command = "python3";
    args = ["scripts/validate_mesh.py", relative, "--format", "json"];
    parse = parseValidateMeshPy;
  } else {
    return {
      status: "unavailable",
      reason: rewrite
        ? "This polyzonia-rewrite checkout has no ./dev mesh check yet."
        : "No mesh validator in this checkout.",
    };
  }
  let result = await run(command, args, root);
  // Windows installs Python as `python`.
  if (result.error?.code === "ENOENT" && command === "python3") {
    command = "python";
    result = await run(command, args, root);
  }
  const shown = [command, ...args].join(" ");
  if (result.error) {
    if (result.error.code === "ENOENT")
      return { status: "unavailable", reason: `${command} could not start (not found).` };
    return {
      status: "failed",
      command: shown,
      reason: result.error.killed
        ? `It did not finish in ${TIMEOUT_MS / 1000} seconds.`
        : result.error.message,
    };
  }
  const findings = parse(result.stdout);
  if (typeof findings === "string")
    return {
      status: "failed",
      command: shown,
      reason: `Exit ${result.code ?? "unknown"}: ${findings}.${result.stderr.trim() ? `\n${tail(result.stderr)}` : ""}`,
    };
  return { status: "checked", command: shown, root, findings };
}
