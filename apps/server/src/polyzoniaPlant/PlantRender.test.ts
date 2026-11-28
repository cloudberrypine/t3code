// @effect-diagnostics nodeBuiltinImport:off -- builds throwaway checkouts on disk for the plant render to find.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";

import type { RunCommand } from "../polyzoniaMesh/MeshValidator.ts";
import {
  lsystemAssetName,
  parsePlantResult,
  polyzoniaLsystemInfo,
  renderPolyzoniaPlant,
} from "./PlantRender.ts";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) NodeFS.rmSync(root, { recursive: true, force: true });
});

const prefab = (lsystem: string) =>
  JSON.stringify({ LSystem: { filePath: `lsystems/${lsystem}.json`, filePathSentinel: true } });

/** A rewrite checkout: ./dev, a Fern and a Moss L-system, their prefabs, and a fish. */
function checkout(files: Record<string, string> = {}) {
  const root = NodeFS.realpathSync(
    NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "plant-render-")),
  );
  roots.push(root);
  const all: Record<string, string> = {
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
  '    open(path, "wb").write(b"PNG%d" % g)',
  '    pictures.append({"file": path, "seed": int(args[args.index("--seed") + 1]), "asked": g, "generation": g,',
  '        "ticks": 31 * g, "alive": True, "done": False, "bounds_cm": {"left": -g, "right": g, "height": 10 * g, "depth": 0},',
  '        "segments": g, "branches": 1, "leaves": 0, "flowers": 0, "fruit": 0,',
  '        "picture": {"width": 236, "height": 384, "px_per_cm": 0.4, "base_px": [71.8, 363.9]}})',
  'print("dev plant: building")',
  'print(json.dumps({"dev": "plant", "verb": "render", "ok": True, "file": out, "species": args[2],',
  '    "pictures": pictures, "build_s": 2.8, "s": 3.1, "scratch": os.environ.get("PZ_SCRATCH")}))',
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
});

describe("growing a plant", () => {
  it("runs the checkout's ./dev plant render and returns its pictures, a generation each", async () => {
    const { root, fern } = checkout({ dev: FAKE_DEV });
    const result = await renderPolyzoniaPlant(fern, {
      workspaceRoot: root,
      species: "TreeFern",
      seed: 7,
      generations: 2,
    });
    expect(result).toMatchObject({
      status: "rendered",
      command:
        "python3 dev plant render TreeFern --seed 7 --generations 0..2 --out TreeFern.sheet.png",
      root,
      species: "TreeFern",
      buildSeconds: 2.8,
      seconds: 3.1,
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
      image: `data:image/png;base64,${Buffer.from("PNG2").toString("base64")}`,
    });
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
      run,
    });
    expect(result).toMatchObject({ status: "failed", reason: "no such rule." });
    expect(calls[0]!.args).toContain("--host");
    expect(calls[0]!.args.slice(4, 8)).toEqual(["--seed", "1", "--generations", "0..0"]);
    expect(NodeFS.existsSync(calls[0]!.scratch!)).toBe(false);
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
