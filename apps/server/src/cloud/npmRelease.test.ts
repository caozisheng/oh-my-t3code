import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { ServerNpmReleaseError } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as TestClock from "effect/testing/TestClock";
import { HttpClient, HttpClientResponse } from "effect/http";

import * as ProcessRunner from "../processRunner.ts";
import * as NpmRelease from "./npmRelease.ts";

const version = "0.1.14";
const releaseUrl = "https://api.github.com/repos/caozisheng/oh-my-t3code/releases";
const metadataUrl = `https://github.com/caozisheng/oh-my-t3code/releases/download/v${version}/release.json`;

const makeService = (http: HttpClient.HttpClient) =>
  NpmRelease.make().pipe(
    Effect.provideService(HttpClient.HttpClient, http),
    Effect.provideService(ProcessRunner.ProcessRunner, {
      run: () => Effect.die("release lookups must never run npm"),
    }),
    Effect.provideService(HostProcess.Environment, { PATH: "" }),
    Effect.provide(NodeServices.layer),
  );

it.effect.each(["latest", version])(
  "reads %s only from fork Releases and caches metadata",
  (spec) =>
    Effect.gen(function* () {
      const requests: string[] = [];
      const source = spec === "latest" ? `${releaseUrl}/latest` : `${releaseUrl}/tags/v${version}`;
      const service = yield* makeService(
        HttpClient.make((request) => {
          requests.push(request.url);
          expect([source, metadataUrl]).toContain(request.url);
          return Effect.succeed(
            HttpClientResponse.fromWeb(
              request,
              Response.json(
                request.url === source
                  ? { tag_name: `v${version}`, draft: false, prerelease: false }
                  : { version, databaseMigration: 42 },
              ),
            ),
          );
        }),
      );
      expect(yield* service.get({ spec })).toEqual({ version, databaseMigration: 42 });
      expect(yield* service.get({ spec })).toEqual({ version, databaseMigration: 42 });
      expect(requests).toEqual([source, metadataUrl]);
      yield* TestClock.adjust("1 minute");
      expect(yield* service.get({ spec })).toEqual({ version, databaseMigration: 42 });
      expect(requests).toHaveLength(4);
    }),
);

it.effect.each([404, 403, 500])("handles GitHub HTTP %s without falling back to npm", (status) =>
  Effect.gen(function* () {
    const requests: string[] = [];
    const service = yield* makeService(
      HttpClient.make((request) => {
        requests.push(request.url);
        return Effect.succeed(HttpClientResponse.fromWeb(request, new Response("", { status })));
      }),
    );
    if (status === 404) expect(yield* service.get({ spec: "latest" })).toBeNull();
    else
      expect(yield* service.get({ spec: "latest" }).pipe(Effect.flip)).toBeInstanceOf(
        ServerNpmReleaseError,
      );
    expect(requests).toEqual([`${releaseUrl}/latest`]);
  }),
);

it.effect.each([
  { tag_name: "v0.1.15-nightly.20261202.1", draft: false, prerelease: true },
  { tag_name: `v${version}`, draft: true, prerelease: false },
  { tag_name: `v${version}`, draft: false, prerelease: true },
])("never offers draft or prerelease metadata: %j", (release) =>
  Effect.gen(function* () {
    const service = yield* makeService(
      HttpClient.make((request) =>
        Effect.succeed(HttpClientResponse.fromWeb(request, Response.json(release))),
      ),
    );
    expect(yield* service.get({ spec: "latest" })).toBeNull();
  }),
);

it.effect.each([
  { version: "9.9.9", databaseMigration: 42 },
  { version },
  { version, databaseMigration: -1 },
  { version, databaseMigration: 1.5 },
])("refuses invalid migration metadata: %j", (metadata) =>
  Effect.gen(function* () {
    const service = yield* makeService(
      HttpClient.make((request) =>
        Effect.succeed(
          HttpClientResponse.fromWeb(
            request,
            Response.json(
              request.url === metadataUrl
                ? metadata
                : { tag_name: `v${version}`, draft: false, prerelease: false },
            ),
          ),
        ),
      ),
    );
    expect(yield* service.get({ spec: "latest" }).pipe(Effect.flip)).toBeInstanceOf(
      ServerNpmReleaseError,
    );
  }),
);

it.effect.each(["nightly", "0.1.15-nightly.20261202.1", "../other", "other@latest", "*"])(
  "refuses unsupported release requests before any network request: %s",
  (spec) =>
    Effect.gen(function* () {
      const service = yield* makeService(
        HttpClient.make(() => Effect.die("must not contact a release source")),
      );
      expect(yield* service.get({ spec }).pipe(Effect.flip)).toBeInstanceOf(ServerNpmReleaseError);
    }),
);
