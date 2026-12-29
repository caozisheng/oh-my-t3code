import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as TestClock from "effect/testing/TestClock";
import * as Git from "../vcs/GitVcsDriver.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import * as VcsRegistry from "../vcs/VcsDriverRegistry.ts";
import * as Checkpoints from "../checkpointing/CheckpointStore.ts";
import * as Config from "../config.ts";
import * as Snapshot from "./LocalReviewSnapshot.ts";
import { readLocalReviewInventory } from "./LocalReviewInventory.ts";
import { splitSingleFilePatch } from "./LocalReviewPatchSplit.ts";
const decodePage = Schema.decodeSync(
  Schema.fromJsonString(Schema.Struct({ nextOffset: Schema.NullOr(Schema.Number) })),
);
const decodePatchPage = Schema.decodeSync(
  Schema.fromJsonString(
    Schema.Struct({
      nextOffset: Schema.NullOr(Schema.Number),
      size: Schema.Number,
      text: Schema.String,
    }),
  ),
);
const decodeManifest = Schema.decodeSync(
  Schema.fromJsonString(
    Schema.Struct({
      repositories: Schema.Array(
        Schema.Struct({
          key: Schema.String,
          patch: Schema.optionalKey(
            Schema.Struct({
              part: Schema.optionalKey(
                Schema.Struct({
                  index: Schema.Number,
                  total: Schema.Number,
                  offset: Schema.Number,
                  endOffset: Schema.Number,
                  totalBytes: Schema.Number,
                }),
              ),
            }),
          ),
        }),
      ),
      changes: Schema.Array(Schema.Struct({ path: Schema.String })),
    }),
  ),
);
const decodeContextPage = Schema.decodeSync(
  Schema.fromJsonString(
    Schema.Struct({ nextOffset: Schema.NullOr(Schema.Number), text: Schema.String }),
  ),
);

const processLayer = VcsProcess.layer.pipe(
  Layer.provide(Layer.merge(NodeServices.layer, NodeCrypto.layer)),
);
const registryLayer = VcsRegistry.layer.pipe(Layer.provide(processLayer));
const layer = Snapshot.layer.pipe(
  Layer.provide(Checkpoints.layer.pipe(Layer.provide(registryLayer))),
  Layer.provideMerge(Git.layer.pipe(Layer.provide(processLayer))),
  Layer.provide(Config.ServerConfig.layerTest(process.cwd(), { prefix: "review-snapshots-" })),
  Layer.provideMerge(Layer.merge(NodeServices.layer, NodeCrypto.layer)),
);

it.effect("splits oversized single-file patches on hunk, line and UTF-8 boundaries", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const directory = yield* fs.makeTempDirectoryScoped({ prefix: "review-patch-split-" });
    const header =
      "diff --git a/src/big.ts b/src/big.ts\nindex 1111111..2222222 100644\n--- a/src/big.ts\n+++ b/src/big.ts\n";
    const multiHunkPatch = [
      header,
      `@@ -1,4 +1,4 @@\n context 1\n-old 1\n+new 1\n${"+pad\n".repeat(45)}`,
      `@@ -200,3 +200,3 @@\n context 2\n-old 2\n+new 2\n${"+pad\n".repeat(45)}`,
    ].join("");
    const multiHunkFile = `${directory}/multi.patch`;
    yield* fs.writeFileString(multiHunkFile, multiHunkPatch);
    let next = 0;
    const multiParts = yield* splitSingleFilePatch({
      patchPath: multiHunkFile,
      totalBytes: new TextEncoder().encode(multiHunkPatch).length,
      maxPartBytes: 420,
      nextPatchPath: () => `${directory}/multi-${next++}.patch`,
    });
    assert.isAbove(multiParts.length, 1);
    assert.strictEqual(multiParts[0]!.offset, 0);
    assert.strictEqual(
      multiParts.at(-1)!.endOffset,
      new TextEncoder().encode(multiHunkPatch).length,
    );
    for (let index = 0; index < multiParts.length; index++) {
      const part = multiParts[index]!;
      assert.isAtMost(part.size, 420);
      if (index > 0) assert.strictEqual(part.offset, multiParts[index - 1]!.endOffset);
    }
    const secondMultiText = yield* fs.readFileString(multiParts[1]!.patchPath);
    assert.include(secondMultiText, "diff --git a/src/big.ts b/src/big.ts");
    assert.include(secondMultiText, "@@ -200,3 +200,3 @@");

    const singleLinePatch = `${header}@@ -0,0 +1,2 @@\n+${"汉字🙂".repeat(90)}\n+tail-marker\n`;
    const singleLineFile = `${directory}/single-line.patch`;
    yield* fs.writeFileString(singleLineFile, singleLinePatch);
    const singleLineBytes = new TextEncoder().encode(singleLinePatch);
    const singleParts = yield* splitSingleFilePatch({
      patchPath: singleLineFile,
      totalBytes: singleLineBytes.length,
      maxPartBytes: 420,
      nextPatchPath: () => `${directory}/single-${next++}.patch`,
    });
    assert.isAbove(singleParts.length, 2);
    for (const part of singleParts) {
      assert.isAtMost(part.size, 420);
      const text = yield* fs.readFileString(part.patchPath);
      assert.notInclude(text, "\uFFFD");
    }
    const midLineContinuation = yield* fs.readFileString(singleParts[1]!.patchPath);
    assert.include(midLineContinuation, "@@ -0 +1 @@ (continued mid-line");
    const lastSingleText = yield* fs.readFileString(singleParts.at(-1)!.patchPath);
    assert.include(lastSingleText, "+tail-marker");
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.live("splits a single file patch above 1 MB into ordered bounded review batches", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const git = yield* Git.GitVcsDriver;
    const snapshots = yield* Snapshot.LocalReviewSnapshot;
    const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "local-review-large-single-" });
    const run = (args: ReadonlyArray<string>) =>
      git.execute({ cwd, args, operation: "LocalReviewSnapshot.test" });
    yield* run(["init"]);
    yield* run([
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.invalid",
      "commit",
      "--allow-empty",
      "-m",
      "initial",
    ]);
    const body = `first-line-marker\n${"x".repeat(44) + "\n"}`.concat(
      Array.from(
        { length: 28_000 },
        (_, index) => `line-${String(index).padStart(5, "0")}-${"y".repeat(32)}\n`,
      ).join(""),
      "final-line-marker\n",
    );
    assert.isAbove(new TextEncoder().encode(body).length, 1_200_000);
    yield* fs.writeFileString(`${cwd}/a-before.txt`, "before\n");
    yield* fs.writeFileString(`${cwd}/huge.txt`, body);
    yield* fs.writeFileString(`${cwd}/z-after.txt`, "after\n");
    const snapshot = yield* snapshots.prepare({
      cwd,
      id: "large-single-file",
      target: { kind: "changes", sourceKind: "working-tree" },
    });
    assert.isDefined(snapshot.batches);
    const hugeBatches = snapshot.batches!.filter((batch) => batch.paths.includes("huge.txt"));
    assert.isAtLeast(hugeBatches.length, 2);
    assert.strictEqual(snapshot.scope?.batches, snapshot.batches!.length);
    let expectedOffset = 0;
    let totalBytes: number | undefined;
    const partTexts: string[] = [];
    for (const [index, batch] of hugeBatches.entries()) {
      assert.deepStrictEqual(batch.paths, ["huge.txt"]);
      const prepared = yield* batch.prepare;
      const manifest = decodeManifest(yield* prepared.evidence.call({ operation: "manifest" }));
      const part = manifest.repositories[0]?.patch?.part;
      assert.isDefined(part);
      assert.strictEqual(part!.index, index + 1);
      assert.strictEqual(part!.total, hugeBatches.length);
      assert.strictEqual(part!.offset, expectedOffset);
      expectedOffset = part!.endOffset;
      totalBytes ??= part!.totalBytes;
      assert.strictEqual(part!.totalBytes, totalBytes);
      let nextOffset: number | null = 0;
      let patchText = "";
      let patchSize = 0;
      while (nextOffset !== null) {
        const page = decodePatchPage(
          yield* prepared.evidence.call({ operation: "patch", offset: nextOffset, limit: 65_536 }),
        );
        assert.isAtMost(new TextEncoder().encode(page.text).length, 16_384);
        patchText += page.text;
        patchSize = page.size;
        nextOffset = page.nextOffset;
      }
      assert.isAtMost(patchSize, 200_000);
      yield* prepared.evidence.assertComplete;
      partTexts.push(patchText);
    }
    assert.strictEqual(expectedOffset, totalBytes);
    assert.include(partTexts[0]!, "+first-line-marker");
    assert.include(partTexts.at(-1)!, "diff --git a/huge.txt b/huge.txt");
    assert.include(partTexts.at(-1)!, "+final-line-marker");
    yield* fs.makeDirectory(`${cwd}/patches`, { recursive: true });
    yield* fs.writeFileString(
      `${cwd}/patches/too-big.patch`,
      `${"a".repeat(1023)}\n`.repeat(32_000),
    );
    const failed = yield* snapshots
      .prepare({
        cwd,
        id: "over-safety-cap",
        target: { kind: "changes", sourceKind: "working-tree" },
      })
      .pipe(Effect.flip);
    assert.strictEqual(failed.reason, "scope_limit");
    assert.strictEqual(failed.scope?.batches, 0);
    assert.strictEqual(failed.scope?.limit?.kind, "patch_bytes");
    assert.strictEqual(failed.scope?.limit?.maximum, 32_000_000);
    assert.strictEqual(failed.scope?.limit?.directory, "patches");
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect("streams the issue 175 inventory without dropping its final path", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const file = yield* fs.makeTempFileScoped();
    const paths = Array.from(
      { length: 52_234 },
      (_, index) => `.repos/reference/${"x".repeat(60)}/${index}.ts`,
    );
    const stats = paths.map((filePath) => `1\t0\t${filePath}\0`).join("");
    assert.isAbove(new TextEncoder().encode(stats).length, 4_000_000);
    yield* fs.writeFileString(file, stats);
    const entries = yield* readLocalReviewInventory(file, {
      paths: paths.length,
      excluded: 0,
      inventoryBytes: 0,
      batches: 0,
      completedBatches: 0,
      directories: [],
    });
    assert.lengthOf(entries, paths.length);
    assert.strictEqual(entries.at(-1), `1\t0\t${paths.at(-1)}`);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect.each(["complete", "cancel"] as const)("handles a slow snapshot checkout: %s", (mode) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const git = yield* Git.GitVcsDriver;
    const delegate = yield* ChildProcessSpawner.ChildProcessSpawner;
    const checkoutStarted = yield* Deferred.make<void>();
    const finishCheckout = yield* Deferred.make<void>();
    const spawner = ChildProcessSpawner.make((command) =>
      delegate.spawn(command).pipe(
        Effect.map((child) =>
          ChildProcess.isStandardCommand(command) &&
          command.args.includes("worktree") &&
          command.args.includes("add")
            ? ChildProcessSpawner.makeHandle({
                ...child,
                exitCode: Deferred.succeed(checkoutStarted, undefined).pipe(
                  Effect.andThen(Deferred.await(finishCheckout)),
                  Effect.andThen(child.exitCode),
                ),
              })
            : child,
        ),
      ),
    );
    const slowSnapshotLayer = Snapshot.layer.pipe(
      Layer.provide(Checkpoints.layer.pipe(Layer.provide(registryLayer))),
      Layer.provide(
        Git.layer.pipe(
          Layer.provide(processLayer),
          Layer.provide(Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, spawner)),
        ),
      ),
      Layer.provide(Config.ServerConfig.layerTest(process.cwd(), { prefix: "review-slow-" })),
    );
    const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "review-slow-source-" });
    yield* git.execute({ cwd, args: ["init"], operation: "LocalReviewSnapshot.test" });
    yield* fs.writeFileString(`${cwd}/a.txt`, "original\n");
    yield* git.execute({ cwd, args: ["add", "a.txt"], operation: "LocalReviewSnapshot.test" });
    yield* git.execute({
      cwd,
      args: [
        "-c",
        "user.name=Test",
        "-c",
        "user.email=test@example.invalid",
        "commit",
        "-m",
        "base",
      ],
      operation: "LocalReviewSnapshot.test",
    });
    yield* fs.writeFileString(`${cwd}/a.txt`, "changed\n");
    yield* Effect.gen(function* () {
      const snapshots = yield* Snapshot.LocalReviewSnapshot;
      const prepared = yield* snapshots
        .prepare({
          cwd,
          id: "slow-checkout",
          target: { kind: "changes", sourceKind: "working-tree" },
        })
        .pipe(Effect.forkScoped);
      yield* Deferred.await(checkoutStarted);
      yield* TestClock.adjust("31 seconds");
      if (mode === "cancel") {
        yield* Fiber.interrupt(prepared);
        const cancelled = yield* Fiber.await(prepared);
        assert.isTrue(Exit.isFailure(cancelled) && Cause.hasInterruptsOnly(cancelled.cause));
        assert.strictEqual(yield* fs.readFileString(`${cwd}/a.txt`), "changed\n");
        return;
      }
      yield* Deferred.succeed(finishCheckout, undefined);
      const snapshot = yield* Fiber.join(prepared);
      assert.strictEqual(yield* fs.readFileString(`${snapshot.cwd}/a.txt`), "changed\n");
    }).pipe(Effect.provide(slowSnapshotLayer));
  }).pipe(
    Effect.scoped,
    Effect.provide(Layer.effectContext(Layer.build(layer).pipe(TestClock.withLive))),
  ),
);

it.live("provides pinned metadata for large binary changes without buffering blob contents", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const git = yield* Git.GitVcsDriver;
    const snapshots = yield* Snapshot.LocalReviewSnapshot;
    const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "review-binary-metadata-" });
    const run = (args: ReadonlyArray<string>) =>
      git.execute({ cwd, args, operation: "LocalReviewSnapshot.test" });
    yield* run(["init"]);
    const bytes = new Uint8Array(2_000_000);
    bytes.set([0, 1, 2]);
    yield* fs.writeFile(`${cwd}/font.woff2`, bytes);
    yield* fs.writeFile(`${cwd}/deleted.bin`, new Uint8Array([0, 2]));
    yield* fs.writeFileString(`${cwd}/unicode.txt`, "汉字🙂\n");
    yield* run(["add", "."]);
    yield* run([
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.invalid",
      "commit",
      "-m",
      "base",
    ]);
    const baseOid = (yield* run(["rev-parse", "HEAD:font.woff2"])).stdout.trim();
    bytes[2] = 3;
    yield* fs.writeFile(`${cwd}/font.woff2`, bytes);
    yield* fs.remove(`${cwd}/deleted.bin`);
    yield* fs.writeFile(`${cwd}/added.bin`, new Uint8Array([0, 4, 5]));
    const snapshot = yield* snapshots.prepare({
      cwd,
      id: "binary-metadata",
      target: { kind: "changes", sourceKind: "working-tree" },
      taskContext: "需求：保留旧文档。\n".repeat(4_000),
    });
    const metadataPath = snapshot.context.match(/Binary metadata: (.+)/)?.[1];
    assert.isDefined(snapshot.evidence);
    const evidence = snapshot.evidence!;
    assert.isTrue(Exit.isFailure(yield* Effect.exit(evidence.assertComplete)));
    assert.include(yield* evidence.call({ operation: "manifest" }), "font.woff2");
    assert.include(
      yield* evidence.call({ operation: "binary", path: "font.woff2", limit: 65_536 }),
      "2000000",
    );
    assert.include(
      yield* evidence.call({ operation: "binary", path: "font.woff2", limit: 3 }),
      "000103",
    );
    const header = JSON.parse(
      yield* evidence.call({ operation: "binary", path: "font.woff2", limit: 3 }),
    );
    assert.notProperty(header.head, "nextOffset");
    yield* evidence.call({ operation: "patch", repository: "root" });
    for (const binaryPath of ["added.bin", "deleted.bin", "font.woff2"]) {
      yield* evidence.call({ operation: "binary", repository: "root", path: binaryPath });
    }
    assert.isTrue(Exit.isFailure(yield* Effect.exit(evidence.assertComplete)));
    let contextOffset: number | null = 0;
    let taskContext = "";
    while (contextOffset !== null) {
      const page = decodeContextPage(
        yield* evidence.call({ operation: "context", offset: contextOffset, limit: 65_536 }),
      );
      taskContext += page.text;
      contextOffset = page.nextOffset;
    }
    assert.strictEqual(taskContext, "需求：保留旧文档。\n".repeat(4_000));
    yield* evidence.assertComplete;
    const firstPage = JSON.parse(
      yield* evidence.call({ operation: "file", path: "unicode.txt", limit: 4 }),
    );
    assert.strictEqual(firstPage.text, "汉");
    assert.strictEqual(firstPage.nextOffset, 3);
    assert.include(
      yield* evidence.call({ operation: "file", path: "unicode.txt", offset: 3, limit: 4 }),
      "字",
    );
    assert.include(
      yield* evidence.call({
        operation: "file",
        repository: "root",
        path: "font.woff2",
        version: "base",
      }),
      "binary",
    );
    assert.isTrue(
      Exit.isFailure(
        yield* Effect.exit(
          evidence.call({ operation: "file", repository: "root", path: "../secrets" }),
        ),
      ),
    );
    assert.isDefined(metadataPath);
    const metadata = JSON.parse(yield* fs.readFileString(metadataPath!));
    const head = snapshot.version.split(":")[1]!;
    const headOid = (yield* run(["rev-parse", `${head}:font.woff2`])).stdout.trim();
    assert.deepStrictEqual(metadata, [
      {
        path: "added.bin",
        base: null,
        head: {
          oid: (yield* run(["rev-parse", `${head}:added.bin`])).stdout.trim(),
          mode: "100644",
          size: "3",
        },
      },
      {
        path: "deleted.bin",
        base: {
          oid: (yield* run(["rev-parse", "HEAD:deleted.bin"])).stdout.trim(),
          mode: "100644",
          size: "2",
        },
        head: null,
      },
      {
        path: "font.woff2",
        base: { oid: baseOid, mode: "100644", size: "2000000" },
        head: { oid: headOid, mode: "100644", size: "2000000" },
      },
    ]);
    assert.notInclude(snapshot.context, "GIT binary patch");
    assert.include(snapshot.context, "Do not print raw binary");
    bytes[2] = 9;
    yield* fs.writeFile(`${cwd}/font.woff2`, bytes);
    assert.strictEqual((yield* fs.readFile(`${snapshot.cwd}/font.woff2`))[2], 3);
    assert.strictEqual(yield* fs.readFileString(metadataPath!), JSON.stringify(metadata));
    yield* Effect.forEach(
      Array.from({ length: 600 }, (_, index) => index),
      (index) =>
        fs.writeFile(`${cwd}/batch-${index}.bin`, new Uint8Array([0, index >> 8, index & 255])),
      { concurrency: 32 },
    );
    const batch = yield* snapshots.prepare({
      cwd,
      id: "binary-metadata-batch",
      target: { kind: "changes", sourceKind: "working-tree" },
    });
    const batchPath = batch.context.match(/Binary metadata: (.+)/)?.[1];
    assert.isDefined(batchPath);
    const batchMetadata = JSON.parse(yield* fs.readFileString(batchPath!));
    assert.lengthOf(batchMetadata, 603);
    assert.include(batch.paths, "batch-599.bin");
    const replacement = (yield* run(["hash-object", "-w", "added.bin"])).stdout.trim();
    yield* run(["replace", baseOid, replacement]);
    const replaced = JSON.parse(
      yield* evidence.call({ operation: "binary", path: "font.woff2", limit: 3 }),
    );
    assert.strictEqual(replaced.base.size, 2_000_000);
    assert.strictEqual(replaced.base.hex, "000102");
    yield* run(["replace", "-d", baseOid]);
    const grownBytes = new Uint8Array(bytes.length + 16);
    grownBytes.set(bytes);
    grownBytes.set([7, 8, 9], bytes.length + 8);
    yield* fs.writeFile(`${cwd}/font.woff2`, grownBytes);
    const grown = yield* snapshots.prepare({
      cwd,
      id: "binary-growth",
      target: { kind: "changes", sourceKind: "working-tree" },
    });
    const tail = JSON.parse(
      yield* grown.evidence!.call({
        operation: "binary",
        path: "font.woff2",
        version: "head",
        offset: bytes.length + 8,
        limit: 3,
      }),
    );
    assert.strictEqual(tail.base.bytesRead, 0);
    assert.strictEqual(tail.head.hex, "070809");
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.live("reviews a frozen working tree without changing HEAD, index or user files", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const git = yield* Git.GitVcsDriver;
    const snapshots = yield* Snapshot.LocalReviewSnapshot;
    const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "local-review-test-" });
    const run = (args: ReadonlyArray<string>) =>
      git
        .execute({ cwd, args, operation: "LocalReviewSnapshot.test" })
        .pipe(Effect.map((r) => r.stdout));
    yield* run(["init"]);
    yield* run(["config", "user.email", "test@example.invalid"]);
    yield* run(["config", "user.name", "Test"]);
    yield* fs.writeFileString(`${cwd}/a.txt`, "base\n");
    yield* run(["add", "a.txt"]);
    yield* run(["commit", "-m", "initial"]);
    yield* fs.writeFileString(`${cwd}/a.txt`, "staged\n");
    yield* run(["add", "a.txt"]);
    yield* fs.writeFileString(`${cwd}/a.txt`, "unstaged\n");
    yield* fs.writeFileString(`${cwd}/new.txt`, "new\n");
    const head = yield* run(["rev-parse", "HEAD"]);
    const index = yield* run(["diff", "--cached"]);
    const snapshot = yield* snapshots.prepare({
      cwd,
      id: "test-review",
      target: { kind: "changes", sourceKind: "working-tree" },
    });
    const commitReviewCwd = yield* fs.makeTempDirectoryScoped({
      prefix: "local-review-commit-target-",
    });
    const commitGit = (args: ReadonlyArray<string>) =>
      git.execute({ cwd: commitReviewCwd, args, operation: "LocalReviewSnapshot.test" });
    yield* commitGit(["init"]);
    yield* commitGit(["config", "user.email", "test@example.invalid"]);
    yield* commitGit(["config", "user.name", "Test"]);
    yield* fs.writeFileString(`${commitReviewCwd}/a.txt`, "base\n");
    yield* commitGit(["add", "a.txt"]);
    yield* commitGit(["commit", "-m", "base"]);
    const baseCommit = (yield* commitGit(["rev-parse", "HEAD"])).stdout.trim();
    yield* fs.writeFileString(`${commitReviewCwd}/a.txt`, "first change\n");
    yield* commitGit(["add", "a.txt"]);
    yield* commitGit(["commit", "-m", "first change"]);
    yield* fs.writeFileString(`${commitReviewCwd}/b.txt`, "second change\n");
    yield* commitGit(["add", "b.txt"]);
    yield* commitGit(["commit", "-m", "second change"]);
    const secondCommit = (yield* commitGit(["rev-parse", "HEAD"])).stdout.trim();
    const selectedCommit = yield* snapshots.prepare({
      cwd: commitReviewCwd,
      id: "selected-commit",
      target: { kind: "changes", sourceKind: "commit", commitSha: secondCommit },
    });
    assert.deepStrictEqual(selectedCommit.paths, ["b.txt"]);
    const commitRange = yield* snapshots.prepare({
      cwd: commitReviewCwd,
      id: "commit-range",
      target: {
        kind: "changes",
        sourceKind: "thread",
        baseRef: baseCommit,
        headRef: secondCommit,
      },
    });
    assert.deepStrictEqual(commitRange.paths, ["a.txt", "b.txt"]);
    assert.strictEqual(yield* fs.readFileString(`${snapshot.cwd}/a.txt`), "unstaged\n");
    assert.strictEqual(yield* fs.readFileString(`${snapshot.cwd}/new.txt`), "new\n");
    assert.isTrue(
      yield* snapshots.isCurrent({ cwd, id: "test-review", version: snapshot.version }),
    );
    yield* fs.writeFileString(`${cwd}/a.txt`, "later work\n");
    assert.isFalse(
      yield* snapshots.isCurrent({ cwd, id: "test-review", version: snapshot.version }),
    );
    assert.strictEqual(yield* fs.readFileString(`${snapshot.cwd}/a.txt`), "unstaged\n");
    assert.strictEqual(yield* run(["rev-parse", "HEAD"]), head);
    assert.strictEqual(yield* run(["diff", "--cached"]), index);
    assert.deepStrictEqual(snapshot.paths, ["a.txt", "new.txt"]);
    const api = yield* fs.makeTempDirectoryScoped({ prefix: "local-review-api-" });
    const apiGit = (args: ReadonlyArray<string>) =>
      git.execute({ cwd: api, args, operation: "LocalReviewSnapshot.test" });
    yield* apiGit(["init"]);
    yield* fs.writeFileString(`${api}/a.txt`, "api base\n");
    yield* apiGit(["add", "a.txt"]);
    yield* apiGit([
      "-c",
      "user.email=test@example.invalid",
      "-c",
      "user.name=Test",
      "commit",
      "-m",
      "initial",
    ]);
    yield* fs.writeFileString(`${api}/a.txt`, "api changed\n");
    const target = { kind: "changes" as const, sourceKind: "working-tree" as const };
    const multi = yield* snapshots.prepare({
      cwd,
      id: "multi",
      target,
      repositories: [
        { key: "root", cwd, target },
        { key: "api", cwd: api, target },
      ],
    });
    assert.deepStrictEqual(
      multi.repositories?.map((entry) => entry.key),
      ["root", "api"],
    );
    const apiSnapshot = multi.repositories?.find((entry) => entry.key === "api");
    const namedDesign = yield* snapshots.prepare({
      cwd: api,
      id: "named-design",
      target,
      repositories: [{ key: "design", cwd: api, target }],
    });
    assert.include(
      yield* namedDesign.evidence!.call({ operation: "patch", repository: "design" }),
      "+api changed",
    );
    yield* fs.writeFileString(`${api}/a.txt`, "api base\n");
    const repaired = yield* snapshots.prepare({
      cwd: api,
      id: "repaired",
      target,
      allowEmpty: true,
      repositories: [{ key: "api", cwd: api, target }],
    });
    assert.deepStrictEqual(repaired.paths, []);
    assert.isDefined(apiSnapshot);
    assert.strictEqual(yield* fs.readFileString(`${apiSnapshot!.checkout}/a.txt`), "api changed\n");
    const plain = yield* fs.makeTempDirectoryScoped({ prefix: "local-review-plain-" });
    const design = yield* snapshots.prepare({
      cwd: plain,
      id: "plain",
      target: {
        kind: "design",
        text: "Never truncate the original document before the replacement is durable.",
      },
      repositories: [],
    });
    assert.include(design.context, "Never truncate");
    assert.match(design.version, /^design:[a-f0-9]{64}$/);
    const largeContent = `${"changed line\n".repeat(30_000)}last change\n`;
    yield* fs.writeFileString(`${cwd}/a.txt`, largeContent);
    const large = yield* snapshots.prepare({ cwd, id: "large", target });
    assert.isBelow(new TextEncoder().encode(large.context).byteLength, 256_000);
    assert.include(large.context, "Full patch:");
    const patchPath = large.context.match(/Full patch: (.+)/)?.[1];
    assert.isDefined(patchPath);
    const patch = yield* fs.readFileString(patchPath!);
    assert.include(patch, "+last change");
    assert.isAbove(new TextEncoder().encode(patch).byteLength, 256_000);
    const evidence = large.evidence!;
    yield* evidence.call({ operation: "manifest" });
    yield* evidence.call({ operation: "patch", limit: 4 });
    yield* evidence.call({ operation: "patch", limit: 4 });
    assert.isTrue(Exit.isFailure(yield* Effect.exit(evidence.assertComplete)));
    assert.strictEqual((yield* evidence.statistics).coverage?.patches[0]?.read, 4);
    let nextOffset: number | null = 4;
    while (nextOffset !== null) {
      const page = decodePage(yield* evidence.call({ operation: "patch", offset: nextOffset }));
      nextOffset = page.nextOffset;
    }
    yield* evidence.assertComplete;
    assert.strictEqual(yield* fs.readFileString(`${large.cwd}/a.txt`), largeContent);
    yield* fs.writeFileString(`${cwd}/a.txt`, "newer user work\n");
    assert.include(yield* fs.readFileString(patchPath!), "+last change");
    assert.notInclude(yield* fs.readFileString(patchPath!), "newer user work");
    assert.strictEqual(yield* run(["rev-parse", "HEAD"]), head);
    assert.strictEqual(yield* run(["diff", "--cached"]), index);
    yield* fs.writeFile(`${cwd}/binary.bin`, new Uint8Array([0, 1, 2]));
    const binary = yield* snapshots.prepare({ cwd, id: "binary", target });
    assert.include(binary.context, '"binary.bin"');
    assert.include(binary.context, "Binary changes");
    assert.deepStrictEqual(
      yield* fs.readFile(`${binary.cwd}/binary.bin`),
      new Uint8Array([0, 1, 2]),
    );
    assert.include(binary.paths, "a.txt");
    assert.include(binary.paths, "binary.bin");
    yield* fs.remove(`${cwd}/binary.bin`);
    const combinedRepositories = [];
    for (let i = 0; i < 5; i++) {
      const repository = yield* fs.makeTempDirectoryScoped({ prefix: "local-review-context-" });
      const execute = (args: ReadonlyArray<string>) =>
        git.execute({ cwd: repository, args, operation: "LocalReviewSnapshot.test" });
      yield* execute(["init"]);
      yield* fs.writeFileString(`${repository}/a.txt`, "base\n");
      yield* execute(["add", "a.txt"]);
      yield* execute([
        "-c",
        "user.name=Test",
        "-c",
        "user.email=test@example.invalid",
        "commit",
        "-m",
        "initial",
      ]);
      yield* fs.writeFileString(`${repository}/a.txt`, "changed\n".repeat(6_000));
      combinedRepositories.push({ key: `repo-${i}`, cwd: repository, target });
    }
    const combined = yield* snapshots.prepare({
      cwd,
      id: "combined",
      target,
      repositories: combinedRepositories,
    });
    assert.isBelow(new TextEncoder().encode(combined.context).byteLength, 256_000);
    const contextPath = combined.context.match(/Full review context: (.+)/)?.[1];
    assert.isDefined(contextPath);
    const fullContext = yield* fs.readFileString(contextPath!);
    assert.isAbove(new TextEncoder().encode(fullContext).byteLength, 256_000);
    for (const repository of combinedRepositories) {
      assert.include(fullContext, `Repository key: ${repository.key}`);
    }
    assert.lengthOf(combined.repositories!, 5);

    const inventoryCwd = yield* fs.makeTempDirectoryScoped({ prefix: "local-review-inventory-" });
    const inventoryGit = (args: ReadonlyArray<string>) =>
      git.execute({ cwd: inventoryCwd, args, operation: "LocalReviewSnapshot.test" });
    yield* inventoryGit(["init"]);
    yield* inventoryGit([
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.invalid",
      "commit",
      "--allow-empty",
      "-m",
      "initial",
    ]);
    const inventoryFiles = Array.from(
      { length: 2_500 },
      (_, index) => `${inventoryCwd}/file-${index}-${"x".repeat(100)}.txt`,
    );
    yield* Effect.forEach(inventoryFiles, (file) => fs.writeFileString(file, "changed\n"), {
      concurrency: 32,
    });
    const inventory = yield* snapshots.prepare({
      cwd: inventoryCwd,
      id: "inventory",
      target,
    });
    assert.lengthOf(inventory.paths, inventoryFiles.length);
    assert.include(inventory.paths, `file-2499-${"x".repeat(100)}.txt`);
    assert.isAbove(inventory.batches!.length, 1);
    assert.deepStrictEqual(
      inventory.batches!.flatMap((batch) => batch.paths),
      inventory.paths,
    );
    const last = yield* inventory.batches!.at(-1)!.prepare;
    assert.include(yield* last.evidence.call({ operation: "manifest" }), inventory.paths.at(-1)!);
    assert.include(yield* last.evidence.call({ operation: "patch" }), "+changed");
    const narrowed = yield* snapshots.prepare({
      cwd: inventoryCwd,
      id: "excluded",
      target: { ...target, excludePaths: [inventory.paths[0]!] },
    });
    assert.strictEqual(narrowed.scope?.excluded, 1);
    assert.notInclude(narrowed.paths, inventory.paths[0]!);
    const narrowedEvidence = yield* narrowed.batches![0]!.prepare;
    assert.notInclude(
      yield* narrowedEvidence.evidence.call({ operation: "patch" }),
      inventory.paths[0]!,
    );
  }).pipe(Effect.scoped, Effect.provide(layer)),
);
