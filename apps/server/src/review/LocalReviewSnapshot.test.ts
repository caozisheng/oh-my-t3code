import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Git from "../vcs/GitVcsDriver.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import * as VcsRegistry from "../vcs/VcsDriverRegistry.ts";
import * as Checkpoints from "../checkpointing/CheckpointStore.ts";
import * as Config from "../config.ts";
import * as Snapshot from "./LocalReviewSnapshot.ts";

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
  }).pipe(Effect.scoped, Effect.provide(layer)),
);
