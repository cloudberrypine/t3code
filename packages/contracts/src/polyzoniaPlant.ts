/**
 * Fork: the L-system view's server side. For a file in a polyzonia-rewrite checkout's
 * data/lsystems, the server names the plants that grow it (from the checkout's prefabs) and grows
 * one with that checkout's own `./dev plant render`: the engine grows it, never this app.
 */
import * as Schema from "effect/Schema";

import { TrimmedNonEmptyString } from "./baseSchemas.ts";

/** As projects.writeFile allows. */
const PLANT_PATH_MAX_LENGTH = 512;
/** A species name as the engine's prefabs spell it: Cecropia, LoveVine. */
const SpeciesName = Schema.String.check(Schema.isPattern(/^[A-Za-z][A-Za-z0-9_]{0,63}$/));

export const PolyzoniaLsystemInfoInput = Schema.Struct({
  cwd: TrimmedNonEmptyString,
  relativePath: Schema.NonEmptyString.check(Schema.isMaxLength(PLANT_PATH_MAX_LENGTH)),
});
export type PolyzoniaLsystemInfoInput = typeof PolyzoniaLsystemInfoInput.Type;

export const PolyzoniaLsystemInfo = Schema.Union([
  Schema.Struct({
    status: Schema.Literal("ready"),
    /** The checkout the file is in, where `./dev plant render` runs. */
    root: Schema.String,
    /** The species whose prefab grows this L-system, sorted. */
    species: Schema.Array(Schema.String),
    /** Every species the engine grows from an L-system, for a vine's host. */
    plants: Schema.Array(Schema.String),
  }),
  /** Not a file the engine can grow here: no checkout, no prefab for it, or no plant render yet. */
  Schema.Struct({ status: Schema.Literal("unavailable"), reason: Schema.String }),
]);
export type PolyzoniaLsystemInfo = typeof PolyzoniaLsystemInfo.Type;

export const PolyzoniaPlantRenderInput = Schema.Struct({
  cwd: TrimmedNonEmptyString,
  relativePath: Schema.NonEmptyString.check(Schema.isMaxLength(PLANT_PATH_MAX_LENGTH)),
  species: SpeciesName,
  /** A grown plant there first, for a vine to climb. */
  host: Schema.optionalKey(SpeciesName),
  seed: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0), Schema.isLessThanOrEqualTo(2 ** 31 - 1)),
  /** The last generation: one picture each for 0 to this (the engine draws 400 at most). */
  generations: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0), Schema.isLessThanOrEqualTo(399)),
  /**
   * In place of the sweep, one generation alone, `size` pixels on its longer side (the tool's 16
   * to 8192) and framed on itself: the view's sharp picture of the generation it shows.
   */
  sharp: Schema.optionalKey(
    Schema.Struct({
      generation: Schema.Int.check(
        Schema.isGreaterThanOrEqualTo(0),
        Schema.isLessThanOrEqualTo(399),
      ),
      size: Schema.Int.check(Schema.isGreaterThanOrEqualTo(16), Schema.isLessThanOrEqualTo(8192)),
    }),
  ),
  /**
   * The L-system's text to grow, the view's edits included: the engine grows this copy by its
   * own rules (`--lsystem`), with no build of the checkout.
   */
  draft: Schema.String.check(Schema.isMaxLength(4 * 1024 * 1024)),
});
export type PolyzoniaPlantRenderInput = typeof PolyzoniaPlantRenderInput.Type;

export const PolyzoniaPlantPicture = Schema.Struct({
  /** The generation asked for, and the one it reached (lower once it grows no more). */
  asked: Schema.Number,
  generation: Schema.Number,
  seed: Schema.Number,
  ticks: Schema.Number,
  alive: Schema.Boolean,
  /** It grows no more. */
  done: Schema.Boolean,
  /** Its segments' bounds from its base, cm. */
  bounds: Schema.Struct({
    left: Schema.Number,
    right: Schema.Number,
    height: Schema.Number,
    depth: Schema.Number,
  }),
  segments: Schema.Number,
  branches: Schema.Number,
  leaves: Schema.Number,
  flowers: Schema.Number,
  fruit: Schema.Number,
  width: Schema.Number,
  height: Schema.Number,
  /**
   * Its pixels a cm, and where the plant's base is in it (pixels from its top left): what lays a
   * picture of another framing over it.
   */
  pxPerCm: Schema.Number,
  baseX: Schema.Number,
  baseY: Schema.Number,
  /** The PNG as a data URL. Every picture of one sweep has the same framing. */
  image: Schema.String,
});
export type PolyzoniaPlantPicture = typeof PolyzoniaPlantPicture.Type;

export const PolyzoniaPlantRenderResult = Schema.Union([
  Schema.Struct({
    status: Schema.Literal("rendered"),
    /** As run, from `root`. */
    command: Schema.String,
    root: Schema.String,
    species: Schema.String,
    /**
     * The CLI that grew it (the checkout's HEAD and its binary's file), "" when unknown: a sharp
     * picture is laid only over a sweep of the same.
     */
    engine: Schema.String,
    /** Seconds a build of the checkout's CLI took (0 unless it needed one), and the whole run. */
    buildSeconds: Schema.Number,
    seconds: Schema.Number,
    pictures: Schema.Array(PolyzoniaPlantPicture),
    /** Grown, but with something to say: the checkout's CLI did not build, so its last one grew it. */
    warning: Schema.optionalKey(Schema.String),
  }),
  Schema.Struct({ status: Schema.Literal("unavailable"), reason: Schema.String }),
  /** The render ran and failed (a rule the build refuses, a species it does not know). */
  Schema.Struct({
    status: Schema.Literal("failed"),
    command: Schema.String,
    reason: Schema.String,
  }),
]);
export type PolyzoniaPlantRenderResult = typeof PolyzoniaPlantRenderResult.Type;

export class PolyzoniaPlantError extends Schema.TaggedError<PolyzoniaPlantError>()(
  "PolyzoniaPlantError",
  {
    message: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {}
