// @effect-diagnostics nodeBuiltinImport:off globalTimers:off globalDate:off -- reads a checkout's prefabs and runs its compiler and engine as child processes.
/**
 * Fork: the L-system view's server side. One generation of a data/lsystems file, as the view's
 * text has it, grown and drawn by its checkout's own tools, as `./dev plant render` runs them:
 * tools/gen_lsystems.py compiles the text (kept running) and build/polyzonia plant-render grows it.
 */
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import type {
  PolyzoniaLsystemInfo,
  PolyzoniaPlantMeshes,
  PolyzoniaPlantRenderResult,
} from "@t3tools/contracts";
import { isSplitMeshName, splitMeshNames } from "@t3tools/shared/polyzonia-mesh-home";

import {
  devNeedsPython,
  exists,
  inside,
  limiter,
  runCommand,
  runPython,
  tail,
  type MeshValidatorRun,
  type RunCommand,
} from "../polyzoniaMesh/MeshValidator.ts";

/** A first build of a checkout's CLI takes minutes; an edit's about 3 s. */
const BUILD_TIMEOUT_MS = 10 * 60_000;
/** Renders of several checkouts at once, apart from the mesh checks' turns. */
const renders = limiter(2);
/**
 * How long a stopped CLI build has to stop ninja and give up the checkout's build locks before its
 * group is killed: ./dev passes a stop on to ninja, which runs in a process group of its own.
 */
const BUILD_GRACE_MS = 60_000;
const MINUTES = BUILD_TIMEOUT_MS / 60_000;
/** The runner's word for a run its timeout stopped. */
const TOO_LONG = "stopped: it ran too long";
/** A prefab is a few kB; a larger file is no prefab the scan reads. */
const MAX_PREFAB_BYTES = 1024 * 1024;
/** A split mesh read for a growth's key: the rewrite lands no file past 1 MB. */
const MAX_SPLIT_MESH_BYTES = 4 * 1024 * 1024;
/** One picture, at most the tool's 8192 px square as a PNG. */
const MAX_PICTURE_BYTES = 32 * 1024 * 1024;
/** A compile of one L-system is a few ms once the compiler is up; its first, a few tenths. */
const COMPILE_TIMEOUT_MS = 30_000;
/** Its start: Python and gen_lsystems' import, a second or so on a cold disk. */
const START_TIMEOUT_MS = 30_000;
/** One generation drawn: about 50 ms at 1536 px. */
const FRAME_TIMEOUT_MS = 60_000;
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

type Checkout = { readonly root: string; readonly lsystem: string };
type Unavailable = { readonly status: "unavailable"; readonly reason: string };

/** The name the tool converts an L-system under: lsystems/ and .json dropped, a folder's / as _. */
export function lsystemAssetName(filePath: string): string {
  let path = filePath.replaceAll("\\", "/");
  if (path.startsWith("lsystems/")) path = path.slice("lsystems/".length);
  if (path.endsWith(".json")) path = path.slice(0, -".json".length);
  return path.replaceAll("/", "_");
}

/**
 * The checkout whose L-system `file` is: the nearest folder above it with `dev` and
 * `data/lsystems`, inside the workspace, whose `dev` and plant tool are its own files.
 */
async function checkoutOf(file: string, workspaceRoot: string): Promise<Checkout | Unavailable> {
  const real = await NodeFSP.realpath(file).catch(() => null);
  if (!real) return { status: "unavailable", reason: "The file is not on disk." };
  // A link inside the workspace to a file elsewhere would build and run that other checkout.
  const workspace = await NodeFSP.realpath(workspaceRoot).catch(() => null);
  if (!workspace || !inside(workspace, real))
    return { status: "unavailable", reason: "The file links outside the workspace." };
  // `real` has no links, so neither has any folder above it.
  for (let dir = NodePath.dirname(real); inside(workspace, dir); dir = NodePath.dirname(dir)) {
    const lsystems = NodePath.join(dir, "data", "lsystems");
    if ((await exists(NodePath.join(dir, "dev"))) && (await exists(lsystems))) {
      if (!inside(lsystems, real))
        return {
          status: "unavailable",
          reason: "The file is not in the checkout's data/lsystems.",
        };
      for (const tool of ["dev", NodePath.join("tools", "plant", "cli.py")]) {
        const target = await NodeFSP.realpath(NodePath.join(dir, tool)).catch(() => null);
        if (target && !inside(dir, target))
          return { status: "unavailable", reason: `The checkout's ${tool} links outside it.` };
      }
      const relative = NodePath.relative(lsystems, real).split(NodePath.sep).join("/");
      return { root: dir, lsystem: lsystemAssetName(relative) };
    }
    if (dir === workspace) break;
  }
  return {
    status: "unavailable",
    reason: "The file is not in a polyzonia-rewrite checkout inside the workspace.",
  };
}

/** Python's order of paths: part by part, as the tool sorts the prefabs it finds. */
const byParts = (a: string, b: string) => {
  const [left, right] = [a.split(NodePath.sep), b.split(NodePath.sep)];
  for (let i = 0; i < Math.min(left.length, right.length); i++)
    if (left[i] !== right[i]) return left[i]! < right[i]! ? -1 : 1;
  return left.length - right.length;
};

/** How long a checkout's prefabs are taken as read: a growth a keystroke reads them otherwise. */
const PREFABS_FOR_MS = 3_000;
const prefabsRead = new Map<
  string,
  { readonly at: number; readonly plants: Map<string, string> }
>();

/** Every species whose prefab names an L-system: species → the L-system's name. */
async function prefabPlants(root: string): Promise<Map<string, string>> {
  const known = prefabsRead.get(root);
  if (known && performance.now() - known.at < PREFABS_FOR_MS) return known.plants;
  const plants = await readPrefabPlants(root);
  prefabsRead.set(root, { at: performance.now(), plants });
  return plants;
}

async function readPrefabPlants(root: string): Promise<Map<string, string>> {
  const folder = NodePath.join(root, "data", "prefabs");
  // Its own regular files only, never what a link names.
  const entries = await NodeFSP.readdir(folder, { recursive: true, withFileTypes: true }).catch(
    () => [],
  );
  const names = entries
    .filter((entry) => entry.isFile() && entry.name.endsWith(".json"))
    .map((entry) => NodePath.relative(folder, NodePath.join(entry.parentPath, entry.name)));
  const plants = new Map<string, string>();
  for (const name of names.toSorted(byParts)) {
    const text = await readSmallFile(NodePath.join(folder, name), MAX_PREFAB_BYTES);
    let record: unknown = null;
    try {
      record = text === null ? null : JSON.parse(text);
    } catch {
      continue;
    }
    const filePath = (record as { LSystem?: { filePath?: unknown } } | null)?.LSystem?.filePath;
    const species = NodePath.basename(name, ".json");
    // The tool takes a species' first prefab, its paths sorted.
    if (typeof filePath === "string" && !plants.has(species))
      plants.set(species, lsystemAssetName(filePath));
  }
  return plants;
}

/**
 * A .species file's own mesh, its first `mesh =` line (the species format, 2.3): a string names a
 * part of the species, `mesh = "Part.json";` for assets/meshes/<Name>/Part.json (text-formats
 * section 10), and a name a mesh file, `mesh = Name;` for assets/meshes/Name.json.
 */
const SPECIES_MESH = /^\s*mesh\s*=\s*(?:"([^"\\/]+)"|([A-Za-z_]\w*))\s*;/m;

const isRegularFile = (path: string) =>
  NodeFSP.lstat(path).then(
    (stat) => stat.isFile(),
    () => false,
  );

/** Each species' own mesh, and the mesh files under assets/meshes, as the view links them. */
async function plantMeshes(
  root: string,
  species: readonly string[],
): Promise<PolyzoniaPlantMeshes> {
  const prefab: PolyzoniaPlantMeshes["prefab"][number][] = [];
  for (const name of species) {
    const text = await readSmallFile(
      NodePath.join(root, "species", name, `${name}.species`),
      MAX_PREFAB_BYTES,
    );
    const line = text === null ? null : SPECIES_MESH.exec(text);
    if (!line) continue;
    const path = `assets/meshes/${line[1] ? `${name}/${line[1]}` : `${line[2]}.json`}`;
    prefab.push({ species: name, path, exists: await isRegularFile(NodePath.join(root, path)) });
  }
  const folder = NodePath.join(root, "assets", "meshes");
  const entries = await NodeFSP.readdir(folder, { recursive: true, withFileTypes: true }).catch(
    () => [],
  );
  const files = entries
    .filter((entry) => entry.isFile() && entry.name.endsWith(".json"))
    .map((entry) =>
      [
        "meshes",
        ...NodePath.relative(folder, NodePath.join(entry.parentPath, entry.name)).split(
          NodePath.sep,
        ),
      ].join("/"),
    )
    .toSorted();
  return { prefab, files };
}

/**
 * The draft and each split mesh it names hashed, as the compiler reads them (text-formats section
 * 10, M3): a mesh edited on disk grows again. Only a real folder of assets/meshes is read, never
 * one a link names, as the compiler refuses what lies outside it.
 */
async function draftHash(root: string, draft: string): Promise<string> {
  const hash = NodeCrypto.createHash("sha256").update(draft);
  const meshes = NodePath.join(root, "assets", "meshes");
  const isFolder = (path: string) =>
    NodeFSP.lstat(path).then(
      (stat) => stat.isDirectory(),
      () => false,
    );
  const home = await isFolder(meshes);
  for (const name of splitMeshNames(draft)) {
    if (!isSplitMeshName(name)) continue;
    const [plant] = name.split("/");
    const file =
      home && (await isFolder(NodePath.join(meshes, plant!)))
        ? await readRegularFile(NodePath.join(meshes, name), MAX_SPLIT_MESH_BYTES)
        : null;
    hash
      .update(`\0${name}\0`)
      .update(file ? NodeCrypto.createHash("sha256").update(file).digest("hex") : "-");
  }
  return hash.digest("hex");
}

/** A regular file's text when it is at most `max` bytes, read without following a link. */
async function readSmallFile(path: string, max: number): Promise<string | null> {
  const buffer = await readRegularFile(path, max);
  return buffer && buffer.toString("utf8");
}

async function readRegularFile(path: string, max: number): Promise<Buffer | null> {
  const handle = await NodeFSP.open(
    path,
    NodeFS.constants.O_RDONLY |
      (NodeFS.constants.O_NOFOLLOW ?? 0) |
      (NodeFS.constants.O_NONBLOCK ?? 0),
  ).catch(() => null);
  if (!handle) return null;
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > max) return null;
    return await handle.readFile();
  } finally {
    await handle.close();
  }
}

/** How the checkout lists the plants its engine grows: tools/gen_lsystems.py's, from the data. */
const ENGINE_PLANTS = [
  "import json, pathlib, sys",
  "root = pathlib.Path(sys.argv[1])",
  'sys.path.insert(0, str(root / "tools"))',
  "import gen_lsystems",
  "print(json.dumps([[c, lsystem] for c, lsystem, *_ in gen_lsystems.engine_plants(root)]))",
].join("\n");

/** The engine lists apart from the mesh checks and the renders, each a few tenths of a second. */
const engineLists = limiter(2);

/**
 * The L-systems of the plants the checkout's engine grows, or null when the checkout cannot say
 * (one from before the list): then every plant is tried. Prefabs are matched by their L-system,
 * as the engine's C names need not be their names.
 */
async function engineLsystems(root: string, run: RunCommand): Promise<Set<string> | null> {
  if (!(await exists(NodePath.join(root, "tools", "gen_lsystems.py")))) return null;
  const { result } = await runPython(
    run,
    ["-I", "-c", ENGINE_PLANTS, root],
    root,
    { timeoutMs: 15_000 },
    engineLists,
  );
  if (result.error || result.code !== 0) return null;
  try {
    const rows = JSON.parse(result.stdout.trim().split("\n").at(-1) ?? "") as unknown;
    if (!Array.isArray(rows) || !rows.length) return null;
    const pairs = rows.filter(
      (row): row is [string, string] =>
        Array.isArray(row) && typeof row[0] === "string" && typeof row[1] === "string",
    );
    return pairs.length ? new Set(pairs.map(([, lsystem]) => lsystem)) : null;
  } catch {
    return null;
  }
}

export interface LsystemInfoOptions {
  /**
   * Ask the checkout which plants its engine grows (it runs the checkout's Python), so a plant
   * outside it is said before a growth. A render leaves that to the tool.
   */
  readonly engine?: boolean;
  readonly run?: RunCommand;
}

export async function polyzoniaLsystemInfo(
  file: string,
  workspaceRoot: string,
  options: LsystemInfoOptions = {},
): Promise<PolyzoniaLsystemInfo> {
  const checkout = await checkoutOf(file, workspaceRoot);
  if ("status" in checkout) return checkout;
  if (!(await exists(NodePath.join(checkout.root, "tools", "plant", "cli.py"))))
    return { status: "unavailable", reason: "This checkout has no ./dev plant render yet." };
  const engine = options.engine
    ? await engineLsystems(checkout.root, options.run ?? runCommand)
    : null;
  const plants = await prefabPlants(checkout.root);
  const species = [...plants]
    .flatMap(([name, lsystem]) => (lsystem === checkout.lsystem ? [name] : []))
    .toSorted();
  const meshes = await plantMeshes(checkout.root, species);
  if (engine && !engine.has(checkout.lsystem))
    return {
      status: "unavailable",
      reason: `${species[0] ?? checkout.lsystem} is not in the engine yet, so it cannot be grown here. Its rules can still be edited and saved.`,
      meshes,
    };
  if (!species.length)
    return {
      status: "unavailable",
      reason: "No prefab in data/prefabs grows this L-system.",
      meshes,
    };
  // Hosts the engine grows too: the prefabs of its L-systems.
  const hosts = [...plants].flatMap(([name, lsystem]) =>
    !engine || engine.has(lsystem) ? [name] : [],
  );
  // The view's first growth follows: its compiler starts now.
  if (options.engine) warmPlantCompiler(checkout.root);
  return { status: "ready", root: checkout.root, species, plants: hosts.toSorted(), meshes };
}

/** An answer short enough to read: its first lines, never a whole usage text. */
function brief(text: string) {
  const lines = text.trim().split("\n");
  const kept = lines.slice(0, 8).join("\n").slice(0, 900);
  return kept.length < text.trim().length ? `${kept}…` : kept;
}

/** A compiler's or a tool's error line, where a failed build's output says what to fix. */
const DIAGNOSTIC = /(?:^|: )(?:fatal )?error: /;

/**
 * The checkout's CLI build's fault, or null when it built: why the run was stopped, if it was,
 * then the tool's own error, else the output from its first error line on, else its last lines.
 */
function buildFault(run: MeshValidatorRun): string | null {
  const line = run.stdout.trim().split("\n").at(-1) ?? "";
  let result: { ok?: unknown; error?: unknown } = {};
  try {
    result = JSON.parse(line) as typeof result;
  } catch {
    // Not a result line: the output says why.
  }
  if (run.code === 0 && !run.error && result.ok !== false) return null;
  const lines = `${run.stderr}\n${run.stdout}`.split("\n");
  const first = lines.findIndex((text) => DIAGNOSTIC.test(text));
  const said =
    typeof result.error === "string"
      ? result.error
      : first >= 0
        ? lines.slice(first).join("\n")
        : tail(`${run.stdout}\n${run.stderr}`);
  const why =
    run.error?.message === TOO_LONG
      ? `it did not finish in ${MINUTES} minutes`
      : run.error?.message;
  return brief([why, said.trim()].filter(Boolean).join(": ") || `exit ${run.code}`);
}

/** Whether `dir` is in a polyzonia-rewrite checkout (a folder above with `dev` and data/lsystems). */
async function inAnyCheckout(dir: string): Promise<boolean> {
  for (let at = dir; ; at = NodePath.dirname(at)) {
    if (
      (await exists(NodePath.join(at, "dev"))) &&
      (await exists(NodePath.join(at, "data", "lsystems")))
    )
      return true;
    if (NodePath.dirname(at) === at) return false;
  }
}

/**
 * This server's folder outside every checkout, for the view's texts, their tables and pictures,
 * made again if something cleared it, and gone when the server exits.
 */
let workFolder: Promise<string | null> | null = null;
async function plantFolder(): Promise<string | null> {
  workFolder ??= (async () => {
    for (const base of [NodeOS.tmpdir(), "/tmp", NodeOS.homedir()]) {
      const real = await NodeFSP.realpath(base).catch(() => null);
      if (!real || (await inAnyCheckout(real))) continue;
      const made = await NodeFSP.mkdtemp(NodePath.join(real, "polycode-plant-"));
      process.once("exit", () => NodeFS.rmSync(made, { recursive: true, force: true }));
      return made;
    }
    return null;
  })();
  const folder = await workFolder;
  if (folder) await NodeFSP.mkdir(folder, { recursive: true, mode: 0o700 });
  return folder;
}

/** One growth a checkout at a time: each may build it, and its compiler takes one text at a time. */
const checkoutQueues = new Map<string, Promise<unknown>>();

function queued<T>(root: string, task: () => Promise<T>): Promise<T> {
  const before = checkoutQueues.get(root) ?? Promise.resolve();
  const next = before.then(task, task);
  const settled = next.catch(() => undefined);
  checkoutQueues.set(root, settled);
  void settled.then(() => {
    if (checkoutQueues.get(root) === settled) checkoutQueues.delete(root);
  });
  return next;
}

/** How long a checkout's stamp is taken as read: a git spawn a frame would be a tenth of one. */
const STAMP_FOR_MS = 2_000;
const stamps = new Map<string, { readonly at: number; readonly stamp: string | null }>();

/** The checkout's CLI as it stands: its HEAD and its binary's file, or null when unknown. */
async function cliStamp(root: string, fresh = false): Promise<string | null> {
  const known = stamps.get(root);
  if (!fresh && known && performance.now() - known.at < STAMP_FOR_MS) return known.stamp;
  const head = await new Promise<string | null>((resolve) =>
    NodeChildProcess.execFile(
      "git",
      ["rev-parse", "HEAD"],
      { cwd: root, timeout: 5_000, windowsHide: true },
      (error, stdout) => resolve(error ? null : stdout.trim()),
    ),
  );
  const binary = head
    ? await NodeFSP.lstat(NodePath.join(root, "build", "polyzonia")).catch(() => null)
    : null;
  const stamp =
    head && binary?.isFile() ? `${head} ${binary.ino} ${binary.size} ${binary.mtimeMs}` : null;
  stamps.set(root, { at: performance.now(), stamp });
  return stamp;
}

/**
 * Each checkout's CLI as last built here. A growth runs `./dev build release:cli` (0.7 to 0.9 s
 * when there is nothing to do, and it waits out a landing's build lock) only when the stamp
 * changed since, and once more when the CLI answers that it is too old.
 */
const builtClis = new Map<string, string>();

/**
 * The checkout's compiler, kept running: tools/gen_lsystems.py's `one`, as `--one` runs it, a
 * text at a time on stdin. Started once a checkout and stamp (its import is 30 ms, a compile 2).
 */
const COMPILER = [
  "import json, pathlib, sys",
  "root = pathlib.Path(sys.argv[1])",
  'sys.path.insert(0, str(root / "tools"))',
  "import gen_errors, gen_lsystems",
  "out = sys.stdout",
  "sys.stdout = sys.stderr",
  'out.write(json.dumps({"ready": True}) + "\\n")',
  "out.flush()",
  "for line in sys.stdin:",
  "    asked = json.loads(line)",
  "    try:",
  '        gen_lsystems.one(root, asked["source"], asked["out"])',
  '        said = {"id": asked["id"], "ok": True}',
  "    except gen_errors.GenError as e:",
  '        said = {"id": asked["id"], "ok": False, "error": str(e)}',
  "    except Exception as e:",
  '        said = {"id": asked["id"], "ok": False, "error": "%s: %s" % (type(e).__name__, e)}',
  '    out.write(json.dumps(said) + "\\n")',
  "    out.flush()",
].join("\n");

type Compiled = { readonly ok: true } | { readonly ok: false; readonly error: string };

class Compiler {
  private readonly child: NodeChildProcess.ChildProcessWithoutNullStreams;
  private readonly waiting = new Map<number, (said: Compiled) => void>();
  private buffered = "";
  private stderr = "";
  private next = 0;
  private gone: string | null = null;
  readonly ready: Promise<boolean>;

  readonly stamp: string | null;

  constructor(root: string, stamp: string | null, python: string) {
    this.stamp = stamp;
    this.child = NodeChildProcess.spawn(python, ["-I", "-u", "-c", COMPILER, root], {
      cwd: root,
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
    });
    let started: (up: boolean) => void = () => {};
    this.ready = new Promise((resolve) => {
      started = resolve;
    });
    // One that never says it is ready (a hung import) is stopped, so the checkout's growths
    // after it are not held behind it.
    const starting = setTimeout(() => {
      end("the L-system compiler did not start in time");
      this.stop();
    }, START_TIMEOUT_MS);
    void this.ready.then(() => clearTimeout(starting));
    this.child.stdout.setEncoding("utf8");
    this.child.stdout.on("data", (chunk: string) => {
      this.buffered += chunk;
      for (let at = this.buffered.indexOf("\n"); at >= 0; at = this.buffered.indexOf("\n")) {
        const line = this.buffered.slice(0, at);
        this.buffered = this.buffered.slice(at + 1);
        let said: { ready?: unknown; id?: unknown; ok?: unknown; error?: unknown } = {};
        try {
          said = JSON.parse(line) as typeof said;
        } catch {
          continue;
        }
        if (said.ready === true) started(true);
        const done = typeof said.id === "number" ? this.waiting.get(said.id) : undefined;
        if (!done) continue;
        this.waiting.delete(said.id as number);
        done(
          said.ok === true
            ? { ok: true }
            : { ok: false, error: typeof said.error === "string" ? said.error : "it failed" },
        );
      }
    });
    this.child.stderr.setEncoding("utf8");
    this.child.stderr.on("data", (chunk: string) => {
      this.stderr = (this.stderr + chunk).slice(-4000);
    });
    const end = (why: string) => {
      if (this.gone !== null) return;
      this.gone = why;
      started(false);
      for (const done of this.waiting.values()) done({ ok: false, error: why });
      this.waiting.clear();
    };
    this.child.on("error", (error) => end(error.message));
    this.child.on("close", () =>
      end(`the L-system compiler stopped: ${brief(tail(this.stderr)) || "no answer"}`),
    );
  }

  get alive() {
    return this.gone === null;
  }

  /** Why it could not start: its error output. */
  get fault() {
    return this.gone ?? "";
  }

  compile(source: string, out: string): Promise<Compiled> {
    if (this.gone !== null) return Promise.resolve({ ok: false, error: this.gone });
    const id = (this.next += 1);
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.stop();
        resolve({ ok: false, error: "the L-system compiler did not answer" });
      }, COMPILE_TIMEOUT_MS);
      this.waiting.set(id, (said) => {
        clearTimeout(timer);
        resolve(said);
      });
      this.child.stdin.write(`${JSON.stringify({ id, source, out })}\n`);
    });
  }

  stop() {
    this.child.stdin.end();
    this.child.kill();
  }
}

const compilers = new Map<string, Compiler>();

/** The checkout's compiler for its stamp, started when there is none or the checkout moved. */
async function compilerFor(root: string, stamp: string | null): Promise<Compiler | string> {
  const known = compilers.get(root);
  if (known?.alive && known.stamp === stamp) return known;
  known?.stop();
  for (const python of ["python3", "python"]) {
    const compiler = new Compiler(root, stamp, python);
    if (await compiler.ready) {
      compilers.set(root, compiler);
      return compiler;
    }
    if (!compiler.fault.includes("ENOENT")) return compiler.fault;
  }
  return "python3 could not start (not found).";
}

/** Stops the compilers and forgets what was built and compiled, the work folder too: for tests. */
export async function resetPlantRenderForTest(): Promise<void> {
  for (const compiler of compilers.values()) compiler.stop();
  compilers.clear();
  compiled.clear();
  builtClis.clear();
  stamps.clear();
  const folder = await workFolder;
  workFolder = null;
  if (folder) await NodeFSP.rm(folder, { recursive: true, force: true });
}

/** Starts the checkout's compiler ahead of its first growth, so that growth needs no start. */
function warmPlantCompiler(root: string): void {
  void cliStamp(root).then((stamp) => compilerFor(root, stamp));
}

/** The texts compiled, newest last: their tables, kept for the slider's other generations. */
const MAX_COMPILED = 24;
const compiled = new Map<string, string>();

function remember(key: string, folder: string) {
  compiled.delete(key);
  compiled.set(key, folder);
  while (compiled.size > MAX_COMPILED) {
    const [oldest, gone] = compiled.entries().next().value as [string, string];
    compiled.delete(oldest);
    void NodeFSP.rm(gone, { recursive: true, force: true });
  }
}

let folders = 0;

export interface RenderPlantOptions {
  readonly workspaceRoot: string;
  readonly species: string;
  readonly host?: string | undefined;
  readonly seed: number;
  /** The generation to draw, and the picture's longer side, pixels. */
  readonly generation: number;
  readonly size: number;
  /** The L-system's text to grow, edits included. */
  readonly draft: string;
  /** A window of the world, cm from the plant's base, instead of the whole plant. */
  readonly view?: { readonly x: number; readonly y: number; readonly width: number } | undefined;
  readonly signal?: AbortSignal | undefined;
  /** Runs the checkout's ./dev and engine: the real ones unless a test's. */
  readonly run?: RunCommand;
}

interface EnginePicture {
  readonly file?: unknown;
  readonly asked?: unknown;
  readonly generation?: unknown;
  readonly seed?: unknown;
  readonly ticks?: unknown;
  readonly alive?: unknown;
  readonly done?: unknown;
  readonly bounds_cm?: { left?: unknown; right?: unknown; height?: unknown; depth?: unknown };
  readonly segments?: unknown;
  readonly branches?: unknown;
  readonly leaves?: unknown;
  readonly flowers?: unknown;
  readonly fruit?: unknown;
  readonly picture?: {
    width?: unknown;
    height?: unknown;
    px_per_cm?: unknown;
    base_px?: unknown;
  };
  readonly view_cm?: { x?: unknown; y?: unknown; width?: unknown; height?: unknown };
}

const num = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : 0);

/**
 * The engine's answer: a line a picture, then its run's line. The run's `installed_looks` says
 * it took the install's look, as the tool checks.
 */
export function parseEngineAnswer(
  stdout: string,
): { readonly picture: EnginePicture; readonly installed: boolean } | null {
  const lines = stdout
    .split("\n")
    .filter((line) => line.startsWith("{"))
    .flatMap((line) => {
      try {
        return [JSON.parse(line) as Record<string, unknown>];
      } catch {
        return [];
      }
    });
  const last = lines.at(-1);
  const picture = lines.find((line) => "file" in line);
  if (!last || last.ok !== true || !picture) return null;
  return { picture: picture as EnginePicture, installed: last.installed_looks === 1 };
}

/**
 * The engine's answers when it is older than the L-system install or the plant render, or not
 * built: a usage text, an unknown option, a table it cannot read.
 */
const ENGINE_TOO_OLD = [
  /^usage: polyzonia /m,
  /unknown option --(?:lsystem|view)\b/,
  /LTAB (?:HEAD: version|[A-Z]{4}: records of|SYST: \d+ systems, expected)\b/,
];

/** One generation of the view's text, grown and drawn by the checkout's own compiler and engine. */
export async function renderPolyzoniaPlant(
  file: string,
  options: RenderPlantOptions,
): Promise<PolyzoniaPlantRenderResult> {
  const began = performance.now();
  const info = await polyzoniaLsystemInfo(file, options.workspaceRoot);
  if (info.status !== "ready") return info;
  const { species, host, seed, generation, size, draft, view, signal, run = runCommand } = options;
  if (!info.species.includes(species))
    return { status: "unavailable", reason: `${species} does not grow this L-system.` };
  if (host !== undefined && !info.plants.includes(host))
    return { status: "unavailable", reason: `${host} is no plant of this checkout.` };
  const root = info.root;
  const lsystem = NodePath.basename(file, ".json");
  const stopped = { status: "unavailable", reason: "The growth was stopped." } as const;
  const named = (text: string, ...paths: string[]) =>
    paths.reduce((said, path) => said.replaceAll(path, `${lsystem}.json (as edited)`), text);

  const attempt = async (
    forceBuild: boolean,
  ): Promise<PolyzoniaPlantRenderResult | "build and retry"> => {
    // A request replaced while it waited its turn runs nothing.
    if (signal?.aborted) return stopped;
    const work = await plantFolder();
    if (!work)
      return {
        status: "unavailable",
        reason: "No temporary folder outside a checkout to grow in.",
      };
    const timings = { build: 0, compile: 0, render: 0, read: 0 };
    let warning: string | undefined;

    // The checkout's CLI, built here once a stamp. A replaced growth lets its build end by
    // itself: one stopped part way can leave ninja holding the checkout's build lock.
    let stamp = await cliStamp(root, forceBuild);
    const building = forceBuild || stamp === null || builtClis.get(root) !== stamp;
    if (building) {
      const at = performance.now();
      const build = await runPython(
        run,
        ["dev", "build", "release:cli"],
        root,
        { timeoutMs: BUILD_TIMEOUT_MS, graceMs: BUILD_GRACE_MS },
        renders,
      );
      timings.build = performance.now() - at;
      if (build.result.error?.code === "ENOENT")
        return { status: "unavailable", reason: `${build.command} could not start (not found).` };
      const needs = devNeedsPython(build.result);
      if (needs) return { status: "unavailable", reason: needs };
      const fault = buildFault(build.result);
      stamp = await cliStamp(root, true);
      if (fault)
        warning = `The checkout's CLI did not build, so its last build grew this: ${fault}`;
      else if (stamp) builtClis.set(root, stamp);
      if (signal?.aborted) return stopped;
    }

    // The text compiled into its table and look, once an L-system, a text, its split meshes and
    // a stamp: the compiler takes only the L-system's own plant's split meshes.
    const key = `${root}\n${stamp ?? ""}\n${lsystem}\n${await draftHash(root, draft)}`;
    let folder = compiled.get(key);
    const source = (dir: string) => NodePath.join(dir, `${lsystem}.json`);
    const table = (dir: string) => NodePath.join(dir, "plant.ltab");
    if (folder && (await exists(table(folder)))) remember(key, folder);
    else {
      const at = performance.now();
      const compiler = await compilerFor(root, stamp);
      if (typeof compiler === "string")
        return {
          status: "unavailable",
          reason: `The L-system compiler did not start: ${compiler}`,
        };
      folder = NodePath.join(work, `text-${(folders += 1)}`);
      await NodeFSP.mkdir(folder, { mode: 0o700 });
      await NodeFSP.writeFile(source(folder), draft, { mode: 0o600, flag: "wx" });
      const said = await compiler.compile(source(folder), table(folder));
      timings.compile = performance.now() - at;
      if (!said.ok) {
        await NodeFSP.rm(folder, { recursive: true, force: true });
        return {
          status: "failed",
          command: `python3 tools/gen_lsystems.py --one ${lsystem}.json`,
          reason: brief(named(said.error, source(folder), folder)),
        };
      }
      remember(key, folder);
    }

    // The generation drawn, into a folder of its own, read back and gone.
    const out = NodePath.join(work, `frame-${(folders += 1)}`);
    await NodeFSP.mkdir(out, { mode: 0o700 });
    try {
      const binary = NodePath.join(root, "build", "polyzonia");
      const args = [
        "plant-render",
        species,
        "--out-dir",
        out,
        "--size",
        String(size),
        "--seed",
        String(seed),
        "--generation",
        String(generation),
        "--lsystem",
        `${species}=${table(folder)}`,
        ...(host !== undefined ? ["--host", host] : []),
        ...(view ? ["--view", `${view.x},${view.y},${view.width}`] : []),
      ];
      const shown = `build/polyzonia ${args
        .map((arg) => (arg === out ? "OUT" : arg.replaceAll(folder!, ".")))
        .join(" ")}`;
      const at = performance.now();
      const result = await renders(() =>
        run(binary, args, root, { signal, timeoutMs: FRAME_TIMEOUT_MS, graceMs: 1_000 }),
      );
      timings.render = performance.now() - at;
      if (signal?.aborted) return stopped;
      const answer = result.error || result.code !== 0 ? null : parseEngineAnswer(result.stdout);
      const said = `${result.stderr}\n${result.stdout}`.trim();
      const tooOld =
        result.error?.code === "ENOENT" ||
        ENGINE_TOO_OLD.some((pattern) => pattern.test(said)) ||
        (answer !== null && !answer.installed);
      if (tooOld && !building) return "build and retry";
      if (tooOld)
        return {
          status: "failed",
          command: shown,
          reason: warning
            ? `The checkout's CLI is too old to grow plants, and it did not build: ${warning}`
            : "The checkout's CLI is too old to grow plants. Run ./dev build release:cli in the checkout.",
        };
      if (!answer)
        return {
          status: "failed",
          command: shown,
          reason: result.error
            ? result.error.message === TOO_LONG
              ? `It did not finish in ${FRAME_TIMEOUT_MS / 1000} s.`
              : result.error.message
            : brief(
                named(
                  (await locatedFault(run, root, species, seed, generation, source(folder))) ??
                    said.replace(/^polyzonia: --lsystem \S+: /, ""),
                  source(folder),
                  table(folder),
                  folder,
                ),
              ),
        };
      const at2 = performance.now();
      const picture = answer.picture;
      const path = typeof picture.file === "string" ? picture.file : "";
      const png =
        NodePath.dirname(path) === out && path.endsWith(".png")
          ? await readRegularFile(path, MAX_PICTURE_BYTES)
          : null;
      if (!png || !png.subarray(0, 8).equals(PNG_SIGNATURE))
        return {
          status: "failed",
          command: shown,
          reason: `${path} is no picture of this render's.`,
        };
      timings.read = performance.now() - at2;
      const base = Array.isArray(picture.picture?.base_px) ? picture.picture.base_px : [];
      return {
        status: "rendered",
        command: shown,
        root,
        species,
        engine: stamp ?? "",
        timings,
        seconds: (performance.now() - began) / 1000,
        ...(warning ? { warning } : {}),
        picture: {
          asked: num(picture.asked),
          generation: num(picture.generation),
          seed: num(picture.seed),
          ticks: num(picture.ticks),
          alive: picture.alive === true,
          done: picture.done === true,
          bounds: {
            left: num(picture.bounds_cm?.left),
            right: num(picture.bounds_cm?.right),
            height: num(picture.bounds_cm?.height),
            depth: num(picture.bounds_cm?.depth),
          },
          segments: num(picture.segments),
          branches: num(picture.branches),
          leaves: num(picture.leaves),
          flowers: num(picture.flowers),
          fruit: num(picture.fruit),
          width: num(picture.picture?.width),
          height: num(picture.picture?.height),
          pxPerCm: num(picture.picture?.px_per_cm),
          baseX: num(base[0]),
          baseY: num(base[1]),
          image: `data:image/png;base64,${png.toString("base64")}`,
          ...(view && picture.view_cm
            ? {
                view: {
                  x: num(picture.view_cm.x),
                  y: num(picture.view_cm.y),
                  width: num(picture.view_cm.width),
                  height: num(picture.view_cm.height),
                },
              }
            : {}),
        },
      };
    } finally {
      await NodeFSP.rm(out, { recursive: true, force: true });
    }
  };

  return queued(root, async () => {
    const first = await attempt(false);
    if (first !== "build and retry") return first;
    builtClis.delete(root);
    const again = await attempt(true);
    // A growth that built first never asks to build again: this is for the types.
    return again === "build and retry"
      ? { status: "failed", command: "dev build release:cli", reason: "The CLI stayed too old." }
      : again;
  });
}

/**
 * Where in the text the engine's refusal of its table lies, as `./dev plant render` says it (the
 * tool maps the table's rows and fields back to the JSON): only when the engine refused one, so
 * never on the way to a picture.
 */
async function locatedFault(
  run: RunCommand,
  root: string,
  species: string,
  seed: number,
  generation: number,
  source: string,
): Promise<string | null> {
  const work = await plantFolder();
  if (!work) return null;
  const out = NodePath.join(work, `fault-${(folders += 1)}`);
  await NodeFSP.mkdir(out, { mode: 0o700 });
  try {
    const { result } = await runPython(
      run,
      [
        "dev",
        "plant",
        "render",
        species,
        "--lsystem",
        source,
        "--seed",
        String(seed),
        "--generation",
        String(generation),
        "--size",
        "16",
        "--no-build",
        "--out",
        NodePath.join(out, "fault.png"),
      ],
      root,
      { timeoutMs: FRAME_TIMEOUT_MS, env: { PZ_SCRATCH: out } },
      renders,
    );
    const line = result.stdout.trim().split("\n").at(-1) ?? "";
    const said = JSON.parse(line) as { ok?: unknown; error?: unknown };
    return said.ok === false && typeof said.error === "string" ? said.error : null;
  } catch {
    return null;
  } finally {
    await NodeFSP.rm(out, { recursive: true, force: true });
  }
}
