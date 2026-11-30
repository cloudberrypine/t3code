// @effect-diagnostics nodeBuiltinImport:off -- builds throwaway checkouts on disk for the plant render to find.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import type { RunCommand } from "../polyzoniaMesh/MeshValidator.ts";
import {
  lsystemAssetName,
  parseEngineAnswer,
  polyzoniaLsystemInfo,
  renderPolyzoniaPlant,
  resetPlantRenderForTest,
} from "./PlantRender.ts";

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const roots: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await resetPlantRenderForTest();
  for (const root of roots.splice(0)) NodeFS.rmSync(root, { recursive: true, force: true });
});

const prefab = (lsystem: string) =>
  JSON.stringify({ LSystem: { filePath: `lsystems/${lsystem}.json`, filePathSentinel: true } });

/**
 * The checkout's compiler, run by the real python3: a table is "LTAB" and the text, then each
 * split mesh it names (assets/meshes/<file>, of its own plant only, as the real one reads them),
 * and a text with a Q in it is refused as the real one refuses, by its file's path.
 */
const FAKE_GEN = [
  "import json, pathlib",
  "import gen_errors",
  "def names(value):",
  "    if isinstance(value, dict):",
  "        for key, item in value.items():",
  '            if key == "inlineFile" and isinstance(item, str):',
  "                yield item",
  "            else:",
  "                yield from names(item)",
  "    elif isinstance(value, list):",
  "        for item in value:",
  "            yield from names(item)",
  "def one(root, source, out):",
  "    text = pathlib.Path(source).read_text()",
  '    if "Q" in text:',
  '        raise gen_errors.GenError("%s:1:5: error: unknown symbol Q" % source)',
  "    try:",
  "        data = json.loads(text)",
  "    except ValueError:",
  "        data = None",
  "    meshes = b''",
  "    for name in sorted(set(names(data))):",
  '        if not name.startswith(pathlib.Path(source).stem + "/"):',
  '            raise gen_errors.GenError("%s:1:1: error: %s is not this plant\'s" % (source, name))',
  '        meshes += pathlib.Path(root, "assets", "meshes", name).read_bytes()',
  '    pathlib.Path(out).write_bytes(b"LTAB" + text.encode() + meshes)',
].join("\n");

/** A rewrite checkout: ./dev, a Fern and a Moss L-system, their prefabs, and a fish. */
function checkout(files: Record<string, string | null> = {}) {
  const root = NodeFS.realpathSync(
    NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "plant-render-")),
  );
  roots.push(root);
  const all: Record<string, string | null> = {
    dev: "",
    "tools/plant/cli.py": "",
    "tools/gen_lsystems.py": FAKE_GEN,
    "tools/gen_errors.py": "class GenError(Exception):\n    pass\n",
    "build/polyzonia": "cli 1",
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

/** The checkout at a commit, so its CLI's stamp is known. */
function committed(root: string) {
  const git = (...args: string[]) =>
    NodeChildProcess.execFileSync("git", args, { cwd: root, stdio: "ignore" });
  git("init", "-q");
  const commit = (message: string) =>
    git(
      "-c",
      "user.name=t",
      "-c",
      "user.email=t@t",
      "commit",
      "-q",
      "--allow-empty",
      "-m",
      message,
    );
  commit("one");
  return commit;
}

const BUILT = { code: 0, stdout: '{"dev": "build", "ok": true}', stderr: "" };
/** The old CLI's answer to a command it does not know: its usage, every command's options. */
const USAGE = `usage: polyzonia run [--seed N] [--level L]\n${"  polyzonia other [--flag]\n".repeat(40)}`;

const flag = (args: readonly string[], name: string) => args[args.indexOf(name) + 1]!;

/** What the fake engine saw of a frame: its arguments and the table it was given. */
interface Frame {
  readonly args: readonly string[];
  readonly table: string;
}

/**
 * The checkout's ./dev build (built) and engine: the engine writes the generation asked, at the
 * size asked, framed on itself as plant-render frames it, and prints its lines.
 */
function engine(frames: Frame[] = [], overrides: { build?: RunCommand; frame?: RunCommand } = {}) {
  const run: RunCommand = async (command, args, cwd, options) => {
    if (args[1] === "build") return overrides.build?.(command, args, cwd, options) ?? BUILT;
    if (args[0] !== "plant-render") throw new Error(`not the engine: ${args.join(" ")}`);
    const table = flag(args, "--lsystem").split("=")[1]!;
    frames.push({ args, table: NodeFS.readFileSync(table, "utf8") });
    if (overrides.frame) return overrides.frame(command, args, cwd, options);
    const out = flag(args, "--out-dir");
    const size = Number(flag(args, "--size"));
    const g = Number(flag(args, "--generation"));
    const file = NodePath.join(out, `${args[1]}.s1.g${g}.png`);
    NodeFS.writeFileSync(file, Buffer.concat([PNG, Buffer.from(`g${g}`)]));
    const picture = {
      file,
      asked: g,
      generation: g,
      seed: Number(flag(args, "--seed")),
      ticks: 31 * g,
      alive: true,
      done: false,
      bounds_cm: { left: -g, right: g, height: 10 * g, depth: 2 },
      segments: g,
      branches: 1,
      leaves: 0,
      flowers: 0,
      fruit: 0,
      picture: { width: size / 2, height: size, px_per_cm: 2.5, base_px: [size / 4, size - 9] },
    };
    // A window asked is drawn at the whole plant's shape, and its line says where it is.
    const view = args.includes("--view") ? flag(args, "--view").split(",").map(Number) : null;
    const line = view
      ? { ...picture, view_cm: { x: view[0], y: view[1], width: view[2], height: 2 * view[2]! } }
      : picture;
    const done = { ok: true, pictures: 1, installed_looks: 1, assets_ms: 6, grow_ms: 2, ms: 45 };
    return { code: 0, stdout: `${JSON.stringify(line)}\n${JSON.stringify(done)}\n`, stderr: "" };
  };
  return run;
}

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
      meshes: { prefab: [], files: [] },
    });
  });

  it("say where each species' own mesh is, and which mesh files the checkout has", async () => {
    const { root, fern } = checkout({
      // A part is the species' own file under assets/meshes/<Name>/ (text-formats section 10).
      "species/Fern/Fern.species": 'species Fern {\n  mesh = "Fern.json";\n}\n',
      "assets/meshes/Fern/Fern.json": "{}",
      // A name is a mesh file under assets/meshes, here missing. A child's line is not the species'.
      "species/TreeFern/TreeFern.species":
        "species TreeFern {\n  mesh = TreeFernIcon;\n  child Spore {\n    mesh = Seed;\n  }\n}\n",
      "assets/meshes/FernLeaf.json": "{}",
      "assets/meshes/sub/Frond.json": "{}",
      "assets/meshes/notes.txt": "",
    });
    expect(await polyzoniaLsystemInfo(fern, root)).toMatchObject({
      status: "ready",
      meshes: {
        prefab: [
          { species: "Fern", path: "assets/meshes/Fern/Fern.json", exists: true },
          { species: "TreeFern", path: "assets/meshes/TreeFernIcon.json", exists: false },
        ],
        files: ["meshes/Fern/Fern.json", "meshes/FernLeaf.json", "meshes/sub/Frond.json"],
      },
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
    ).toEqual({
      status: "unavailable",
      reason: "No prefab in data/prefabs grows this L-system.",
      meshes: { prefab: [], files: [] },
    });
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
      meshes: { prefab: [], files: [] },
    });
    const moss = NodePath.join(root, "data", "lsystems", "Moss.json");
    expect(await polyzoniaLsystemInfo(moss, root, { engine: true })).toEqual({
      status: "unavailable",
      reason:
        "Moss is not in the engine yet, so it cannot be grown here. Its rules can still be edited and saved.",
      meshes: { prefab: [], files: [] },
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
  const grow = (
    fern: string,
    root: string,
    run: RunCommand,
    more: Partial<Parameters<typeof renderPolyzoniaPlant>[1]> = {},
  ) =>
    renderPolyzoniaPlant(fern, {
      workspaceRoot: root,
      species: "Fern",
      seed: 1,
      generation: 5,
      size: 512,
      draft: DRAFT,
      run,
      ...more,
    });

  it("compiles the view's text once and draws the generation asked with the checkout's engine", async () => {
    const { root, fern } = checkout();
    committed(root);
    const frames: Frame[] = [];
    const run = engine(frames);
    const first = await grow(fern, root, run);
    expect(first).toMatchObject({
      status: "rendered",
      command:
        "build/polyzonia plant-render Fern --out-dir OUT --size 512 --seed 1 --generation 5 --lsystem Fern=./plant.ltab",
      root,
      species: "Fern",
      picture: {
        asked: 5,
        generation: 5,
        segments: 5,
        bounds: { left: -5, right: 5, height: 50, depth: 2 },
        width: 256,
        height: 512,
        pxPerCm: 2.5,
        baseX: 128,
        baseY: 503,
        image: `data:image/png;base64,${Buffer.concat([PNG, Buffer.from("g5")]).toString("base64")}`,
      },
    });
    if (first.status !== "rendered") throw new Error(first.status);
    expect(first.engine).toMatch(/^[0-9a-f]{40} /);
    expect(first.timings.build).toBeGreaterThan(0);
    expect(first.timings.compile).toBeGreaterThan(0);
    // The engine grew the text's own table, compiled outside the checkout; its frame folder is gone.
    expect(frames[0]!.table).toBe(`LTAB${DRAFT}`);
    const table = flag(frames[0]!.args, "--lsystem").split("=")[1]!;
    expect(NodePath.relative(root, table).startsWith("..")).toBe(true);
    expect(NodeFS.existsSync(flag(frames[0]!.args, "--out-dir"))).toBe(false);
    // Another generation of the same text builds and compiles nothing.
    const second = await grow(fern, root, run, { generation: 6, size: 1024, host: "Moss" });
    expect(second).toMatchObject({
      status: "rendered",
      timings: { build: 0, compile: 0 },
      picture: { asked: 6, width: 512, height: 1024 },
    });
    expect(frames[1]!.args).toEqual(expect.arrayContaining(["--host", "Moss", "--size", "1024"]));
    expect(flag(frames[1]!.args, "--lsystem")).toBe(flag(frames[0]!.args, "--lsystem"));
    // A window of the world, zoomed in: the engine's --view, and where its picture lies.
    const zoomed = await grow(fern, root, run, { view: { x: 1.5, y: -20.25, width: 40 } });
    expect(frames[2]!.args).toEqual(expect.arrayContaining(["--view", "1.5,-20.25,40"]));
    expect(zoomed).toMatchObject({
      status: "rendered",
      picture: { view: { x: 1.5, y: -20.25, width: 40, height: 80 } },
    });
    expect(first.picture.view).toBeUndefined();
    frames.splice(2);
    // A new text compiles anew.
    const edited = '{"ruleContexts": [{"rule": "A = FF"}]}';
    expect(await grow(fern, root, run, { draft: edited })).toMatchObject({ status: "rendered" });
    expect(frames[2]!.table).toBe(`LTAB${edited}`);
  });

  it("grows a split mesh the text names as it is on disk, its name read as JSON reads it", async () => {
    const mesh = "assets/meshes/Fern/Leaf.0.json";
    const { root, fern } = checkout({ [mesh]: "MESH1" });
    committed(root);
    const frames: Frame[] = [];
    const run = engine(frames);
    // The name spelled with an escape is the same file to the compiler.
    const draft =
      '{"branchTypes": [{"meshes": [{"mesh": {"inlineFile": "Fern/\\u004ceaf.0.json"}}]}]}';
    const table = async () => {
      expect(await grow(fern, root, run, { draft })).toMatchObject({ status: "rendered" });
      return frames.at(-1)!.table;
    };
    expect(await table()).toBe(`LTAB${draft}MESH1`);
    NodeFS.writeFileSync(NodePath.join(root, mesh), "MESH2");
    expect(await table()).toBe(`LTAB${draft}MESH2`);
    // Another L-system's text is compiled as its own, so another plant's mesh is refused there.
    const moss = NodePath.join(root, "data", "lsystems", "Moss.json");
    expect(await grow(moss, root, run, { draft, species: "Moss" })).toMatchObject({
      status: "failed",
    });
  });

  it("reads no split mesh through a link out of assets/meshes", async () => {
    const outside = NodeFS.realpathSync(
      NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "plant-render-outside-")),
    );
    roots.push(outside);
    NodeFS.writeFileSync(NodePath.join(outside, "Leaf.0.json"), "OUT1");
    const { root, fern } = checkout();
    NodeFS.mkdirSync(NodePath.join(root, "assets", "meshes"), { recursive: true });
    NodeFS.symlinkSync(outside, NodePath.join(root, "assets", "meshes", "Fern"));
    committed(root);
    const frames: Frame[] = [];
    const run = engine(frames);
    const draft = '{"branchTypes": [{"meshes": [{"mesh": {"inlineFile": "Fern/Leaf.0.json"}}]}]}';
    expect(await grow(fern, root, run, { draft })).toMatchObject({ status: "rendered" });
    // The file past the link changed, and the growth's key never read it: no compile again.
    NodeFS.writeFileSync(NodePath.join(outside, "Leaf.0.json"), "OUT2");
    expect(await grow(fern, root, run, { draft })).toMatchObject({ status: "rendered" });
    expect(frames.map((frame) => frame.table)).toEqual([`LTAB${draft}OUT1`, `LTAB${draft}OUT1`]);
  });

  it("names a fault in the edited text by the file, and draws nothing for it", async () => {
    const { root, fern } = checkout();
    const frames: Frame[] = [];
    expect(await grow(fern, root, engine(frames), { draft: '{"rule": "A = Q"}' })).toEqual({
      status: "failed",
      command: "python3 tools/gen_lsystems.py --one Fern.json",
      reason: "Fern.json (as edited):1:5: error: unknown symbol Q",
    });
    expect(frames).toEqual([]);
  });

  it("builds the CLI only when its HEAD or binary changed, and when it answers that it is too old", async () => {
    const { root, fern } = checkout();
    const commit = committed(root);
    // A checkout's stamp is read again 2 s after it was last read: the test steps past that.
    const now = performance.now.bind(performance);
    let later = 0;
    vi.spyOn(performance, "now").mockImplementation(() => now() + later);
    let tooOld = 0;
    const calls: string[] = [];
    const real = engine();
    const run: RunCommand = (command, args, cwd, options) => {
      calls.push(args[1] === "build" ? "build" : "frame");
      if (args[0] === "plant-render" && tooOld > 0) {
        tooOld -= 1;
        return Promise.resolve({ code: 2, stdout: "", stderr: USAGE });
      }
      return real(command, args, cwd, options);
    };
    expect((await grow(fern, root, run)).status).toBe("rendered");
    expect((await grow(fern, root, run)).status).toBe("rendered");
    expect(calls).toEqual(["build", "frame", "frame"]);
    // A new commit, or another binary, builds again.
    commit("two");
    later += 3_000;
    calls.length = 0;
    await grow(fern, root, run);
    expect(calls).toEqual(["build", "frame"]);
    NodeFS.writeFileSync(NodePath.join(root, "build", "polyzonia"), "cli 2, longer");
    later += 3_000;
    calls.length = 0;
    await grow(fern, root, run);
    expect(calls).toEqual(["build", "frame"]);
    // Unbuilt and too old: built, then asked again.
    calls.length = 0;
    tooOld = 1;
    expect((await grow(fern, root, run)).status).toBe("rendered");
    expect(calls).toEqual(["frame", "build", "frame"]);
  });

  it("says in a line that the CLI is too old, never its usage, and keeps a failed build's error", async () => {
    const { root, fern } = checkout();
    committed(root);
    const usage: RunCommand = async () => ({ code: 2, stdout: "", stderr: USAGE });
    expect(await grow(fern, root, engine([], { frame: usage }))).toEqual({
      status: "failed",
      command: expect.stringMatching(/^build\/polyzonia plant-render Fern /),
      reason:
        "The checkout's CLI is too old to grow plants. Run ./dev build release:cli in the checkout.",
    });
    await resetPlantRenderForTest();
    const broken: RunCommand = async () => ({
      code: 1,
      stdout: "",
      stderr: "src/sim/plant.c:12:3: error: use of undeclared identifier 'x'\nninja: build stopped",
    });
    // A build that fails grows with the CLI there is, and says so.
    const warned = await grow(fern, root, engine([], { build: broken }));
    expect(warned).toMatchObject({
      status: "rendered",
      warning: expect.stringContaining("use of undeclared identifier 'x'"),
    });
    await resetPlantRenderForTest();
    const failed = await grow(fern, root, engine([], { build: broken, frame: usage }));
    expect(failed).toMatchObject({
      status: "failed",
      reason: expect.stringMatching(
        /^The checkout's CLI is too old to grow plants, and it did not build: .*undeclared identifier/,
      ),
    });
    if (failed.status === "failed") expect(failed.reason).not.toContain("polyzonia other");
  });

  it("says what a frame that failed ran into, by the edited file's name, or that it ran too long", async () => {
    const { root, fern } = checkout();
    let located = "";
    const failing = engine([], {
      frame: async () => ({ code: 1, stdout: "", stderr: "polyzonia: plant-render: it failed" }),
    });
    const run: RunCommand = async (command, args, cwd, options) => {
      if (args[1] !== "plant") return failing(command, args, cwd, options);
      // The tool's own run, small, says where in the text.
      located = flag(args, "--lsystem");
      return {
        code: 1,
        stdout: JSON.stringify({ ok: false, error: `${located}: rule 2: unknown module X` }),
        stderr: "",
      };
    };
    expect(await grow(fern, root, run)).toMatchObject({
      status: "failed",
      reason: "Fern.json (as edited): rule 2: unknown module X",
    });
    expect(NodePath.basename(located)).toBe("Fern.json");
    const slow = engine([], {
      frame: async () => ({
        code: null,
        stdout: "",
        stderr: "",
        error: new Error("stopped: it ran too long"),
      }),
    });
    expect(await grow(fern, root, slow)).toMatchObject({
      status: "failed",
      reason: "It did not finish in 60 s.",
    });
  });

  it("reads back only its own PNG picture, and runs nothing once abandoned", async () => {
    const { root, fern } = checkout();
    const outside = NodePath.join(root, "data", "lsystems", "Moss.json");
    const answering = (file: (out: string) => string) =>
      engine([], {
        frame: async (_command, args) => {
          const path = file(flag(args, "--out-dir"));
          if (path.startsWith(flag(args, "--out-dir"))) NodeFS.writeFileSync(path, "not a png");
          const line = { file: path, picture: { width: 1, height: 1 } };
          return {
            code: 0,
            stdout: `${JSON.stringify(line)}\n{"ok": true, "installed_looks": 1}`,
            stderr: "",
          };
        },
      });
    expect(
      await grow(
        fern,
        root,
        answering(() => outside),
      ),
    ).toMatchObject({
      status: "failed",
      reason: `${outside} is no picture of this render's.`,
    });
    expect(
      await grow(
        fern,
        root,
        answering((out) => NodePath.join(out, "Fern.png")),
      ),
    ).toMatchObject({
      status: "failed",
      reason: expect.stringMatching(/Fern\.png is no picture of this render's\.$/),
    });
    const aborted = new AbortController();
    aborted.abort();
    expect(
      await grow(fern, root, () => Promise.reject(new Error("must not run")), {
        signal: aborted.signal,
      }),
    ).toEqual({ status: "unavailable", reason: "The growth was stopped." });
  });

  it("puts its texts outside every checkout, even when the temporary folder is in one", async () => {
    const { root, fern } = checkout();
    const local = NodePath.join(root, ".tmp");
    NodeFS.mkdirSync(local);
    vi.stubEnv("TMPDIR", local);
    const frames: Frame[] = [];
    expect((await grow(fern, root, engine(frames))).status).toBe("rendered");
    const table = flag(frames[0]!.args, "--lsystem").split("=")[1]!;
    expect(NodePath.relative(root, table).startsWith("..")).toBe(true);
  });

  it("grows only a species of this file and a plant of this checkout", async () => {
    const { root, fern } = checkout();
    const never: RunCommand = () => Promise.reject(new Error("must not run"));
    expect(await grow(fern, root, never, { species: "Moss" })).toEqual({
      status: "unavailable",
      reason: "Moss does not grow this L-system.",
    });
    expect(await grow(fern, root, never, { host: "Tetra" })).toEqual({
      status: "unavailable",
      reason: "Tetra is no plant of this checkout.",
    });
  });

  it("reads the engine's picture line and its run's line, and nothing else", () => {
    const picture = { file: "/out/Fern.png", asked: 3 };
    const ok = { ok: true, pictures: 1, installed_looks: 1 };
    expect(parseEngineAnswer(`noise\n${JSON.stringify(picture)}\n${JSON.stringify(ok)}\n`)).toEqual(
      {
        picture,
        installed: true,
      },
    );
    expect(
      parseEngineAnswer(
        `${JSON.stringify(picture)}\n${JSON.stringify({ ...ok, installed_looks: 0 })}`,
      ),
    ).toEqual({ picture, installed: false });
    expect(parseEngineAnswer(JSON.stringify({ ok: false }))).toBeNull();
    expect(parseEngineAnswer(JSON.stringify(ok))).toBeNull();
    expect(parseEngineAnswer("{")).toBeNull();
  });
});
