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
  vi.restoreAllMocks();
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

const BUILT = { code: 0, stdout: '{"dev": "build", "ok": true}', stderr: "" };
/** Answers the CLI build as built and the render with `render`. */
const withBuild =
  (render: RunCommand): RunCommand =>
  (command, args, cwd, options) =>
    args[1] === "build" ? Promise.resolve(BUILT) : render(command, args, cwd, options);
/** The old CLI's answer to a command it does not know: its usage, every command's options. */
const USAGE = `build/polyzonia plant-render failed: usage: polyzonia run [--seed N] [--level L]\n${"  polyzonia other [--flag]\n".repeat(40)}`;

/** A fake ./dev, run by the real python3: writes a picture a generation and prints the result line. */
const FAKE_DEV = [
  "import json, os, sys",
  "args = sys.argv[1:]",
  'if args[:2] == ["build", "release:cli"]:',
  '    print(json.dumps({"dev": "build", "ok": True, "changes": "none"}))',
  "    sys.exit(0)",
  'out = args[args.index("--out") + 1]',
  'if "--generation" in args:',
  '    g, size = int(args[args.index("--generation") + 1]), int(args[args.index("--size") + 1])',
  '    open(out, "wb").write(b"\\x89PNG\\r\\n\\x1a\\nsharp")',
  '    print(json.dumps({"dev": "plant", "verb": "render", "ok": True, "file": out, "species": args[2], "seed": 1,',
  '        "asked": g, "generation": g, "ticks": 31 * g, "alive": True, "done": False,',
  '        "bounds_cm": {"left": -g, "right": g, "height": 10 * g, "depth": 0}, "segments": g, "branches": 1,',
  '        "leaves": 0, "flowers": 0, "fruit": 0,',
  '        "picture": {"width": size // 2, "height": size, "px_per_cm": 2.5, "base_px": [size // 4, size - 9]},',
  '        "build_s": 0, "s": 0.2}))',
  "    sys.exit(0)",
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

  it("are only those the engine grows, and any other file says so before a growth", async () => {
    const engine = [
      "def engine_plants(root):",
      '    assert (root / "data").is_dir()',
      '    return [["Fern", "Fern", 3]]',
    ].join("\n");
    const { root, fern } = checkout({
      "tools/gen_lsystems.py": engine,
      "data/lsystems/Lichen.json": "{}",
    });
    // Prefabs by their L-system, as the engine's C names need not be theirs: Moss is no host.
    expect(await polyzoniaLsystemInfo(fern, root, { engine: true })).toEqual({
      status: "ready",
      root,
      species: ["Fern", "TreeFern"],
      plants: ["Fern", "TreeFern"],
    });
    const moss = NodePath.join(root, "data", "lsystems", "Moss.json");
    expect(await polyzoniaLsystemInfo(moss, root, { engine: true })).toEqual({
      status: "unavailable",
      reason:
        "Moss is not in the engine yet, so it cannot be grown here. Its rules can still be edited and saved.",
    });
    const lichen = NodePath.join(root, "data", "lsystems", "Lichen.json");
    expect(await polyzoniaLsystemInfo(lichen, root, { engine: true })).toMatchObject({
      reason: expect.stringMatching(/^Lichen is not in the engine yet/),
    });
    // A growth leaves the engine to the tool, and a checkout that cannot list it tries every plant.
    expect(await polyzoniaLsystemInfo(moss, root)).toMatchObject({ status: "ready" });
    NodeFS.writeFileSync(NodePath.join(root, "tools", "gen_lsystems.py"), "raise SystemExit(3)");
    expect(await polyzoniaLsystemInfo(moss, root, { engine: true })).toMatchObject({
      status: "ready",
      species: ["Moss"],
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
        "python3 dev plant render TreeFern --lsystem draft.json --seed 7 --generations 0..2 --size 192 --out TreeFern.sheet.png",
      root,
      species: "TreeFern",
    });
    if (result.status !== "rendered") return;
    // The build's seconds, then the tool's own 0.4 s.
    expect(result.buildSeconds).toBeGreaterThan(0);
    expect(result.seconds).toBeGreaterThanOrEqual(result.buildSeconds + 0.4);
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
      pxPerCm: 0.4,
      baseX: 71.8,
      baseY: 363.9,
      image: `data:image/png;base64,${Buffer.concat([PNG, Buffer.from("2")]).toString("base64")}`,
    });
  });

  it("builds the checkout's CLI first, then grows the view's text as a copy outside it", async () => {
    const { root, fern } = checkout({ dev: FAKE_DEV });
    const calls: string[][] = [];
    let grown = "";
    const run: RunCommand = (command, args, cwd, options) => {
      calls.push([...args]);
      if (args.includes("--lsystem"))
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
    expect(result).not.toHaveProperty("warning");
    expect(grown).toBe(DRAFT);
    expect(calls.map((args) => args.slice(0, 3).join(" "))).toEqual([
      "dev build release:cli",
      "dev plant render",
    ]);
    const copy = calls[1]![calls[1]!.indexOf("--lsystem") + 1]!;
    expect(NodePath.relative(root, copy).startsWith("..")).toBe(true);
    // The copy is the render's, gone with its folder.
    expect(NodeFS.existsSync(copy)).toBe(false);
  });

  it("draws one generation alone at a size, framed for laying over the sweep", async () => {
    const { root, fern } = checkout({ dev: FAKE_DEV });
    const calls: string[][] = [];
    const run: RunCommand = (command, args, cwd, options) => {
      calls.push([...args]);
      return runCommand(command, args, cwd, options);
    };
    const result = await renderPolyzoniaPlant(fern, {
      workspaceRoot: root,
      species: "Fern",
      seed: 1,
      generations: 30,
      sharp: { generation: 7, size: 1600 },
      draft: DRAFT,
      run,
    });
    // No git here, so its CLI is built first, as a growth's.
    const render = calls.at(-1)!;
    expect(render.slice(0, 3)).toEqual(["dev", "plant", "render"]);
    expect(
      render.slice(render.indexOf("--generation"), render.indexOf("--generation") + 4),
    ).toEqual(["--generation", "7", "--size", "1600"]);
    expect(render).not.toContain("--generations");
    expect(result).toMatchObject({
      status: "rendered",
      command:
        "python3 dev plant render Fern --lsystem draft.json --seed 1 --generation 7 --size 1600 --out Fern.png",
      pictures: [
        {
          asked: 7,
          generation: 7,
          width: 800,
          height: 1600,
          pxPerCm: 2.5,
          baseX: 400,
          baseY: 1591,
        },
      ],
    });
    if (result.status === "rendered")
      expect(result.pictures[0]!.image).toBe(
        `data:image/png;base64,${Buffer.concat([PNG, Buffer.from("sharp")]).toString("base64")}`,
      );
  });

  it("builds the CLI only when its HEAD or binary changed, and when it answers that it is too old", async () => {
    const { root, fern } = checkout({ dev: FAKE_DEV, "build/polyzonia": "cli 1" });
    const git = (...args: string[]) =>
      NodeChildProcess.execFileSync("git", args, { cwd: root, stdio: "ignore" });
    git("init", "-q");
    git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "one");
    let tooOld = 0;
    const calls: string[] = [];
    const run: RunCommand = (command, args, cwd, options) => {
      calls.push(args[1]!);
      if (args[1] === "plant" && tooOld > 0) {
        tooOld -= 1;
        return Promise.resolve({
          code: 1,
          stdout: JSON.stringify({ ok: false, error: USAGE }),
          stderr: "",
        });
      }
      return runCommand(command, args, cwd, options);
    };
    const grow = () =>
      renderPolyzoniaPlant(fern, {
        workspaceRoot: root,
        species: "Fern",
        seed: 1,
        generations: 1,
        draft: DRAFT,
        run,
      });
    expect((await grow()).status).toBe("rendered");
    expect((await grow()).status).toBe("rendered");
    expect(calls).toEqual(["build", "plant", "plant"]);
    // A new commit, or another binary, builds again.
    git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "two");
    calls.length = 0;
    await grow();
    expect(calls).toEqual(["build", "plant"]);
    NodeFS.writeFileSync(NodePath.join(root, "build", "polyzonia"), "cli 2, longer");
    calls.length = 0;
    await grow();
    expect(calls).toEqual(["build", "plant"]);
    // Unbuilt and too old: built, then asked again.
    calls.length = 0;
    tooOld = 1;
    expect((await grow()).status).toBe("rendered");
    expect(calls).toEqual(["plant", "build", "plant"]);
  });

  it("times each run from its turn, and runs no replaced build that still waits for one", async () => {
    const before = new Set(NodeFS.readdirSync(NodeOS.tmpdir()));
    // Two growths of other checkouts hold both render turns until let go.
    let letGo: () => void = () => {};
    const held = new Promise<void>((resolve) => {
      letGo = resolve;
    });
    let holders = 0;
    const holding: RunCommand = async () => {
      holders += 1;
      await held;
      return BUILT;
    };
    const others = [checkout(), checkout()].map(({ root, fern }) =>
      renderPolyzoniaPlant(fern, {
        workspaceRoot: root,
        species: "Fern",
        seed: 1,
        generations: 0,
        draft: DRAFT,
        run: holding,
      }),
    );
    await vi.waitFor(() => expect(holders).toBe(2));
    const calls: string[] = [];
    const run: RunCommand = async (_command, args) => {
      calls.push(args[1]!);
      return BUILT;
    };
    const late = checkout();
    const replaced = checkout();
    const controller = new AbortController();
    const grow = (where: ReturnType<typeof checkout>, signal?: AbortSignal) =>
      renderPolyzoniaPlant(where.fern, {
        workspaceRoot: where.root,
        species: "Fern",
        seed: 1,
        generations: 0,
        draft: DRAFT,
        signal,
        run,
      });
    const lateGrowth = grow(late);
    const replacedGrowth = grow(replaced, controller.signal);
    // Both have written their copy, so set their deadline, and wait for a turn: four render
    // folders with a copy, two holding and two waiting.
    const copies = () =>
      NodeFS.readdirSync(NodeOS.tmpdir()).filter(
        (name) =>
          name.startsWith("polycode-plant-") &&
          !before.has(name) &&
          NodeFS.existsSync(NodePath.join(NodeOS.tmpdir(), name, "draft.json")),
      ).length;
    await vi.waitFor(() => expect(copies()).toBe(4));
    // The deadline passes while they wait, and one of them is replaced.
    const real = performance.now.bind(performance);
    vi.spyOn(performance, "now").mockImplementation(() => real() + 700_000);
    controller.abort();
    letGo();
    await Promise.all(others);
    expect(await lateGrowth).toEqual({
      status: "failed",
      command: "python3 dev build release:cli",
      reason: "The checkout's CLI did not build in 10 minutes.",
    });
    expect(await replacedGrowth).toEqual({
      status: "unavailable",
      reason: "The growth was stopped.",
    });
    expect(calls).toEqual([]);
    vi.restoreAllMocks();
  });

  it("names a fault in the edited text by the file, not by its copy's path", async () => {
    const { root, fern } = checkout();
    const run = withBuild(async (_command, args) => {
      const copy = args[args.indexOf("--lsystem") + 1]!;
      const error = `${copy}:2:20: error: Expecting ':' delimiter`;
      return {
        code: 1,
        stdout: JSON.stringify({ ok: false, error }),
        stderr: `dev plant: ${error}`,
      };
    });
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

  it("says in a line that the CLI is too old, never its usage, and grows by the last build", async () => {
    const { root, fern } = checkout();
    const grow = (run: RunCommand) =>
      renderPolyzoniaPlant(fern, {
        workspaceRoot: root,
        species: "Fern",
        seed: 1,
        generations: 0,
        draft: DRAFT,
        run,
      });
    const answer = (ok: boolean, line: object) => ({
      code: ok ? 0 : 1,
      stdout: JSON.stringify(line),
      stderr: "",
    });
    const oldCli = answer(false, { ok: false, error: USAGE });
    const failedBuild = answer(false, { ok: false, error: "ninja: error: compile failed" });
    // The build failed and the CLI it left cannot grow plants: the build's fault, in a line.
    expect(
      await grow(async (_command, args) => (args[1] === "build" ? failedBuild : oldCli)),
    ).toEqual({
      status: "failed",
      command: "python3 dev build release:cli",
      reason:
        "The checkout's CLI is too old to grow plants, and it did not build: ninja: error: compile failed",
    });
    // Built, yet answered so (another build replaced it meanwhile): what to run, in a line.
    expect(await grow(withBuild(async () => oldCli))).toMatchObject({
      status: "failed",
      reason:
        "The checkout's CLI is too old to grow plants. Run ./dev build release:cli in the checkout.",
    });
    // The build failed, the last one grows it: grown, and said.
    const grown = await grow(async (_command, args) =>
      args[1] === "build" ? failedBuild : answer(true, { ok: true, pictures: [], s: 0.4 }),
    );
    expect(grown).toMatchObject({
      status: "rendered",
      warning:
        "The checkout's CLI did not build, so its last build grew this: ninja: error: compile failed",
    });
    // The time shown counts the build.
    if (grown.status === "rendered")
      expect(grown.seconds).toBeGreaterThanOrEqual(grown.buildSeconds + 0.4);
  });

  it("keeps a failed build's compiler error beside what the last build answered", async () => {
    const { root, fern } = checkout();
    const grow = (run: RunCommand) =>
      renderPolyzoniaPlant(fern, {
        workspaceRoot: root,
        species: "Fern",
        seed: 1,
        generations: 0,
        draft: DRAFT,
        run,
      });
    // Ninja's way: the result line says only that it failed, the compiler's lines are on stderr.
    const failedBuild = {
      code: 1,
      stdout: JSON.stringify({ dev: "build", ok: false, exit: 1 }),
      stderr: [
        "[1/3] CC build/obj/cli.o",
        "FAILED: build/obj/cli.o",
        "clang -c src/cli/cli.c -o build/obj/cli.o",
        "In file included from src/cli/cli.c:3:",
        "src/sim/plant.h:40:12: error: unknown type name 'PlantX'",
        "   40 | internal PlantX *plant_get(World *w);",
        ...Array.from(
          { length: 30 },
          (_, i) => `src/base/macros.h:${i}:1: note: expanded from macro`,
        ),
        "1 error generated.",
        "ninja: build stopped: subcommand failed.",
      ].join("\n"),
    };
    const unknown = {
      code: 1,
      stdout: JSON.stringify({ ok: false, error: "no species Fern" }),
      stderr: "",
    };
    const failed = await grow(async (_command, args) =>
      args[1] === "build" ? failedBuild : unknown,
    );
    expect(failed).toMatchObject({ status: "failed" });
    if (failed.status === "failed") {
      expect(failed.reason).toMatch(/^no species Fern\.\nThe checkout's CLI did not build/);
      expect(failed.reason).toContain("src/sim/plant.h:40:12: error: unknown type name 'PlantX'");
    }
    const grown = await grow(async (_command, args) =>
      args[1] === "build"
        ? failedBuild
        : { code: 0, stdout: JSON.stringify({ ok: true, pictures: [], s: 0.4 }), stderr: "" },
    );
    expect(grown).toMatchObject({
      warning: expect.stringContaining("src/sim/plant.h:40:12: error: unknown type name 'PlantX'"),
    });
  });

  it("lets a replaced growth's build end by itself, and gives build and growth one deadline", async () => {
    const { root, fern } = checkout();
    const seen: Array<{ step: string; signal: boolean; graceMs?: number; timeoutMs?: number }> = [];
    const controller = new AbortController();
    const run: RunCommand = async (_command, args, _cwd, options = {}) => {
      seen.push({
        step: args[1]!,
        signal: options.signal !== undefined,
        ...(options.graceMs !== undefined ? { graceMs: options.graceMs } : {}),
        ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
      });
      if (args[1] === "build") controller.abort();
      return BUILT;
    };
    const grow = (signal?: AbortSignal) =>
      renderPolyzoniaPlant(fern, {
        workspaceRoot: root,
        species: "Fern",
        seed: 1,
        generations: 0,
        draft: DRAFT,
        signal,
        run,
      });
    expect(await grow(controller.signal)).toEqual({
      status: "unavailable",
      reason: "The growth was stopped.",
    });
    // The build had no stop to take, and a minute to stop ninja when its time ran out.
    expect(seen).toMatchObject([{ step: "build", signal: false, graceMs: 60_000 }]);
    expect(seen[0]!.timeoutMs).toBeGreaterThan(590_000);
    expect(seen[0]!.timeoutMs).toBeLessThanOrEqual(600_000);
    // A build that takes the whole deadline leaves the growth none.
    const real = performance.now.bind(performance);
    let skew = 0;
    vi.spyOn(performance, "now").mockImplementation(() => real() + skew);
    const slow: RunCommand = async (_command, args) => {
      if (args[1] !== "build") throw new Error("grew after the deadline");
      skew = 660_000;
      return {
        code: null,
        stdout: "",
        stderr: "",
        error: { killed: true, message: "stopped: it ran too long" },
      };
    };
    expect(
      await renderPolyzoniaPlant(fern, {
        workspaceRoot: root,
        species: "Fern",
        seed: 1,
        generations: 0,
        draft: DRAFT,
        run: slow,
      }),
    ).toEqual({
      status: "failed",
      command: "python3 dev build release:cli",
      reason: "The checkout's CLI did not build in 10 minutes.",
    });
    vi.restoreAllMocks();
    // Otherwise the growth gets what is left of it.
    seen.length = 0;
    await grow();
    const render = seen.find((call) => call.step === "plant");
    expect(render?.signal).toBe(false);
    expect(render?.timeoutMs).toBeLessThanOrEqual(600_000);
    expect(render?.timeoutMs).toBeGreaterThan(590_000);
  });

  it("takes an error in the text that quotes the old CLI's words as the text's", async () => {
    const { root, fern } = checkout();
    const error = "Fern.json:3:9: error: unexpected 'usage: polyzonia run'";
    const run = withBuild(async () => ({
      code: 1,
      stdout: JSON.stringify({ ok: false, error }),
      stderr: "",
    }));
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
  });

  it("shortens a long answer to its first lines", async () => {
    const { root, fern } = checkout();
    const error = Array.from({ length: 40 }, (_, i) => `line ${i}`).join("\n");
    const run = withBuild(async () => ({
      code: 1,
      stdout: JSON.stringify({ ok: false, error }),
      stderr: "",
    }));
    const result = await renderPolyzoniaPlant(fern, {
      workspaceRoot: root,
      species: "Fern",
      seed: 1,
      generations: 0,
      draft: DRAFT,
      run,
    });
    expect(result).toMatchObject({ status: "failed" });
    if (result.status === "failed") {
      expect(result.reason.split("\n")).toHaveLength(8);
      expect(result.reason.endsWith("line 7…")).toBe(true);
    }
  });

  it("puts its copy outside every checkout, even when the temporary folder is in one", async () => {
    const { root, fern } = checkout();
    const local = NodePath.join(root, ".tmp");
    NodeFS.mkdirSync(local);
    vi.stubEnv("TMPDIR", local);
    try {
      let copy = "";
      const run = withBuild(async (_command, args) => {
        copy = args[args.indexOf("--lsystem") + 1]!;
        return { code: 1, stdout: JSON.stringify({ ok: false, error: "stop here" }), stderr: "" };
      });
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
    const run = withBuild(async (_command, args, _cwd, options) => {
      calls.push({ args, scratch: options?.env?.PZ_SCRATCH });
      return { code: 1, stdout: JSON.stringify({ ok: false, error: "no such rule" }), stderr: "" };
    });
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
