import { assert, describe, it } from "@effect/vitest";

import { forkUpdatesEnabled } from "./enablement.ts";

describe("forkUpdatesEnabled", () => {
  const stableWindows = {
    isPackaged: true,
    version: "0.1.17-g0123abcd",
    platform: "win32",
    arch: "x64",
    artifactTestSeam: false,
    channel: "latest",
  } as const;

  it("enables only packaged stable Windows x64 fork builds outside artifact seams", () => {
    assert.isTrue(forkUpdatesEnabled(stableWindows));
    assert.isFalse(forkUpdatesEnabled({ ...stableWindows, isPackaged: false }));
    assert.isFalse(forkUpdatesEnabled({ ...stableWindows, arch: "arm64" }));
    assert.isFalse(forkUpdatesEnabled({ ...stableWindows, platform: "darwin" }));
    assert.isFalse(forkUpdatesEnabled({ ...stableWindows, channel: "nightly" }));
    assert.isFalse(forkUpdatesEnabled({ ...stableWindows, artifactTestSeam: true }));
  });
});
