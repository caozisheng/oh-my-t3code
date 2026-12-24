import {
  CLI_RELEASE_REPOSITORY,
  RELEASE_METADATA_FILE,
  ReleaseMetadata,
  cliReleaseAssetUrl,
  parseForkReleaseVersion,
} from "@t3tools/shared/cliRelease";
import { compareSemverVersions } from "@t3tools/shared/semver";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as HttpClient from "effect/http/HttpClient";

const Commit = Schema.String.check(Schema.isPattern(/^[0-9a-f]{40}$/));
const PackageIdentity = Schema.fromJsonString(
  Schema.Struct({ t3codeCommitHash: Schema.String.check(Schema.isPattern(/^[0-9a-f]{7,40}$/)) }),
);
export const decodePackageIdentity = Schema.decodeUnknownEffect(PackageIdentity);
const decodeMetadata = Schema.decodeUnknownEffect(Schema.fromJsonString(ReleaseMetadata));
const decodeComparison = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      status: Schema.String,
      ahead_by: Schema.Int,
      behind_by: Schema.Int,
      merge_base_commit: Schema.Struct({ sha: Commit }),
    }),
  ),
);

export class ForkUpdateIdentityError extends Schema.TaggedError<ForkUpdateIdentityError>()(
  "ForkUpdateIdentityError",
  { reason: Schema.String },
) {
  override get message(): string {
    return this.reason;
  }
}

export const makeVersionComparison = (
  http: HttpClient.HttpClient,
  current: { readonly version: string; readonly commit: string | undefined },
) => {
  const identityHttp = http.pipe(HttpClient.followRedirects());
  const commits = new Map<string, string>();
  const orders = new Map<string, number>();
  const running = parseForkReleaseVersion(current.version);
  const readDocument = Effect.fn("desktop.updates.readIdentityDocument")(function* (url: string) {
    yield* Effect.annotateCurrentSpan({
      document: url.includes("/compare/") ? "commit-comparison" : "release-metadata",
    });
    const response = yield* identityHttp.get(url, {
      headers: { Accept: "application/vnd.github+json", "User-Agent": "oh-my-t3code-updater" },
    });
    if (response.status !== 200) {
      return yield* new ForkUpdateIdentityError({
        reason: `Update identity request returned HTTP ${response.status}.`,
      });
    }
    return yield* response.text;
  }, Effect.timeout("15 seconds"));
  const resolveCommit = Effect.fn("desktop.updates.resolveReleaseCommit")(function* (
    version: string,
  ) {
    const cached = commits.get(version);
    if (cached !== undefined) return cached;
    if (version === current.version) {
      return yield* resolveRunningCommit();
    }
    const parsed = parseForkReleaseVersion(version);
    if (!parsed) {
      return yield* new ForkUpdateIdentityError({
        reason: "The update has no fork commit identity.",
      });
    }
    const metadata = yield* readDocument(
      cliReleaseAssetUrl(parsed.identity, RELEASE_METADATA_FILE),
    ).pipe(Effect.flatMap(decodeMetadata));
    if (
      metadata.version !== version ||
      metadata.releaseVersion !== parsed.identity ||
      metadata.commit === undefined ||
      !metadata.commit.startsWith(parsed.sha)
    ) {
      return yield* new ForkUpdateIdentityError({
        reason: "The release version and full commit identity do not match.",
      });
    }
    if (commits.size >= 32) {
      for (const version of commits.keys())
        if (version !== current.version) commits.delete(version);
    }
    commits.set(version, metadata.commit);
    return metadata.commit;
  });

  if (running && current.commit !== undefined && /^[0-9a-f]{40}$/.test(current.commit)) {
    if (current.commit.startsWith(running.sha)) commits.set(current.version, current.commit);
  }

  const resolveRunningCommit = Effect.fn("desktop.updates.resolveRunningCommit")(function* () {
    const embedded = current.commit;
    if (embedded === undefined || !/^[0-9a-f]{7,39}$/.test(embedded) || !running) {
      return yield* new ForkUpdateIdentityError({
        reason: "The running build has no matching full commit identity.",
      });
    }
    const metadata = yield* readDocument(
      cliReleaseAssetUrl(running.identity, RELEASE_METADATA_FILE),
    ).pipe(Effect.flatMap(decodeMetadata));
    if (
      metadata.version !== current.version ||
      metadata.releaseVersion !== running.identity ||
      metadata.commit === undefined ||
      !metadata.commit.startsWith(running.sha) ||
      !metadata.commit.startsWith(embedded)
    ) {
      return yield* new ForkUpdateIdentityError({
        reason: "The installed package and release commit identity do not match.",
      });
    }
    commits.set(current.version, metadata.commit);
    return metadata.commit;
  });

  return Effect.fn("desktop.updates.compareVersions")(function* (
    candidate: string,
    reference: string,
    offeredCommit?: string | null,
  ) {
    if (candidate === reference) return 0;
    const next = parseForkReleaseVersion(candidate);
    const previous = parseForkReleaseVersion(reference);
    if (!next && !previous) return compareSemverVersions(candidate, reference);
    if (!next) return -1;
    // Legacy fork releases used an unrelated increasing version; only their embedded commit orders the transition.
    if (previous && compareSemverVersions(next.base, previous.base) < 0) return -1;
    const target = yield* resolveCommit(candidate);
    if (offeredCommit !== undefined && offeredCommit !== target) {
      return yield* new ForkUpdateIdentityError({
        reason: "The updater manifest and release commit identity do not match.",
      });
    }
    const source = previous
      ? yield* resolveCommit(reference)
      : reference === current.version
        ? yield* resolveRunningCommit()
        : undefined;
    if (source === undefined || !/^[0-9a-f]{40}$/.test(source)) {
      return yield* new ForkUpdateIdentityError({
        reason: "The current build has no full commit for update ordering.",
      });
    }
    if (source === target) return 0;
    const key = `${source}...${target}`;
    const cachedOrder = orders.get(key);
    if (cachedOrder !== undefined) return cachedOrder;
    if (orders.size >= 64) orders.clear();
    // GitHub includes file patches only on page 1; later pages retain the ancestry summary.
    const comparison = yield* readDocument(
      `https://api.github.com/repos/${CLI_RELEASE_REPOSITORY}/compare/${source}...${target}?per_page=1&page=2`,
    ).pipe(Effect.flatMap(decodeComparison));
    if (
      comparison.status === "ahead" &&
      comparison.ahead_by > 0 &&
      comparison.behind_by === 0 &&
      comparison.merge_base_commit.sha === source
    ) {
      orders.set(key, 1);
      return 1;
    }
    if (
      comparison.status === "behind" &&
      comparison.behind_by > 0 &&
      comparison.ahead_by === 0 &&
      comparison.merge_base_commit.sha === target
    ) {
      orders.set(key, -1);
      return -1;
    }
    return yield* new ForkUpdateIdentityError({
      reason: "The update is not a proven fast-forward of the installed build.",
    });
  });
};
