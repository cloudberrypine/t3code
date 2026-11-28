// @effect-diagnostics nodeBuiltinImport:off -- reads a checkout's prefabs and runs its ./dev plant render, with execFile's timeout and output cap.
/**
 * Fork: the L-system view's server side. A data/lsystems file is grown by its checkout's own
 * `./dev plant render` (docs/PLANTS.md, "Rendering a plant"): the engine grows and draws it, this
 * only reads the result line and its pictures. The plants come from the checkout's prefabs.
 */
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
  runCommand,
  runPython,
  tail,
  type RunCommand,
} from "../polyzoniaMesh/MeshValidator.ts";

/** A first build of a checkout's CLI takes minutes; an edit's about 3 s. */
const RENDER_TIMEOUT_MS = 10 * 60_000;

type Checkout = { readonly root: string; readonly lsystem: string };
type Unavailable = { readonly status: "unavailable"; readonly reason: string };

/** The name the tool converts an L-system under: lsystems/ and .json dropped, a folder's / as _. */
export function lsystemAssetName(filePath: string): string {
  let path = filePath.replaceAll("\\", "/");
  if (path.startsWith("lsystems/")) path = path.slice("lsystems/".length);
  if (path.endsWith(".json")) path = path.slice(0, -".json".length);
  return path.replaceAll("/", "_");
}

/** The checkout (the nearest folder above with `dev` and `data/lsystems`) whose L-system `file` is. */
async function checkoutOf(file: string, workspaceRoot: string): Promise<Checkout | Unavailable> {
  const real = await NodeFSP.realpath(file).catch(() => null);
  if (!real) return { status: "unavailable", reason: "The file is not on disk." };
  // A link inside the workspace to a file elsewhere would build and run that other checkout.
  const workspace = await NodeFSP.realpath(workspaceRoot).catch(() => null);
  if (!workspace || !inside(workspace, real))
    return { status: "unavailable", reason: "The file links outside the workspace." };
  for (let dir = NodePath.dirname(real); ;) {
    const lsystems = NodePath.join(dir, "data", "lsystems");
    if ((await exists(NodePath.join(dir, "dev"))) && (await exists(lsystems))) {
      if (!inside(lsystems, real))
        return {
          status: "unavailable",
          reason: "The file is not in the checkout's data/lsystems.",
        };
      const relative = NodePath.relative(lsystems, real).split(NodePath.sep).join("/");
      return { root: dir, lsystem: lsystemAssetName(relative) };
    }
    const parent = NodePath.dirname(dir);
    if (parent === dir)
      return { status: "unavailable", reason: "The file is not in a polyzonia-rewrite checkout." };
    dir = parent;
  }
}

/** Every species whose prefab names an L-system: species → the L-system's name. */
async function prefabPlants(root: string): Promise<Map<string, string>> {
  const folder = NodePath.join(root, "data", "prefabs");
  const names = (await NodeFSP.readdir(folder, { recursive: true }).catch(() => [])) as string[];
  const plants = new Map<string, string>();
  for (const name of names.filter((item) => item.endsWith(".json")).toSorted()) {
    const text = await NodeFSP.readFile(NodePath.join(folder, name), "utf8").catch(() => null);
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

export async function polyzoniaLsystemInfo(
  file: string,
  workspaceRoot: string,
): Promise<PolyzoniaLsystemInfo> {
  const checkout = await checkoutOf(file, workspaceRoot);
  if ("status" in checkout) return checkout;
  if (!(await exists(NodePath.join(checkout.root, "tools", "plant", "cli.py"))))
    return { status: "unavailable", reason: "This checkout has no ./dev plant render yet." };
  const plants = await prefabPlants(checkout.root);
  const species = [...plants].flatMap(([name, lsystem]) =>
    lsystem === checkout.lsystem ? [name] : [],
  );
  if (!species.length)
    return { status: "unavailable", reason: "No prefab in data/prefabs grows this L-system." };
  return {
    status: "ready",
    root: checkout.root,
    species: species.toSorted(),
    plants: [...plants.keys()].toSorted(),
  };
}

export interface RenderPlantOptions {
  readonly workspaceRoot: string;
  readonly species: string;
  readonly host?: string | undefined;
  readonly seed: number;
  readonly generations: number;
  readonly signal?: AbortSignal | undefined;
  readonly run?: RunCommand;
}

/** One render a checkout at a time: each builds it first. */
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
  readonly picture?: { width?: unknown; height?: unknown };
}

const num = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : 0);

/** The result line: the last line of stdout, `{"dev":"plant","ok":…,"pictures":[…]}`. */
export function parsePlantResult(
  stdout: string,
): { pictures: ResultPicture[]; buildSeconds: number; seconds: number } | string {
  const line = stdout.trim().split("\n").at(-1) ?? "";
  let result: {
    ok?: unknown;
    error?: unknown;
    pictures?: unknown;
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
  if (!Array.isArray(result.pictures)) return "its result line has no pictures";
  return {
    pictures: result.pictures as ResultPicture[],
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
  const { species, host, seed, generations, signal, run = runCommand } = options;
  if (!info.species.includes(species))
    return { status: "unavailable", reason: `${species} does not grow this L-system.` };
  if (host !== undefined && !info.plants.includes(host))
    return { status: "unavailable", reason: `${host} is no plant of this checkout.` };
  const root = info.root;
  return queued(root, async () => {
    // The pictures and the tool's own work go to a folder of this render's, outside the checkout.
    const folder = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "polycode-plant-"));
    try {
      const out = NodePath.join(folder, `${species}.sheet.png`);
      const args = [
        "dev",
        "plant",
        "render",
        species,
        "--seed",
        String(seed),
        "--generations",
        `0..${generations}`,
        ...(host !== undefined ? ["--host", host] : []),
        "--out",
        out,
      ];
      const { command, result } = await runPython(run, args, root, {
        signal,
        timeoutMs: RENDER_TIMEOUT_MS,
        env: { PZ_SCRATCH: folder },
      });
      const shown = [command, ...args.slice(0, -1), NodePath.basename(out)].join(" ");
      if (result.error) {
        if (result.error.code === "ENOENT")
          return { status: "unavailable", reason: `${command} could not start (not found).` };
        return {
          status: "failed",
          command: shown,
          reason: result.error.killed
            ? `It did not finish in ${RENDER_TIMEOUT_MS / 60_000} minutes.`
            : result.error.message,
        };
      }
      const needs = devNeedsPython(result);
      if (needs) return { status: "unavailable", reason: needs };
      const parsed = parsePlantResult(result.stdout);
      if (typeof parsed === "string")
        return {
          status: "failed",
          command: shown,
          reason: `${parsed}.${result.stderr.trim() ? `\n${tail(result.stderr)}` : ""}`,
        };
      const pictures: PolyzoniaPlantPicture[] = [];
      for (const picture of parsed.pictures) {
        const path = typeof picture.file === "string" ? picture.file : "";
        // Only this render's own pictures are read back.
        const real = await NodeFSP.realpath(path).catch(() => null);
        const own = await NodeFSP.realpath(folder);
        if (!real || !inside(own, real))
          return { status: "failed", command: shown, reason: `${path} is not this render's.` };
        const png = await NodeFSP.readFile(real);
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
          image: `data:image/png;base64,${png.toString("base64")}`,
        });
      }
      return {
        status: "rendered",
        command: shown,
        root,
        species,
        buildSeconds: parsed.buildSeconds,
        seconds: parsed.seconds,
        pictures,
      };
    } finally {
      await NodeFSP.rm(folder, { recursive: true, force: true });
    }
  });
}
