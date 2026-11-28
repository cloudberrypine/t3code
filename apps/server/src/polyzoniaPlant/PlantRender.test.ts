// @effect-diagnostics nodeBuiltinImport:off -- builds throwaway checkouts on disk for the plant render to find.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { runCommand, type RunCommand } from "../polyzoniaMesh/MeshValidator.ts";
import {
  lsystemAssetName,
  parsePlantResult,
  polyzoniaLsystemInfo,
  renderPolyzoniaPlant,
} from "./PlantRender.ts";

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) NodeFS.rmSync(root, { recursive: true, force: true });
});

const prefab = (lsystem: string) =>
  JSON.stringify({ LSystem: { filePath: `lsystems/${lsystem}.json`, filePathSentinel: true } });

/** A rewrite checkout: ./dev, a Fern and a Moss L-system, their prefabs, and a fish. */
function checkout(files: Record<string, string | null> = {}) {
  const root = NodeFS.realpathSync(
    NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "plant-render-")),
  );
  roots.push(root);
  const all: Record<string, string | null> = {
    dev: "",
    "tools/plant/cli.py": "",
    "data/lsystems/Fern.json": '{"ruleContexts": [{"rule": "A"}]}',
    "data/lsystems/Moss.json": '{"ruleContexts": [{"rule": "B"}]}',
    "data/prefabs/amazonia/Fern.json": prefab("Fern"),
    "data/prefabs/amazonia/TreeFern.json": prefab("Fern"),
    "data/prefabs/amazonia/Moss.json": prefab("Moss"),
    "data/prefabs/amazonia/Tetra.json": JSON.stringify({ Fish: {} }),
    ...files,
  };
  for (const [path, contents] of Object.entries(all)) {
    if (contents === null) continue;
    NodeFS.mkdirSync(NodePath.dirname(NodePath.join(root, path)), { recursive: true });
    NodeFS.writeFileSync(NodePath.join(root, path), contents, { mode: 0o755 });
  }
  return { root, fern: NodePath.join(root, "data", "lsystems", "Fern.json") };
}

const DRAFT = '{"ruleContexts": [{"rule": "A = F[+A]"}]}';

/** A fake ./dev, run by the real python3: writes a picture a generation and prints the result line. */
const FAKE_DEV = [
  "import json, os, sys",
  "args = sys.argv[1:]",
  'out = args[args.index("--out") + 1]',
  'last = int(args[args.index("--generations") + 1].split("..")[1])',
  'folder = out[: -len(".png")] + ".pictures"',
  "os.makedirs(folder)",
  "pictures = []",
  "for g in range(last + 1):",
  '    path = os.path.join(folder, "%s.s1.g%d.png" % (args[2], g))',
  '    open(path, "wb").write(b"\\x89PNG\\r\\n\\x1a\\n%d" % g)',
  '    pictures.append({"file": path, "seed": int(args[args.index("--seed") + 1]), "asked": g, "generation": g,',
  '        "ticks": 31 * g, "alive": True, "done": False, "bounds_cm": {"left": -g, "right": g, "height": 10 * g, "depth": 0},',
  '        "segments": g, "branches": 1, "leaves": 0, "flowers": 0, "fruit": 0,',
  '        "picture": {"width": 236, "height": 384, "px_per_cm": 0.4, "base_px": [71.8, 363.9]}})',
  'draft = open(args[args.index("--lsystem") + 1]).read()',
  'print(json.dumps({"dev": "plant", "verb": "render", "ok": True, "file": out, "species": args[2],',
  '    "pictures": pictures, "build_s": 0, "s": 0.4, "draft_bytes": len(draft)}))',
].join("\n");

describe("an L-system file's plants", () => {
  it("are the species whose prefab names it, as the tool converts names", () => {
    expect(lsystemAssetName("lsystems/Cecropia.json")).toBe("Cecropia");
    expect(lsystemAssetName("lsystems/trees/Cecropia.json")).toBe("trees_Cecropia");
    expect(lsystemAssetName("Cecropia.json")).toBe("Cecropia");
  });

  it("come from the checkout's prefabs, with every plant for a host", async () => {
    const { root, fern } = checkout();
    expect(await polyzoniaLsystemInfo(fern, root)).toEqual({
      status: "ready",
      root,
      species: ["Fern", "TreeFern"],
      plants: ["Fern", "Moss", "TreeFern"],
    });
  });

  it("are unavailable, never an error, outside what the tool grows", async () => {
    const plain = checkout({ "tools/plant/cli.py": "" });
    NodeFS.rmSync(NodePath.join(plain.root, "tools", "plant", "cli.py"));
    expect(await polyzoniaLsystemInfo(plain.fern, plain.root)).toEqual({
      status: "unavailable",
      reason: "This checkout has no ./dev plant render yet.",
    });
    const orphan = checkout({ "data/lsystems/Lichen.json": "{}" });
    expect(
      await polyzoniaLsystemInfo(
        NodePath.join(orphan.root, "data", "lsystems", "Lichen.json"),
        orphan.root,
      ),
    ).toEqual({ status: "unavailable", reason: "No prefab in data/prefabs grows this L-system." });
    expect(
      await polyzoniaLsystemInfo(
        NodePath.join(orphan.root, "tools", "plant", "cli.py"),
        orphan.root,
      ),
    ).toEqual({
      status: "unavailable",
      reason: "The file is not in the checkout's data/lsystems.",
    });
    // A link to another checkout's file builds nothing there.
    const workspace = checkout();
    const link = NodePath.join(workspace.root, "data", "lsystems", "Linked.json");
    NodeFS.symlinkSync(orphan.fern, link);
    expect(await polyzoniaLsystemInfo(link, workspace.root)).toEqual({
      status: "unavailable",
      reason: "The file links outside the workspace.",
    });
  });

  it("come only from a checkout inside the workspace, with its own tools and prefabs", async () => {
    const { root, fern } = checkout();
    // A workspace opened below the checkout runs nothing above it.
    expect(await polyzoniaLsystemInfo(fern, NodePath.join(root, "data"))).toEqual({
      status: "unavailable",
      reason: "The file is not in a polyzonia-rewrite checkout inside the workspace.",
    });
    const elsewhere = checkout();
    const linked = checkout({ dev: null });
    NodeFS.symlinkSync(NodePath.join(elsewhere.root, "dev"), NodePath.join(linked.root, "dev"));
    expect(await polyzoniaLsystemInfo(linked.fern, linked.root)).toEqual({
      status: "unavailable",
      reason: "The checkout's dev links outside it.",
    });
    // A linked prefab, or one that is no regular file, is not read.
    NodeFS.symlinkSync(
      NodePath.join(elsewhere.root, "data", "prefabs", "amazonia", "Fern.json"),
      NodePath.join(root, "data", "prefabs", "amazonia", "Bracken.json"),
    );
    NodeChildProcess.execFileSync("mkfifo", [
      NodePath.join(root, "data", "prefabs", "amazonia", "Pipe.json"),
    ]);
    expect(await polyzoniaLsystemInfo(fern, root)).toMatchObject({
      status: "ready",
      species: ["Fern", "TreeFern"],
    });
  });
});

describe("growing a plant", () => {
  it("runs the checkout's ./dev plant render and returns its pictures, a generation each", async () => {
    const { root, fern } = checkout({ dev: FAKE_DEV });
    const result = await renderPolyzoniaPlant(fern, {
      workspaceRoot: root,
      species: "TreeFern",
      seed: 7,
      generations: 2,
      draft: DRAFT,
    });
    expect(result).toMatchObject({
      status: "rendered",
      command:
        "python3 dev plant render TreeFern --lsystem draft.json --seed 7 --generations 0..2 --out TreeFern.sheet.png",
      root,
      species: "TreeFern",
      buildSeconds: 0,
      seconds: 0.4,
    });
    if (result.status !== "rendered") return;
    expect(result.pictures.map((picture) => picture.generation)).toEqual([0, 1, 2]);
    expect(result.pictures[2]).toEqual({
      asked: 2,
      generation: 2,
      seed: 7,
      ticks: 62,
      alive: true,
      done: false,
      bounds: { left: -2, right: 2, height: 20, depth: 0 },
      segments: 2,
      branches: 1,
      leaves: 0,
      flowers: 0,
      fruit: 0,
      width: 236,
      height: 384,
      image: `data:image/png;base64,${Buffer.concat([PNG, Buffer.from("2")]).toString("base64")}`,
    });
  });

  it("grows the view's text as a copy outside the checkout, with no build", async () => {
    const { root, fern } = checkout({ dev: FAKE_DEV });
    const calls: string[][] = [];
    let grown = "";
    const run: RunCommand = (command, args, cwd, options) => {
      calls.push([...args]);
      grown = NodeFS.readFileSync(args[args.indexOf("--lsystem") + 1]!, "utf8");
      return runCommand(command, args, cwd, options);
    };
    const result = await renderPolyzoniaPlant(fern, {
      workspaceRoot: root,
      species: "Fern",
      seed: 1,
      generations: 0,
      draft: DRAFT,
      run,
    });
    expect(result.status).toBe("rendered");
    expect(grown).toBe(DRAFT);
    const copy = calls[0]![calls[0]!.indexOf("--lsystem") + 1]!;
    expect(NodePath.relative(root, copy).startsWith("..")).toBe(true);
    // The copy is the render's, gone with its folder, and only one run: no build.
    expect(NodeFS.existsSync(copy)).toBe(false);
    expect(calls).toHaveLength(1);
  });

  it("names a fault in the edited text by the file, not by its copy's path", async () => {
    const { root, fern } = checkout();
    const run: RunCommand = async (_command, args) => {
      const copy = args[args.indexOf("--lsystem") + 1]!;
      const error = `${copy}:2:20: error: Expecting ':' delimiter`;
      return {
        code: 1,
        stdout: JSON.stringify({ ok: false, error }),
        stderr: `dev plant: ${error}`,
      };
    };
    expect(
      await renderPolyzoniaPlant(fern, {
        workspaceRoot: root,
        species: "Fern",
        seed: 1,
        generations: 0,
        draft: "{",
        run,
      }),
    ).toMatchObject({
      status: "failed",
      reason: "Fern.json (as edited):2:20: error: Expecting ':' delimiter.",
    });
  });

  it("builds an older checkout's CLI once, then grows the copy", async () => {
    const { root, fern } = checkout();
    const answers = [
      {
        ok: false,
        error:
          "build/polyzonia plant-render failed: plant-render: unknown option --lsystem (polyzonia with no command lists each command's options)",
      },
      { ok: true },
      { ok: true, pictures: [], build_s: 0, s: 0.4 },
    ];
    const calls: string[][] = [];
    const run: RunCommand = async (_command, args) => {
      calls.push([...args]);
      const answer = answers[calls.length - 1]!;
      return { code: answer.ok ? 0 : 1, stdout: JSON.stringify(answer), stderr: "" };
    };
    const grow = () =>
      renderPolyzoniaPlant(fern, {
        workspaceRoot: root,
        species: "Fern",
        seed: 1,
        generations: 0,
        draft: DRAFT,
        run,
      });
    const grown = await grow();
    expect(grown).toMatchObject({ status: "rendered", pictures: [] });
    // The whole wait: the first try and the build, then the retry's own 0.4 s.
    if (grown.status === "rendered")
      expect(grown.seconds).toBeGreaterThanOrEqual(grown.buildSeconds + 0.4);
    expect(calls.map((args) => args.slice(0, 3).join(" "))).toEqual([
      "dev plant render",
      "dev build release:cli",
      "dev plant render",
    ]);
    // A build that fails is the answer, with its own command.
    calls.length = 0;
    const failing: RunCommand = async (_command, args) => {
      calls.push([...args]);
      return calls.length === 1
        ? {
            code: 1,
            stdout: JSON.stringify({
              ok: false,
              error:
                "build/polyzonia did not report the installed L-system look: run ./dev build release:cli once",
            }),
            stderr: "",
          }
        : { code: 1, stdout: "", stderr: "ninja: error: compile failed" };
    };
    expect(
      await renderPolyzoniaPlant(fern, {
        workspaceRoot: root,
        species: "Fern",
        seed: 1,
        generations: 0,
        draft: DRAFT,
        run: failing,
      }),
    ).toEqual({
      status: "failed",
      command: "python3 dev build release:cli",
      reason: "ninja: error: compile failed",
    });
  });

  it("builds nothing for an error in the text that quotes the old CLI's words", async () => {
    const { root, fern } = checkout();
    const calls: string[][] = [];
    const error = "Fern.json:3:9: error: unexpected 'unknown option --lsystem'";
    const run: RunCommand = async (_command, args) => {
      calls.push([...args]);
      return { code: 1, stdout: JSON.stringify({ ok: false, error }), stderr: "" };
    };
    expect(
      await renderPolyzoniaPlant(fern, {
        workspaceRoot: root,
        species: "Fern",
        seed: 1,
        generations: 0,
        draft: DRAFT,
        run,
      }),
    ).toMatchObject({ status: "failed", reason: `${error}.` });
    expect(calls).toHaveLength(1);
  });

  it("puts its copy outside every checkout, even when the temporary folder is in one", async () => {
    const { root, fern } = checkout();
    const local = NodePath.join(root, ".tmp");
    NodeFS.mkdirSync(local);
    vi.stubEnv("TMPDIR", local);
    try {
      let copy = "";
      const run: RunCommand = async (_command, args) => {
        copy = args[args.indexOf("--lsystem") + 1]!;
        return { code: 1, stdout: JSON.stringify({ ok: false, error: "stop here" }), stderr: "" };
      };
      await renderPolyzoniaPlant(fern, {
        workspaceRoot: root,
        species: "Fern",
        seed: 1,
        generations: 0,
        draft: DRAFT,
        run,
      });
      expect(copy).not.toBe("");
      expect(NodePath.relative(root, copy).startsWith("..")).toBe(true);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("passes a host, and the tool's work goes to a folder of its own that is gone after", async () => {
    const { root, fern } = checkout();
    const calls: { args: readonly string[]; scratch: string | undefined }[] = [];
    const run: RunCommand = async (_command, args, _cwd, options) => {
      calls.push({ args, scratch: options?.env?.PZ_SCRATCH });
      return { code: 1, stdout: JSON.stringify({ ok: false, error: "no such rule" }), stderr: "" };
    };
    const result = await renderPolyzoniaPlant(fern, {
      workspaceRoot: root,
      species: "Fern",
      host: "Moss",
      seed: 1,
      generations: 0,
      draft: DRAFT,
      run,
    });
    expect(result).toMatchObject({ status: "failed", reason: "no such rule." });
    expect(calls[0]!.args).toContain("--host");
    expect(calls[0]!.args.slice(6, 10)).toEqual(["--seed", "1", "--generations", "0..0"]);
    expect(NodeFS.existsSync(calls[0]!.scratch!)).toBe(false);
  });

  it("reads back only its own PNG pictures, and runs nothing once abandoned", async () => {
    const { root, fern } = checkout();
    const outside = NodePath.join(root, "data", "lsystems", "Moss.json");
    const answer =
      (file: string): RunCommand =>
      async () => ({
        code: 0,
        stdout: JSON.stringify({ ok: true, pictures: [{ file }], s: 1 }),
        stderr: "",
      });
    const grow = (run: RunCommand, signal?: AbortSignal) =>
      renderPolyzoniaPlant(fern, {
        workspaceRoot: root,
        species: "Fern",
        seed: 1,
        generations: 0,
        draft: DRAFT,
        run,
        signal,
      });
    expect(await grow(answer(outside))).toMatchObject({
      status: "failed",
      reason: `${outside} is no picture of this render's (its own PNG files, 32 MB in all).`,
    });
    const aborted = new AbortController();
    aborted.abort();
    expect(await grow(() => Promise.reject(new Error("must not run")), aborted.signal)).toEqual({
      status: "unavailable",
      reason: "The growth was stopped.",
    });
  });

  it("grows only a species of this file and a plant of this checkout", async () => {
    const { root, fern } = checkout();
    const never: RunCommand = () => Promise.reject(new Error("must not run"));
    const ask = (species: string, host?: string) =>
      renderPolyzoniaPlant(fern, {
        workspaceRoot: root,
        species,
        host,
        seed: 1,
        generations: 3,
        draft: DRAFT,
        run: never,
      });
    expect(await ask("Moss")).toEqual({
      status: "unavailable",
      reason: "Moss does not grow this L-system.",
    });
    expect(await ask("Fern", "Tetra")).toEqual({
      status: "unavailable",
      reason: "Tetra is no plant of this checkout.",
    });
  });

  it("reads the result line, and says what it cannot read", () => {
    expect(parsePlantResult("building\n{")).toBe("its result line is not JSON");
    expect(parsePlantResult(JSON.stringify({ ok: true }))).toBe("its result line has no pictures");
    expect(parsePlantResult(JSON.stringify({ ok: true, pictures: [], s: 1 }))).toEqual({
      pictures: [],
      buildSeconds: 0,
      seconds: 1,
    });
  });
});
