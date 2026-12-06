#!/usr/bin/env node

import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { Command, Flag } from "effect/cli";
import sharp from "sharp";

import { exportAndroidIcons } from "./export-android-icons.ts";
import {
  BRAND_ASSET_PATHS,
  DEVELOPMENT_PUBLIC_ICON_OVERRIDES,
  resolveWebIconOverrides,
} from "./lib/brand-assets.ts";
import { encodePngIco, WINDOWS_ICON_SIZES } from "./lib/icon-export.ts";

interface IconVariant {
  readonly label: string;
  readonly source: string;
  readonly outputs: {
    readonly ios: string;
    readonly macos: string;
    readonly universal: string;
    readonly appleTouch: string;
    readonly webIcon192: string;
    readonly webIcon512: string;
    readonly favicon16: string;
    readonly favicon32: string;
    readonly faviconIco: string;
    readonly windowsIco: string;
  };
}

class IconRenderError extends Schema.TaggedError<IconRenderError>()("IconRenderError", {
  source: Schema.String,
  cause: Schema.Defect(),
}) {}

class StaleBrandAssets extends Schema.TaggedError<StaleBrandAssets>()("StaleBrandAssets", {
  paths: Schema.Array(Schema.String),
}) {
  override get message() {
    return "Generated brand assets are stale: " + this.paths.join(", ");
  }
}

const ICON_VARIANTS = [
  {
    label: "development",
    source: BRAND_ASSET_PATHS.developmentIconComposerProject,
    outputs: {
      ios: BRAND_ASSET_PATHS.developmentIosIconPng,
      macos: BRAND_ASSET_PATHS.developmentDesktopIconPng,
      universal: BRAND_ASSET_PATHS.developmentUniversalIconPng,
      appleTouch: BRAND_ASSET_PATHS.developmentWebAppleTouchIconPng,
      webIcon192: BRAND_ASSET_PATHS.developmentWebIcon192Png,
      webIcon512: BRAND_ASSET_PATHS.developmentWebIcon512Png,
      favicon16: BRAND_ASSET_PATHS.developmentWebFavicon16Png,
      favicon32: BRAND_ASSET_PATHS.developmentWebFavicon32Png,
      faviconIco: BRAND_ASSET_PATHS.developmentWebFaviconIco,
      windowsIco: BRAND_ASSET_PATHS.developmentWindowsIconIco,
    },
  },
  {
    label: "preview",
    source: BRAND_ASSET_PATHS.nightlyIconComposerProject,
    outputs: {
      ios: BRAND_ASSET_PATHS.nightlyIosIconPng,
      macos: BRAND_ASSET_PATHS.nightlyMacIconPng,
      universal: BRAND_ASSET_PATHS.nightlyLinuxIconPng,
      appleTouch: BRAND_ASSET_PATHS.nightlyWebAppleTouchIconPng,
      webIcon192: BRAND_ASSET_PATHS.nightlyWebIcon192Png,
      webIcon512: BRAND_ASSET_PATHS.nightlyWebIcon512Png,
      favicon16: BRAND_ASSET_PATHS.nightlyWebFavicon16Png,
      favicon32: BRAND_ASSET_PATHS.nightlyWebFavicon32Png,
      faviconIco: BRAND_ASSET_PATHS.nightlyWebFaviconIco,
      windowsIco: BRAND_ASSET_PATHS.nightlyWindowsIconIco,
    },
  },
  {
    label: "production",
    source: BRAND_ASSET_PATHS.productionIconComposerProject,
    outputs: {
      ios: BRAND_ASSET_PATHS.productionIosIconPng,
      macos: BRAND_ASSET_PATHS.productionMacIconPng,
      universal: BRAND_ASSET_PATHS.productionLinuxIconPng,
      appleTouch: BRAND_ASSET_PATHS.productionWebAppleTouchIconPng,
      webIcon192: BRAND_ASSET_PATHS.productionWebIcon192Png,
      webIcon512: BRAND_ASSET_PATHS.productionWebIcon512Png,
      favicon16: BRAND_ASSET_PATHS.productionWebFavicon16Png,
      favicon32: BRAND_ASSET_PATHS.productionWebFavicon32Png,
      faviconIco: BRAND_ASSET_PATHS.productionWebFaviconIco,
      windowsIco: BRAND_ASSET_PATHS.productionWindowsIconIco,
    },
  },
] as const satisfies ReadonlyArray<IconVariant>;

const rasterize = (source: string, size: number) =>
  Effect.tryPromise({
    try: () => sharp(Buffer.from(source)).resize(size, size).png().toBuffer(),
    catch: (cause) => new IconRenderError({ source, cause }),
  });

const renderVariant = Effect.fn("brandIcons.renderVariant")(function* (
  root: string,
  variant: IconVariant,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const background = yield* fs.readFileString(
    path.join(root, variant.source, "Assets/background.svg"),
  );
  const text = yield* fs.readFileString(path.join(root, variant.source, "Assets/text.svg"));
  const body = (svg: string) => svg.replace(/^[\s\S]*?<svg[^>]*>/, "").replace(/<\/svg>\s*$/, "");
  const layers = body(background) + body(text);
  const svg = (content: string) =>
    '<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 128 128">' +
    content +
    "</svg>";
  const fullBleed = svg(layers);
  const rounded =
    '<defs><clipPath id="tile"><rect width="128" height="128" rx="28"/></clipPath></defs><g clip-path="url(#tile)">' +
    layers +
    "</g>";
  const universal = svg(rounded);
  // Classic macOS icons use an 824px body inside a 1024px transparent canvas.
  const macos = svg('<g transform="translate(12.5 12.5) scale(0.8046875)">' + rounded + "</g>");
  const generated = new Map<string, Buffer>();
  const putPng = Effect.fn("brandIcons.putPng")(function* (
    file: string,
    size: number,
    source = universal,
  ) {
    generated.set(file, yield* rasterize(source, size));
  });
  yield* putPng(variant.outputs.ios, 1024, fullBleed);
  yield* putPng(variant.outputs.macos, 1024, macos);
  yield* putPng(variant.outputs.universal, 1024);
  yield* putPng(variant.outputs.appleTouch, 180, fullBleed);
  yield* putPng(variant.outputs.webIcon192, 192);
  yield* putPng(variant.outputs.webIcon512, 512);
  yield* putPng(variant.outputs.favicon16, 16);
  yield* putPng(variant.outputs.favicon32, 32);
  const images = yield* Effect.forEach(WINDOWS_ICON_SIZES, (size) =>
    rasterize(universal, size).pipe(Effect.map((contents) => ({ size, contents }))),
  );
  generated.set(variant.outputs.windowsIco, encodePngIco(images));
  generated.set(variant.outputs.faviconIco, encodePngIco(images.filter(({ size }) => size <= 48)));
  return generated;
});

export const exportBrandIcons = Effect.fn("exportBrandIcons")(function* (checkOnly: boolean) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = path.resolve(import.meta.dirname, "..");
  const generated = new Map<string, Buffer>();
  for (const variant of ICON_VARIANTS) {
    for (const [file, contents] of yield* renderVariant(root, variant))
      generated.set(file, contents);
  }
  const copies = [
    ...DEVELOPMENT_PUBLIC_ICON_OVERRIDES,
    ...resolveWebIconOverrides("production", "apps/marketing/public").slice(0, 4),
    ...resolveWebIconOverrides("production", "apps/docs/public").filter(
      ({ targetRelativePath }) =>
        !targetRelativePath.includes("favicon-") && !targetRelativePath.includes("icon-"),
    ),
  ];
  for (const copy of copies) {
    const contents = generated.get(copy.sourceRelativePath);
    if (contents === undefined)
      return yield* Effect.die(new Error("Missing generated icon: " + copy.sourceRelativePath));
    generated.set(copy.targetRelativePath, contents);
  }
  for (const [target, source] of [
    ["apps/marketing/src/assets/icon.webp", BRAND_ASSET_PATHS.productionMacIconPng],
    ["apps/marketing/src/assets/icon-nightly.webp", BRAND_ASSET_PATHS.nightlyMacIconPng],
  ] as const) {
    const input = generated.get(source);
    if (input === undefined)
      return yield* Effect.die(new Error("Missing generated icon: " + source));
    const contents = yield* Effect.tryPromise({
      try: () => sharp(input).webp({ lossless: true }).toBuffer(),
      catch: (cause) => new IconRenderError({ source, cause }),
    });
    generated.set(target, contents);
  }
  const stale: string[] = [];
  for (const [file, contents] of generated) {
    const target = path.join(root, file);
    if (checkOnly) {
      if (!(yield* fs.exists(target)) || !Buffer.from(yield* fs.readFile(target)).equals(contents))
        stale.push(file);
    } else {
      yield* fs.writeFile(target, contents);
    }
  }
  if (stale.length > 0) return yield* new StaleBrandAssets({ paths: stale });
  yield* exportAndroidIcons(checkOnly);
  yield* Console.log(
    (checkOnly ? "Verified " : "Updated ") + generated.size + " OMT3 icon assets.",
  );
});

const command = Command.make(
  "export-brand-icons",
  {
    check: Flag.Boolean("check").pipe(
      Flag.withDefault(false),
      Flag.withDescription("Verify generated assets without changing files."),
    ),
  },
  ({ check }) => exportBrandIcons(check),
).pipe(Command.withDescription("Render OMT3 icons from SVG sources on any platform."));

if (import.meta.main) {
  Command.run(command, { version: "0.0.0" }).pipe(
    Effect.provide(NodeServices.layer),
    NodeRuntime.runMain,
  );
}
