# Oh-My-t3code icons

The original OMT3 monogram uses a compact horizontal `OMT3` row, drawn as paths rather than a font.
The SVG layers in `dev/app-icon.icon/Assets`, `nightly/app-icon.icon/Assets`, and
`prod/app-icon.icon/Assets` are the source artwork. Production uses deep teal, development blue,
and nightly violet. Keep each Icon Composer project's fill in sync with its `background.svg`;
Apple's native builds use the project, while other platforms render the SVG layers.

Run `vp run icons:export` to rebuild the tracked iOS, macOS, Linux, Windows, web, marketing,
and docs raster assets, including Android. Run `vp run icons:check` to detect stale exports. Both commands use
the existing Sharp dependency and work on Windows, macOS, and Linux without Icon Composer.
macOS PNGs have an 824px rounded icon body centered inside a transparent 1024px canvas;
iOS and Apple touch icons have opaque, full-bleed backgrounds for the system mask.

Run `vp run icons:export:android` after changing the artwork. It rebuilds the shared adaptive
foreground and monochrome mark, notification icon, channel backgrounds, and Nitro launcher
foreground. The mark occupies 46% of Android's 108dp adaptive canvas so circular and other
launcher masks keep all four letters visible. Android's production background color lives
in the mobile app configuration and Nitro's `ic_launcher_background` resource.

Do not edit generated PNG, WebP, or ICO files directly. The in-app React, React Native, and
native vector wordmarks must use the same path and rectangular bounds as `text.svg`.
