// oxlint-disable effecttsgo/node-builtin-import -- Intercepts the spawn electron-updater requires natively.
// electron-updater requires Electron natively, outside vi.mock's reach, and builds its
// autoUpdater singleton as soon as it is imported.
const nativeUpdater = vi.hoisted(() => {
  const NodeModule = process.getBuiltinModule("node:module");
  const NodeEvents = process.getBuiltinModule("node:events");
  const require = NodeModule.createRequire(import.meta.url);
  const electronPath = NodeModule.createRequire(require.resolve("electron-updater")).resolve(
    "electron",
  );
  const electronModule = new NodeModule.Module(electronPath);
  electronModule.filename = electronPath;
  electronModule.loaded = true;
  electronModule.exports = {
    app: {
      getVersion: () => "1.0.0-gffffffff",
      getName: () => "T3 Code",
      isPackaged: true,
      quit: () => undefined,
      once: () => undefined,
    },
    autoUpdater: new NodeEvents.EventEmitter(),
  };
  require.cache[electronPath] = electronModule;
  return electronModule.exports.autoUpdater as InstanceType<typeof NodeEvents.EventEmitter>;
});
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as TestClock from "effect/testing/TestClock";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import { autoUpdater } from "electron-updater";
import type * as NodeChildProcess from "node:child_process";
import * as NodeModule from "node:module";
import { vi } from "vite-plus/test";
import * as ElectronUpdater from "./ElectronUpdater.ts";
import { makeVersionComparison } from "../updates/forkUpdates.ts";

const childProcess = NodeModule.createRequire(import.meta.url)("node:child_process") as {
  spawn: (
    command: string,
    args: ReadonlyArray<string>,
    options: NodeChildProcess.SpawnOptions,
  ) => NodeChildProcess.ChildProcess;
};

it.effect.each([
  { result: "ahead", accepted: true },
  { result: "behind", accepted: false },
  { result: "diverged", accepted: false },
  { result: "wrong-base", accepted: false },
  { result: "wrong-metadata", accepted: false },
  { result: "wrong-manifest", accepted: false },
  { result: "unavailable", accepted: false },
  { result: "redirect-loop", accepted: false },
])("orders fork updates by verified commits: $result", ({ result, accepted }) =>
  Effect.gen(function* () {
    const running = "f".repeat(40);
    const target = `01234567${"a".repeat(32)}`;
    const current = "1.0.0-gffffffff";
    const candidate = "1.0.0-g01234567";
    const http = HttpClient.make((request) =>
      Effect.succeed(
        HttpClientResponse.fromWeb(
          request,
          request.url.startsWith("https://github.com/") || result === "redirect-loop"
            ? new Response(null, {
                status: 302,
                headers: {
                  Location: `https://release-assets.githubusercontent.com${new URL(request.url).pathname}`,
                },
              })
            : result === "unavailable"
              ? new Response(null, { status: 503 })
              : Response.json(
                  request.url.includes("release.json")
                    ? {
                        version: candidate,
                        releaseVersion: "1.0.0.01234567",
                        commit: result === "wrong-metadata" ? running : target,
                        databaseMigration: 1,
                      }
                    : {
                        status: result === "wrong-base" ? "ahead" : result,
                        ahead_by: result === "behind" ? 0 : 2,
                        behind_by: result === "behind" || result === "diverged" ? 2 : 0,
                        merge_base_commit: {
                          sha: result === "behind" || result === "wrong-base" ? target : running,
                        },
                      },
                ),
        ),
      ),
    );
    const compare = makeVersionComparison(http, { version: current, commit: running });
    const semver = NodeModule.createRequire(
      NodeModule.createRequire(import.meta.url).resolve("electron-updater"),
    )("semver") as { parse: (version: string) => typeof autoUpdater.currentVersion };
    const internals = autoUpdater as unknown as {
      isUpdateAvailable: (info: { version: string; commit: string }) => Promise<boolean>;
    };
    yield* Effect.acquireRelease(
      Effect.sync(() => {
        const original = {
          currentVersion: autoUpdater.currentVersion,
          isUpdateAvailable: internals.isUpdateAvailable,
        };
        Object.assign(autoUpdater, { currentVersion: semver.parse(current) });
        return original;
      }),
      (original) => Effect.sync(() => Object.assign(autoUpdater, original)),
    );
    yield* ElectronUpdater.make.setVersionComparison(compare);
    const available = yield* Effect.tryPromise({
      try: () =>
        internals.isUpdateAvailable({
          version: candidate,
          commit: result === "wrong-manifest" ? running : target,
        }),
      catch: (cause) =>
        new ElectronUpdater.ElectronUpdaterCheckForUpdatesError({ channel: "latest", cause }),
    }).pipe(Effect.orElseSucceed(() => false));
    assert.equal(available, accepted);
    assert.equal(yield* compare(current, current), 0);
    if (accepted) {
      assert.equal(yield* compare("0.9.9-gaaaaaaaa", current), -1);
      assert.equal(yield* compare(candidate, current), 1);
    }
  }).pipe(Effect.scoped),
);

it.effect("detects a descendant without downloading the comparison's file patches", () =>
  Effect.gen(function* () {
    const current = "0.1.15-g6968118b";
    const candidate = "0.1.16-g8540d8ef";
    const running = "6968118b43ce169ccf3822018c2442e1b17b744d";
    const target = "8540d8ef43790383255067cf3068198ce2ee49a9";
    const comparisonStarted = yield* Deferred.make<void>();
    const http = HttpClient.make((request) => {
      if (request.url.includes("release.json")) {
        return Effect.succeed(
          HttpClientResponse.fromWeb(
            request,
            Response.json({
              version: candidate,
              releaseVersion: "0.1.16.8540d8ef",
              commit: target,
              databaseMigration: 137,
            }),
          ),
        );
      }
      const response =
        new URL(request.url).searchParams.get("page") === "2"
          ? Response.json({
              status: "ahead",
              ahead_by: 205,
              behind_by: 0,
              merge_base_commit: { sha: running },
              commits: [],
            })
          : new Response(
              new ReadableStream({
                start(controller) {
                  controller.enqueue(new TextEncoder().encode('{"files":['));
                },
              }),
            );
      return Deferred.succeed(comparisonStarted, undefined).pipe(
        Effect.as(HttpClientResponse.fromWeb(request, response)),
      );
    });
    const compare = makeVersionComparison(http, { version: current, commit: running });
    const checking = yield* compare(candidate, current, target).pipe(Effect.forkChild);
    yield* Deferred.await(comparisonStarted);
    yield* TestClock.adjust("15 seconds");
    assert.equal(yield* Fiber.join(checking), 1);
  }),
);

it.effect("uses release metadata to complete ancestry checks for legacy short identities", () =>
  Effect.gen(function* () {
    const current = "0.1.15-g918f7aca";
    const shortCommit = "918f7acad485";
    const fullCurrent = shortCommit + "a".repeat(28);
    const http = HttpClient.make((request) =>
      Effect.succeed(
        HttpClientResponse.fromWeb(
          request,
          request.url.startsWith("https://github.com/")
            ? new Response(null, {
                status: 302,
                headers: {
                  Location: `https://release-assets.githubusercontent.com${new URL(request.url).pathname}`,
                },
              })
            : request.url.includes("release.json")
              ? Response.json({
                  version: request.url.includes("42502d96") ? "0.1.15-g42502d96" : current,
                  releaseVersion: request.url.includes("42502d96")
                    ? "0.1.15.42502d96"
                    : "0.1.15.918f7aca",
                  commit: request.url.includes("42502d96")
                    ? "42502d96" + "b".repeat(32)
                    : fullCurrent,
                  databaseMigration: 1,
                })
              : Response.json({
                  status: "ahead",
                  ahead_by: 1,
                  behind_by: 0,
                  merge_base_commit: { sha: fullCurrent },
                }),
        ),
      ),
    );
    const compare = makeVersionComparison(http, { version: current, commit: shortCommit });
    assert.equal(yield* compare("0.1.15-g42502d96", current), 1);
  }),
);

describe.skipIf(HostProcess.Platform.defaultValue() !== "darwin")(
  "ElectronUpdater macOS install",
  () => {
    it.effect(
      "retries a failed macOS install without fetching the staged archive again and stages a replacement",
      () =>
        Effect.gen(function* () {
          const updater = yield* ElectronUpdater.ElectronUpdater;
          autoUpdater.logger = null;
          yield* updater.setAutoInstallOnAppQuit(false);
          const checkForUpdates = vi
            .fn(() => nativeUpdater.emit("update-downloaded"))
            .mockImplementationOnce(() =>
              nativeUpdater.emit("error", new Error("Local feed unavailable")),
            );
          const quitAndInstall = vi.fn().mockImplementationOnce(() => {
            nativeUpdater.emit("error", new Error("Installer refused to relaunch"));
          });
          Object.assign(nativeUpdater, { checkForUpdates, quitAndInstall });
          const before = nativeUpdater.listenerCount("update-downloaded");
          const failure = yield* Effect.flip(updater.prepareInstall);
          assert.equal(failure._tag, "ElectronUpdaterQuitAndInstallError");
          assert.equal(nativeUpdater.listenerCount("update-downloaded"), before);
          assert.equal(quitAndInstall.mock.calls.length, 0);
          checkForUpdates.mockClear();
          checkForUpdates.mockImplementationOnce(() => true);
          const slow = yield* updater.prepareInstall.pipe(Effect.flip, Effect.forkChild);
          yield* TestClock.adjust("45 seconds");
          assert.equal((yield* Fiber.join(slow))._tag, "ElectronUpdaterQuitAndInstallError");
          const retry = yield* updater.prepareInstall.pipe(
            Effect.forkChild({ startImmediately: true }),
          );
          assert.equal(checkForUpdates.mock.calls.length, 1);
          nativeUpdater.emit("update-downloaded");
          yield* Fiber.join(retry);
          assert.equal(nativeUpdater.listenerCount("update-downloaded"), before);
          assert.equal(quitAndInstall.mock.calls.length, 0);
          const onError = vi.fn();
          yield* updater.on("error", onError);
          const install = updater.quitAndInstall({ isSilent: true, isForceRunAfter: true });
          yield* install;
          assert.equal(onError.mock.calls.length, 1);

          yield* updater.prepareInstall;
          yield* install;
          assert.equal(checkForUpdates.mock.calls.length, 1);
          assert.equal(quitAndInstall.mock.calls.length, 2);

          autoUpdater.emit("update-downloaded", {
            version: "1.0.2",
            downloadedFile: "/cache/update.zip",
            files: [],
            path: "update.zip",
            sha512: "test",
            releaseDate: "2026-12-14T00:00:00Z",
          });
          yield* updater.prepareInstall;
          assert.equal(checkForUpdates.mock.calls.length, 2);
        }).pipe(Effect.provide(ElectronUpdater.layer)),
    );
  },
);

describe.skipIf(HostProcess.Platform.defaultValue() !== "linux")(
  "ElectronUpdater AppImage install",
  () => {
    it.live("relaunches the installed AppImage without the updating process's descriptors", () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const dir = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-appimage-install-" });
        const appImagePath = path.join(dir, "T3-Code.AppImage");
        const stagedPath = path.join(dir, "T3-Code-1.0.1.AppImage");
        const fdReportPath = path.join(dir, "relaunched-fds.txt");
        yield* fileSystem.writeFileString(appImagePath, "old AppImage");
        yield* fileSystem.writeFileString(
          stagedPath,
          `#!/bin/sh\nls /proc/self/fd > '${fdReportPath}'\n`,
        );
        yield* fileSystem.chmod(stagedPath, 0o755);

        yield* Effect.acquireRelease(
          Effect.sync(() => vi.stubEnv("APPIMAGE", appImagePath)),
          () => Effect.sync(() => vi.unstubAllEnvs()),
        );

        autoUpdater.logger = null;
        Object.assign(autoUpdater, {
          downloadedUpdateHelper: {
            file: stagedPath,
            downloadedFileInfo: { isAdminRightsRequired: false },
          },
        });

        // Electron's main process holds the AppImage runtime's keepalive pipe and some
        // Chromium files without O_CLOEXEC. Node cannot hold such a descriptor, so the
        // relaunch runs with fd 7 opened that way to stand in for them.
        const relaunched = yield* Deferred.make<void>();
        const realSpawn = childProcess.spawn;
        yield* Effect.acquireRelease(
          Effect.sync(() => {
            childProcess.spawn = (command, args, options) => {
              const child = realSpawn(
                "bash",
                ["-c", 'exec 7</dev/null; exec "$@"', "leaky-parent", command, ...args],
                options,
              );
              child.once("exit", () => Deferred.doneUnsafe(relaunched, Effect.void));
              return child;
            };
            NodeModule.syncBuiltinESMExports();
          }),
          () =>
            Effect.sync(() => {
              childProcess.spawn = realSpawn;
              NodeModule.syncBuiltinESMExports();
            }),
        );

        const electronUpdater = yield* ElectronUpdater.ElectronUpdater;
        yield* electronUpdater.quitAndInstall({ isSilent: true, isForceRunAfter: true });
        yield* Deferred.await(relaunched);

        const descriptors = (yield* fileSystem.readFileString(fdReportPath)).trim().split("\n");
        assert.notInclude(
          descriptors,
          "7",
          `relaunched AppImage inherited the updating process's fd 7 (open fds: ${descriptors.join(" ")})`,
        );
      }).pipe(Effect.provide([ElectronUpdater.layer, NodeServices.layer])),
    );
  },
);
