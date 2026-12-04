import * as NodeServices from "@effect/platform-node/NodeServices";
import { it, expect } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as SpecGraphService from "./SpecGraphService.ts";

it.layer(SpecGraphService.layer.pipe(Layer.provideMerge(NodeServices.layer)))(
  "SpecGraphService",
  (it) => {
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
        yield* fs.writeFileString(
          file,
          "---\nid: root\ntype: module-design\ntitle: After edit\n---\nretry three\n",
        );
        const graph = yield* service.snapshot({ cwd: root });
        expect(graph.nodes[0]?.title).toBe("After edit");
        const stale = yield* service
          .grep({ cwd: root, pattern: "retry", limit: 1, cursor: first.nextCursor! })
          .pipe(Effect.flip);
        expect(stale.reason).toBe("cursor_stale");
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
