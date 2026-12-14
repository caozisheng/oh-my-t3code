import { CLI_RELEASE_REPOSITORY, parseForkReleaseVersion } from "@t3tools/shared/cliRelease";
import { compareSemverVersions } from "@t3tools/shared/semver";

export const FORK_RELEASES_API = `https://api.github.com/repos/${CLI_RELEASE_REPOSITORY}/releases/latest`;
const FORK_RELEASE_DOWNLOADS = `https://github.com/${CLI_RELEASE_REPOSITORY}/releases/download`;

export interface ForkRelease {
  readonly tag: string;
  readonly version: string;
  readonly baseVersion: string;
  readonly sha: string;
  readonly installerFile: string;
}

function windowsSetupFileName(version: string, sha: string): string {
  return `oh-my-t3code-${version}-${sha}.exe`;
}

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/** Reject releases that lack the exact installer or updater manifest the native installer consumes. */
export function parseForkRelease(value: unknown): ForkRelease | undefined {
  const release = record(value);
  if (!release || release.draft !== false || release.prerelease !== false) return undefined;
  if (typeof release.tag_name !== "string") return undefined;
  const tagMatch = /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)\.([0-9a-f]{8})$/.exec(
    release.tag_name,
  );
  if (!tagMatch || !Array.isArray(release.assets)) return undefined;

  const baseVersion = `${tagMatch[1]}.${tagMatch[2]}.${tagMatch[3]}`;
  const sha = tagMatch[4]!;
  const version = `${baseVersion}-g${sha}`;
  const installerFile = windowsSetupFileName(version, sha);
  const assets = release.assets.map(record);
  const installer = assets.find((asset) => asset?.name === installerFile);
  if (
    !installer ||
    !Number.isSafeInteger(installer.size) ||
    (installer.size as number) <= 0 ||
    !assets.some((asset) => asset?.name === "latest.yml")
  ) {
    return undefined;
  }

  return { tag: release.tag_name, version, baseVersion, sha, installerFile };
}

export type ForkVersionOrder = "newer" | "current" | "older";

/** Numeric X.Y.Z decides first; a different fork SHA at the same triplet is a rebuild. */
export function compareForkVersionStrings(candidate: string, reference: string): number {
  const next = parseForkReleaseVersion(candidate);
  const current = parseForkReleaseVersion(reference);
  if (next && current) {
    const nextParts = next.base.split(".").map(Number);
    const currentParts = current.base.split(".").map(Number);
    for (let index = 0; index < 3; index += 1) {
      const difference = nextParts[index]! - currentParts[index]!;
      if (difference !== 0) return Math.sign(difference);
    }
    return next.sha === current.sha ? 0 : 1;
  }
  if (next) return compareSemverVersions(next.base, reference);
  if (current) return -1;
  return compareSemverVersions(candidate, reference);
}

export function compareForkVersion(currentVersion: string, release: ForkRelease): ForkVersionOrder {
  const order = compareForkVersionStrings(release.version, currentVersion);
  return order > 0 ? "newer" : order < 0 ? "older" : "current";
}

/** Pin Electron's existing updater to the release already validated by the latest-release check. */
export function forkReleaseFeedUrl(release: ForkRelease): string {
  return `${FORK_RELEASE_DOWNLOADS}/${encodeURIComponent(release.tag)}`;
}
