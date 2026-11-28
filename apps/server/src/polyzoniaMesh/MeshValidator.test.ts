// @effect-diagnostics nodeBuiltinImport:off -- builds throwaway checkouts on disk for the validator to find.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import {
  parseDevMeshCheck,
  parseValidateMeshPy,
  validatePolyzoniaMesh,
  type RunCommand,
} from "./MeshValidator.ts";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) NodeFS.rmSync(root, { recursive: true, force: true });
});

/** A checkout with the given files (path → contents), a `.git` folder and a mesh. */
function checkout(files: Record<string, string>) {
  const root = NodeFS.realpathSync(
    NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "mesh-check-")),
  );
  roots.push(root);
  NodeFS.mkdirSync(NodePath.join(root, ".git"));
  for (const [path, contents] of Object.entries({ "assets/meshes/Agouti.json": "{}", ...files })) {
    NodeFS.mkdirSync(NodePath.dirname(NodePath.join(root, path)), { recursive: true });
    NodeFS.writeFileSync(NodePath.join(root, path), contents, { mode: 0o755 });
  }
  return { root, mesh: NodePath.join(root, "assets", "meshes", "Agouti.json") };
}

const finding = { severity: "warning", code: "t-junction", message: "split the edge" };

describe("validatePolyzoniaMesh", () => {
  it("runs ./dev mesh check through Python from a polyzonia-rewrite checkout's root", async () => {
    // The real command, through execFile: the script echoes its arguments into the message.
    const { root, mesh } = checkout({
      dev: [
        "import json, os, sys",
        'print("checking")',
        'message = " ".join(sys.argv[1:]) + " in " + os.getcwd()',
        'finding = {"severity": "note", "code": "args", "message": message}',
        'print(json.dumps({"dev": "mesh", "ok": True, "meshes": [{"findings": [finding]}]}))',
        "sys.exit(1)",
      ].join("\n"),
      "tools/mesh/cli.py": "",
    });
    const result = await validatePolyzoniaMesh(mesh);
    expect(result).toEqual({
      status: "checked",
      command: "python3 dev mesh check assets/meshes/Agouti.json --format json",
      root,
      findings: [
        {
          severity: "note",
          code: "args",
          message: `mesh check assets/meshes/Agouti.json --format json in ${root}`,
        },
      ],
    });
  });

  it("runs Polyzonia's scripts/validate_mesh.py elsewhere", async () => {
    const { root, mesh } = checkout({ "scripts/validate_mesh.py": "" });
    const calls: unknown[] = [];
    const run: RunCommand = async (command, args, cwd) => {
      calls.push([command, args, cwd]);
      return {
        code: 0,
        stdout: JSON.stringify([{ mesh: "x", findings: [finding] }], null, 2),
        stderr: "",
      };
    };
    expect(await validatePolyzoniaMesh(mesh, { run })).toMatchObject({
      status: "checked",
      findings: [finding],
    });
    expect(calls).toEqual([
      [
        "python3",
        ["scripts/validate_mesh.py", "assets/meshes/Agouti.json", "--format", "json"],
        root,
      ],
    ]);
  });

  it("answers unavailable, never an error, when there is no validator", async () => {
    const never: RunCommand = () => Promise.reject(new Error("must not run"));
    expect(await validatePolyzoniaMesh(checkout({}).mesh, { run: never })).toEqual({
      status: "unavailable",
      reason: "No mesh validator in this checkout.",
    });
    expect(await validatePolyzoniaMesh(checkout({ dev: "" }).mesh, { run: never })).toMatchObject({
      status: "unavailable",
      reason: "This polyzonia-rewrite checkout has no ./dev mesh check yet.",
    });
    const tried: string[] = [];
    const missing = await validatePolyzoniaMesh(checkout({ "scripts/validate_mesh.py": "" }).mesh, {
      run: async (command) => {
        tried.push(command);
        return {
          code: null,
          stdout: "",
          stderr: "",
          error: { code: "ENOENT", message: "spawn" },
        };
      },
    });
    // python3 first, then Windows' python.
    expect(tried).toEqual(["python3", "python"]);
    expect(missing).toEqual({
      status: "unavailable",
      reason: "python could not start (not found).",
    });
    expect(await validatePolyzoniaMesh("/nowhere/at/all.json", { run: never })).toMatchObject({
      status: "unavailable",
    });
  });

  it("reports an answer it cannot read with the end of stderr", async () => {
    const { mesh } = checkout({ dev: "", "tools/mesh/cli.py": "" });
    const result = await validatePolyzoniaMesh(mesh, {
      run: async () => ({ code: 2, stdout: "", stderr: "Traceback\nValueError: bad mesh\n" }),
    });
    expect(result).toEqual({
      status: "failed",
      command: "python3 dev mesh check assets/meshes/Agouti.json --format json",
      reason: "Exit 2: its result line is not JSON.\nTraceback\nValueError: bad mesh",
    });
  });

  it("runs nothing for a mesh that links outside the workspace", async () => {
    const outside = checkout({ dev: "", "tools/mesh/cli.py": "" });
    const workspace = checkout({});
    const link = NodePath.join(workspace.root, "assets", "meshes", "Linked.json");
    NodeFS.symlinkSync(outside.mesh, link);
    const never: RunCommand = () => Promise.reject(new Error("must not run"));
    expect(
      await validatePolyzoniaMesh(link, {
        workspaceRoot: workspace.root,
        run: never,
      }),
    ).toEqual({ status: "unavailable", reason: "The file links outside the workspace." });
  });

  it("answers unavailable when ./dev needs a newer Python than the server finds", async () => {
    const { mesh } = checkout({ dev: "", "tools/mesh/cli.py": "" });
    const needs =
      "dev: needs Python 3.12 or newer, this is 3.9 (/usr/bin/python3). Run it with a newer one.";
    expect(
      await validatePolyzoniaMesh(mesh, {
        run: async () => ({ code: 2, stdout: "", stderr: `${needs}\n` }),
      }),
    ).toEqual({ status: "unavailable", reason: needs });
  });

  it("stops the validator when the request is abandoned, even one that ignores SIGTERM", async () => {
    const { root, mesh } = checkout({
      dev: [
        "import os, signal, time",
        "signal.signal(signal.SIGTERM, signal.SIG_IGN)",
        'open("started", "w").write(str(os.getpid()))',
        "time.sleep(30)",
      ].join("\n"),
      "tools/mesh/cli.py": "",
    });
    const controller = new AbortController();
    const pending = validatePolyzoniaMesh(mesh, { signal: controller.signal });
    const started = NodePath.join(root, "started");
    const pid = await vi.waitFor(() => Number(NodeFS.readFileSync(started, "utf8")));
    controller.abort();
    expect(await pending).toMatchObject({ status: "failed" });
    await vi.waitFor(() => expect(() => process.kill(pid, 0)).toThrow());
  });
});

describe("the validators' answers", () => {
  it("reads ./dev's result line and validate_mesh.py's JSON", () => {
    expect(
      parseDevMeshCheck(
        `plain line\n${JSON.stringify({ ok: false, meshes: [{ findings: [finding] }] })}\n`,
      ),
    ).toEqual([finding]);
    expect(parseDevMeshCheck(JSON.stringify({ ok: false, error: "no such mesh" }))).toBe(
      "no such mesh",
    );
    expect(parseValidateMeshPy(JSON.stringify([{ findings: [] }]))).toEqual([]);
    expect(parseValidateMeshPy("[{")).toBe("its output is not JSON");
    expect(
      parseDevMeshCheck(JSON.stringify({ meshes: [{ findings: [{ severity: "fatal" }] }] })),
    ).toBe("no findings in its result line");
  });
});
