import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Digest from "effect/crypto/Digest";
import type * as Scope from "effect/Scope";
import { CheckpointRef, LocalReviewError, type LocalReviewTarget } from "@t3tools/contracts";
import * as Checkpoints from "../checkpointing/CheckpointStore.ts";
import * as Git from "../vcs/GitVcsDriver.ts";
import * as Config from "../config.ts";

interface Snapshot {
  readonly cwd: string;
  readonly version: string;
  readonly context: string;
  readonly paths: ReadonlyArray<string>;
  readonly repositories?: ReadonlyArray<{
    readonly key: string;
    readonly cwd: string;
    readonly version: string;
    readonly checkout: string;
  }>;
}

const encodePaths = Schema.encodeEffect(Schema.fromJsonString(Schema.Array(Schema.String)));
const MAX_INVENTORY_BYTES = 4_000_000;

export interface ReviewRepositoryTarget {
  readonly key: string;
  readonly cwd: string;
  readonly target: LocalReviewTarget;
}

export class LocalReviewSnapshot extends Context.Service<
  LocalReviewSnapshot,
  {
    readonly prepare: (input: {
      readonly cwd: string;
      readonly id: string;
      readonly target: LocalReviewTarget;
      readonly repositories?: ReadonlyArray<ReviewRepositoryTarget>;
      readonly allowEmpty?: boolean;
    }) => Effect.Effect<Snapshot, LocalReviewError, Scope.Scope>;
    readonly isCurrent: (input: {
      readonly cwd: string;
      readonly id: string;
      readonly version: string;
    }) => Effect.Effect<boolean, LocalReviewError>;
    readonly isGitRepository: (cwd: string) => Effect.Effect<boolean, LocalReviewError>;
  }
>()("t3/review/LocalReviewSnapshot") {}

const make = Effect.gen(function* () {
  const git = yield* Git.GitVcsDriver;
  const checkpoints = yield* Checkpoints.CheckpointStore;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const config = yield* Config.ServerConfig;
  const digest = yield* Digest.Digest;
  const boundContext = Effect.fn("LocalReviewSnapshot.boundContext")(function* (context: string) {
    if (new TextEncoder().encode(context).byteLength <= 256_000) return context;
    const contextPath = yield* fs.makeTempFileScoped({
      directory: config.worktreesDir,
      prefix: "local-review-context-",
    });
    yield* fs.writeFileString(contextPath, context);
    return `Full review context: ${contextPath}\nThe combined review context is too large to inline. Read this complete file in chunks to obtain every repository's pinned checkout, range and patch before reaching a verdict. No repository or changed path is excluded from this review.`;
  });
  const prepareOne = Effect.fn("LocalReviewSnapshot.prepareOne")(function* ({
    cwd,
    id,
    target,
    includeUnchanged,
  }: {
    cwd: string;
    id: string;
    target: LocalReviewTarget;
    includeUnchanged?: boolean;
  }) {
    if (!/^[\w-]+$/.test(id)) return yield* new LocalReviewError({ reason: "snapshot" });
    const execute = (
      args: ReadonlyArray<string>,
      options: Pick<Git.ExecuteGitInput, "stdin" | "timeoutMs"> = {},
    ) =>
      git
        .execute({
          operation: "LocalReviewSnapshot.prepare",
          cwd,
          args,
          ...options,
          maxOutputBytes: 256_000,
          appendTruncationMarker: true,
        })
        .pipe(Effect.mapError((cause) => new LocalReviewError({ reason: "snapshot", cause })));
    const baseHead = (yield* git
      .resolveCommit({ cwd, revision: "HEAD" })
      .pipe(Effect.mapError((cause) => new LocalReviewError({ reason: "snapshot", cause }))))
      .commitSha;
    let base = baseHead;
    let head = baseHead;
    if (target.kind === "changes" && target.sourceKind === "thread") {
      if (!target.baseRef || !target.headRef)
        return yield* new LocalReviewError({ reason: "empty" });
      base = (yield* git
        .resolveCommit({ cwd, revision: target.baseRef })
        .pipe(Effect.mapError((cause) => new LocalReviewError({ reason: "snapshot", cause }))))
        .commitSha;
      head = (yield* git
        .resolveCommit({ cwd, revision: target.headRef })
        .pipe(Effect.mapError((cause) => new LocalReviewError({ reason: "snapshot", cause }))))
        .commitSha;
    } else if (target.kind === "changes" && target.sourceKind === "commit") {
      if (!target.commitSha) return yield* new LocalReviewError({ reason: "snapshot" });
      head = (yield* git
        .resolveCommit({ cwd, revision: target.commitSha })
        .pipe(Effect.mapError((cause) => new LocalReviewError({ reason: "snapshot", cause }))))
        .commitSha;
      const parents = (yield* execute(["rev-list", "--parents", "-n", "1", head])).stdout
        .trim()
        .split(" ");
      base =
        parents[1] ??
        (yield* execute(["hash-object", "-t", "tree", "--stdin"], { stdin: "" })).stdout.trim();
    } else {
      const ref = CheckpointRef.make(`refs/t3/local-reviews/${id}/snapshot`);
      yield* checkpoints
        .captureCheckpoint({ cwd, checkpointRef: ref })
        .pipe(Effect.mapError((cause) => new LocalReviewError({ reason: "snapshot", cause })));
      head = (yield* git
        .resolveCommit({ cwd, revision: ref })
        .pipe(Effect.mapError((cause) => new LocalReviewError({ reason: "snapshot", cause }))))
        .commitSha;
      if (target.kind === "changes" && target.sourceKind === "branch-range") {
        if (!target.baseRef) return yield* new LocalReviewError({ reason: "snapshot" });
        const resolvedBase = (yield* git
          .resolveCommit({ cwd, revision: target.baseRef })
          .pipe(Effect.mapError((cause) => new LocalReviewError({ reason: "snapshot", cause }))))
          .commitSha;
        base = (yield* execute(["merge-base", resolvedBase, baseHead])).stdout.trim();
      }
    }
    yield* fs
      .makeDirectory(config.worktreesDir, { recursive: true })
      .pipe(Effect.mapError((cause) => new LocalReviewError({ reason: "snapshot", cause })));
    const directory = yield* fs
      .makeTempDirectoryScoped({ directory: config.worktreesDir, prefix: "local-review-" })
      .pipe(Effect.mapError((cause) => new LocalReviewError({ reason: "snapshot", cause })));
    const inventoryPath = path.join(directory, "paths.list");
    const statsPath = path.join(directory, "stats.list");
    if (target.kind === "changes") {
      yield* execute(["diff", "--name-only", "-z", `--output=${inventoryPath}`, base, head, "--"]);
      yield* execute([
        "diff",
        "--no-ext-diff",
        "--no-textconv",
        "--no-renames",
        "--numstat",
        "-z",
        `--output=${statsPath}`,
        base,
        head,
        "--",
      ]);
    }
    const readInventory = (filePath: string) =>
      fs.stat(filePath).pipe(
        Effect.mapError((cause) => new LocalReviewError({ reason: "snapshot", cause })),
        Effect.flatMap((info) =>
          info.size > BigInt(MAX_INVENTORY_BYTES)
            ? Effect.fail(new LocalReviewError({ reason: "incomplete" }))
            : fs
                .readFileString(filePath)
                .pipe(
                  Effect.mapError((cause) => new LocalReviewError({ reason: "snapshot", cause })),
                ),
        ),
      );
    const files = target.kind === "design" ? "" : yield* readInventory(inventoryPath);
    const stats = target.kind === "design" ? "" : yield* readInventory(statsPath);
    const paths = files.split("\0").filter(Boolean);
    const binaryPaths = stats
      .split("\0")
      .filter((entry) => entry.startsWith("-\t-\t"))
      .map((entry) => entry.slice(4));
    if (target.kind === "changes" && paths.length === 0 && !includeUnchanged)
      return yield* new LocalReviewError({ reason: "empty" });
    const checkout = path.join(directory, "checkout");
    const patchPath = path.join(directory, "changes.patch");
    let patchContext = "";
    if (target.kind === "changes") {
      yield* execute([
        "diff",
        "--no-ext-diff",
        "--no-textconv",
        `--output=${patchPath}`,
        base,
        head,
        "--",
      ]);
      const patch = yield* fs
        .stat(patchPath)
        .pipe(Effect.mapError((cause) => new LocalReviewError({ reason: "snapshot", cause })));
      patchContext =
        patch.size <= 64_000n
          ? yield* fs
              .readFileString(patchPath)
              .pipe(Effect.mapError((cause) => new LocalReviewError({ reason: "snapshot", cause })))
          : `Full patch: ${patchPath}\nThe patch is too large to inline. Read the complete patch in chunks and inspect the pinned checkout before reaching a verdict. You can also use git diff --no-ext-diff --no-textconv ${base} ${head} -- <path> in the pinned checkout to inspect individual files.\nChanged paths: ${yield* encodePaths(paths).pipe(Effect.mapError((cause) => new LocalReviewError({ reason: "snapshot", cause })))}`;
      if (binaryPaths.length > 0) {
        patchContext += `\n\nBinary changes: ${yield* encodePaths(binaryPaths).pipe(Effect.mapError((cause) => new LocalReviewError({ reason: "snapshot", cause })))}\nThe text patch does not include binary contents. Inspect these paths with appropriate read-only tools and the pinned Git versions; do not silently skip them. If required binary evidence cannot be inspected, report blocked with inspectionComplete=false.`;
      }
    }
    yield* Effect.addFinalizer(() =>
      git.removeWorktree({ cwd, path: checkout, force: true }).pipe(Effect.ignore),
    );
    yield* execute(
      ["-c", "core.hooksPath=/dev/null", "worktree", "add", "--detach", "--quiet", checkout, head],
      // Large checkouts can exceed the command deadline; cancellation still interrupts Git.
      { timeoutMs: null },
    );
    const designHash =
      target.kind === "design"
        ? (yield* execute(["hash-object", "--stdin"], { stdin: target.text })).stdout.trim()
        : "";
    const tree = (yield* execute(["rev-parse", `${head}^{tree}`])).stdout.trim();
    return {
      cwd: checkout,
      version: `${base}:${head}:${tree}${designHash ? `:${designHash}` : ""}`,
      context:
        target.kind === "design" ? target.text : `Pinned range ${base}..${head}\n\n${patchContext}`,
      paths,
    };
  });
  const isCurrent: LocalReviewSnapshot["Service"]["isCurrent"] = Effect.fn(
    "LocalReviewSnapshot.isCurrent",
  )(
    function* ({ cwd, id, version }) {
      const reviewed = version.split(":")[1];
      if (!reviewed || !/^[\w-]+$/.test(id)) return false;
      const ref = CheckpointRef.make(`refs/t3/local-reviews/${id}/current`);
      yield* checkpoints.captureCheckpoint({ cwd, checkpointRef: ref });
      const result = yield* git.execute({
        operation: "LocalReviewSnapshot.isCurrent",
        cwd,
        args: ["diff", "--quiet", reviewed, ref, "--"],
        allowNonZeroExit: true,
      });
      return result.exitCode === 0;
    },
    Effect.mapError((cause) => new LocalReviewError({ reason: "snapshot", cause })),
  );
  const prepare: LocalReviewSnapshot["Service"]["prepare"] = Effect.fn(
    "LocalReviewSnapshot.prepare",
  )(function* (input) {
    if (input.target.kind === "design" && input.repositories?.length === 0) {
      const cwd = yield* fs
        .makeTempDirectoryScoped({ prefix: "t3-design-review-" })
        .pipe(Effect.mapError((cause) => new LocalReviewError({ reason: "snapshot", cause })));
      yield* fs
        .writeFileString(path.join(cwd, "DESIGN.md"), input.target.text)
        .pipe(Effect.mapError((cause) => new LocalReviewError({ reason: "snapshot", cause })));
      return {
        cwd,
        version: `design:${yield* digest.digestHex(Digest.sha256, new TextEncoder().encode(input.target.text))}`,
        context: input.target.text,
        paths: [],
      };
    }
    if (!input.repositories) {
      const snapshot = yield* prepareOne({ ...input, includeUnchanged: input.allowEmpty === true });
      return {
        ...snapshot,
        context: yield* boundContext(snapshot.context).pipe(
          Effect.mapError((cause) => new LocalReviewError({ reason: "snapshot", cause })),
        ),
      };
    }
    if (input.repositories.length > 32)
      return yield* new LocalReviewError({ reason: "incomplete" });
    const captured = yield* Effect.forEach(input.repositories, (repository, index) =>
      prepareOne({
        cwd: repository.cwd,
        id: `${input.id}-${index}`,
        target: repository.target,
        includeUnchanged: true,
      }).pipe(
        Effect.map((snapshot) => ({ repository, snapshot })),
        Effect.catchTags({
          LocalReviewError: (error) =>
            error.reason === "empty" ? Effect.succeed(null) : Effect.fail(error),
        }),
      ),
    );
    const all = captured.filter((entry) => entry !== null);
    const nonempty = all.filter(
      (entry) => input.target.kind === "design" || entry.snapshot.paths.length > 0,
    );
    const first = nonempty[0] ?? (input.allowEmpty ? all[0] : undefined);
    if (!first) return yield* new LocalReviewError({ reason: "empty" });
    const context =
      input.target.kind === "design"
        ? `${input.target.text}\n\n${nonempty.map(({ repository, snapshot }) => `Repository key: ${repository.key}\nPinned checkout: ${snapshot.cwd}`).join("\n\n")}`
        : (input.allowEmpty ? all : nonempty)
            .map(
              ({ repository, snapshot }) =>
                `Repository key: ${repository.key}\nPinned checkout: ${snapshot.cwd}\n${snapshot.context}`,
            )
            .join("\n\n");
    return {
      ...first.snapshot,
      context: yield* boundContext(context).pipe(
        Effect.mapError((cause) => new LocalReviewError({ reason: "snapshot", cause })),
      ),
      repositories: all.map(({ repository, snapshot }) => ({
        key: repository.key,
        cwd: repository.cwd,
        version: snapshot.version,
        checkout: snapshot.cwd,
      })),
    };
  });
  return LocalReviewSnapshot.of({
    prepare,
    isCurrent,
    isGitRepository: Effect.fn("LocalReviewSnapshot.isGitRepository")((cwd) =>
      checkpoints
        .isGitRepository(cwd)
        .pipe(Effect.mapError((cause) => new LocalReviewError({ reason: "snapshot", cause }))),
    ),
  });
});

export const layer = Layer.effect(LocalReviewSnapshot, make);
