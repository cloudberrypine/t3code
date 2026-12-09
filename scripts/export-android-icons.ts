#!/usr/bin/env node

// Android masks a 72dp safe area inside 108dp; full-bleed backgrounds and a separate sprout
// foreground avoid the Icon Composer exports' double silhouette and cropping.

import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import sharp from "sharp";

type IconVariant = "dev" | "nightly" | "prod";

// 108dp at xxxhdpi. Expo's prebuild derives every launcher density bucket from this.
const ADAPTIVE_CANVAS = 432;
// Sprout and chevron bounds in the 128pt SVG viewBox.
const TEXT = { x: 31.4, y: 14.5, width: 71, height: 95 };
// Wordmark width as a fraction of the 108dp canvas. The visible area is 72dp (66dp
// guaranteed), so 0.42 leaves the mark well inside the mask with room for the
// launcher's own zoom effects.
const WORDMARK_FRACTION = 0.42;
const SVG_DENSITY = 300;
const OUTPUT_DIRECTORY = "apps/mobile/assets";

export class AndroidIconRenderError extends Schema.TaggedError<AndroidIconRenderError>()(
  "AndroidIconRenderError",
  { layer: Schema.String, cause: Schema.Defect() },
) {}

const wordmarkTransform = (size: number) => {
  const scale = (size * WORDMARK_FRACTION) / TEXT.width;
  const tx = (size - TEXT.width * scale) / 2 - TEXT.x * scale;
  const ty = (size - TEXT.height * scale) / 2 - TEXT.y * scale;
  return `translate(${tx.toFixed(3)} ${ty.toFixed(3)}) scale(${scale.toFixed(4)})`;
};

const canvasSvg = (size: number, inner: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" fill="none">${inner}</svg>`;

const rasterize = (layer: string, svg: string, width: number, height = width) =>
  Effect.tryPromise({
    try: () =>
      sharp(Buffer.from(svg), { density: SVG_DENSITY }).resize(width, height).png().toBuffer(),
    catch: (cause) => new AndroidIconRenderError({ layer, cause }),
  });

const readLayerSource = Effect.fn("androidIcons.readLayerSource")(function* (
  repositoryRoot: string,
  variant: IconVariant,
  file: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  return yield* fs.readFileString(
    path.join(repositoryRoot, "assets", variant, "app-icon.icon", "Assets", file),
  );
});

const renderForeground = Effect.fn("androidIcons.renderForeground")(function* (
  repositoryRoot: string,
  size: number,
  monochrome = false,
) {
  const text = yield* readLayerSource(repositoryRoot, "prod", "text.svg");
  const paths = (text.match(/<path[^>]*\/>/g) ?? []).map((path) =>
    monochrome ? path.replace(/fill="[^"]*"/g, 'fill="#ffffff"') : path,
  );
  return yield* rasterize(
    "foreground",
    canvasSvg(size, `<g transform="${wordmarkTransform(size)}">${paths.join("")}</g>`),
    size,
  );
});

const renderVariantBackground = Effect.fn("androidIcons.renderVariantBackground")(function* (
  repositoryRoot: string,
  variant: IconVariant,
  size: number,
) {
  const source = yield* readLayerSource(repositoryRoot, variant, "background.svg");
  return yield* rasterize(`${variant}-background`, source.replace('rx="24"', 'rx="0"'), size);
});

const exportAndroidIcons = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const repositoryRoot = path.resolve(import.meta.dirname, "..");
  const wordmark = yield* renderForeground(repositoryRoot, ADAPTIVE_CANVAS);
  // Monochrome themed icons and notification icons only use alpha; render them white.
  const silhouette = yield* renderForeground(repositoryRoot, ADAPTIVE_CANVAS, true);
  const outputs = [
    ["android-icon-foreground.png", wordmark],
    ["android-icon-mark.png", silhouette],
    ["android-notification-icon.png", silhouette],
    [
      "android-icon-background-dev.png",
      yield* renderVariantBackground(repositoryRoot, "dev", ADAPTIVE_CANVAS),
    ],
    [
      "android-icon-background-nightly.png",
      yield* renderVariantBackground(repositoryRoot, "nightly", ADAPTIVE_CANVAS),
    ],
  ] as const;
  for (const [name, contents] of outputs) {
    yield* fs.writeFile(path.join(repositoryRoot, OUTPUT_DIRECTORY, name), contents);
    yield* Console.log(`wrote ${OUTPUT_DIRECTORY}/${name}`);
  }
});

if (import.meta.main) {
  exportAndroidIcons.pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain);
}
