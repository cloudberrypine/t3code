/**
 * Polyzonia: the L-system view. A data/lsystems file grown by its checkout's engine (`./dev plant
 * render --lsystem`, no build) as shown, unsaved edits included: a small picture a generation for
 * the slider, the one it rests on drawn again alone at the panel's size. The rules edit in place.
 */
import { useGT } from "gt-react";
import type { PolyzoniaPlantPicture } from "@t3tools/contracts";
import { useEffect, useRef, useState } from "react";
import { withLsystemRules } from "@t3tools/client-runtime/polyzonia-lsystem";

import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";

import {
  expectedOnDisk,
  isDirty,
  keepEditing,
  reloadFromDisk,
  saveRefused,
  savedEdit,
  showEdit,
  textToSave,
} from "./editSession";
import type { LsystemInfo, PlantGrowth, PlantGrowthRequest } from "./lsystemFileActions";
import { useLsystemEditSession } from "./lsystemEditSession";
import { MeshConflictBanner } from "./MeshEditControls";
import type { MeshSaveOutcome } from "./meshFileActions";
import { fitPicture, overlayRect, panelSize, sharpSize } from "./plantPicture";
import { observeResize } from "~/lib/observeResize";

/** What the file preview hands the L-system view so it can edit, save and grow the file. */
export interface LsystemEditorBinding {
  readonly sessionKey: string;
  readonly path: string;
  /** The file's text as the file view last read it. */
  readonly contents: string;
  readonly canSave: boolean;
  /** Writes the file, only while it still holds `expected`. */
  readonly save: (contents: string, expected: string) => Promise<MeshSaveOutcome>;
  /** The plants that grow the file, from its checkout. */
  readonly info: () => Promise<LsystemInfo>;
  /** Grows `request.draft`, the file's text with the view's edits, by its checkout's engine. */
  readonly grow: (request: PlantGrowthRequest, signal: AbortSignal) => Promise<PlantGrowth>;
  /**
   * Draws one generation of a grown sweep alone (`request.sharp`), as sharp as the panel shows
   * it. Without it the view shows the sweep's small pictures only.
   */
  readonly sharpen?: (request: PlantGrowthRequest, signal: AbortSignal) => Promise<PlantGrowth>;
  readonly onDirtyChange?: (dirty: boolean) => void;
}

/** The generations a first growth shows when the file names no limit. */
const DEFAULT_GENERATIONS = 30;
/** The engine draws at most 400 pictures a sweep: generations 0 to 399. */
const MAX_GENERATIONS = 399;
const NO_HOST = "";
/** How long the slider rests before its generation is drawn sharp. */
const SHARPEN_AFTER_MS = 250;

/** What the toolbar picks: everything a growth asks but the text. */
type GrowthSettings = Omit<PlantGrowthRequest, "draft">;

/**
 * The pictures a slider steps through: one a generation. A plant starts at its initial
 * generation, so the generations asked before it show that one again and are left out.
 */
function distinctGenerations<T extends { readonly asked: number; readonly generation: number }>(
  pictures: readonly T[],
): readonly T[] {
  const reached = pictures.filter((picture) => picture.generation <= picture.asked);
  return reached.length || !pictures.length ? reached : pictures.slice(-1);
}

const wholeNumber = (text: string, max: number) => {
  if (!/^\d{1,10}$/.test(text.trim())) return null;
  const value = Number(text);
  return value <= max ? value : null;
};

export function LsystemPreview({ editor }: { editor: LsystemEditorBinding }) {
  const gt = useGT();
  const { state, update } = useLsystemEditSession(editor.sessionKey, editor.path, editor.contents);
  const [info, setInfo] = useState<LsystemInfo | null>(null);
  const [species, setSpecies] = useState<string | null>(null);
  const [host, setHost] = useState(NO_HOST);
  const base = state?.base;
  const [seedText, setSeedText] = useState(() =>
    String(base?.previewSeed && base.previewSeed > 0 ? base.previewSeed : 1),
  );
  const [generationsText, setGenerationsText] = useState(() =>
    String(
      base?.maxGeneration && base.maxGeneration > 0 ? base.maxGeneration : DEFAULT_GENERATIONS,
    ),
  );
  // A growth asked for the text shown then (`params.draft`); a newer one replaces it. `target` is
  // the generation the slider is on, drawn alone and sharp first.
  const [request, setRequest] = useState<{
    readonly id: number;
    readonly params: PlantGrowthRequest;
    readonly target: number;
  } | null>(null);
  const [growth, setGrowth] = useState<{
    readonly id: number;
    readonly params: PlantGrowthRequest;
    readonly draft: string;
    readonly result: PlantGrowth;
  } | null>(null);
  // The panel's room for the picture, CSS pixels, and the sharp picture of a sweep's generation.
  const [area, setArea] = useState<{ width: number; height: number } | null>(null);
  const [sharp, setSharp] = useState<{
    readonly key: string;
    readonly size: number;
    /** The CLI that drew it: laid only over a sweep of the same. */
    readonly engine: string;
    readonly picture: PolyzoniaPlantPicture;
  } | null>(null);
  // The display's pixels a CSS pixel, followed as the window moves to another display.
  const [ratio, setRatio] = useState(() => globalThis.devicePixelRatio || 1);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the display's pixel ratio lives outside React; a media query says when it changes.
  useEffect(() => {
    const query = globalThis.matchMedia?.(`(resolution: ${ratio}dppx)`);
    if (!query) return;
    const changed = () => setRatio(globalThis.devicePixelRatio || 1);
    query.addEventListener("change", changed);
    return () => query.removeEventListener("change", changed);
  }, [ratio]);
  const areaElement = useRef<HTMLDivElement | null>(null);
  const areaRef = (element: HTMLDivElement | null) => {
    areaElement.current = element;
    return element
      ? observeResize(element, ([entry]) => {
          if (!entry) return;
          const { width, height } = entry.contentRect;
          // The same size again changes nothing, so a ref attached anew settles at once.
          setArea((last) =>
            last?.width === width && last.height === height ? last : { width, height },
          );
        })
      : undefined;
  };
  // The file's text as last read or saved when the view last looked: a new one regrows.
  const [followed, setFollowed] = useState<string | null>(null);
  // The generation asked for the picture picked on the slider, kept as growths replace the sweep.
  const [shown, setShown] = useState<number | null>(null);
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState<{ text: string; error: boolean } | null>(null);
  const dirty = state !== null && isDirty(state);
  const { onDirtyChange } = editor;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the file tab's unsaved marker lives in the parent panel's state, outside this view; the parent ignores a repeat.
  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);

  const { info: readInfo, grow } = editor;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the plants come from the server, once a file.
  useEffect(() => {
    let live = true;
    // Once a file, keyed by it: a new binding for the same file asks nothing again.
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- keyed by the file, not by the binding's identity.
    void readInfo().then((result) => {
      if (live) setInfo(result);
    });
    return () => {
      live = false;
    };
  }, [editor.sessionKey]);

  const ready = info?.status === "ready" ? info : null;
  const plant = species !== null && ready?.species.includes(species) ? species : ready?.species[0];
  const seed = wholeNumber(seedText, 2 ** 31 - 1);
  const generations = wholeNumber(generationsText, MAX_GENERATIONS);
  const params: GrowthSettings | null =
    plant !== undefined && seed !== null && generations !== null
      ? { species: plant, seed, generations, ...(host !== NO_HOST ? { host } : {}) }
      : null;
  // The text as shown: the file with the edits written in, as a save would write it.
  const draft = state && (textToSave(state) ?? state.source.text);
  const ask = (next: GrowthSettings | null) => {
    if (draft === null || !next) return;
    const preview = state?.base.previewGeneration ?? null;
    const target = Math.min(
      shown ?? (preview !== null && preview > 0 ? preview : next.generations),
      next.generations,
    );
    setRequest({ id: (request?.id ?? 0) + 1, params: { ...next, draft }, target });
  };
  const growing = request !== null && growth?.id !== request.id;
  // The file changed (opened, saved, or an agent's edit taken in): grow it when the view shows
  // it as it is, unless that text is growing or grown already (a save of what was grown). Edits
  // typed since grow only when asked.
  if (state && params && followed !== state.source.text) {
    setFollowed(state.source.text);
    const grown = growth?.result.status === "rendered" ? growth.draft : null;
    const inFlight = growing ? request.params.draft : null;
    if (draft === state.source.text && draft !== grown && draft !== inFlight) ask(params);
  }

  const { sharpen } = editor;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a growth is a server call; its answer arrives after this render.
  useEffect(() => {
    if (!request) return;
    // A newer request, another file or a closed view stops this growth, on the server too.
    const abandoned = new AbortController();
    // The generation the slider is on first, alone at the panel's device pixels (its padding,
    // p-2, left out), then the sweep behind it, small, for the slider's drag.
    const element = areaElement.current;
    const size = element
      ? panelSize(
          { width: element.clientWidth - 16, height: element.clientHeight - 16 },
          globalThis.devicePixelRatio || 1,
        )
      : null;
    const growAll = async () => {
      if (sharpen && size !== null) {
        const sharpRequest = { ...request.params, sharp: { generation: request.target, size } };
        const answer = await sharpen(sharpRequest, abandoned.signal).catch(() => null);
        if (abandoned.signal.aborted) return;
        const one = answer?.status === "rendered" ? answer.pictures[0] : undefined;
        if (one && answer?.status === "rendered")
          setSharp({
            key: `${request.id}:${request.target}`,
            size,
            engine: answer.engine,
            picture: one,
          });
      }
      const result = await grow(request.params, abandoned.signal).catch(
        (cause: unknown): PlantGrowth => ({ status: "error", reason: String(cause) }),
      );
      if (!abandoned.signal.aborted)
        setGrowth({ id: request.id, params: request.params, draft: request.params.draft, result });
    };
    void growAll();
    return () => abandoned.abort();
    // One call a request: a new binding must not grow the same request again.
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- keyed by the request, not by the binding's identity.
  }, [request]);

  const result = growth?.result;
  const pictures = distinctGenerations(result?.status === "rendered" ? result.pictures : []);
  // First the file's preview generation, else the last one grown.
  const preview = state?.base.previewGeneration ?? null;
  const opening =
    preview !== null && preview > 0
      ? pictures.findIndex((item) => item.asked >= preview)
      : pictures.length - 1;
  const picked = shown === null ? -1 : pictures.findIndex((item) => item.asked >= shown);
  const index =
    shown !== null
      ? picked < 0
        ? pictures.length - 1
        : picked
      : opening < 0
        ? pictures.length - 1
        : opening;
  const picture = index >= 0 ? pictures[index] : undefined;
  const fit = picture && area ? fitPicture(area, picture) : null;
  // The generation shown, drawn alone at the panel's device pixels once the slider rests.
  const sharpKey = growth && picture ? `${growth.id}:${picture.asked}` : null;
  const sweepEngine = result?.status === "rendered" ? result.engine : null;
  const wantSize =
    picture && fit && !growing && editor.sharpen ? sharpSize(picture, fit, ratio) : null;
  const sharpFits = sharp?.key === sharpKey && sharp.engine === sweepEngine;
  const needSharp =
    sharpKey !== null && wantSize !== null && !(sharpFits && sharp.size >= wantSize);
  const sharpShown = sharp && sharpFits && picture ? sharp.picture : null;
  const sharpRect = sharpShown && picture ? overlayRect(picture, sharpShown) : null;
  // While the sweep grows, the slider's generation drawn alone first, framed on itself.
  const first = growing && sharp?.key === `${request.id}:${request.target}` ? sharp.picture : null;
  const firstFit = first && area ? fitPicture(area, first) : null;
  const label = first ?? picture;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the sharp picture is a server call; its answer arrives after this render.
  useEffect(() => {
    if (!needSharp || !growth || !picture || wantSize === null || !sharpen) return;
    const abandoned = new AbortController();
    const key = sharpKey;
    const request: PlantGrowthRequest = {
      ...growth.params,
      sharp: { generation: picture.asked, size: wantSize },
    };
    const timer = setTimeout(() => {
      void sharpen(request, abandoned.signal)
        .catch((): PlantGrowth => ({ status: "error", reason: "" }))
        .then((answer) => {
          const one = answer.status === "rendered" ? answer.pictures[0] : undefined;
          if (abandoned.signal.aborted || !one || answer.status !== "rendered") return;
          setSharp({ key, size: wantSize, engine: answer.engine, picture: one });
          // The CLI changed since the sweep (a build of the checkout's): grow it again.
          if (answer.engine !== sweepEngine)
            setRequest((last) => ({
              id: (last?.id ?? 0) + 1,
              params: growth.params,
              target: picture.asked,
            }));
        });
    }, SHARPEN_AFTER_MS);
    return () => {
      clearTimeout(timer);
      abandoned.abort();
    };
    // One call a resting generation and size, not a call a render.
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- keyed by the generation shown and the size it needs.
  }, [needSharp, sharpKey, wantSize, sweepEngine]);

  if (!state) return null;

  const save = async () => {
    if (saving || state.conflict !== null || !editor.canSave) return;
    const text = textToSave(state);
    const snapshot = state.current;
    if (text === null) return;
    setSaving(true);
    setStatus(null);
    const outcome = await editor
      .save(text, expectedOnDisk(state))
      .catch((cause: unknown): MeshSaveOutcome => ({ status: "error", message: String(cause) }));
    setSaving(false);
    if (outcome.status === "error") {
      setStatus({ text: gt("Could not save: {error}", { error: outcome.message }), error: true });
      return;
    }
    if (outcome.status === "changed") {
      update((latest) => saveRefused(latest, outcome.contents));
      setStatus({ text: gt("Not saved: the file changed on disk"), error: true });
      return;
    }
    // The saved text differs from the one grown, so the view grows it again.
    update((latest) => savedEdit(latest, text, snapshot));
    setStatus({ text: gt("Saved", { $context: "the L-system file was written" }), error: false });
  };

  const keyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
      event.preventDefault();
      event.stopPropagation();
      void save();
    }
    // Grows the rules as typed, from the rules too.
    if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
      event.preventDefault();
      ask(params);
    }
  };
  const growOnEnter = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter") ask(params);
  };

  const canSave = editor.canSave && state.conflict === null && dirty && !saving;
  const growthNote =
    info === null
      ? gt("Finding the plants that grow this L-system…")
      : info.status !== "ready"
        ? gt("Not grown: {reason}", { reason: info.reason })
        : result?.status === "unavailable" || result?.status === "error"
          ? gt("Not grown: {reason}", { reason: result.reason })
          : result?.status === "failed"
            ? gt("The growth failed ({command}): {reason}", {
                command: result.command,
                reason: result.reason,
              })
            : null;
  // Whether the picture shows the rules as they are now.
  const editsNote =
    growth === null
      ? null
      : (first && request ? request.params.draft : growth.draft) !== draft
        ? growing && request.params.draft === draft
          ? gt("The picture is of an older text. Your latest edits are growing.")
          : gt("Your latest edits are not grown yet. Grow shows them.")
        : dirty
          ? gt("Grown from your unsaved edits.")
          : null;
  const shownStatus = status?.error
    ? status
    : dirty && !saving
      ? { text: gt("Unsaved edits"), error: false }
      : status;

  return (
    // The shortcuts reach it from its fields and buttons; it is no control itself.
    <div className="flex min-h-0 flex-1 flex-col" onKeyDown={keyDown}>
      <div className="flex flex-wrap items-center gap-2 border-b border-border/60 px-3 py-1.5 text-xs">
        {ready && ready.species.length > 1 ? (
          <Select
            value={plant ?? ""}
            onValueChange={(value) => {
              setSpecies(String(value));
              if (params) ask({ ...params, species: String(value) });
            }}
          >
            <SelectTrigger aria-label={gt("Plant")} size="compact" className="w-auto">
              <SelectValue>{plant}</SelectValue>
            </SelectTrigger>
            <SelectPopup alignItemWithTrigger={false}>
              {ready.species.map((name) => (
                <SelectItem key={name} value={name}>
                  {name}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        ) : (
          <span className="font-medium">{plant ?? editor.path.split(/[\\/]/).at(-1)}</span>
        )}
        {ready && (
          <Select
            value={host}
            onValueChange={(value) => {
              const next = String(value);
              setHost(next);
              if (!params) return;
              const { host: _host, ...rest } = params;
              ask(next === NO_HOST ? rest : { ...rest, host: next });
            }}
          >
            <SelectTrigger aria-label={gt("Host plant")} size="compact" className="w-auto">
              <SelectValue>
                {host === NO_HOST ? gt("No host", { $context: "a vine grown alone" }) : host}
              </SelectValue>
            </SelectTrigger>
            <SelectPopup alignItemWithTrigger={false}>
              <SelectItem value={NO_HOST}>
                {gt("No host", { $context: "a vine grown alone" })}
              </SelectItem>
              {ready.plants.map((name) => (
                <SelectItem key={name} value={name}>
                  {name}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        )}
        <label className="flex items-center gap-1">
          {gt("Seed", { $context: "the world's seed the plant grows from" })}
          <Input
            size="sm"
            className="w-24"
            inputMode="numeric"
            aria-invalid={seed === null}
            value={seedText}
            onChange={(event) => setSeedText(event.target.value)}
            onKeyDown={growOnEnter}
          />
        </label>
        <label className="flex items-center gap-1">
          {gt("Generations", { $context: "how many generations to grow" })}
          <Input
            size="sm"
            className="w-16"
            inputMode="numeric"
            aria-invalid={generations === null}
            value={generationsText}
            onChange={(event) => setGenerationsText(event.target.value)}
            onKeyDown={growOnEnter}
          />
        </label>
        <Button size="sm" variant="outline" disabled={!params} onClick={() => ask(params)}>
          {growing
            ? gt("Growing…")
            : gt("Grow", { $context: "verb, grows the plant with the engine" })}
        </Button>
        {result?.status === "rendered" && !growing && (
          <span className="ml-auto text-2xs text-muted-foreground">
            {gt("Grown in {seconds} s (build {build} s)", {
              seconds: result.seconds.toFixed(1),
              build: result.buildSeconds.toFixed(1),
            })}
          </span>
        )}
      </div>
      {state.conflict !== null && (
        <MeshConflictBanner
          onReload={() => update((latest) => reloadFromDisk(latest, editor.path))}
          onKeep={() => update(keepEditing)}
        />
      )}
      <div
        ref={areaRef}
        className="relative flex min-h-40 flex-1 items-center justify-center overflow-hidden bg-muted/30 p-2"
      >
        {first && firstFit ? (
          <div
            className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2"
            style={{ width: firstFit.width, height: firstFit.height }}
          >
            <img
              src={first.image}
              alt={gt("{plant} at generation {generation}", {
                plant: request?.params.species ?? "",
                generation: first.generation,
              })}
              data-sharp=""
              className="absolute inset-0 size-full"
            />
          </div>
        ) : picture && fit ? (
          // As large as the panel holds it, out of the layout so it never sizes the panel.
          <div
            className={`absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 ${growing ? "opacity-60" : ""}`}
            style={{ width: fit.width, height: fit.height }}
          >
            <img
              src={picture.image}
              alt={gt("{plant} at generation {generation}", {
                plant: result?.status === "rendered" ? result.species : "",
                generation: picture.generation,
              })}
              className="absolute inset-0 size-full"
            />
            {sharpShown && sharpRect && (
              <img
                src={sharpShown.image}
                alt=""
                aria-hidden
                data-sharp=""
                className="absolute max-w-none"
                style={sharpRect}
              />
            )}
          </div>
        ) : picture ? (
          <img
            src={picture.image}
            alt={gt("{plant} at generation {generation}", {
              plant: result?.status === "rendered" ? result.species : "",
              generation: picture.generation,
            })}
            className={`max-h-full max-w-full object-contain ${growing ? "opacity-60" : ""}`}
          />
        ) : (
          <span className="px-6 text-center text-xs text-muted-foreground">
            {growthNote ?? (growing ? gt("Growing with the engine…") : null)}
          </span>
        )}
      </div>
      {label && editsNote && !growthNote && (
        <div className="shrink-0 border-t border-border/60 px-3 py-1.5 text-2xs text-muted-foreground">
          {editsNote}
        </div>
      )}
      {picture && result?.status === "rendered" && result.warning && (
        <div className="shrink-0 whitespace-pre-wrap border-t border-border/60 px-3 py-1.5 text-2xs text-warning">
          {result.warning}
        </div>
      )}
      {picture && growthNote && (
        <div className="shrink-0 whitespace-pre-wrap border-t border-border/60 px-3 py-1.5 text-2xs text-warning">
          {growthNote}
        </div>
      )}
      {label && (first || pictures.length > 0) && (
        <div className="flex shrink-0 flex-col gap-1 border-t border-border/60 px-3 py-1.5 text-2xs text-muted-foreground">
          <div className="flex items-center gap-2">
            {first ? (
              <span className="min-w-0 flex-1">{gt("Growing the other generations…")}</span>
            ) : (
              <input
                type="range"
                className="min-w-0 flex-1"
                aria-label={gt("Generation")}
                min={0}
                max={pictures.length - 1}
                value={index}
                onChange={(event) => setShown(pictures[Number(event.target.value)]?.asked ?? null)}
              />
            )}
            <span className="shrink-0 tabular-nums text-foreground">
              {!label.alive
                ? gt("Generation {generation} (the plant died)", { generation: label.generation })
                : label.generation >= label.asked
                  ? gt("Generation {generation}", { generation: label.generation })
                  : label.done
                    ? gt("Generation {generation} (grows no more)", {
                        generation: label.generation,
                      })
                    : gt("Generation {generation} (the render's time ran out before {asked})", {
                        generation: label.generation,
                        asked: label.asked,
                      })}
            </span>
          </div>
          <span className="tabular-nums">
            {gt(
              "{segments, plural, one {{segments} segment} other {{segments} segments}}, {branches, plural, one {{branches} branch} other {{branches} branches}}, {leaves, plural, one {{leaves} leaf} other {{leaves} leaves}}, {flowers, plural, one {{flowers} flower} other {{flowers} flowers}}, {fruit} fruit",
              {
                segments: label.segments,
                branches: label.branches,
                leaves: label.leaves,
                flowers: label.flowers,
                fruit: label.fruit,
              },
            )}
            {" · "}
            {gt("{width} cm wide, {height} cm tall, roots {depth} cm deep", {
              width: label.bounds.right - label.bounds.left,
              height: label.bounds.height,
              depth: label.bounds.depth,
            })}
          </span>
        </div>
      )}
      <div className="flex max-h-[45%] shrink-0 flex-col border-t border-border/60">
        <div className="flex items-center gap-2 px-3 py-1.5 text-xs">
          <span className="font-medium">{gt("Rules")}</span>
          <Button size="sm" disabled={!canSave} onClick={() => void save()}>
            {saving ? gt("Saving…") : gt("Save", { $context: "verb, writes the L-system file" })}
          </Button>
          {shownStatus && (
            <span
              role="status"
              className={`ml-auto text-2xs ${shownStatus.error ? "text-destructive" : "text-muted-foreground"}`}
            >
              {shownStatus.text}
            </span>
          )}
        </div>
        <div className="flex min-h-0 flex-col gap-2 overflow-y-auto px-3 pb-2">
          {state.current.rules.map((rule, i) => (
            // oxlint-disable-next-line react/no-array-index-key -- a rule context's place in the file is its identity; their number never changes here.
            <label key={i} className="flex flex-col gap-0.5 text-2xs text-muted-foreground">
              {gt("Rule context {number}", { number: i + 1 })}
              <textarea
                className="field-sizing-content max-h-64 min-h-10 w-full rounded-md border border-input bg-background px-2 py-1 font-mono text-xs text-foreground outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                spellCheck={false}
                value={rule}
                onChange={(event) => {
                  const text = event.target.value;
                  update((latest) =>
                    showEdit(latest, withLsystemRules(latest.base, latest.current, i, text)),
                  );
                }}
              />
            </label>
          ))}
        </div>
      </div>
    </div>
  );
}
