import { parseForkReleaseVersion } from "@t3tools/shared/cliRelease";

export interface ForkUpdateEnablement {
  readonly isPackaged: boolean;
  readonly version: string;
  readonly platform: NodeJS.Platform;
  readonly arch: string;
  readonly artifactTestSeam: boolean;
  readonly channel: string;
}

/** Only packaged stable Windows x64 fork builds use the independent GitHub release checker. */
export function forkUpdatesEnabled(input: ForkUpdateEnablement): boolean {
  return (
    input.isPackaged &&
    !input.artifactTestSeam &&
    input.channel === "latest" &&
    input.platform === "win32" &&
    input.arch === "x64" &&
    parseForkReleaseVersion(input.version) !== undefined
  );
}
