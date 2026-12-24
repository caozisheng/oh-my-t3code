import { assert, describe, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import { FORK_RELEASES_API } from "./release.ts";
import { fetchLatestForkRelease } from "./releaseFetch.ts";

const latest = {
  tag_name: "v0.1.17.0123abcd",
  draft: false,
  prerelease: false,
  assets: [
    { name: "oh-my-t3code-0.1.17-g0123abcd-0123abcd.exe", size: 1024 },
    { name: "latest.yml", size: 128 },
  ],
};

describe("fetchLatestForkRelease", () => {
  it.effect("makes a single unauthenticated latest-release request", () =>
    Effect.gen(function* () {
      const requests: Array<string> = [];
      const http = HttpClient.make((request) => {
        requests.push(request.url);
        assert.isUndefined(request.headers.authorization);
        return Effect.succeed(HttpClientResponse.fromWeb(request, Response.json(latest)));
      });
      const result = yield* fetchLatestForkRelease(http);
      assert.equal(result.version, "0.1.17-g0123abcd");
      assert.deepEqual(requests, [FORK_RELEASES_API]);
    }),
  );

  it.effect("reports failed and invalid checks instead of claiming that the app is current", () =>
    Effect.gen(function* () {
      for (const response of [
        new Response(null, { status: 503 }),
        Response.json({ ...latest, draft: true }),
      ]) {
        const http = HttpClient.make((request) =>
          Effect.succeed(HttpClientResponse.fromWeb(request, response)),
        );
        const failure = yield* fetchLatestForkRelease(http).pipe(Effect.flip);
        assert.equal(failure._tag, "ForkReleaseCheckError");
      }
    }),
  );

  it.effect("bounds a stalled HTTP 200 response body to five seconds", () =>
    Effect.gen(function* () {
      const started = yield* Deferred.make<void>();
      const http = HttpClient.make((request) =>
        Deferred.succeed(started, undefined).pipe(
          Effect.as(
            HttpClientResponse.fromWeb(
              request,
              new Response(
                new ReadableStream({
                  start(controller) {
                    controller.enqueue(new TextEncoder().encode('{"tag_name":'));
                  },
                }),
              ),
            ),
          ),
        ),
      );
      const checking = yield* fetchLatestForkRelease(http).pipe(Effect.flip, Effect.forkChild);
      yield* Deferred.await(started);
      yield* TestClock.adjust("5 seconds");
      const error = yield* Fiber.join(checking);
      assert.equal(error._tag, "ForkReleaseCheckError");
    }),
  );
});
