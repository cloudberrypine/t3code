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
/** Saves of several meshes at once each check theirs; more than this wait their turn. */
const MAX_RUNNING = 2;

export interface MeshValidatorRun {
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
  /** Set when the command could not start (ENOENT) or was stopped by the timeout. */
  readonly error?: { readonly code?: unknown; readonly killed?: boolean; readonly message: string };
}

export interface RunOptions {
  readonly signal?: AbortSignal | undefined;
  /** 120 s unless given. */
  readonly timeoutMs?: number | undefined;
  /** Added to the server's environment. */
  readonly env?: Readonly<Record<string, string>> | undefined;
}

export type RunCommand = (
  command: string,
  args: readonly string[],
  cwd: string,
  options?: RunOptions,
) => Promise<MeshValidatorRun>;

/** One run of a checkout's script, the L-system view's plant render too. */
export const runCommand: RunCommand = (command, args, cwd, options = {}) =>
  new Promise((resolve) => {
    const { signal } = options;
    const child = NodeChildProcess.execFile(
      command,
      args,
      // The timeout stops it for certain, even one that ignores SIGTERM.
      {
        cwd,
        timeout: options.timeoutMs ?? TIMEOUT_MS,
        maxBuffer: MAX_OUTPUT_BYTES,
        windowsHide: true,
        killSignal: "SIGKILL",
        ...(options.env ? { env: { ...process.env, ...options.env } } : {}),
      },
      (error, stdout, stderr) => {
        signal?.removeEventListener("abort", abandon);
        const code = error ? (typeof error.code === "number" ? error.code : null) : 0;
        // A non-zero exit is an answer (errors found), not a failure to run.
        const failed = error && (typeof error.code !== "number" || error.killed);
        const run: MeshValidatorRun = { code, stdout: String(stdout), stderr: String(stderr) };
        resolve(failed ? { ...run, error } : run);
      },
    );
    // An abandoned request stops it too. execFile's own `signal` would send SIGTERM only.
    function abandon() {
      child.kill("SIGKILL");
    }
    if (signal?.aborted) abandon();
    else signal?.addEventListener("abort", abandon, { once: true });
  });

let running = 0;
const queued: (() => void)[] = [];

async function limited<T>(task: () => Promise<T>): Promise<T> {
  if (running >= MAX_RUNNING) await new Promise<void>((resolve) => queued.push(resolve));
  running++;
  try {
    return await task();
  } finally {
    running--;
    queued.shift()?.();
  }
}

export const exists = (path: string) =>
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

export function tail(text: string) {
  const lines = text.trim().split("\n");
  return lines.slice(-6).join("\n").slice(-1200);
}

export const inside = (root: string, path: string) => {
  const relative = NodePath.relative(root, path);
  return relative === "" || (!relative.startsWith("..") && !NodePath.isAbsolute(relative));
};

export interface ValidateMeshOptions {
  /** The workspace the request named: the file's real path must lie inside its real path. */
  readonly workspaceRoot?: string;
  readonly run?: RunCommand;
  readonly signal?: AbortSignal;
}

/** A checkout's Python script, through `python3`, else `python` (Windows' name for it). */
export async function runPython(
  run: RunCommand,
  args: readonly string[],
  cwd: string,
  options: RunOptions,
): Promise<{ command: string; result: MeshValidatorRun }> {
  const result = await limited(() => run("python3", args, cwd, options));
  if (result.error?.code !== "ENOENT") return { command: "python3", result };
  return { command: "python", result: await limited(() => run("python", args, cwd, options)) };
}

/** ./dev's refusal of a Python older than it needs (exit 2), or null. */
export function devNeedsPython(result: MeshValidatorRun): string | null {
  const needs = /^dev: needs Python .*$/m.exec(result.stderr)?.[0];
  return result.code === 2 && needs ? needs : null;
}

/** `file` is the mesh's path inside the workspace. */
export async function validatePolyzoniaMesh(
  file: string,
  options: ValidateMeshOptions = {},
): Promise<PolyzoniaMeshValidateResult> {
  const { run = runCommand, signal } = options;
  const real = await NodeFSP.realpath(file).catch(() => null);
  if (!real) return { status: "unavailable", reason: "The file is not on disk." };
  // A link inside the workspace to a mesh elsewhere would run that other checkout's validator.
  if (options.workspaceRoot !== undefined) {
    const workspace = await NodeFSP.realpath(options.workspaceRoot).catch(() => null);
    if (!workspace || !inside(workspace, real))
      return { status: "unavailable", reason: "The file links outside the workspace." };
  }
  const root = await checkoutRoot(real);
  if (!root) return { status: "unavailable", reason: "The file is not in a Polyzonia checkout." };
  const inRoot = NodePath.relative(root, real);
  // A path that starts with `-` would read as an option.
  const relative = inRoot.startsWith("-") ? `.${NodePath.sep}${inRoot}` : inRoot;
  const rewrite = await exists(NodePath.join(root, "dev"));
  let command: string;
  let args: string[];
  let parse: (stdout: string) => PolyzoniaMeshFinding[] | string;
  if (rewrite && (await exists(NodePath.join(root, "tools", "mesh")))) {
    // ./dev is a Python script, started through Python: Windows cannot start it by its shebang,
    // and Windows' Python is `python` (below).
    command = "python3";
    args = ["dev", "mesh", "check", relative, "--format", "json"];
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
  const ran = await runPython(run, args, root, { signal });
  command = ran.command;
  const { result } = ran;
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
  // ./dev refuses a Python older than it needs: no check to run here, as no validator is.
  const needs = devNeedsPython(result);
  if (needs) return { status: "unavailable", reason: needs };
  const findings = parse(result.stdout);
  if (typeof findings === "string")
    return {
      status: "failed",
      command: shown,
      reason: `Exit ${result.code ?? "unknown"}: ${findings}.${result.stderr.trim() ? `\n${tail(result.stderr)}` : ""}`,
    };
  return { status: "checked", command: shown, root, findings };
}
