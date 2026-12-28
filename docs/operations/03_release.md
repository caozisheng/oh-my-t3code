# Release Runbook

Unified release workflow: `.github/workflows/release.yml`. Beta is a product label, not a release channel—channels remain `stable` and `nightly` (plus `preview` for maintainer test builds). Changing the label strands macOS installs older than `keepMacAppName` in `DesktopUpdates.ts`: they are renamed and do not relaunch, so wait until few remain.

## Channels and triggers

- **Stable (`channel=stable` on `main`, or pushing a `vX.Y.Z` tag):** Manual dispatch promotes the commit from the **highest published nightly version** using its base version unless overridden. Pushing a `vX.Y.Z` tag ships that exact commit. Finalization commits version bumps to `main` using `RELEASE_APP_ID` / `RELEASE_APP_PRIVATE_KEY`.
- **Nightly (scheduled every 30 min when new commits exist and >=6 h elapsed, or manual `channel=nightly` on `main`):** Publishes a GitHub prerelease, `nightly` desktop updater channel, `nightly` npm dist-tag, hosted `nightly` web alias, and marketing site. Does not bump versions on `main`.
  - Pause/resume automatic nightlies: `gh variable set PAUSE_NIGHTLY -b true -R pingdotgg/t3code` / `gh variable delete PAUSE_NIGHTLY -R pingdotgg/t3code`.
- **Preview (`channel=preview`, any branch—default dispatch channel):** Exercises build, signing, notarization, and smoke tests into a **draft** GitHub release and skips npm, web, AUR, and announcements. **Never publish a preview draft or push a test tag**—there is no dry-run tag path (any non-nightly `v*` tag publishes stable), and published preview tags hide nightlies from the update feed. Rebase onto `main` before dispatching `preview`.
- **PR macOS previews:** Applying the `preview:mac` label triggers a two-workflow split (`desktop-macos-preview.yml` builds the untrusted JS bundle; `desktop-macos-preview-publish.yml` checks author trust against `main`'s `.github/VOUCHED.td`, packages/signs using `main`, and publishes to rolling `desktop-preview`). One-shot per commit; label is removed automatically.

## Critical release invariants

- **Server self-update ordering:** Connected servers update to the exact client version by downloading the GitHub Release CLI archive (or `npx t3@<version>`). Keep the release graph order strictly: `release` (CLI archives + `SHA256SUMS` + desktop installers) → `publish_cli` (`t3` npm launcher) → `deploy_web` (hosted channel alias). Never publish clients before the archives and npm launcher exist.
- **Publishing is all or nothing:** `.github/scripts/publish-release.cjs` uploads every file to a draft, then makes it public. A re-run reuses the draft a failed attempt left. A release that is already public is never changed; to replace its files, delete the release first.
- **Standalone CLI archives & Node pin:** `engines.node` in root `package.json` must stay exact (Node SEA builds reject mismatches). There is no macOS x64 CLI archive (SEA is unsupported there; x64 desktop uses Electron).
- **Smoke fixture:** `scripts/fixtures/desktop-launch` is intentionally an old SQLite snapshot to verify forward migrations on packaged builds—never regenerate it on schema changes.
- **Managed policy fixtures:** `apps/server/src/policy/fixtures/v*.json` are frozen policy snapshots from shipped releases—never edit or delete their keys on schema changes. On each stable release, copy `apps/server/src/policy/fixtures/current.json` to `vX.Y.Z.json` and freeze any new Windows Group Policy names in `apps/server/src/policy/policyTemplates.test.ts`.
- **Hosted web & marketing:** Vercel Git auto-deployments stay disabled (`apps/{web,marketing}/vercel.ts`). Releases build with `--skip-domain` and alias `app.t3.codes` / `latest.app.t3.codes` (stable) or `nightly.app.t3.codes` + marketing (nightly) only after publication.

## Update feed

The desktop updater takes the higher version from GitHub's `releases.atom` and the `update-feed` release's `nightly.json`. It can also scan the GitHub API if Atom has no nightly. **Never delete the `update-feed` release.**

- **Retrying a release.** Once a higher nightly ships, start a fresh run on `main`. Retrying an older run can use an old workflow that predates the rollback check.
- **Pointer failure.** Each nightly and unpaused scheduled run checks `nightly.json` against the highest published nightly version and verifies repairs at the public download URL. Check the download and the GitHub release assets if verification fails. The next scheduled run retries the repair.
- **Atom warning.** Older installs rely on the first nightly among GitHub's ten most recent tags. GitHub can lag just after publication. If the warning persists, inspect the tags in the job log. Only remove confirmed stray tags. Converting a release to a draft leaves its tag in place.
- **To pull a bad nightly:** delete its release and tag, run `gh release delete-asset update-feed nightly.json` (so installs fall back until the next tick rewrites it), and move npm's `nightly` dist-tag back with `npm dist-tag add t3@<last-good> nightly`.

## T3 Connect relay deployment

`.github/workflows/deploy-relay.yml` deploys Alchemy stage `prod` on every push to `main`. See [infra/relay/README.md](../../infra/relay/README.md#deployment-ci) for required variables/secrets. Keep `.env.example` in sync with `production` public identifiers so preview builds work off non-`main` branches. After editing a secret/variable, manually run **Deploy T3 Connect relay** (with `force` unchecked).

Labeling a same-repo PR `relay:preview` deploys stage `pr-<number>` (cleaned up on unlabel/close).

### Managed tunnel cleanup rollout

`RELAY_TUNNEL_CLEANUP_MODE` and `RELAY_LEGACY_TUNNEL_CLEANUP_MODE` accept `off` (default), `dry-run`, or `enabled` and take effect on the next relay deploy (without `force`). Monitor `relay.managed_endpoint_reaper.sweep` spans in Axiom. To stop cleanup during an incident, set the mode to `off` and redeploy the relay.

## Mobile releases

- **iOS TestFlight / App Store:** Merges to `main` publish compatible OTAs and build TestFlight prereleases (`testflight` profile at `3.0.0`). To cut an App Store build, dispatch **Mobile EAS Production** (`mode=build`, `profile=production`, `platform=ios`, explicit version). Before shipping `3.0.0` to the App Store, advance `build.testflight.env.T3CODE_MOBILE_VERSION` in `apps/mobile/eas.json` to the next unreleased major.
- **Android APK mirror:** `.github/workflows/mobile-android-apk.yml` polls Google Play Alpha hourly and mirrors new Play-signed universal APKs to `android-beta-<build-number>` prereleases (`GOOGLE_PLAY_SERVICE_ACCOUNT_JSON`). Nightlies attach the latest internal-testing APK when available.

This fork's **Android release** workflow (`.github/workflows/release-android.yml`) builds an APK from `main` and publishes it to GitHub Releases. It uses `EXPO_TOKEN` to read the fork's Expo production environment. `T3CODE_ANDROID_GOOGLE_SERVICES_FILE` is optional for this APK; without it, Android remote push notifications are unavailable. Other callers of the shared EAS local build action still require that file by default.

Android release identities use the mobile app version and eight source commit characters (`<version>.<sha8>`), with tags `android-v<identity>`. APK filenames retain the app version and first 12 commit characters. Different commits can ship without changing the app version. Rebuilding the same commit reuses its release and replaces the APK asset, so a failed upload or publish can be retried without creating another draft. A new release stays a draft until its APK upload succeeds. Existing releases are preserved.

## Linux desktop releases (this fork)

Publish a stable version with **Windows desktop release** first, then dispatch
**Linux desktop release** (`.github/workflows/release-linux.yml`). Leave
`version` blank to select the most recently published stable release, or supply an
existing identity `X.Y.Z.<sha8>` (legacy `X.Y.Z` is also accepted). Drafts,
prereleases and platform-prefixed releases are excluded. Commit hashes are not
ordered as versions; the internal app version comes from compatibility metadata.
The workflow builds the selected release's source tag on Ubuntu 24.04 for
**x64 only**, producing an unsigned AppImage and Debian (`.deb`) package.

Both packages and `latest-linux.yml` are saved as Actions artifacts and added to
the existing GitHub Release. Compatibility metadata must match the tagged source;
packages upload before the Linux updater feed. Reruns replace Linux assets while
preserving Windows assets, `release.json` and the latest-release selection.
Linux and Windows dispatches share a concurrency group to serialize publication.

## macOS ARM64 downloads

This fork's **macOS desktop release** workflow (`.github/workflows/release-macos.yml`)
is manually dispatched and always builds the latest `main`. It supports Apple
Silicon (`arm64`) only and uploads both a DMG installer and ZIP app bundle as an
Actions artifact and a GitHub Release. It uses the desktop package version and
eight source commit characters in `macos-v<version>.<sha8>` tags and uses internal
`<version>-g<sha8>` app versions; rerunning the same commit
reuses its release and replaces the files.

These builds do not require Apple signing secrets and are not Developer ID signed
or notarized. Gatekeeper may require approval in **System Settings > Privacy &
Security**. New releases remain drafts until both files upload successfully and
are published with `--latest=false`, preserving the Windows stable update release.
This workflow provides manual downloads; it does not promote a macOS updater feed.

## Windows standalone CLI releases (this fork)

Run **Actions → Windows CLI release → Run workflow** and select the source branch
(`.github/workflows/release-windows-cli.yml`).
The workflow builds an unsigned Windows x64 distribution with the pinned Node
runtime, web client, resource monitor and native runtime dependencies. It extracts
the ZIP and checks the version and server startup with an empty `PATH` before
uploading the package as an Actions artifact, retained for 30 days, and publishing
it to GitHub Releases. Tags use `cli-windows-v<version>.<sha8>` and bind to the full
source commit. New releases stay drafts until the ZIP upload succeeds. Reruns
replace the same release's ZIP; a mismatched tag stops publication. CLI releases
use `--latest=false` to preserve the desktop stable release and its updater.

Download `t3-<version>-win32-x64.zip` from GitHub Releases and extract it.
Keep `t3.exe`, `client/`, `resource-monitor/` and `node_modules/` together and run
`.\t3.exe serve` in PowerShell. The target machine does not need Node.js or npm;
coding providers still need to be installed and signed in separately.

## Windows payload topology and update validation

This fork's `.github/workflows/release-windows.yml` publishes stable releases to `caozisheng/oh-my-t3code`; nightly updates and the update-channel selector are disabled. Its release title and `v<identity>` tag use the checked-out upstream desktop version and eight source commit characters, for example `0.1.15.01234567`. Dispatch it on `main`; the internal app version is the corresponding legal SemVer `0.1.15-g01234567`. A leading `g` keeps all-numeric SHAs with leading zeroes valid. Publication requires a fast-forward from the previous stable release. Retries retain the exact version and full commit and replace the same release's assets.

The workflow publishes the updater feed and compatibility metadata with the installer before marking the release latest. Publishing the installer alone does not make it available to the updater. `release.json` records the internal `version`, public `releaseVersion`, full `commit` and database migration; the updater feed carries the same commit. Linux builds verify the tagged checkout against this full commit. Release lookups accept the public identity or internal version and validate their binding. Legacy `vX.Y.Z` metadata remains readable.

Desktop updates use ThinkRail's commit ancestry strategy: GitHub compare must prove the candidate is a fast-forward of the installed full commit, and the upstream version cannot go backwards. This also governs retained downloads and remote update requests. SHA text is never sorted. An unavailable comparison fails the check and preserves the current installation. Older updater code that only understands numeric SemVer needs a one-time manual installation of the first `-g<sha8>` build, especially when its independently bumped version is higher than the upstream base. Thereafter builds sharing the same upstream version update by commit ancestry.

Windows packages the bundled server in `resources/server.asar`, with native modules and large web assets in `server.asar.unpacked` (updates reuse unchanged assets) and embeds the matching-architecture Linux CLI archive as `resources/wsl-runtime.tar.gz` + SHA-256 sidecar (passed via `--wsl-runtime`). Avoid whole-package smart unpacking (keeps unpacked file counts and NSIS differential blockmaps bounded). `scripts/build-desktop-artifact.ts` enforces all structural, native-load, and WSL archive checks at build time.

## One-time credentials setup

### npm OIDC trusted publishing

Configure `t3` on npm with GitHub Actions Trusted Publishing for `.github/workflows/release.yml` (the workflow publishes only the `t3` launcher tarball via `npm publish --provenance`). Set the publisher's environment to `production`, which `publish_cli` declares.

### Apple signing and notarization (macOS)

- **Secrets:** `CSC_LINK` (base64 `.p12`), `CSC_KEY_PASSWORD`, `APPLE_API_KEY` (raw `.p8`), `APPLE_API_KEY_ID`, `APPLE_API_ISSUER`, `MACOS_PROVISIONING_PROFILE` (base64 profile for `com.t3tools.t3code` with Associated Domains).
- **Variables:** `APPLE_TEAM_ID`, optional `CLERK_PASSKEY_RP_DOMAINS`.
- The packager only enables passkey entitlements (`keychain-access-groups`, `com.apple.developer.web-browser.public-key-credential`) present in the provisioning profile; regenerate and re-upload `MACOS_PROVISIONING_PROFILE` after Apple approves managed capabilities. Complete Clerk AASA setup per [Connect setup](./02_connect-setup.md#desktop-passkeys).

### Azure Trusted Signing (Windows)

Set secrets `AZURE_TENANT_ID`, `AZURE_CLIENT_ID`, `AZURE_CLIENT_SECRET`, `AZURE_TRUSTED_SIGNING_ENDPOINT`, `AZURE_TRUSTED_SIGNING_ACCOUNT_NAME`, `AZURE_TRUSTED_SIGNING_CERTIFICATE_PROFILE_NAME`, and `AZURE_TRUSTED_SIGNING_PUBLISHER_NAME` with an Entra service principal granted Trusted Signing permissions.

## Ongoing stable release checklist

1. Verify the latest nightly (desktop launch, `npm view t3@<version> version`, remote server update + DB migration smoke test).
2. Dispatch **Release** on `main` with `channel=stable` (leave `version` blank unless overriding the nightly's base version).
3. Confirm the commit `Preflight` reports matches the verified nightly, then verify `release` → `publish_cli` → `deploy_web` all succeed.
4. Smoke-test the published artifacts.
