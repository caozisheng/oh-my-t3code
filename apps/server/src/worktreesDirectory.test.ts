import { describe, expect, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as ServerConfig from "./config.ts";
import * as ServerSettings from "./serverSettings.ts";

import {
  PROJECT_WORKTREES_DIRECTORY,
  makeIsManagedWorktreePath,
  resolveWorktreesDirectory,
} from "./worktreesDirectory.ts";

describe("resolveWorktreesDirectory", () => {
  it.effect("uses the project .worktrees folder when selected", () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const projectRoot = path.resolve("projects", "app");
      expect(
        resolveWorktreesDirectory(
          PROJECT_WORKTREES_DIRECTORY,
          path.resolve("t3-worktrees"),
          path,
          path.resolve("home", "user"),
          projectRoot,
        ),
      ).toBe(path.resolve(projectRoot, ".worktrees"));
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("requires a project root for the project worktree location", () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      expect(
        resolveWorktreesDirectory(
          PROJECT_WORKTREES_DIRECTORY,
          path.resolve("t3-worktrees"),
          path,
          path.resolve("home", "user"),
        ),
      ).toBeNull();
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("keeps the existing default and custom directory behavior", () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const defaultDir = path.resolve("t3-worktrees");
      const customDir = path.resolve("custom-worktrees");
      expect(resolveWorktreesDirectory("", defaultDir, path, path.resolve("home", "user"))).toBe(
        defaultDir,
      );
      expect(
        resolveWorktreesDirectory(customDir, defaultDir, path, path.resolve("home", "user")),
      ).toBe(customDir);
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});

it.effect("recognizes project-local worktrees after the option is disabled", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const projectRoot = yield* fs.realPath(yield* fs.makeTempDirectoryScoped());
    const isManaged = yield* makeIsManagedWorktreePath;
    const worktree = path.join(projectRoot, ".worktrees", "app", "feature");
    expect(yield* isManaged(worktree, projectRoot)).toBe(true);
    expect(yield* isManaged(path.join(projectRoot, ".worktrees", "feature"), projectRoot)).toBe(
      true,
    );
    expect(yield* isManaged(path.join(projectRoot, ".worktrees", "feature"))).toBe(false);
    expect(yield* isManaged(worktree)).toBe(false);
    expect(yield* isManaged(path.join(projectRoot, "src", "app", "feature"), projectRoot)).toBe(
      false,
    );
  }).pipe(
    Effect.provide(
      ServerSettings.layerTest({ worktreesInProjectDirectory: false }).pipe(
        Layer.provideMerge(
          ServerConfig.layerTest(process.cwd(), { prefix: "project-worktree-path-" }),
        ),
        Layer.provideMerge(NodeServices.layer),
      ),
    ),
  ),
);
