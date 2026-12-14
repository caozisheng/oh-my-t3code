import { assert, describe, it } from "@effect/vitest";

import { compareForkVersion, forkReleaseFeedUrl, parseForkRelease } from "./release.ts";

const release = (base = "0.1.17", sha = "0123abcd") => ({
  tag_name: `v${base}.${sha}`,
  draft: false,
  prerelease: false,
  assets: [
    { name: `oh-my-t3code-${base}-g${sha}-${sha}.exe`, size: 1024 },
    { name: "latest.yml", size: 128 },
  ],
});

describe("stable fork releases", () => {
  it("selects the existing NSIS installer and pins its feed to the validated tag", () => {
    const parsed = parseForkRelease(release());
    assert.deepEqual(parsed, {
      tag: "v0.1.17.0123abcd",
      version: "0.1.17-g0123abcd",
      baseVersion: "0.1.17",
      sha: "0123abcd",
      installerFile: "oh-my-t3code-0.1.17-g0123abcd-0123abcd.exe",
    });
    assert.equal(
      forkReleaseFeedUrl(parsed!),
      "https://github.com/caozisheng/oh-my-t3code/releases/download/v0.1.17.0123abcd",
    );
  });

  it("rejects drafts, prereleases, malformed tags, and missing or mismatched assets", () => {
    assert.isUndefined(parseForkRelease({ ...release(), draft: true }));
    assert.isUndefined(parseForkRelease({ ...release(), prerelease: true }));
    for (const tag of ["v0.1.17", "v0.1.17-g0123abcd", "v00.1.17.0123abcd", "v0.1.17.0123ABCd"]) {
      assert.isUndefined(parseForkRelease({ ...release(), tag_name: tag }));
    }
    assert.isUndefined(parseForkRelease({ ...release(), assets: [] }));
    assert.isUndefined(parseForkRelease({ ...release(), assets: release().assets.slice(0, 1) }));
    assert.isUndefined(
      parseForkRelease({ ...release(), assets: [{ name: "latest.yml", size: 128 }] }),
    );
  });

  it("compares numeric X.Y.Z and recognizes same-base rebuilds without ancestry requests", () => {
    const newer = parseForkRelease(release("0.10.0"))!;
    const rebuild = parseForkRelease(release("0.9.8"))!;
    assert.equal(compareForkVersion("0.9.9-gffffffff", newer), "newer");
    assert.equal(compareForkVersion("0.9.8-gffffffff", rebuild), "newer");
    assert.equal(compareForkVersion("0.10.1-gffffffff", rebuild), "older");
    assert.equal(compareForkVersion("0.9.8-g0123abcd", rebuild), "current");
  });
});
