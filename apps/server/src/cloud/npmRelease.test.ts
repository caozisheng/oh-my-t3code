import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { ServerNpmReleaseError } from "@t3tools/contracts/server";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as TestClock from "effect/testing/TestClock";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as ProcessRunner from "../processRunner.ts";
import * as NpmRelease from "./npmRelease.ts";

const version = "0.1.14";
const releaseUrl = "https://api.github.com/repos/caozisheng/oh-my-t3code/releases";

const makeService = (http: HttpClient.HttpClient) =>
  NpmRelease.make().pipe(
    Effect.provideService(HttpClient.HttpClient, http),
    Effect.provideService(ProcessRunner.ProcessRunner, {
      run: () => Effect.die("release lookups must never run npm"),
    }),
    Effect.provideService(HostProcess.Environment, { PATH: "" }),
    Effect.provide(NodeServices.layer),
  );

it.effect.each([
  { spec: "latest", identity: version },
  { spec: version, identity: version },
  { spec: "latest", identity: "0.1.13.01234567" },
  { spec: "0.1.13.89abcdef", identity: "0.1.13.89abcdef" },
  { spec: "0.1.15-g01234567", identity: "0.1.15.01234567", appVersion: "0.1.15-g01234567" },
  { spec: "latest", identity: "0.1.15.01234567", appVersion: "0.1.15-g01234567" },
])(
  "reads $spec from release $identity and caches its internal app version",
  ({ spec, identity, appVersion = version }) =>
    Effect.gen(function* () {
      const requests: string[] = [];
      const source = spec === "latest" ? `${releaseUrl}/latest` : `${releaseUrl}/tags/v${identity}`;
      const metadataSource = `https://github.com/caozisheng/oh-my-t3code/releases/download/v${identity}/release.json`;
      const service = yield* makeService(
        HttpClient.make((request) => {
          requests.push(request.url);
          expect([source, metadataSource]).toContain(request.url);
          return Effect.succeed(
            HttpClientResponse.fromWeb(
              request,
              Response.json(
                request.url === source
                  ? { tag_name: `v${identity}`, draft: false, prerelease: false }
                  : {
                      version: appVersion,
                      ...(appVersion.includes("-g") ? { commit: `01234567${"a".repeat(32)}` } : {}),
                      ...(identity !== version ? { releaseVersion: identity } : {}),
                      databaseMigration: 42,
                    },
              ),
            ),
          );
        }),
      );
      expect(yield* service.get({ spec })).toEqual({ version: appVersion, databaseMigration: 42 });
      expect(yield* service.get({ spec })).toEqual({ version: appVersion, databaseMigration: 42 });
      expect(requests).toEqual([source, metadataSource]);
      yield* TestClock.adjust("1 minute");
      expect(yield* service.get({ spec })).toEqual({ version: appVersion, databaseMigration: 42 });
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
    for (let attempt = 0; attempt < 2; attempt += 1) {
      if (status === 404) expect(yield* service.get({ spec: "latest" })).toBeNull();
      else
        expect(yield* service.get({ spec: "latest" }).pipe(Effect.flip)).toBeInstanceOf(
          ServerNpmReleaseError,
        );
    }
    expect(requests).toEqual(
      status === 404 ? [`${releaseUrl}/latest`] : [`${releaseUrl}/latest`, `${releaseUrl}/latest`],
    );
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
  { identity: version, metadata: { version: "9.9.9", databaseMigration: 42 } },
  { identity: version, metadata: { version } },
  { identity: version, metadata: { version, databaseMigration: -1 } },
  { identity: version, metadata: { version, databaseMigration: 1.5 } },
  { identity: "0.1.13.01234567", metadata: { version, databaseMigration: 42 } },
  {
    identity: "0.1.15.01234567",
    metadata: {
      version: "0.1.15-g01234567",
      releaseVersion: "0.1.15.01234567",
      databaseMigration: 42,
    },
  },
  {
    identity: "0.1.15.01234567",
    metadata: {
      version: "0.1.15-g01234567",
      releaseVersion: "0.1.15.01234567",
      commit: "b".repeat(40),
      databaseMigration: 42,
    },
  },
  {
    identity: "0.1.13.01234567",
    metadata: { version, releaseVersion: "0.1.13.89abcdef", databaseMigration: 42 },
  },
])("refuses invalid compatibility metadata: %j", ({ identity, metadata }) =>
  Effect.gen(function* () {
    const service = yield* makeService(
      HttpClient.make((request) =>
        Effect.succeed(
          HttpClientResponse.fromWeb(
            request,
            Response.json(
              request.url ===
                `https://github.com/caozisheng/oh-my-t3code/releases/download/v${identity}/release.json`
                ? metadata
                : { tag_name: `v${identity}`, draft: false, prerelease: false },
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
