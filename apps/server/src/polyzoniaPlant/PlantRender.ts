// @effect-diagnostics nodeBuiltinImport:off -- reads a checkout's prefabs and runs its ./dev plant render, with execFile's timeout and output cap.
/**
 * Fork: the L-system view's server side. A data/lsystems file is grown by its checkout's own
 * `./dev plant render` (docs/PLANTS.md, "Rendering a plant"): the engine grows and draws the
 * view's text of it, a copy outside the checkout (`--lsystem`, no build), and this only reads the
 * result line and its pictures. The plants come from the checkout's prefabs.
 */
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import type {
  PolyzoniaLsystemInfo,
  PolyzoniaPlantPicture,
  PolyzoniaPlantRenderResult,
} from "@t3tools/contracts";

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
const RENDER_TIMEOUT_MS = 10 * 60_000;
/** Renders of several checkouts at once, apart from the mesh checks' turns. */
const renders = limiter(2);
/**
 * How long a stopped CLI build has to stop ninja and give up the checkout's build locks before its
 * group is killed: ./dev passes a stop on to ninja, which runs in a process group of its own.
 */
const BUILD_GRACE_MS = 60_000;
const MINUTES = RENDER_TIMEOUT_MS / 60_000;
/** The runner's word for a run its timeout stopped. */
const TOO_LONG = "stopped: it ran too long";
/**
 * A sweep's pictures' longer side, for the slider's drag: the tool's labelled sheet of them costs
 * with their pixels (Cecropia 0..60 on M5: 3.5 s at its 384, 1.2 s at this). The generation the
 * slider rests on is drawn again alone, sharp.
 */
const SWEEP_SIZE = 192;
/** A prefab is a few kB; a larger file is no prefab the scan reads. */
const MAX_PREFAB_BYTES = 1024 * 1024;
/** The engine draws at most 400 pictures a sweep. */
const MAX_PICTURES = 400;
/** A sweep's pictures together, under the socket's 100 MB message as base64: 400 at 384 px are about 8 MB. */
const MAX_PICTURE_BYTES = 32 * 1024 * 1024;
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

/** Every species whose prefab names an L-system: species → the L-system's name. */
async function prefabPlants(root: string): Promise<Map<string, string>> {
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
  if (engine && !engine.has(checkout.lsystem))
    return {
      status: "unavailable",
      reason: `${species[0] ?? checkout.lsystem} is not in the engine yet, so it cannot be grown here. Its rules can still be edited and saved.`,
    };
  if (!species.length)
    return { status: "unavailable", reason: "No prefab in data/prefabs grows this L-system." };
  // Hosts the engine grows too: the prefabs of its L-systems.
  const hosts = [...plants].flatMap(([name, lsystem]) =>
    !engine || engine.has(lsystem) ? [name] : [],
  );
  return { status: "ready", root: checkout.root, species, plants: hosts.toSorted() };
}

export interface RenderPlantOptions {
  readonly workspaceRoot: string;
  readonly species: string;
  readonly host?: string | undefined;
  readonly seed: number;
  readonly generations: number;
  /**
   * One generation alone, `size` pixels on its longer side and framed on itself, in place of the
   * sweep: the view's sharp picture of the generation shown. No build, as the sweep before it built.
   */
  readonly sharp?: { readonly generation: number; readonly size: number } | undefined;
  /** The L-system's text to grow, edits included. */
  readonly draft: string;
  readonly signal?: AbortSignal | undefined;
  readonly run?: RunCommand;
}

/**
 * The tool's answers when the checkout's CLI is older than the plant render or the L-system
 * install, or not built (an old one prints its usage for an unknown command). Matched whole, so
 * an error that quotes them (a rule's text) is not one.
 */
const CLI_TOO_OLD = [
  /^build\/polyzonia plant-render failed: usage: polyzonia /,
  /^build\/polyzonia plant-render failed: plant-render: unknown option --lsystem(?: \(|$)/,
  /^.+[\\/]build[\\/]\S+ is not built: run \.\/dev build release:cli first$/,
  /^build\/polyzonia (?:did not report the installed L-system look|rejected the L-system table format \(.*\)): run \.\/dev build release:cli once$/s,
];
const cliTooOld = (reason: string) => CLI_TOO_OLD.some((pattern) => pattern.test(reason));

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

/** A folder for one render outside every checkout, where the tool takes an edited copy. */
async function renderFolder(): Promise<string | null> {
  for (const base of [NodeOS.tmpdir(), "/tmp", NodeOS.homedir()]) {
    const real = await NodeFSP.realpath(base).catch(() => null);
    if (real && !(await inAnyCheckout(real)))
      return NodeFSP.mkdtemp(NodePath.join(real, "polycode-plant-"));
  }
  return null;
}

/** One render a checkout at a time: each may build it first. */
const checkoutQueues = new Map<string, Promise<unknown>>();

/**
 * Each checkout's CLI as last built here: its HEAD and the binary's file. A growth builds first
 * only when either changed (the build is 0.7 to 0.9 s when there is nothing to do, and waits out
 * a landing's build lock), and once more when the CLI answers that it is too old.
 */
const builtClis = new Map<string, string>();

async function cliStamp(root: string): Promise<string | null> {
  const head = await new Promise<string | null>((resolve) =>
    NodeChildProcess.execFile(
      "git",
      ["rev-parse", "HEAD"],
      { cwd: root, timeout: 5_000, windowsHide: true },
      (error, stdout) => resolve(error ? null : stdout.trim()),
    ),
  );
  if (!head) return null;
  const binary = await NodeFSP.lstat(NodePath.join(root, "build", "polyzonia")).catch(() => null);
  if (!binary?.isFile()) return null;
  return `${head} ${binary.ino} ${binary.size} ${binary.mtimeMs}`;
}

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

interface ResultPicture {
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
}

const num = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : 0);

/**
 * The result line: the last line of stdout, `{"dev":"plant","ok":…,"pictures":[…]}`, or a single
 * picture's, its fields in the line itself.
 */
export function parsePlantResult(
  stdout: string,
): { pictures: ResultPicture[]; buildSeconds: number; seconds: number } | string {
  const line = stdout.trim().split("\n").at(-1) ?? "";
  let result: {
    ok?: unknown;
    error?: unknown;
    pictures?: unknown;
    picture?: unknown;
    build_s?: unknown;
    s?: unknown;
  };
  try {
    result = JSON.parse(line) as typeof result;
  } catch {
    return "its result line is not JSON";
  }
  if (result.ok !== true)
    return typeof result.error === "string" ? result.error : "its result line is not ok";
  const pictures = Array.isArray(result.pictures)
    ? (result.pictures as ResultPicture[])
    : typeof result.picture === "object" && result.picture !== null
      ? [result as ResultPicture]
      : null;
  if (!pictures) return "its result line has no pictures";
  return {
    pictures,
    buildSeconds: num(result.build_s),
    seconds: num(result.s),
  };
}

export async function renderPolyzoniaPlant(
  file: string,
  options: RenderPlantOptions,
): Promise<PolyzoniaPlantRenderResult> {
  const info = await polyzoniaLsystemInfo(file, options.workspaceRoot);
  if (info.status !== "ready") return info;
  const { species, host, seed, generations, sharp, draft, signal, run = runCommand } = options;
  if (!info.species.includes(species))
    return { status: "unavailable", reason: `${species} does not grow this L-system.` };
  if (host !== undefined && !info.plants.includes(host))
    return { status: "unavailable", reason: `${host} is no plant of this checkout.` };
  const root = info.root;
  // A CLI answering that it is too old, unbuilt here since its stamp changed, is built and asked
  // again, once.
  const attempt = async (
    forceBuild: boolean,
  ): Promise<PolyzoniaPlantRenderResult | "build and retry"> => {
    // A request abandoned while it waited its turn runs nothing.
    if (signal?.aborted) return { status: "unavailable", reason: "The growth was stopped." };
    // The pictures and the tool's own work go to a folder of this render's, outside the checkout.
    const folder = await renderFolder();
    if (!folder)
      return {
        status: "unavailable",
        reason: "No temporary folder outside a checkout to grow in.",
      };
    try {
      const out = NodePath.join(folder, sharp ? `${species}.png` : `${species}.sheet.png`);
      // The copy outside every checkout, so the engine takes its rules without a build. A plain
      // name: the tool names nothing after it with --out given.
      const copy = NodePath.join(folder, "draft.json");
      await NodeFSP.writeFile(copy, draft, { mode: 0o600, flag: "wx" });
      const args = [
        "dev",
        "plant",
        "render",
        species,
        "--lsystem",
        copy,
        "--seed",
        String(seed),
        ...(sharp
          ? ["--generation", String(sharp.generation), "--size", String(sharp.size)]
          : ["--generations", `0..${generations}`, "--size", String(SWEEP_SIZE)]),
        ...(host !== undefined ? ["--host", host] : []),
        "--out",
        out,
      ];
      const env = { PZ_SCRATCH: folder };
      // One deadline for the build and the growth together, each run's time what is left of it
      // once it has its turn (renders of other checkouts may hold both). A build still waiting
      // for its turn when its growth is replaced runs not at all.
      const deadline = performance.now() + RENDER_TIMEOUT_MS;
      const inTime: RunCommand = (command, runArgs, cwd, runOptions) => {
        const left = deadline - performance.now();
        if (left < 1000)
          return Promise.resolve({
            code: null,
            stdout: "",
            stderr: "",
            error: { killed: true, message: TOO_LONG },
          });
        if (signal?.aborted)
          return Promise.resolve({
            code: null,
            stdout: "",
            stderr: "",
            error: { killed: true, message: "stopped: the request was abandoned" },
          });
        return run(command, runArgs, cwd, { ...runOptions, timeoutMs: left });
      };
      // As run from the checkout, the render's own files by their names.
      const shownArgs = args.map((arg) =>
        arg === copy || arg === out ? NodePath.basename(arg) : arg,
      );
      // The checkout's CLI first, however old it is, unless it was built here at this HEAD. A
      // build that fails leaves the last one to grow with, and says so. A replaced growth lets its
      // build end by itself: one stopped part way can leave ninja holding the checkout's build
      // lock, and the next growth of the checkout waits its turn behind it anyway.
      let notBuilt: string | null = null;
      let buildSeconds = 0;
      let buildShown = "";
      const stamp = await cliStamp(root);
      const building = forceBuild || stamp === null || builtClis.get(root) !== stamp;
      if (building) {
        builtClis.delete(root);
        const began = performance.now();
        const build = await runPython(
          inTime,
          ["dev", "build", "release:cli"],
          root,
          { graceMs: BUILD_GRACE_MS, env },
          renders,
        );
        buildSeconds = (performance.now() - began) / 1000;
        buildShown = `${build.command} dev build release:cli`;
        if (build.result.error?.code === "ENOENT")
          return { status: "unavailable", reason: `${build.command} could not start (not found).` };
        if (signal?.aborted) return { status: "unavailable", reason: "The growth was stopped." };
        const buildNeeds = devNeedsPython(build.result);
        if (buildNeeds) return { status: "unavailable", reason: buildNeeds };
        notBuilt = buildFault(build.result);
        if (!notBuilt) {
          const built = await cliStamp(root);
          if (built) builtClis.set(root, built);
        }
        if (deadline - performance.now() < 1000)
          return {
            status: "failed",
            command: buildShown,
            reason:
              notBuilt && build.result.error?.message !== TOO_LONG
                ? `The checkout's CLI did not build in ${MINUTES} minutes: ${notBuilt}`
                : `The checkout's CLI did not build in ${MINUTES} minutes.`,
          };
      }
      // The CLI that grows it, so the view lays a sharp picture only over a sweep of the same.
      const engine = (await cliStamp(root)) ?? "";
      // A growth that fails after a failed build may be the old CLI's answer: both are said.
      const withBuildFault = (reason: string) =>
        notBuilt
          ? `${reason}\nThe checkout's CLI did not build, so its last build answered that: ${notBuilt}`
          : reason;
      const { command, result } = await runPython(inTime, args, root, { signal, env }, renders);
      const commandShown = [command, ...shownArgs].join(" ");
      if (result.error) {
        if (result.error.code === "ENOENT")
          return { status: "unavailable", reason: `${command} could not start (not found).` };
        if (signal?.aborted)
          return { status: "failed", command: commandShown, reason: "The growth was stopped." };
        return {
          status: "failed",
          command: commandShown,
          reason: withBuildFault(
            result.error.message === TOO_LONG
              ? `It did not finish in ${MINUTES} minutes, its CLI's build included.`
              : result.error.message,
          ),
        };
      }
      const needs = devNeedsPython(result);
      if (needs) return { status: "unavailable", reason: needs };
      const parsed = parsePlantResult(result.stdout);
      if (typeof parsed === "string") {
        // The tool names the copy by its path: the user knows it as their file, edited.
        const named = (text: string) =>
          text.replaceAll(copy, `${NodePath.basename(file)} (as edited)`);
        if (cliTooOld(parsed) && !building) return "build and retry";
        if (cliTooOld(parsed))
          return notBuilt
            ? {
                status: "failed",
                command: buildShown,
                reason: `The checkout's CLI is too old to grow plants, and it did not build: ${notBuilt}`,
              }
            : {
                status: "failed",
                command: commandShown,
                reason:
                  "The checkout's CLI is too old to grow plants. Run ./dev build release:cli in the checkout.",
              };
        const more = result.stderr.trim() && !result.stderr.includes(parsed);
        return {
          status: "failed",
          command: commandShown,
          reason: withBuildFault(
            brief(named(`${parsed}.${more ? `\n${tail(result.stderr)}` : ""}`)),
          ),
        };
      }
      if (parsed.pictures.length > (sharp ? 1 : MAX_PICTURES))
        return {
          status: "failed",
          command: commandShown,
          reason: "It drew more pictures than asked.",
        };
      const pictures: PolyzoniaPlantPicture[] = [];
      // Only this render's own pictures are read back: regular PNG files in the sheet's folder.
      const own = NodePath.join(folder, `${species}.sheet.pictures`);
      const ours = (path: string) =>
        sharp ? path === out : NodePath.dirname(path) === own && path.endsWith(".png");
      let bytes = 0;
      for (const picture of parsed.pictures) {
        const path = typeof picture.file === "string" ? picture.file : "";
        const png = ours(path) ? await readRegularFile(path, MAX_PICTURE_BYTES - bytes) : null;
        if (!png || !png.subarray(0, 8).equals(PNG_SIGNATURE))
          return {
            status: "failed",
            command: commandShown,
            reason: `${path} is no picture of this render's (its own PNG files, 32 MB in all).`,
          };
        bytes += png.length;
        pictures.push({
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
          baseX: num(Array.isArray(picture.picture?.base_px) ? picture.picture.base_px[0] : 0),
          baseY: num(Array.isArray(picture.picture?.base_px) ? picture.picture.base_px[1] : 0),
          image: `data:image/png;base64,${png.toString("base64")}`,
        });
      }
      return {
        status: "rendered",
        command: commandShown,
        root,
        species,
        engine,
        buildSeconds: buildSeconds + parsed.buildSeconds,
        seconds: buildSeconds + parsed.seconds,
        ...(notBuilt
          ? {
              warning: `The checkout's CLI did not build, so its last build grew this: ${notBuilt}`,
            }
          : {}),
        pictures,
      };
    } finally {
      await NodeFSP.rm(folder, { recursive: true, force: true });
    }
  };
  return queued(root, async () => {
    const first = await attempt(false);
    if (first !== "build and retry") return first;
    const again = await attempt(true);
    // A growth that built first never asks to build again: this is for the types.
    return again === "build and retry"
      ? { status: "failed", command: "dev build release:cli", reason: "The CLI stayed too old." }
      : again;
  });
}
