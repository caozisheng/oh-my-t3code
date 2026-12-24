import {
  ServerNpmReleaseError,
  ServerNpmReleaseInput,
  type ServerNpmRelease,
} from "@t3tools/contracts/server";
import {
  CLI_RELEASE_REPOSITORY,
  RELEASE_METADATA_FILE,
  ReleaseMetadata,
  cliReleaseAssetUrl,
  parseForkReleaseVersion,
} from "@t3tools/shared/cliRelease";
import * as Cache from "effect/Cache";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as HttpClient from "effect/http/HttpClient";

const GitHubRelease = Schema.Struct({
  tag_name: Schema.String,
  draft: Schema.Boolean,
  prerelease: Schema.Boolean,
});
const decodeRelease = Schema.decodeUnknownEffect(Schema.fromJsonString(GitHubRelease));
const decodeMetadata = Schema.decodeUnknownEffect(Schema.fromJsonString(ReleaseMetadata));
const decodeInput = Schema.decodeUnknownEffect(ServerNpmReleaseInput);
const isReleaseError = Schema.is(ServerNpmReleaseError);

// Keep the RPC/service name compatible with clients that already use the release lookup.
export class NpmRelease extends Context.Service<
  NpmRelease,
  {
    readonly get: (
      input: ServerNpmReleaseInput,
    ) => Effect.Effect<ServerNpmRelease | null, ServerNpmReleaseError>;
  }
>()("t3/cloud/npmRelease") {}

export const make = Effect.fn("NpmRelease.make")(function* () {
  const http = yield* HttpClient.HttpClient;
  const cache = yield* Cache.makeWith(
    Effect.fn("NpmRelease.lookup")(
      function* (spec: string) {
        const identity = parseForkReleaseVersion(spec)?.identity ?? spec;
        const endpoint = spec === "latest" ? "latest" : `tags/v${identity}`;
        const response = yield* http.get(
          `https://api.github.com/repos/${CLI_RELEASE_REPOSITORY}/releases/${endpoint}`,
        );
        if (response.status === 404) return null;
        if (response.status !== 200)
          return yield* new ServerNpmReleaseError({
            reason: "Could not check oh-my-t3code Releases.",
          });
        const release = yield* decodeRelease(yield* response.text);
        if (
          release.draft ||
          release.prerelease ||
          !/^v\d+\.\d+\.\d+(?:\.[0-9a-f]{8})?$/.test(release.tag_name)
        )
          return null;
        const version = release.tag_name.slice(1);
        if (spec !== "latest" && identity !== version)
          return yield* new ServerNpmReleaseError({
            reason: "The release tag does not match the requested version.",
          });
        const metadata = yield* http.get(cliReleaseAssetUrl(version, RELEASE_METADATA_FILE));
        if (metadata.status !== 200)
          return yield* new ServerNpmReleaseError({
            reason: "This release has no update compatibility metadata.",
          });
        const decoded = yield* decodeMetadata(yield* metadata.text);
        if (parseForkReleaseVersion(spec) && decoded.version !== spec) {
          return yield* new ServerNpmReleaseError({
            reason: "The release metadata does not match the requested internal version.",
          });
        }
        const fork = parseForkReleaseVersion(decoded.version);
        if (
          /^\d+\.\d+\.\d+$/.test(version)
            ? decoded.version !== version
            : decoded.releaseVersion !== version ||
              (fork !== undefined &&
                (fork.identity !== version ||
                  decoded.commit === undefined ||
                  !decoded.commit.startsWith(fork.sha)))
        )
          return yield* new ServerNpmReleaseError({
            reason: "The release compatibility metadata does not match its version.",
          });
        return { version: decoded.version, databaseMigration: decoded.databaseMigration };
      },
      Effect.timeout(Duration.seconds(15)),
      Effect.mapError((cause) =>
        isReleaseError(cause)
          ? cause
          : new ServerNpmReleaseError({
              reason: "Could not read oh-my-t3code release metadata.",
            }),
      ),
    ),
    {
      capacity: 32,
      timeToLive: (exit) => (Exit.isSuccess(exit) ? Duration.minutes(1) : Duration.zero),
    },
  );
  return NpmRelease.of({
    get: Effect.fn("NpmRelease.get")(function* (input) {
      const { spec } = yield* decodeInput(input).pipe(
        Effect.mapError(
          // oxlint-disable-next-line t3code/require-error-cause -- RPC wire error with no cause field; the reason already names the invalid input
          () => new ServerNpmReleaseError({ reason: "Invalid release version or track." }),
        ),
      );
      if (spec !== "latest" && !/^\d+\.\d+\.\d+(?:\.[0-9a-f]{8}|-g[0-9a-f]{8})?$/.test(spec)) {
        return yield* new ServerNpmReleaseError({
          reason: "Only stable oh-my-t3code releases are supported. Nightly updates are disabled.",
        });
      }
      return yield* Cache.get(cache, spec);
    }),
  });
});

export const layer = Layer.effect(NpmRelease, make());
