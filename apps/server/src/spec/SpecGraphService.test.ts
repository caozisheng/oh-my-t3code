// oxlint-disable-next-line effecttsgo/node-builtin-import -- Count actual filesystem operations in the scan regression tests.
import * as NodeFSP from "node:fs/promises";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { it, expect } from "@effect/vitest";
import { vi } from "vite-plus/test";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as SpecGraphService from "./SpecGraphService.ts";
import * as SpecSyncService from "./SpecSyncService.ts";
import * as CheckpointStore from "../checkpointing/CheckpointStore.ts";
import * as VcsDriverRegistry from "../vcs/VcsDriverRegistry.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import { CheckpointRef } from "@t3tools/contracts/baseSchemas";

vi.mock("node:fs/promises", { spy: true });

it.layer(
  SpecSyncService.layer.pipe(
    Layer.provide(SpecGraphService.layer),
    Layer.provideMerge(CheckpointStore.layer.pipe(Layer.provide(VcsDriverRegistry.layer))),
    Layer.provideMerge(VcsProcess.layer),
    Layer.provideMerge(NodeServices.layer),
    Layer.provide(NodeCrypto.layer),
  ),
)("Spec synchronization checkpoints", (it) => {
  it.effect(
    "requires indexed prose changes across correction turns and rejects an invalid graph",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped();
        const process = yield* VcsProcess.VcsProcess;
        const checkpoints = yield* CheckpointStore.CheckpointStore;
        const sync = yield* SpecSyncService.SpecSyncService;
        yield* process.run({
          cwd: root,
          command: "git",
          args: ["init", "-q"],
          operation: "test.init",
        });
        const spec = path.join(root, "SPEC.md");
        const header = "---\nid: retry\ntype: feature\ntitle: Retry policy\n---\n";
        yield* fs.writeFileString(spec, `${header}# Retry policy\nRetry at most three times.\n`);
        yield* fs.writeFileString(path.join(root, "retry.ts"), "export const limit = 3;\n");
        const fromRef = CheckpointRef.make("refs/t3/checkpoints/spec-sync-before");
        const toRef = CheckpointRef.make("refs/t3/checkpoints/spec-sync-after");
        yield* fs.remove(spec);
        yield* checkpoints.captureCheckpoint({ cwd: root, checkpointRef: fromRef });
        yield* fs.writeFileString(path.join(root, "retry.ts"), "export const limit = 2;\n");
        yield* checkpoints.captureCheckpoint({ cwd: root, checkpointRef: toRef });
        expect(yield* sync.check({ cwd: root, fromRef, toRef })).toBeUndefined();
        yield* fs.writeFileString(spec, `${header}# Retry policy\nRetry at most three times.\n`);
        yield* fs.writeFileString(path.join(root, "retry.ts"), "export const limit = 3;\n");
        yield* checkpoints.captureCheckpoint({ cwd: root, checkpointRef: fromRef });

        const check = Effect.gen(function* () {
          yield* checkpoints.captureCheckpoint({ cwd: root, checkpointRef: toRef });
          return yield* sync.check({ cwd: root, fromRef, toRef });
        });
        yield* fs.writeFileString(path.join(root, "README.md"), "x".repeat(512 * 1024 + 1));
        expect(yield* check).toBeUndefined();
        yield* fs.writeFileString(path.join(root, "retry.ts"), "export const limit = 4;\n");
        expect(yield* check).toContain("prose");
        yield* fs.writeFileString(
          spec,
          `${header.replace("Retry policy", "Updated retry policy")}# Retry policy\nRetry at most three times.\n`,
        );
        expect(yield* check).toContain("prose");
        yield* fs.writeFileString(
          spec,
          `${header}# Retry policy\n\nRetry at most three times. <!-- synced -->\n`,
        );
        expect(yield* check).toContain("prose");
        yield* fs.writeFileString(
          spec,
          `${header}# Updated retry policy\nRetry at most three times.\n\n## Changelog\nThe retry limit changed to four.\n`,
        );
        expect(yield* check).toContain("prose");
        // The correction edits only documentation; it must still compare with the original code baseline.
        yield* fs.writeFileString(spec, `${header}# Retry policy\nRetry at most four times.\n`);
        expect(yield* check).toBeUndefined();
        yield* fs.writeFileString(
          path.join(root, "duplicate.md"),
          `${header}Duplicate identity.\n`,
        );
        expect(yield* check).toContain("graph");
        yield* fs.remove(spec);
        expect(yield* check).toContain("frontmatter");
      }),
  );
});

it.layer(SpecGraphService.layer.pipe(Layer.provideMerge(NodeServices.layer)))(
  "SpecGraphService",
  (it) => {
    it.effect("detects root specs within a fixed read budget without scanning directories", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped();
        const service = yield* SpecGraphService.SpecGraphService;
        using readdir = vi.spyOn(NodeFSP, "readdir");
        readdir.mockClear();
        expect(yield* service.status({ cwd: root })).toEqual({ enabled: false });
        const file = path.join(root, "SPEC.md");
        yield* fs.writeFileString(file, "---\nid: root\n---\n");
        expect(yield* service.status({ cwd: root })).toEqual({ enabled: false });
        yield* fs.writeFileString(
          file,
          "\uFEFF---\r\nid: root\r\ntype: product\r\n---\r\n" + "x".repeat(1024 * 1024),
        );
        expect(yield* service.status({ cwd: root })).toEqual({ enabled: true });
        const prefix = "---\nid: root\ntype: product\n";
        const boundary = prefix + "#".repeat(4096 - prefix.length - 4) + "\n---";
        expect(new TextEncoder().encode(boundary).length).toBe(4096);
        yield* fs.writeFileString(file, `${boundary}suffix\n`);
        expect(yield* service.status({ cwd: root })).toEqual({ enabled: false });
        yield* fs.writeFileString(file, "---\nid: root\ntype: product\n" + "#".repeat(65536));
        expect((yield* service.status({ cwd: root }).pipe(Effect.flip)).reason).toBe(
          "scan_incomplete",
        );
        yield* fs.remove(file);
        expect(yield* service.status({ cwd: root })).toEqual({ enabled: false });
        expect(
          (yield* service.status({ cwd: path.join(root, "missing") }).pipe(Effect.flip)).reason,
        ).toBe("io_error");
        expect(readdir).not.toHaveBeenCalled();
      }),
    );
    it.effect("revalidates external edits and rejects a stale grep cursor", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped();
        const file = path.join(root, "SPECS.md");
        yield* fs.writeFileString(
          file,
          "---\nid: root\ntype: module-design\ntitle: Before\n---\nretry one\nretry two\n",
        );
        const service = yield* SpecGraphService.SpecGraphService;
        const first = yield* service.grep({ cwd: root, pattern: "retry", limit: 1 });
        expect(first.matches).toHaveLength(1);
        expect(first.nextCursor).not.toBeNull();
        using open = vi.spyOn(NodeFSP, "open");
        open.mockClear();
        expect((yield* service.snapshot({ cwd: root })).nodes[0]?.title).toBe("Before");
        expect((yield* service.search({ cwd: root, queries: ["retry"] })).hits).toHaveLength(1);
        expect(open).not.toHaveBeenCalled();
        yield* service.snapshot({ cwd: root, refresh: true });
        expect(open).toHaveBeenCalledTimes(1);
        open.mockClear();
        yield* fs.writeFileString(
          file,
          "---\nid: root\ntype: module-design\ntitle: After edit\n---\nretry three\n",
        );
        const graph = yield* service.snapshot({ cwd: root });
        expect(graph.nodes[0]?.title).toBe("After edit");
        expect(open).toHaveBeenCalledTimes(1);
        const stale = yield* service
          .grep({ cwd: root, pattern: "retry", limit: 1, cursor: first.nextCursor! })
          .pipe(Effect.flip);
        expect(stale.reason).toBe("cursor_stale");
        yield* fs.rename(file, path.join(root, "renamed.md"));
        expect((yield* service.snapshot({ cwd: root })).nodes[0]?.path).toBe("renamed.md");
        yield* fs.remove(path.join(root, "renamed.md"));
        expect(yield* service.snapshot({ cwd: root })).toEqual({ nodes: [], truncated: false });
        expect(
          (yield* service.validate({ cwd: path.join(root, "missing") }).pipe(Effect.flip)).reason,
        ).toBe("io_error");
      }),
    );
    it.effect("skips generated and reference trees without probing every directory for .git", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped();
        yield* fs.makeDirectory(path.join(root, ".git"));
        for (const directory of [
          "docs",
          ".repos/vendor",
          ".t3/userdata",
          "nested",
          "nested/child",
        ]) {
          yield* fs.makeDirectory(path.join(root, directory), { recursive: true });
          yield* fs.writeFileString(
            path.join(root, directory, "SPEC.md"),
            `---\nid: ${directory}\ntype: module-design\ntitle: ${directory}\n---\n`,
          );
        }
        yield* fs.writeFileString(path.join(root, "nested", ".git"), "gitdir: elsewhere\n");
        const service = yield* SpecGraphService.SpecGraphService;
        using readdir = vi.spyOn(NodeFSP, "readdir");
        using lstat = vi.spyOn(NodeFSP, "lstat");
        readdir.mockClear();
        lstat.mockClear();
        expect(yield* service.snapshot({ cwd: root })).toEqual({
          nodes: [expect.objectContaining({ id: "docs", path: "docs/SPEC.md" })],
          truncated: false,
        });
        expect(
          readdir.mock.calls.map(([directory]) => path.relative(root, String(directory))),
        ).toEqual(["", "docs", "nested"]);
        expect(lstat).not.toHaveBeenCalled();
      }),
    );
    it.effect("preserves invalid-frontmatter diagnostics when reusing unchanged files", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped();
        yield* fs.writeFileString(path.join(root, "SPEC.md"), "---\nid: incomplete\n---\n");
        const service = yield* SpecGraphService.SpecGraphService;
        const first = yield* service.validate({ cwd: root });
        expect(first.complete).toBe(false);
        expect(first.diagnostics).toEqual(
          expect.arrayContaining([expect.objectContaining({ code: "invalid_frontmatter" })]),
        );
        using open = vi.spyOn(NodeFSP, "open");
        open.mockClear();
        expect(yield* service.validate({ cwd: root })).toEqual(first);
        expect(open).not.toHaveBeenCalled();
        yield* service.invalidate(root);
        expect(yield* service.validate({ cwd: root })).toEqual(first);
        expect(open).toHaveBeenCalledTimes(1);
      }),
    );
    it.effect("ignores large plain Markdown but keeps oversized spec candidates incomplete", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped();
        const specs = yield* SpecGraphService.SpecGraphService;
        const header = "---\nid: root\ntype: module-design\ntitle: Root\n---\n";
        yield* fs.writeFileString(path.join(root, "SPEC.md"), header + "Body\n");
        yield* fs.writeFileString(path.join(root, "README.md"), "x".repeat(512 * 1024 + 1));
        expect((yield* specs.validate({ cwd: root })).complete).toBe(true);
        expect((yield* specs.validate({ cwd: root })).complete).toBe(true);
        yield* specs.assertNewId(root, "new");
        yield* fs.writeFileString(
          path.join(root, "README.md"),
          "\uFEFF  ---  \r\n" + "x".repeat(512 * 1024),
        );
        expect((yield* specs.validate({ cwd: root })).complete).toBe(false);
        yield* fs.remove(path.join(root, "README.md"));
        yield* fs.writeFileString(path.join(root, "candidate.md"), header + "x".repeat(512 * 1024));
        expect((yield* specs.validate({ cwd: root })).complete).toBe(false);
        expect((yield* specs.get({ cwd: root, id: "root" })).truncated).toBe(true);
        expect((yield* specs.assertNewId(root, "new").pipe(Effect.flip)).reason).toBe(
          "scan_incomplete",
        );
      }),
    );
    it.effect(
      "reports clipped grep snippets and unresolved identities without stalling pages",
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const root = yield* fs.makeTempDirectoryScoped();
          const specs = yield* SpecGraphService.SpecGraphService;
          const references = Array.from({ length: 40 }, (_, index) => `missing-${index}`);
          yield* fs.writeFileString(
            path.join(root, "SPEC.md"),
            `---\nid: root\ntype: module-design\ntitle: Root\nreferences: [${references.join(", ")}]\n---\n${"x".repeat(700)} needle\nneedle again\n`,
          );
          const first = yield* specs.grep({ cwd: root, pattern: "needle", limit: 1 });
          expect(first.matches[0]?.snippet).toContain("needle");
          expect(first.truncated).toBe(true);
          expect(first.nextCursor).not.toBeNull();
          const all = yield* specs.grep({ cwd: root, pattern: "needle" });
          expect(all.truncated).toBe(true);
          expect(all.nextCursor).toBeNull();
          const next = yield* specs.grep({
            cwd: root,
            pattern: "needle",
            limit: 1,
            cursor: first.nextCursor!,
          });
          expect(next.matches[0]?.snippet).toBe("needle again");
          expect(next.nextCursor).toBeNull();
          const slice = yield* specs.slice({
            cwd: root,
            root: "root",
            direction: "neighbors",
            edge: "references",
          });
          expect(slice.unresolved).toHaveLength(32);
          expect(slice.truncated).toBe(true);
          const longId = "missing-" + "x".repeat(600);
          yield* fs.writeFileString(
            path.join(root, "SPEC.md"),
            `---\nid: root\ntype: module-design\ntitle: Root\nreferences: [${longId}]\n---\n`,
          );
          expect(
            (yield* specs.slice({
              cwd: root,
              root: "root",
              direction: "neighbors",
              edge: "references",
            })).unresolved,
          ).toEqual([longId]);
        }),
    );
    it.effect("finds completed tasks through explicit lifecycle filters", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped();
        const specs = yield* SpecGraphService.SpecGraphService;
        yield* fs.writeFileString(
          path.join(root, "done.md"),
          "---\nid: done\ntype: task-spec\nstatus: done\ntitle: Retry\n---\nRetry failures.\n",
        );
        expect((yield* specs.search({ cwd: root, queries: ["retry"] })).hits).toEqual([]);
        for (const filter of [
          { type: "task-spec" },
          { status: "done" },
          { includeCompleted: true },
        ]) {
          expect(
            (yield* specs.search({ cwd: root, queries: ["retry"], ...filter })).hits,
          ).toHaveLength(1);
          expect(
            (yield* specs.grep({ cwd: root, pattern: "Retry", ...filter })).matches.length,
          ).toBeGreaterThan(0);
        }
      }),
    );
    it.effect(
      "rejects metadata too large for a tool response instead of silently clipping identity",
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const root = yield* fs.makeTempDirectoryScoped();
          yield* fs.writeFileString(
            path.join(root, "SPEC.md"),
            `---\nid: root\ntype: ${"x".repeat(40_000)}\n---\n`,
          );
          const specs = yield* SpecGraphService.SpecGraphService;
          expect((yield* specs.get({ cwd: root, id: "root" }).pipe(Effect.flip)).reason).toBe(
            "not_indexable",
          );
        }),
    );
    it.effect(
      "pages ranked sections, recalls Chinese substrings and keeps duplicate paths searchable",
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const root = yield* fs.makeTempDirectoryScoped();
          for (const name of ["a", "b", "c"])
            yield* fs.writeFileString(
              path.join(root, `${name}.md`),
              `---\nid: duplicate\ntype: module-design\ntitle: 重试策略\n---\n# 请求重试策略\n请求失败时执行指数退避重试。\n`,
            );
          const specs = yield* SpecGraphService.SpecGraphService;
          const first = yield* specs.search({ cwd: root, queries: ["退避"], limit: 1 });
          expect(first.hits).toHaveLength(1);
          expect(first.hits[0]?.ambiguous).toBe(true);
          expect(first.nextCursor).not.toBeNull();
          const second = yield* specs.search({
            cwd: root,
            queries: ["退避"],
            limit: 1,
            cursor: first.nextCursor!,
          });
          expect(second.hits[0]?.path).not.toBe(first.hits[0]?.path);
          expect((yield* specs.get({ cwd: root, id: "duplicate" }).pipe(Effect.flip)).reason).toBe(
            "ambiguous_id",
          );
        }),
    );
    it.effect("always advances diagnostic pages even for large Unicode identities", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped();
        for (let index = 0; index < 16; index++)
          yield* fs.writeFileString(
            path.join(root, `${index}.md`),
            `---\nid: ${"规".repeat(10_000)}\ntype: module-design\n---\n`,
          );
        const specs = yield* SpecGraphService.SpecGraphService;
        const result = yield* specs.validate({ cwd: root, limit: 1 });
        expect(result.diagnostics).toHaveLength(1);
        expect(result.diagnostics[0]?.truncated).toBe(true);
      }),
    );
  },
);
