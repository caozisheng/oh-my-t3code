#!/usr/bin/env node

// Android masks a 72dp safe area inside 108dp; full-bleed backgrounds and a separate wordmark avoid double silhouettes/cropping.

import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Command from "effect/cli/Command";
import * as Flag from "effect/cli/Flag";
import sharp from "sharp";

type IconVariant = "dev" | "nightly" | "prod";

const ADAPTIVE_CANVAS = 432;
const TEXT = { x: 0, y: 0, width: 128, height: 128 };
const WORDMARK_FRACTION = 0.46;
const SVG_DENSITY = 300;
const OUTPUT_DIRECTORY = "apps/mobile/assets";

export class AndroidIconRenderError extends Schema.TaggedError<AndroidIconRenderError>()(
  "AndroidIconRenderError",
  { layer: Schema.String, cause: Schema.Defect() },
) {}

const wordmarkTransform = (size: number, fraction: number) => {
  const scale = (size * fraction) / TEXT.width;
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
  fraction = WORDMARK_FRACTION,
  monochrome = false,
) {
  const text = yield* readLayerSource(repositoryRoot, "prod", "text.svg");
  const paths = (text.match(/<path[^>]*\/>/g) ?? []).join("");
  const mark = monochrome ? paths.replace(/fill="[^"]*"/g, 'fill="white"') : paths;
  return yield* rasterize(
    "foreground",
    canvasSvg(size, `<g transform="${wordmarkTransform(size, fraction)}">${mark}</g>`),
    size,
  );
});

const renderBackground = Effect.fn("androidIcons.renderBackground")(function* (
  repositoryRoot: string,
  variant: IconVariant,
  size: number,
) {
  const source = yield* readLayerSource(repositoryRoot, variant, "background.svg");
  return yield* rasterize(variant + "-background", source, size);
});

export const exportAndroidIcons = Effect.fn("androidIcons.export")(function* (checkOnly: boolean) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const repositoryRoot = path.resolve(import.meta.dirname, "..");
  const wordmark = yield* renderForeground(repositoryRoot, ADAPTIVE_CANVAS);
  const outputs = [
    ["android-icon-foreground.png", wordmark],
    [
      "android-icon-mark.png",
      yield* renderForeground(repositoryRoot, ADAPTIVE_CANVAS, WORDMARK_FRACTION, true),
    ],
    ["android-notification-icon.png", yield* renderForeground(repositoryRoot, 96, 1, true)],
    [
      "android-icon-background-dev.png",
      yield* renderBackground(repositoryRoot, "dev", ADAPTIVE_CANVAS),
    ],
    [
      "android-icon-background-nightly.png",
      yield* renderBackground(repositoryRoot, "nightly", ADAPTIVE_CANVAS),
    ],
  ] as const;
  const files = [
    [
      "apps/mobile-nitro/android/app/src/main/res/drawable-nodpi/ic_launcher_foreground.png",
      wordmark,
    ],
    ...outputs.map(([name, contents]) => [`${OUTPUT_DIRECTORY}/${name}`, contents] as const),
  ] as const;
  for (const [file, contents] of files) {
    const target = path.join(repositoryRoot, file);
    if (checkOnly) {
      if (
        !(yield* fs.exists(target)) ||
        !Buffer.from(yield* fs.readFile(target)).equals(contents)
      ) {
        return yield* new AndroidIconRenderError({ layer: file, cause: "Generated icon is stale" });
      }
    } else {
      yield* fs.writeFile(target, contents);
    }
  }
  yield* Console.log(`${checkOnly ? "Verified" : "Updated"} ${files.length} Android icon assets.`);
});

if (import.meta.main) {
  Command.run(
    Command.make(
      "export-android-icons",
      {
        check: Flag.Boolean("check").pipe(Flag.withDefault(false)),
      },
      ({ check }) => exportAndroidIcons(check),
    ),
    { version: "0.0.0" },
  ).pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain);
}
