import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as HttpClient from "effect/http/HttpClient";
import { FORK_RELEASES_API, parseForkRelease } from "./release.ts";

export class ForkReleaseCheckError extends Schema.TaggedError<ForkReleaseCheckError>()(
  "ForkReleaseCheckError",
  { reason: Schema.String, cause: Schema.Defect() },
) {
  override get message(): string {
    return this.reason;
  }
}

const isForkReleaseCheckError = Schema.is(ForkReleaseCheckError);

/** One unauthenticated API request, bounded across both response headers and body. */
export const fetchLatestForkRelease = Effect.fn("desktop.updates.fetchLatestForkRelease")(
  function* (http: HttpClient.HttpClient) {
    const response = yield* http.get(FORK_RELEASES_API, {
      headers: { Accept: "application/vnd.github+json", "User-Agent": "oh-my-t3code-updater" },
    });
    if (response.status !== 200) {
      return yield* new ForkReleaseCheckError({
        reason: `Latest release request returned HTTP ${response.status}.`,
        cause: null,
      });
    }
    const release = parseForkRelease(yield* response.json);
    if (release === undefined) {
      return yield* new ForkReleaseCheckError({
        reason: "The latest release has no valid stable Windows installer and updater manifest.",
        cause: null,
      });
    }
    return release;
  },
  Effect.timeout("5 seconds"),
  Effect.mapError((cause) =>
    isForkReleaseCheckError(cause)
      ? cause
      : new ForkReleaseCheckError({ reason: "Could not read the latest stable release.", cause }),
  ),
);
