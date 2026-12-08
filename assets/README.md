# Oh-My-T3code icons

The OMT3 icon uses the approved nearly square rail-style artwork in bright blue (`#008CFF`),
drawn as paths rather than a font. `prod/logo.svg` is the transparent master.
The foreground reaches all four edges of its square canvas without transparent outer
padding. The openings inside the rail letters remain transparent.
The SVG layers in `dev/app-icon.icon/Assets`, `nightly/app-icon.icon/Assets`, and
`prod/app-icon.icon/Assets` hold the matching artwork for native builds and exports.
Keep each Icon Composer project's white fill in sync with its `background.svg`;
Apple's native builds use the project, while other platforms render the SVG layers.

Run `vp run icons:export` to rebuild the tracked iOS, macOS, Linux, Windows, web, marketing,
and docs raster assets, including Android. Run `vp run icons:check` to detect stale exports. Both commands use
the existing Sharp dependency and work on Windows, macOS, and Linux without Icon Composer.
Web, Windows, Linux and macOS exports have transparent backgrounds, including the spaces
inside the letters. Only macOS artwork retains the classic 824px safe canvas inside the 1024px export.
iOS and Apple touch icons use a white, full-bleed backplate for the system mask.

Run `vp run icons:export:android` after changing the artwork. It rebuilds the shared adaptive
foreground and white monochrome mark, notification icon, native backplates, and Nitro launcher
foreground. The mark occupies 46% of Android's 108dp adaptive canvas so circular and other
launcher masks keep all four letters visible. Android's white background color lives
in the mobile app configuration and Nitro's `ic_launcher_background` resource.
Notification PNGs fill their canvas instead of inheriting the adaptive launcher's inset.

Do not edit generated PNG, WebP, or ICO files directly. The in-app React, React Native, and
native vector wordmarks must use the same path and square canvas as `text.svg`, including its
even-odd fill rule so the rail openings remain transparent. Widget and notification templates
use that geometry in monochrome. Existing export filenames are retained for build compatibility.
