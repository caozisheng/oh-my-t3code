// oxlint-disable-next-line effecttsgo/node-builtin-import -- The recovery fixture needs filesystem inode identity.
import * as NodeFSP from "node:fs/promises";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, it } from "@effect/vitest";
import { CommandId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { TaskFolder } from "@t3tools/contracts/workspaceFolders";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as ServerConfig from "../config.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as CommandReceiptStore from "../orchestration-v2/CommandReceiptStore.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ProviderSessionManager from "../orchestration-v2/ProviderSessionManager.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as TerminalManager from "../terminal/Manager.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import * as TaskFolderStore from "./TaskFolderStore.ts";
import * as WorktreeMigration from "./WorktreeMigration.ts";

const projectId = ProjectId.make("migration-project");
const threadId = ThreadId.make("migration-thread");

const fixture = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const processes = yield* VcsProcess.VcsProcess;
  const config = yield* ServerConfig.ServerConfig;
  const base = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: "migration-" }));
  const repository = path.join(base, "repository");
  const target = path.join(base, "new-worktrees");
  const source = path.join(config.worktreesDir, "repository", "feature");
  const destination = path.join(target, "repository", "feature");
  const run = (cwd: string, args: ReadonlyArray<string>) =>
    processes
      .run({
        command: "git",
        operation: "worktree-migration-test",
        cwd,
        args,
      })
      .pipe(Effect.map((result) => result.stdout.trim()));
  yield* fs.makeDirectory(repository);
  yield* run(repository, ["init", "-b", "main"]);
  yield* run(repository, ["config", "user.name", "Migration test"]);
  yield* run(repository, ["config", "user.email", "migration@example.test"]);
  yield* fs.writeFileString(path.join(repository, "tracked.txt"), "initial");
  yield* run(repository, ["add", "."]);
  yield* run(repository, ["commit", "-m", "initial"]);
  yield* fs.makeDirectory(path.dirname(source), { recursive: true });
  yield* run(repository, ["worktree", "add", "-b", "feature", source]);
  yield* fs.writeFileString(path.join(source, "tracked.txt"), "staged");
  yield* run(source, ["add", "."]);
  yield* fs.writeFileString(path.join(source, "tracked.txt"), "unstaged");
  yield* fs.writeFileString(path.join(source, "untracked.txt"), "keep me");
  const state = {
    worktreePath: source,
    busy: false,
    failCommit: false,
    commits: 0,
    folder: null as TaskFolder | null,
    retiredFolder: null as string | null,
  };
  const dependencies = Layer.mergeAll(
    CommandReceiptStore.layer.pipe(Layer.provide(SqlitePersistence.layerMemory)),
    ServerSettings.layerTest({ worktreesDirectory: target }),
    Layer.mock(ProjectStore.ProjectStoreV2)({
      list: () => Effect.succeed([{ projectId, workspaceRoot: repository } as never]),
    }),
    Layer.mock(ProjectionStore.ProjectionStoreV2)({
      getThread: () => Effect.succeed({ projectId } as never),
      getThreadWorktreePaths: () =>
        Effect.sync(() => [{ threadId, worktreePath: state.worktreePath }]),
      getThreadRecords: () =>
        Effect.sync(
          () =>
            ({
              runs: [],
              runtimeRequests: [],
              providerSessions: [],
            }) as never,
        ),
    }),
    Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({
      isLive: () => Effect.succeed(false),
    }),
    Layer.mock(TerminalManager.TerminalManager)({
      listMetadata: Effect.sync(() =>
        state.busy ? [{ status: "running", cwd: source, worktreePath: source } as never] : [],
      ),
    }),
    Layer.mock(TaskFolderStore.TaskFolderStore)({
      list: Effect.sync(() => (state.folder === null ? [] : [state.folder])),
      put: (folder) =>
        Effect.sync(() => {
          state.folder = folder;
        }),
      remove: (root) =>
        Effect.sync(() => {
          state.retiredFolder = root;
        }),
    }),
    Layer.mock(Orchestrator.OrchestratorV2)({
      dispatch: (command) =>
        Effect.suspend(() => {
          if (state.failCommit)
            return Effect.fail(
              new Orchestrator.OrchestratorDispatchError({
                commandId: CommandId.make("failed-migration"),
                commandType: command.type,
                cause: "busy",
              }),
            );
          if (command.type === "thread.worktree.relocate") state.worktreePath = command.targetRoot;
          state.commits++;
          return Effect.succeed({ sequence: 1, storedEvents: [] });
        }),
    }),
  );
  const migrate = WorktreeMigration.layer.pipe(Layer.provideMerge(dependencies));
  return { fs, path, base, config, target, repository, source, destination, state, run, migrate };
});

const layer = VcsProcess.layer.pipe(
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "migration-config-" })),
  Layer.provideMerge(Layer.merge(NodeServices.layer, NodeCrypto.layer)),
);

it.live("copies dirty worktrees and repairs Git before retiring the source", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    const before = yield* f.run(f.source, ["status", "--porcelain=v1"]);
    yield* Effect.gen(function* () {
      const migration = yield* WorktreeMigration.WorktreeMigration;
      yield* migration.runNow;
      assert.equal(f.state.worktreePath, f.destination);
      assert.isFalse(yield* f.fs.exists(f.source));
      assert.equal(yield* f.run(f.destination, ["status", "--porcelain=v1"]), before);
      assert.equal(
        yield* f.fs.readFileString(f.path.join(f.destination, "untracked.txt")),
        "keep me",
      );
      assert.equal(yield* f.run(f.destination, ["symbolic-ref", "--short", "HEAD"]), "feature");
      assert.include(
        yield* f.run(f.repository, ["worktree", "list", "--porcelain"]),
        f.destination.replaceAll("\\", "/"),
      );
      yield* migration.runNow;
      assert.equal(f.state.commits, 1);
    }).pipe(Effect.provide(f.migrate));
  }).pipe(Effect.provide(layer), Effect.scoped),
);

it.live("defers occupied worktrees and keeps destination conflicts intact", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    yield* Effect.gen(function* () {
      const migration = yield* WorktreeMigration.WorktreeMigration;
      f.state.busy = true;
      assert.equal((yield* migration.runNow).entries[0]?.outcome, "pending");
      assert.isTrue(yield* f.fs.exists(f.source));
      assert.isFalse(yield* f.fs.exists(f.destination));
      f.state.busy = false;
      yield* f.fs.makeDirectory(f.destination, { recursive: true });
      yield* f.fs.writeFileString(f.path.join(f.destination, "mine.txt"), "do not overwrite");
      assert.equal((yield* migration.runNow).entries[0]?.outcome, "failed");
      assert.equal(
        yield* f.fs.readFileString(f.path.join(f.destination, "mine.txt")),
        "do not overwrite",
      );
      assert.equal(f.state.worktreePath, f.source);
    }).pipe(Effect.provide(f.migrate));
  }).pipe(Effect.provide(layer), Effect.scoped),
);

it.live("repairs the original Git registration when committing paths fails", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    f.state.failCommit = true;
    yield* Effect.gen(function* () {
      const migration = yield* WorktreeMigration.WorktreeMigration;
      assert.equal((yield* migration.runNow).entries[0]?.outcome, "pending");
      assert.equal(f.state.worktreePath, f.source);
      assert.isTrue(yield* f.fs.exists(f.source));
      assert.isFalse(yield* f.fs.exists(f.destination));
      assert.include(
        yield* f.run(f.repository, ["worktree", "list", "--porcelain"]),
        f.source.replaceAll("\\", "/"),
      );
      assert.equal(yield* f.fs.readFileString(f.path.join(f.source, "untracked.txt")), "keep me");
      f.state.failCommit = false;
      yield* migration.runNow;
      assert.equal(f.state.worktreePath, f.destination);
    }).pipe(Effect.provide(f.migrate));
  }).pipe(Effect.provide(layer), Effect.scoped),
);

it.live("redirects missing worktrees so the next turn recreates them in the new directory", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    yield* f.fs.remove(f.source, { recursive: true });
    yield* Effect.gen(function* () {
      const migration = yield* WorktreeMigration.WorktreeMigration;
      yield* migration.runNow;
      assert.equal(f.state.worktreePath, f.destination);
      assert.isFalse(yield* f.fs.exists(f.source));
    }).pipe(Effect.provide(f.migrate));
  }).pipe(Effect.provide(layer), Effect.scoped),
);

it.live("keeps a nested destination stable and updates absolute per-worktree configuration", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    yield* f.run(f.repository, ["config", "extensions.worktreeConfig", "true"]);
    yield* f.run(f.source, ["config", "--worktree", "core.worktree", f.source]);
    const target = f.path.join(f.config.worktreesDir, "nested");
    const destination = f.path.join(target, "repository", "feature");
    yield* Effect.gen(function* () {
      const settings = yield* ServerSettings.ServerSettingsService;
      const migration = yield* WorktreeMigration.WorktreeMigration;
      yield* settings.updateSettings({ worktreesDirectory: target });
      yield* migration.runNow;
      assert.equal(f.state.worktreePath, destination);
      assert.equal(
        yield* f.run(destination, ["rev-parse", "--show-toplevel"]),
        destination.replaceAll("\\", "/"),
      );
      yield* migration.runNow;
      assert.equal(f.state.worktreePath, destination);
      assert.isTrue(yield* f.fs.exists(f.path.join(destination, "untracked.txt")));
      assert.equal(f.state.commits, 1);
    }).pipe(Effect.provide(f.migrate));
  }).pipe(Effect.provide(layer), Effect.scoped),
);

it.live(
  "omits the project directory segment when moving worktrees into the project's .worktrees folder",
  () =>
    Effect.gen(function* () {
      const f = yield* fixture;
      const destination = f.path.join(f.repository, ".worktrees", "feature");
      yield* Effect.gen(function* () {
        const settings = yield* ServerSettings.ServerSettingsService;
        const migration = yield* WorktreeMigration.WorktreeMigration;
        yield* settings.updateSettings({ worktreesInProjectDirectory: true });
        yield* migration.runNow;
        assert.equal(f.state.worktreePath, destination);
        assert.isFalse(yield* f.fs.exists(f.path.join(f.repository, ".worktrees", "repository")));
        assert.isTrue(yield* f.fs.exists(f.path.join(destination, "untracked.txt")));
        assert.include(
          yield* f.run(f.repository, ["worktree", "list", "--porcelain"]),
          destination.replaceAll("\\", "/"),
        );
      }).pipe(Effect.provide(f.migrate));
    }).pipe(Effect.provide(layer), Effect.scoped),
);

it.live("keeps a reused source directory intact during recovery", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    const identity = (directory: string) =>
      Effect.promise(async () => {
        const stat = await NodeFSP.stat(directory, { bigint: true });
        return { dev: stat.dev.toString(), ino: stat.ino.toString() };
      });
    const sourceIdentity = yield* identity(f.source);
    yield* f.fs.rename(f.source, `${f.source}-backup`);
    yield* f.fs.makeDirectory(f.source);
    yield* f.fs.writeFileString(f.path.join(f.source, "unrelated.txt"), "new work");
    yield* f.fs.makeDirectory(f.destination, { recursive: true });
    yield* f.fs.writeFileString(f.path.join(f.destination, "kept.txt"), "migrated work");
    const targetIdentity = yield* identity(f.destination);
    f.state.worktreePath = f.destination;
    const directory = f.path.join(f.config.stateDir, "worktree-migrations");
    yield* f.fs.makeDirectory(directory, { recursive: true });
    yield* f.fs.writeFileString(
      f.path.join(directory, "interrupted.json"),
      JSON.stringify({
        source: f.source,
        sourceAliases: [],
        target: f.destination,
        sourceIdentity,
        targetIdentity,
        phase: "committed",
        checkouts: [],
        taskFolder: null,
        commandId: "interrupted-commit",
      }),
    );
    yield* Effect.gen(function* () {
      const migration = yield* WorktreeMigration.WorktreeMigration;
      assert.equal((yield* migration.runNow).entries[0]?.outcome, "failed");
      assert.equal(yield* f.fs.readFileString(f.path.join(f.source, "unrelated.txt")), "new work");
      assert.equal(
        yield* f.fs.readFileString(f.path.join(f.destination, "kept.txt")),
        "migrated work",
      );
    }).pipe(Effect.provide(f.migrate));
  }).pipe(Effect.provide(layer), Effect.scoped),
);

it.live.each([false, true])(
  "keeps direct project-local worktrees stable and can move them out again (task folder: %s)",
  (taskFolder) =>
    Effect.gen(function* () {
      const f = yield* fixture;
      const localRoot = f.path.join(f.repository, ".worktrees");
      const local = f.path.join(localRoot, "feature");
      yield* f.fs.makeDirectory(localRoot);
      yield* f.run(f.repository, ["worktree", "move", f.source, local]);
      f.state.worktreePath = local;
      if (taskFolder)
        f.state.folder = {
          root: local,
          projectId,
          projectRoot: f.repository,
          anchor: f.repository,
          projectPath: local,
          projectIsWorktree: true,
          repositories: [],
        };
      yield* Effect.gen(function* () {
        const settings = yield* ServerSettings.ServerSettingsService;
        const migration = yield* WorktreeMigration.WorktreeMigration;
        yield* settings.updateSettings({ worktreesInProjectDirectory: true });
        yield* migration.runNow;
        assert.equal(f.state.worktreePath, local);
        yield* settings.updateSettings({ worktreesInProjectDirectory: false });
        yield* migration.runNow;
        assert.equal(f.state.worktreePath, f.destination);
        assert.equal(
          yield* f.fs.readFileString(f.path.join(f.destination, "untracked.txt")),
          "keep me",
        );
        assert.isFalse(yield* f.fs.exists(local));
      }).pipe(Effect.provide(f.migrate));
    }).pipe(Effect.provide(layer), Effect.scoped),
);

it.live("moves every checkout of a task folder and follows previous directory junctions", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    const physical = f.path.join(f.base, "previous-worktrees");
    const source = f.path.join(physical, "repository", "feature");
    yield* f.fs.makeDirectory(f.path.dirname(source), { recursive: true });
    yield* f.run(f.repository, ["worktree", "move", f.source, source]);
    const alias = f.path.join(f.base, "old-alias");
    yield* Effect.promise(() => NodeFSP.symlink(physical, alias, "junction"));
    const nested = f.path.join(source, "nested");
    yield* f.run(f.repository, ["worktree", "add", "-b", "nested-feature", nested]);
    const aliasSource = f.path.join(alias, "repository", "feature");
    f.state.worktreePath = source;
    f.state.folder = {
      root: aliasSource,
      projectId,
      projectRoot: f.repository,
      anchor: f.repository,
      projectPath: aliasSource,
      projectIsWorktree: true,
      repositories: [
        {
          repositoryPath: f.repository,
          worktreePath: f.path.join(aliasSource, "nested"),
          name: "nested",
        },
      ],
    };
    yield* Effect.gen(function* () {
      const settings = yield* ServerSettings.ServerSettingsService;
      yield* settings.updateSettings({ worktreesDirectory: alias });
      yield* settings.updateSettings({ worktreesDirectory: f.target });
      const migration = yield* WorktreeMigration.WorktreeMigration;
      yield* migration.runNow;
      assert.equal(f.state.worktreePath, f.destination);
      assert.equal(f.state.folder?.root, f.destination);
      assert.equal(f.state.retiredFolder, aliasSource);
      assert.equal(
        yield* f.run(f.path.join(f.destination, "nested"), ["symbolic-ref", "--short", "HEAD"]),
        "nested-feature",
      );
      assert.equal(
        yield* f.fs.readFileString(f.path.join(f.destination, "untracked.txt")),
        "keep me",
      );
      assert.isFalse(yield* f.fs.exists(source));
    }).pipe(Effect.provide(f.migrate));
  }).pipe(Effect.provide(layer), Effect.scoped),
);
