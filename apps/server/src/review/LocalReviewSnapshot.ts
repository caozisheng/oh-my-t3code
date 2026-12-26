import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Digest from "effect/crypto/Digest";
import type * as Scope from "effect/Scope";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import { CheckpointRef } from "@t3tools/contracts/baseSchemas";
import {
  LocalReviewError,
  type LocalReviewTarget,
  type LocalReviewScope,
} from "@t3tools/contracts/localReview";
import * as Checkpoints from "../checkpointing/CheckpointStore.ts";
import * as Git from "../vcs/GitVcsDriver.ts";
import * as Config from "../config.ts";
import type { ReviewEvidence } from "@t3tools/provider-core/server/reviewEvidence";
import { makeLocalReviewEvidence, type EvidenceRepository } from "./LocalReviewEvidence.ts";
import { readLocalReviewInventory } from "./LocalReviewInventory.ts";
import { splitSingleFilePatch } from "./LocalReviewPatchSplit.ts";

interface SnapshotSource extends EvidenceRepository {
  readonly changedLines?: ReadonlyMap<string, number>;
}

interface ReviewBatch {
  readonly repository: string;
  readonly paths: ReadonlyArray<string>;
  readonly prepare: Effect.Effect<
    {
      readonly cwd: string;
      readonly context: string;
      readonly evidence: ReviewEvidence;
    },
    LocalReviewError,
    Scope.Scope
  >;
}

interface Snapshot {
  readonly cwd: string;
  readonly version: string;
  readonly context: string;
  readonly paths: ReadonlyArray<string>;
  readonly evidence?: ReviewEvidence;
  readonly batches?: ReadonlyArray<ReviewBatch>;
  readonly scope?: LocalReviewScope;
  readonly repositories?: ReadonlyArray<{
    readonly key: string;
    readonly cwd: string;
    readonly version: string;
    readonly checkout: string;
  }>;
}

const encodePaths = Schema.encodeEffect(Schema.fromJsonString(Schema.Array(Schema.String)));
const binaryObject = Schema.Struct({
  oid: Schema.String,
  mode: Schema.String,
  size: Schema.String,
});
const encodeBinaryMetadata = Schema.encodeEffect(
  Schema.fromJsonString(
    Schema.Array(
      Schema.Struct({
        path: Schema.String,
        base: Schema.NullOr(binaryObject),
        head: Schema.NullOr(binaryObject),
      }),
    ),
  ),
);
const MAX_BATCH_PATHS = 128;
const MAX_BATCH_PATCH_BYTES = 1_000_000;
const MAX_SINGLE_FILE_PATCH_BYTES = 32_000_000;
const MAX_ESTIMATED_BATCH_LINES = 8_000;
const isLocalReviewError = Schema.is(LocalReviewError);

const scopeDirectory = (file: string) =>
  file.includes("/")
    ? file
        .split("/")
        .slice(0, file.startsWith(".repos/") ? 2 : 1)
        .join("/")
    : ".";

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
      readonly taskContext?: string;
      readonly onScope?: (scope: LocalReviewScope) => Effect.Effect<void, LocalReviewError>;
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
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const prepareEvidence = (input: Parameters<typeof makeLocalReviewEvidence>[0]) =>
    makeLocalReviewEvidence(input).pipe(
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(Git.GitVcsDriver, git),
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
    );
  const makeBatches = Effect.fn("LocalReviewSnapshot.makeBatches")(
    function* (
      sources: ReadonlyArray<SnapshotSource>,
      scope: LocalReviewScope,
      version: string,
      taskContext?: string,
    ) {
      const sizes = yield* Effect.forEach(sources, (source) => fs.stat(source.patchPath));
      if (
        scope.paths <= MAX_BATCH_PATHS &&
        sizes.reduce((sum, info) => sum + info.size, 0n) <= BigInt(MAX_BATCH_PATCH_BYTES)
      )
        return [];
      const directory = yield* fs.makeTempDirectoryScoped({
        directory: config.worktreesDir,
        prefix: "local-review-batches-",
      });
      const emptyPatch = path.join(directory, "empty.patch");
      yield* fs.writeFileString(emptyPatch, "");
      const batches: ReviewBatch[] = [];
      let next = 0;
      const addBatch = (input: {
        readonly source: SnapshotSource;
        readonly paths: ReadonlyArray<string>;
        readonly patchPath: string;
        readonly size: number;
        readonly includeBinaries: boolean;
        readonly patchPart?: EvidenceRepository["patchPart"];
      }) => {
        const selectedPaths = new Set(input.paths);
        const batchSources: ReadonlyArray<EvidenceRepository> = sources.map((repo) => ({
          key: repo.key,
          checkout: repo.checkout,
          base: repo.base,
          head: repo.head,
          paths: repo === input.source ? input.paths : [],
          binaryPaths:
            repo === input.source && input.includeBinaries
              ? repo.binaryPaths.filter((file) => selectedPaths.has(file))
              : [],
          patchPath: repo === input.source ? input.patchPath : emptyPatch,
          ...(repo === input.source && input.patchPart ? { patchPart: input.patchPart } : {}),
        }));
        const partHeader = input.patchPart
          ? `\nPatch part ${input.patchPart.index}/${input.patchPart.total} (bytes ${input.patchPart.offset}..${input.patchPart.endOffset} of ${input.patchPart.totalBytes})`
          : "";
        batches.push({
          repository: input.source.key,
          paths: input.paths,
          prepare: Effect.gen(function* () {
            const context =
              input.size <= 64_000
                ? yield* fs.readFileString(input.patchPath)
                : `Full patch: ${input.patchPath}`;
            return {
              cwd: input.source.checkout,
              context: `Repository key: ${input.source.key}\nPinned range ${input.source.base}..${input.source.head}\nChanged paths: ${yield* encodePaths(input.paths)}${partHeader}\n${context}`,
              evidence: yield* prepareEvidence({
                version,
                repositories: batchSources,
                taskContext,
              }),
            };
          }).pipe(Effect.mapError((cause) => new LocalReviewError({ reason: "snapshot", cause }))),
        });
      };
      for (const source of sources) {
        const pending: string[][] = [];
        let selected: string[] = [];
        let argumentBytes = 0;
        let estimatedLines = 0;
        for (const file of source.paths) {
          const fileLines = source.changedLines?.get(file) ?? 0;
          if (fileLines >= MAX_ESTIMATED_BATCH_LINES) {
            if (selected.length > 0) {
              pending.push(selected);
              selected = [];
              argumentBytes = 0;
              estimatedLines = 0;
            }
            pending.push([file]);
            continue;
          }
          if (
            selected.length >= MAX_BATCH_PATHS ||
            argumentBytes + file.length * 2 + 4 > 12_000 ||
            (selected.length > 0 && estimatedLines + fileLines > MAX_ESTIMATED_BATCH_LINES)
          ) {
            pending.push(selected);
            selected = [];
            argumentBytes = 0;
            estimatedLines = 0;
          }
          selected.push(file);
          argumentBytes += file.length * 2 + 4;
          estimatedLines += fileLines;
        }
        if (selected.length > 0) pending.push(selected);
        while (pending.length > 0) {
          const paths = pending.shift()!;
          const patchPath = path.join(directory, `${next++}.patch`);
          yield* git.execute({
            operation: "LocalReviewSnapshot.batch",
            cwd: source.checkout,
            args: [
              "--literal-pathspecs",
              "diff",
              "--no-ext-diff",
              "--no-textconv",
              "--no-renames",
              `--output=${patchPath}`,
              source.base,
              source.head,
              "--",
              ...paths,
            ],
            env: { GIT_NO_REPLACE_OBJECTS: "1" },
            maxOutputBytes: 4096,
          });
          const size = Number((yield* fs.stat(patchPath)).size);
          if (size > MAX_BATCH_PATCH_BYTES) {
            if (paths.length === 1) {
              if (size > MAX_SINGLE_FILE_PATCH_BYTES)
                return yield* new LocalReviewError({
                  reason: "scope_limit",
                  scope: {
                    ...scope,
                    limit: {
                      kind: "patch_bytes",
                      actual: size,
                      maximum: MAX_SINGLE_FILE_PATCH_BYTES,
                      directory: scopeDirectory(paths[0]!),
                    },
                  },
                });
              const parts = yield* splitSingleFilePatch({
                patchPath,
                totalBytes: size,
                maxPartBytes: MAX_BATCH_PATCH_BYTES,
                nextPatchPath: () => path.join(directory, `${next++}.patch`),
              }).pipe(Effect.provideService(FileSystem.FileSystem, fs));
              yield* fs.remove(patchPath);
              for (const [partIndex, part] of parts.entries()) {
                addBatch({
                  source,
                  paths,
                  patchPath: part.patchPath,
                  size: part.size,
                  includeBinaries: partIndex === 0,
                  patchPart: {
                    index: partIndex + 1,
                    total: parts.length,
                    offset: part.offset,
                    endOffset: part.endOffset,
                    totalBytes: part.totalBytes,
                  },
                });
              }
              continue;
            }
            const middle = Math.ceil(paths.length / 2);
            pending.unshift(paths.slice(0, middle), paths.slice(middle));
            yield* fs.remove(patchPath);
            continue;
          }
          addBatch({ source, paths, patchPath, size, includeBinaries: true });
        }
      }
      return batches;
    },
    Effect.mapError((cause) =>
      isLocalReviewError(cause) ? cause : new LocalReviewError({ reason: "snapshot", cause }),
    ),
  );
  const boundContext = Effect.fn("LocalReviewSnapshot.boundContext")(function* (context: string) {
    if (new TextEncoder().encode(context).byteLength <= 256_000) return context;
    const contextPath = yield* fs.makeTempFileScoped({
      directory: config.worktreesDir,
      prefix: "local-review-context-",
    });
    yield* fs.writeFileString(contextPath, context);
    return `Full review context: ${contextPath}\nThe combined review context is too large to inline. Read this complete file in chunks to obtain every repository's pinned checkout, selected range and patch before reaching a verdict. The complete selected scope is retained.`;
  });
  const prepareOne = Effect.fn("LocalReviewSnapshot.prepareOne")(function* ({
    cwd,
    id,
    target,
    includeUnchanged,
    onScope,
  }: {
    cwd: string;
    id: string;
    target: LocalReviewTarget;
    includeUnchanged?: boolean;
    onScope?: (scope: LocalReviewScope) => Effect.Effect<void, LocalReviewError>;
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
          env: { GIT_NO_REPLACE_OBJECTS: "1" },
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
      yield* execute([
        "diff",
        "--no-renames",
        "--name-only",
        "-z",
        `--output=${inventoryPath}`,
        base,
        head,
        "--",
      ]);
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
    let scope: LocalReviewScope = {
      paths: 0,
      excluded: 0,
      inventoryBytes: 0,
      batches: 0,
      completedBatches: 0,
      directories: [],
    };
    const readInventory = (filePath: string) =>
      readLocalReviewInventory(filePath, scope).pipe(
        Effect.provideService(FileSystem.FileSystem, fs),
      );
    const files = target.kind === "design" ? [] : yield* readInventory(inventoryPath);
    const excluded =
      target.kind === "changes"
        ? (target.excludePaths ?? []).map((entry) => entry.replace(/\/+$/, ""))
        : [];
    const paths = files.filter(
      (file) => !excluded.some((prefix) => file === prefix || file.startsWith(`${prefix}/`)),
    );
    const selectedPaths = new Set(paths);
    const directories = new Map<string, number>();
    for (const file of paths) {
      const directory = scopeDirectory(file);
      directories.set(directory, (directories.get(directory) ?? 0) + 1);
    }
    scope = {
      ...scope,
      paths: paths.length,
      excluded: files.length - paths.length,
      inventoryBytes:
        target.kind === "design"
          ? 0
          : Number(
              (yield* fs
                .stat(inventoryPath)
                .pipe(
                  Effect.mapError((cause) => new LocalReviewError({ reason: "snapshot", cause })),
                )).size,
            ) +
            Number(
              (yield* fs
                .stat(statsPath)
                .pipe(
                  Effect.mapError((cause) => new LocalReviewError({ reason: "snapshot", cause })),
                )).size,
            ),
      directories: [...directories]
        .sort((a, b) => b[1] - a[1])
        .slice(0, 16)
        .map(([directory, paths]) => ({ directory, paths })),
    };
    yield* onScope?.(scope) ?? Effect.void;
    const stats = target.kind === "design" ? [] : yield* readInventory(statsPath);
    const binaryPaths = stats
      .filter((entry) => entry.startsWith("-\t-\t"))
      .map((entry) => entry.slice(4))
      .filter((file) => selectedPaths.has(file));
    const changedLines = new Map<string, number>();
    for (const entry of stats) {
      const match = /^(\d+)\t(\d+)\t([\s\S]+)$/.exec(entry);
      if (match && selectedPaths.has(match[3]!)) {
        changedLines.set(match[3]!, Number(match[1]) + Number(match[2]));
      }
    }
    const pathspecs = [".", ...excluded.map((prefix) => `:(top,exclude,literal)${prefix}`)];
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
        "--no-renames",
        `--output=${patchPath}`,
        base,
        head,
        "--",
        ...pathspecs,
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
        const rawPath = path.join(directory, "binary-objects.list");
        yield* execute([
          "diff",
          "--no-ext-diff",
          "--no-textconv",
          "--no-renames",
          "--raw",
          "--no-abbrev",
          "-z",
          `--output=${rawPath}`,
          base,
          head,
          "--",
        ]);
        const raw = yield* readInventory(rawPath);
        const selected = new Set(binaryPaths);
        const entries: Array<{
          path: string;
          baseMode: string;
          headMode: string;
          baseOid: string;
          headOid: string;
        }> = [];
        for (let index = 0; index < raw.length - 1; index += 2) {
          const filePath = raw[index + 1]!;
          if (!selected.has(filePath)) continue;
          const match = /^:(\d{6}) (\d{6}) ([a-f0-9]+) ([a-f0-9]+) [A-Z]$/.exec(raw[index]!);
          if (!match) return yield* new LocalReviewError({ reason: "incomplete" });
          entries.push({
            path: filePath,
            baseMode: match[1]!,
            headMode: match[2]!,
            baseOid: match[3]!,
            headOid: match[4]!,
          });
        }
        if (entries.length !== binaryPaths.length)
          return yield* new LocalReviewError({ reason: "incomplete" });
        const objectIds = [
          ...new Set(entries.flatMap((entry) => [entry.baseOid, entry.headOid])),
        ].filter((oid) => !/^0+$/.test(oid));
        const sizes = new Map<string, string>();
        // Only metadata enters stdout; batches keep even large inventories below its cap.
        for (let offset = 0; offset < objectIds.length; offset += 512) {
          const batch = objectIds.slice(offset, offset + 512);
          const result = yield* execute(["cat-file", "--batch-check"], {
            stdin: `${batch.join("\n")}\n`,
          });
          const lines = result.stdout.trim().split("\n");
          if (result.stdoutTruncated || lines.length !== batch.length)
            return yield* new LocalReviewError({ reason: "incomplete" });
          for (const [index, line] of lines.entries()) {
            const match = /^([a-f0-9]+) blob (\d+)$/.exec(line.trim());
            if (!match || match[1] !== batch[index])
              return yield* new LocalReviewError({ reason: "incomplete" });
            sizes.set(match[1]!, match[2]!);
          }
        }
        const object = (oid: string, mode: string) =>
          /^0+$/.test(oid) ? null : { oid, mode, size: sizes.get(oid)! };
        const metadataPath = path.join(directory, "binary-metadata.json");
        const metadata = yield* encodeBinaryMetadata(
          entries.map((entry) => ({
            path: entry.path,
            base: object(entry.baseOid, entry.baseMode),
            head: object(entry.headOid, entry.headMode),
          })),
        ).pipe(Effect.mapError((cause) => new LocalReviewError({ reason: "snapshot", cause })));
        yield* fs
          .writeFileString(metadataPath, metadata)
          .pipe(Effect.mapError((cause) => new LocalReviewError({ reason: "snapshot", cause })));
        patchContext += `\n\nBinary changes: ${yield* encodePaths(binaryPaths).pipe(Effect.mapError((cause) => new LocalReviewError({ reason: "snapshot", cause })))}\nBinary metadata: ${metadataPath}\nRead this complete JSON file in chunks. Each path has pinned base/head object IDs, Git modes and byte sizes (decimal strings); null means absent at that version. The text patch omits binary payloads. Inspect the metadata, related source and asset integration; metadata alone does not establish content correctness. Do not print raw binary to command output or capture whole blobs with git show, git cat-file -p, execSync or spawnSync. For required content checks, use format-aware read-only tools with bounded textual output. For a base or deleted blob, stream git cat-file blob <oid> into a read-only inspector that consumes the stream and emits only the needed bounded result; never buffer the full blob in a command wrapper. Use the pinned checkout for head content. Output limits such as ENOBUFS are not permission denials; retry with bounded output within the same read-only permissions. If required evidence remains inaccessible, report blocked with inspectionComplete=false; never bypass policy or permission denials.`;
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
      scope,
      source: { key: "root", checkout, base, head, paths, binaryPaths, patchPath, changedLines },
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
        env: { GIT_NO_REPLACE_OBJECTS: "1" },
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
      const version = `design:${yield* digest.digestHex(Digest.sha256, new TextEncoder().encode(input.target.text))}`;
      return {
        cwd,
        version,
        context: input.target.text,
        paths: [],
        evidence: yield* prepareEvidence({
          version,
          repositories: [],
          design: input.target.text,
          taskContext: input.taskContext,
        }).pipe(Effect.mapError((cause) => new LocalReviewError({ reason: "snapshot", cause }))),
      };
    }
    if (!input.repositories) {
      const snapshot = yield* prepareOne({ ...input, includeUnchanged: input.allowEmpty === true });
      const batches =
        input.target.kind === "design"
          ? []
          : yield* makeBatches(
              [snapshot.source],
              snapshot.scope,
              snapshot.version,
              input.taskContext,
            );
      const scope = { ...snapshot.scope, batches: batches.length || 1 };
      yield* input.onScope?.(scope) ?? Effect.void;
      return {
        ...snapshot,
        scope,
        ...(batches.length > 0 ? { batches } : {}),
        evidence: yield* prepareEvidence({
          version: snapshot.version,
          repositories: [snapshot.source],
          taskContext: input.taskContext,
          ...(input.target.kind === "design" ? { design: input.target.text } : {}),
        }).pipe(Effect.mapError((cause) => new LocalReviewError({ reason: "snapshot", cause }))),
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
        ...(input.onScope ? { onScope: input.onScope } : {}),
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
    const directoryCounts = new Map<string, number>();
    for (const { snapshot } of all)
      for (const entry of snapshot.scope.directories)
        directoryCounts.set(
          entry.directory,
          (directoryCounts.get(entry.directory) ?? 0) + entry.paths,
        );
    let scope: LocalReviewScope = {
      paths: all.reduce((sum, entry) => sum + entry.snapshot.scope.paths, 0),
      excluded: all.reduce((sum, entry) => sum + entry.snapshot.scope.excluded, 0),
      inventoryBytes: all.reduce((sum, entry) => sum + entry.snapshot.scope.inventoryBytes, 0),
      batches: 0,
      completedBatches: 0,
      directories: [...directoryCounts]
        .sort((a, b) => b[1] - a[1])
        .slice(0, 16)
        .map(([directory, paths]) => ({ directory, paths })),
    };
    const sources = all.map(({ repository, snapshot }) => ({
      ...snapshot.source,
      key: repository.key,
    }));
    const batches =
      input.target.kind === "design"
        ? []
        : yield* makeBatches(sources, scope, first.snapshot.version, input.taskContext);
    scope = { ...scope, batches: batches.length || 1 };
    yield* input.onScope?.(scope) ?? Effect.void;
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
      scope,
      ...(batches.length > 0 ? { batches } : {}),
      evidence: yield* prepareEvidence({
        version: first.snapshot.version,
        taskContext: input.taskContext,
        repositories: all.map(({ repository, snapshot }) => ({
          ...snapshot.source,
          key: repository.key,
        })),
        ...(input.target.kind === "design" ? { design: input.target.text } : {}),
      }).pipe(Effect.mapError((cause) => new LocalReviewError({ reason: "snapshot", cause }))),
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
