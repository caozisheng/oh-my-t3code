// oxlint-disable effecttsgo/node-builtin-import -- Worktree migration reads inode identity to detect replacement before moving directories.
import * as NodeFSP from "node:fs/promises";
import { CommandId } from "@t3tools/contracts/baseSchemas";
import { TaskFolder } from "@t3tools/contracts/workspaceFolders";
import { WorktreeMigrationReport } from "@t3tools/contracts/settings";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import { makeDrainableWorker } from "@t3tools/shared/DrainableWorker";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as ServerConfig from "../config.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as CommandReceiptStore from "../orchestration-v2/CommandReceiptStore.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ProviderSessionManager from "../orchestration-v2/ProviderSessionManager.ts";
import { forkParked } from "../serverActivation.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as TerminalManager from "../terminal/Manager.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import {
  isFilesystemRoot,
  managedWorktreesDirectories,
  resolveWorktreesDirectory,
} from "../worktreesDirectory.ts";
import * as TaskFolderStore from "./TaskFolderStore.ts";
import { relocatePath } from "./relocatePath.ts";
import { withCheckpointRestoreReservation, withWorkspaceLease } from "./workspaceLease.ts";

class WorktreeMigrationError extends Schema.TaggedError<WorktreeMigrationError>()(
  "WorktreeMigrationError",
  {
    operation: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message() {
    return "Could not migrate the worktree. The original folder has been kept.";
  }
}

const Checkout = Schema.Struct({
  relativePath: Schema.String,
  gitDir: Schema.String,
  commonDir: Schema.String,
  submodule: Schema.Boolean,
  configuredWorktree: Schema.Boolean,
});
const DirectoryIdentity = Schema.Struct({ dev: Schema.String, ino: Schema.String });
const Journal = Schema.Struct({
  source: Schema.String,
  sourceAliases: Schema.Array(Schema.String),
  target: Schema.String,
  phase: Schema.Literals(["copying", "ready", "committed"]),
  checkouts: Schema.Array(Checkout),
  taskFolder: Schema.NullOr(TaskFolder),
  commandId: CommandId,
  sourceIdentity: Schema.NullOr(DirectoryIdentity),
  targetIdentity: Schema.NullOr(DirectoryIdentity),
});
type Journal = typeof Journal.Type;
const decodeJournal = Schema.decodeUnknownEffect(Schema.fromJsonString(Journal));

export class WorktreeMigration extends Context.Service<
  WorktreeMigration,
  {
    readonly start: () => Effect.Effect<void, never, Scope.Scope>;
    readonly runNow: Effect.Effect<WorktreeMigrationReport>;
    readonly reports: Stream.Stream<WorktreeMigrationReport>;
    readonly drain: Effect.Effect<void>;
  }
>()("t3/workspace/WorktreeMigration") {}

const make = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const config = yield* ServerConfig.ServerConfig;
  const settings = yield* ServerSettings.ServerSettingsService;
  const projects = yield* ProjectStore.ProjectStoreV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const engine = yield* Orchestrator.OrchestratorV2;
  const receipts = yield* CommandReceiptStore.CommandReceiptStoreV2;
  const sessions = yield* ProviderSessionManager.ProviderSessionManagerV2;
  const terminals = yield* TerminalManager.TerminalManager;
  const folders = yield* TaskFolderStore.TaskFolderStore;
  const processes = yield* VcsProcess.VcsProcess;
  const random = yield* SecureRandom.SecureRandom;
  const home = yield* HostProcess.HomeDirectory;
  const platform = yield* HostProcess.Platform;
  const workingDirectory = yield* HostProcess.WorkingDirectory;
  const journalDirectory = path.join(config.stateDir, "worktree-migrations");
  const gate = yield* Semaphore.make(1);
  const reports = yield* SubscriptionRef.make<WorktreeMigrationReport>({ entries: [] });
  let pending = false;
  let activityGeneration = 0;
  const fail = (operation: string) => (cause: unknown) =>
    new WorktreeMigrationError({ operation, cause });
  const directoryIdentity = Effect.fn("WorktreeMigration.directoryIdentity")(function* (
    directory: string,
  ) {
    const stat = yield* Effect.tryPromise({
      try: () => NodeFSP.lstat(directory, { bigint: true }),
      catch: fail("identity"),
    });
    if (!stat.isDirectory() || stat.isSymbolicLink())
      return yield* new WorktreeMigrationError({ operation: "directory-replaced" });
    return { dev: stat.dev.toString(), ino: stat.ino.toString() };
  });
  const assertOwned = Effect.fn("WorktreeMigration.assertOwned")(function* (
    directory: string,
    expected: typeof DirectoryIdentity.Type | null,
  ) {
    if (!(yield* fs.exists(directory))) return;
    const actual = yield* directoryIdentity(directory);
    if (
      expected === null ||
      actual.dev !== expected.dev ||
      actual.ino !== expected.ino ||
      (yield* fs.realPath(directory)) !== directory
    )
      return yield* new WorktreeMigrationError({ operation: "directory-replaced" });
  });
  const removeOwned = Effect.fn("WorktreeMigration.removeOwned")(function* (
    directory: string,
    expected: typeof DirectoryIdentity.Type | null,
  ) {
    yield* assertOwned(directory, expected);
    yield* fs.remove(directory, { recursive: true, force: true });
  });
  const realLocation = (target: string): Effect.Effect<string> =>
    fs
      .realPath(target)
      .pipe(
        Effect.catch(() =>
          path.dirname(target) === target
            ? Effect.succeed(target)
            : realLocation(path.dirname(target)).pipe(
                Effect.map((parent) => path.join(parent, path.basename(target))),
              ),
        ),
      );
  const inside = (root: string, candidate: string) =>
    relocatePath(path, root, root, candidate) !== null;
  const run = Effect.fn("WorktreeMigration.git")(function* (
    cwd: string,
    args: ReadonlyArray<string>,
  ) {
    const result = yield* processes.run({
      command: "git",
      operation: "WorktreeMigration.git",
      cwd,
      args,
    });
    return result.stdout.trim();
  });
  const threadPaths = () =>
    projections.getThreadWorktreePaths({ includeArchived: true, includeDeleted: true });
  const occupied = Effect.fn("WorktreeMigration.occupied")(function* (root: string) {
    const canonical = yield* realLocation(root);
    if (inside(canonical, workingDirectory) || inside(canonical, config.baseDir)) return true;
    const overlaps = Effect.fnUntraced(function* (candidate: string) {
      const real = yield* realLocation(candidate);
      return inside(canonical, real) || inside(real, canonical);
    });
    for (const terminal of yield* terminals.listMetadata) {
      if (terminal.status !== "running" && terminal.status !== "starting") continue;
      if (
        (yield* overlaps(terminal.cwd)) ||
        (terminal.worktreePath !== null && (yield* overlaps(terminal.worktreePath)))
      )
        return true;
    }
    for (const row of yield* threadPaths()) {
      if (!(yield* overlaps(row.worktreePath))) continue;
      const records = yield* projections.getThreadRecords(row.threadId, [
        "runs",
        "runtimeRequests",
        "providerSessions",
      ]);
      if (Orchestrator.threadHasUnfinishedWork(records)) return true;
      for (const session of records.providerSessions)
        if (yield* sessions.isLive(session.id)) return true;
    }
    return false;
  });
  const writeAtomic = (filePath: string, contents: string) =>
    writeFileStringAtomically({ filePath, contents }).pipe(
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(Path.Path, path),
    );
  const saveJournal = (file: string, journal: Journal) =>
    writeAtomic(file, JSON.stringify(journal)).pipe(Effect.mapError(fail("write-journal")));
  const mappedFolder = (journal: Journal) => {
    const old = journal.taskFolder;
    const map = (candidate: string) =>
      [journal.source, ...journal.sourceAliases]
        .map((source) => relocatePath(path, source, journal.target, candidate))
        .find((target) => target !== null) ?? candidate;
    return old === null
      ? null
      : {
          ...old,
          root: map(old.root),
          projectPath: map(old.projectPath),
          repositories: old.repositories.map((repository) => ({
            ...repository,
            worktreePath: map(repository.worktreePath),
          })),
        };
  };
  const checkouts = Effect.fn("WorktreeMigration.checkouts")(function* (
    root: string,
    taskFolder: TaskFolder | null,
  ) {
    const roots =
      taskFolder === null
        ? [root]
        : [
            ...(taskFolder.projectIsWorktree ? [taskFolder.projectPath] : []),
            ...taskFolder.repositories.map((repository) => repository.worktreePath),
          ];
    const result: Array<typeof Checkout.Type> = [];
    const add = Effect.fnUntraced(function* (cwd: string, submodule: boolean) {
      if (!(yield* fs.exists(path.join(cwd, ".git")))) return;
      const gitDir = yield* run(cwd, ["rev-parse", "--absolute-git-dir"]);
      const commonDir = yield* run(cwd, [
        "rev-parse",
        "--path-format=absolute",
        "--git-common-dir",
      ]);
      if (!submodule && gitDir === commonDir) return;
      const enabled = yield* run(cwd, ["config", "--bool", "extensions.worktreeConfig"]).pipe(
        Effect.orElseSucceed(() => "false"),
      );
      const configuredWorktree =
        enabled === "true" &&
        (yield* run(cwd, ["config", "--worktree", "--get", "core.worktree"]).pipe(
          Effect.orElseSucceed(() => ""),
        )) !== "";
      result.push({
        relativePath: path.relative(root, yield* realLocation(cwd)),
        gitDir,
        commonDir,
        submodule,
        configuredWorktree,
      });
    });
    for (const cwd of roots) {
      yield* add(cwd, false);
      if (!(yield* fs.exists(path.join(cwd, ".gitmodules")))) continue;
      const listed = yield* run(cwd, [
        "submodule",
        "foreach",
        "--quiet",
        "--recursive",
        'printf "%s\\0" "$displaypath"',
      ]);
      for (const relative of listed.split("\0").filter(Boolean))
        yield* add(path.resolve(cwd, relative), true);
    }
    return result;
  });
  const repair = Effect.fn("WorktreeMigration.repair")(function* (journal: Journal, root: string) {
    const map = (candidate: string) =>
      relocatePath(path, journal.source, root, candidate) ?? candidate;
    for (const checkout of journal.checkouts) {
      const cwd = path.join(root, checkout.relativePath);
      const gitDir = map(checkout.gitDir);
      yield* writeAtomic(path.join(cwd, ".git"), `gitdir: ${gitDir}\n`);
      if (checkout.configuredWorktree)
        yield* run(cwd, ["--git-dir", gitDir, "config", "--worktree", "core.worktree", cwd]);
      if (checkout.submodule) {
        yield* run(cwd, ["--git-dir", gitDir, "config", "core.worktree", cwd]);
      } else {
        yield* run(cwd, ["--git-dir", map(checkout.commonDir), "worktree", "repair", cwd]);
      }
    }
  });
  const copy = Effect.fn("WorktreeMigration.copy")(function* (source: string, target: string) {
    yield* Effect.tryPromise({
      try: async () => {
        const links: Array<{ destination: string; target: string; directory: boolean }> = [];
        for (const entry of await NodeFSP.readdir(source)) {
          await NodeFSP.cp(path.join(source, entry), path.join(target, entry), {
            recursive: true,
            force: false,
            errorOnExist: true,
            dereference: false,
            verbatimSymlinks: true,
            preserveTimestamps: true,
            filter: async (from, to) => {
              if ((await NodeFSP.lstat(from)).isSymbolicLink()) {
                const link = await NodeFSP.readlink(from);
                const resolved = path.resolve(path.dirname(from), link);
                const mapped = relocatePath(path, source, target, resolved) ?? resolved;
                const next = path.isAbsolute(link)
                  ? mapped
                  : path.relative(path.dirname(to), mapped);
                if (next !== link)
                  links.push({
                    destination: to,
                    target: next,
                    directory: await NodeFSP.stat(from).then(
                      (stat) => stat.isDirectory(),
                      () => false,
                    ),
                  });
              }
              return true;
            },
          });
        }
        for (const link of links) {
          await NodeFSP.unlink(link.destination);
          await NodeFSP.symlink(
            link.target,
            link.destination,
            platform === "win32" && link.directory ? "junction" : undefined,
          );
        }
      },
      catch: fail("copy"),
    }).pipe(Effect.uninterruptible);
  });
  const commitPaths = Effect.fn("WorktreeMigration.commitPaths")(function* (journal: Journal) {
    const rows = (yield* threadPaths()).filter((row) =>
      [journal.source, ...journal.sourceAliases].some((source) => inside(source, row.worktreePath)),
    );
    const folder = mappedFolder(journal);
    if (folder !== null) yield* folders.put(folder);
    if (rows.length > 0)
      yield* engine.dispatch({
        type: "thread.worktree.relocate",
        commandId: journal.commandId,
        threadId: rows[0]!.threadId,
        threadIds: rows.map((row) => row.threadId),
        sourceRoot: journal.source,
        sourceAliases: journal.sourceAliases,
        targetRoot: journal.target,
      });
  });
  const finish = Effect.fn("WorktreeMigration.finish")(function* (file: string, initial: Journal) {
    let journal = initial;
    const receipt =
      journal.phase === "ready" ? yield* receipts.getByCommandId(journal.commandId) : Option.none();
    if (
      journal.phase === "copying" ||
      (journal.phase === "ready" &&
        !(Option.isSome(receipt) && receipt.value.status === "accepted"))
    ) {
      // A copy made before shutdown may be stale after a session resumes in the source.
      if (journal.sourceIdentity !== null && !(yield* fs.exists(journal.source)))
        return yield* new WorktreeMigrationError({ operation: "recovery-source-missing" });
      yield* assertOwned(journal.source, journal.sourceIdentity);
      yield* assertOwned(journal.target, journal.targetIdentity);
      if (journal.phase === "ready") yield* repair(journal, journal.source);
      if (journal.taskFolder !== null) yield* folders.remove(journal.target);
      yield* removeOwned(journal.target, journal.targetIdentity);
      yield* fs.remove(file);
      return false;
    }
    if (journal.phase === "ready") {
      journal = { ...journal, phase: "committed" };
      yield* saveJournal(file, journal);
    }
    if (journal.taskFolder !== null) yield* folders.remove(journal.taskFolder.root);
    yield* assertOwned(journal.target, journal.targetIdentity);
    if (journal.targetIdentity !== null && !(yield* fs.exists(journal.target)))
      return yield* new WorktreeMigrationError({ operation: "destination-missing" });
    yield* removeOwned(journal.source, journal.sourceIdentity);
    yield* fs.remove(file);
    return true;
  });
  const relocate = Effect.fn("WorktreeMigration.relocate")(function* (
    source: string,
    target: string,
    taskFolder: TaskFolder | null,
    sourceAliases: ReadonlyArray<string>,
  ) {
    if (yield* occupied(source)) return "pending" as const;
    if ((yield* fs.exists(target)) || inside(source, target) || inside(target, source))
      return "conflict" as const;
    const exists = yield* fs.exists(source);
    if (exists) {
      const stat = yield* Effect.tryPromise({
        try: () => NodeFSP.lstat(source),
        catch: fail("stat"),
      });
      if (!stat.isDirectory() || stat.isSymbolicLink()) return "conflict" as const;
    }
    let journal: Journal = {
      source,
      sourceAliases,
      target,
      taskFolder,
      commandId: CommandId.make(`worktree-relocate:${yield* random.uuidV4()}`),
      checkouts: exists ? yield* checkouts(source, taskFolder) : [],
      phase: "copying",
      sourceIdentity: exists ? yield* directoryIdentity(source) : null,
      targetIdentity: null,
    };
    yield* fs.makeDirectory(journalDirectory, { recursive: true });
    const file = path.join(journalDirectory, `${yield* random.uuidV4()}.json`);
    if (exists) {
      yield* fs.makeDirectory(path.dirname(target), { recursive: true });
      // Claim without recursive mkdir: an existing directory or dangling symlink is a conflict.
      yield* fs.makeDirectory(target);
      journal = { ...journal, targetIdentity: yield* directoryIdentity(target) };
    }
    let committed = false;
    yield* Effect.gen(function* () {
      yield* saveJournal(file, journal);
      if (exists) yield* copy(source, target);
      yield* assertOwned(source, journal.sourceIdentity);
      yield* assertOwned(target, journal.targetIdentity);
      const ready: Journal = { ...journal, phase: "ready" };
      yield* saveJournal(file, ready);
      if (exists) yield* repair(ready, target);
      // The path commit and its recovery marker must land together before shutdown.
      yield* Effect.uninterruptible(
        Effect.gen(function* () {
          yield* commitPaths(ready);
          committed = true;
          yield* saveJournal(file, { ...ready, phase: "committed" });
        }),
      );
      yield* finish(file, { ...ready, phase: "committed" });
    }).pipe(
      Effect.onError(() =>
        committed
          ? Effect.void
          : Effect.gen(function* () {
              // If repair cannot be reversed, keep both copies and the journal for recovery.
              yield* assertOwned(source, journal.sourceIdentity);
              yield* assertOwned(target, journal.targetIdentity);
              if (exists) yield* repair(journal, source);
              if (taskFolder !== null) yield* folders.remove(target);
              yield* removeOwned(target, journal.targetIdentity);
              yield* fs.remove(file, { force: true });
            }).pipe(
              Effect.catch((cause) =>
                Effect.logWarning("Worktree migration rollback will retry", { cause }),
              ),
            ),
      ),
    );
    return "migrated" as const;
  });
  const sweep = Effect.fn("WorktreeMigration.sweep")(
    function* () {
      const generation = activityGeneration;
      const entries: Array<WorktreeMigrationReport["entries"][number]> = [];
      const current = yield* settings.getSettings;
      const projectList = yield* projects.list({ includeDeleted: true });
      const taskFolders = yield* folders.list;
      const canonicalFolders = yield* Effect.forEach(taskFolders, (folder) =>
        realLocation(folder.root),
      );
      const findTaskFolder = Effect.fnUntraced(function* (candidate: string) {
        const canonical = yield* realLocation(candidate);
        return (
          taskFolders.find(
            (folder, index) =>
              inside(folder.root, candidate) || inside(canonicalFolders[index]!, canonical),
          ) ?? null
        );
      });
      const rows = yield* threadPaths();
      const candidates = new Map<string, { target: string; taskFolder: TaskFolder | null }>();
      const add = (source: string, target: string, taskFolder: TaskFolder | null) => {
        if (path.relative(source, target) !== "") candidates.set(source, { target, taskFolder });
      };
      const namedRoots = managedWorktreesDirectories(current, config.worktreesDir, path, home);
      const directoryRoots = [
        ...new Set([...namedRoots, ...(yield* Effect.forEach(namedRoots, realLocation))]),
      ];
      for (const project of projectList) {
        const destination = resolveWorktreesDirectory(
          current.worktreesInProjectDirectory ? "project" : current.worktreesDirectory,
          config.worktreesDir,
          path,
          home,
          project.workspaceRoot,
        );
        if (destination === null) continue;
        if (isFilesystemRoot(yield* realLocation(destination), path)) continue;
        const projectRoot = path.join(project.workspaceRoot, ".worktrees");
        const projectLocalRoot = yield* realLocation(projectRoot);
        const localSource = (root: string) => root === projectRoot || root === projectLocalRoot;
        const roots = [...directoryRoots, projectRoot, projectLocalRoot].sort(
          (a, b) => b.length - a.length,
        );
        const targetFor = (root: string, relative: string) => {
          const segments = relative.split(path.sep);
          const targetRelative =
            current.worktreesInProjectDirectory && !localSource(root) && segments.length === 2
              ? segments[1]!
              : !current.worktreesInProjectDirectory && localSource(root) && segments.length === 1
                ? path.join(path.basename(project.workspaceRoot), relative)
                : relative;
          return path.join(destination, targetRelative);
        };
        for (const repository of [
          project.workspaceRoot,
          ...(project.trackedFolders ?? []).map((folder) => folder.path),
        ]) {
          const listed = yield* run(repository, ["worktree", "list", "--porcelain", "-z"]).pipe(
            Effect.orElseSucceed(() => ""),
          );
          for (const record of listed
            .split("\0")
            .filter((entry) => entry.startsWith("worktree "))) {
            const worktree = path.resolve(record.slice("worktree ".length));
            const taskFolder = yield* findTaskFolder(worktree);
            if (taskFolder !== null || !(yield* fs.exists(worktree))) continue;
            for (const root of roots) {
              const relative = path.relative(root, worktree);
              if (
                path.isAbsolute(relative) ||
                (relative.split(path.sep).length !== 2 &&
                  !(localSource(root) && relative.split(path.sep).length === 1)) ||
                relative.startsWith("..")
              )
                continue;
              add(worktree, targetFor(root, relative), null);
              break;
            }
          }
        }
        for (const row of rows) {
          const taskFolder = yield* findTaskFolder(row.worktreePath);
          if (taskFolder !== null && taskFolder.projectId !== project.projectId) continue;
          for (const root of roots) {
            const relative = path.relative(root, taskFolder?.root ?? row.worktreePath);
            const parts = relative.split(path.sep);
            if (
              path.isAbsolute(relative) ||
              (parts.length < 2 && !localSource(root)) ||
              parts.some((part) => part === ".." || part === "")
            )
              continue;
            const depth = localSource(root) && parts.length === 1 ? 1 : 2;
            const sourceRelative = parts.slice(0, depth).join(path.sep);
            const source = path.join(root, sourceRelative);
            // Thread rows carry the project id only in their full record; don't claim other projects' worktrees.
            if (taskFolder === null) {
              const shell = yield* projections.getThread(row.threadId);
              if (shell.projectId !== project.projectId) continue;
            }
            add(source, targetFor(root, sourceRelative), taskFolder);
            break;
          }
        }
        for (const folder of taskFolders.filter(
          (folder) => folder.projectId === project.projectId,
        )) {
          for (const root of roots) {
            const relative = path.relative(root, folder.root);
            if (
              (relative.split(path.sep).length !== 2 &&
                !(localSource(root) && relative.split(path.sep).length === 1)) ||
              relative.startsWith("..") ||
              path.isAbsolute(relative)
            )
              continue;
            add(folder.root, targetFor(root, relative), folder);
            break;
          }
        }
      }
      const handled = new Set<string>();
      for (const name of yield* fs
        .readDirectory(journalDirectory)
        .pipe(Effect.orElseSucceed(() => []))) {
        if (!name.endsWith(".json")) continue;
        const file = path.join(journalDirectory, name);
        const journal = yield* fs.readFileString(file).pipe(Effect.flatMap(decodeJournal));
        if (isFilesystemRoot(journal.source, path) || isFilesystemRoot(journal.target, path))
          continue;
        handled.add(journal.source);
        if (yield* occupied(journal.source)) {
          entries.push({
            source: journal.source,
            target: journal.target,
            outcome: "pending",
            reason: "Waiting for sessions and terminals to close.",
          });
          continue;
        }
        const result = yield* Effect.result(
          withCheckpointRestoreReservation(
            fs,
            path,
            journal.source,
            withWorkspaceLease(path.resolve(journal.source), finish(file, journal)),
          ),
        );
        if (result._tag === "Success" && !result.success) {
          handled.delete(journal.source);
          continue;
        }
        entries.push({
          source: journal.source,
          target: journal.target,
          outcome: result._tag === "Success" ? (result.success ? "migrated" : "pending") : "failed",
          reason:
            result._tag === "Success"
              ? ""
              : "Migration recovery failed. Both folders have been kept.",
        });
      }
      for (const [source, candidate] of candidates) {
        if (handled.has(source)) continue;
        const target = yield* realLocation(candidate.target);
        const canonicalSource = yield* realLocation(source);
        if (handled.has(canonicalSource)) continue;
        if (canonicalSource === target) continue;
        let managed = false;
        for (const root of [
          ...directoryRoots,
          ...projectList.map((project) => path.join(project.workspaceRoot, ".worktrees")),
        ]) {
          const relative = path.relative(root, source);
          if (
            path.isAbsolute(relative) ||
            (relative.split(path.sep).length !== 2 &&
              !(
                projectList.some(
                  (project) => root === path.join(project.workspaceRoot, ".worktrees"),
                ) && relative.split(path.sep).length === 1
              )) ||
            relative.startsWith("..")
          )
            continue;
          const canonicalRoot = yield* realLocation(root);
          if (
            !isFilesystemRoot(canonicalRoot, path) &&
            path.join(canonicalRoot, relative) === canonicalSource
          )
            managed = true;
        }
        if (!managed) continue;
        if (projectList.some((project) => inside(canonicalSource, project.workspaceRoot))) continue;
        const sourceAliases = new Set([source]);
        for (const root of [
          ...directoryRoots,
          ...projectList.map((project) => path.join(project.workspaceRoot, ".worktrees")),
        ]) {
          const canonicalRoot = yield* realLocation(root);
          const relative = path.relative(canonicalRoot, canonicalSource);
          if (
            (relative.split(path.sep).length === 2 ||
              (projectList.some(
                (project) => root === path.join(project.workspaceRoot, ".worktrees"),
              ) &&
                relative.split(path.sep).length === 1)) &&
            !relative.startsWith("..") &&
            !path.isAbsolute(relative)
          )
            sourceAliases.add(path.join(root, relative));
        }
        handled.add(canonicalSource);
        const result = yield* Effect.result(
          withCheckpointRestoreReservation(
            fs,
            path,
            source,
            withWorkspaceLease(
              path.resolve(source),
              candidate.taskFolder !== null && candidate.taskFolder.projectPath !== source
                ? withWorkspaceLease(
                    path.resolve(candidate.taskFolder.projectPath),
                    relocate(canonicalSource, target, candidate.taskFolder, [...sourceAliases]),
                  )
                : relocate(canonicalSource, target, candidate.taskFolder, [...sourceAliases]),
            ),
          ),
        );
        if (result._tag === "Failure")
          yield* Effect.logWarning("Worktree migration failed", {
            source,
            target,
            cause: result.failure,
          });
        const transient =
          result._tag === "Failure" && result.failure._tag === "OrchestratorDispatchError";
        const outcome = transient
          ? "pending"
          : result._tag === "Failure" || result.success === "conflict"
            ? "failed"
            : result.success;
        entries.push({
          source,
          target,
          outcome,
          reason: transient
            ? "Waiting for the thread's current work and checkpoints to finish."
            : result._tag === "Failure"
              ? "Migration failed. The original folder has been kept; retry after resolving the error."
              : result.success === "conflict"
                ? "The destination already exists or overlaps the source. Nothing was overwritten."
                : result.success === "pending"
                  ? "Waiting for sessions and terminals to close."
                  : "",
        });
      }
      pending = entries.some((entry) => entry.outcome === "pending");
      if (pending && generation !== activityGeneration) yield* request;
      const previousReport = yield* SubscriptionRef.get(reports);
      const report =
        entries.length === 0 &&
        previousReport.entries.every((entry) => entry.outcome === "migrated")
          ? previousReport
          : {
              entries: entries
                .toSorted(
                  (a, b) =>
                    (a.outcome === "failed" ? 0 : a.outcome === "pending" ? 1 : 2) -
                    (b.outcome === "failed" ? 0 : b.outcome === "pending" ? 1 : 2),
                )
                .slice(0, 200),
            };
      yield* SubscriptionRef.set(reports, report);
      return report;
    },
    (effect) => gate.withPermit(effect),
  );
  const runNow = sweep().pipe(
    Effect.catch((cause) =>
      Effect.logWarning("Worktree migration scan failed", { cause }).pipe(
        Effect.andThen(SubscriptionRef.get(reports)),
      ),
    ),
  );
  let queued = false;
  const worker = yield* makeDrainableWorker(() => {
    queued = false;
    return runNow.pipe(Effect.asVoid);
  });
  const request: Effect.Effect<void> = Effect.suspend(() => {
    if (queued) return Effect.void;
    queued = true;
    return worker.enqueue(undefined);
  });
  const start = Effect.fn("WorktreeMigration.start")(function* () {
    const changes = yield* settings.subscribeChanges;
    let previous = yield* settings.getSettings.pipe(Effect.orDie);
    yield* forkParked(request);
    yield* forkParked(
      Stream.runForEach(changes, (next) => {
        const changed =
          next.worktreesDirectory !== previous.worktreesDirectory ||
          next.worktreesInProjectDirectory !== previous.worktreesInProjectDirectory;
        previous = next;
        return changed ? request : Effect.void;
      }),
    );
    yield* forkParked(
      Stream.runForEach(engine.streamDomainEvents, (event) => {
        if (
          ![
            "run.updated",
            "checkpoint.captured",
            "provider-session.updated",
            "thread.created",
          ].includes(event.type)
        )
          return Effect.void;
        activityGeneration++;
        return pending ? request : Effect.void;
      }).pipe(
        Effect.catch((cause) => Effect.logWarning("Worktree migration events stopped", { cause })),
      ),
    );
    yield* Effect.acquireRelease(
      terminals.subscribeMetadata(() => {
        activityGeneration++;
        return pending ? request : Effect.void;
      }),
      (stop) => Effect.sync(stop),
    );
  });
  return WorktreeMigration.of({
    start,
    runNow,
    reports: SubscriptionRef.changes(reports),
    drain: worker.drain,
  });
});

export const layer = Layer.effect(WorktreeMigration, make);
