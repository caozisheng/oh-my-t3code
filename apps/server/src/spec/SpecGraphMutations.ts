// oxlint-disable effecttsgo/node-builtin-import -- Spec writes compare native file identities and resolve symlinks before replacing on-disk content.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import {
  SpecGraphError,
  type SpecCreateInput,
  type SpecUpdateInput,
  type SpecDeleteInput,
  type SpecMutationResult,
} from "@t3tools/contracts/specGraph";
import * as Context from "effect/Context";
import * as Schema from "effect/Schema";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import * as WorkspaceFileSystem from "../workspace/WorkspaceFileSystem.ts";
import * as SpecGraphService from "./SpecGraphService.ts";
import {
  serializeFrontmatter,
  updateFrontmatterText,
  parseFile,
  isSpec,
  type Frontmatter,
} from "./model/parse.ts";
const isSpecGraphError = Schema.is(SpecGraphError);
const isIndexableContent = (contents: string) => {
  const { frontmatter } = parseFile(contents);
  return (
    Buffer.byteLength(contents) <= 512 * 1024 &&
    isSpec(frontmatter) &&
    Buffer.byteLength(JSON.stringify(frontmatter)) <= 8 * 1024
  );
};

type Authorization<R> = Effect.Effect<void, SpecGraphError, R>;
export class SpecGraphMutations extends Context.Service<
  SpecGraphMutations,
  {
    readonly create: <R>(
      input: SpecCreateInput,
      authorize: Authorization<R>,
    ) => Effect.Effect<SpecMutationResult, SpecGraphError, R>;
    readonly update: <R>(
      input: SpecUpdateInput,
      authorize: Authorization<R>,
    ) => Effect.Effect<SpecMutationResult, SpecGraphError, R>;
    readonly delete: <R>(
      input: SpecDeleteInput,
      authorize: Authorization<R>,
    ) => Effect.Effect<SpecMutationResult, SpecGraphError, R>;
  }
>()("t3/spec/SpecGraphMutations") {}

const make = Effect.gen(function* () {
  const service = yield* SpecGraphService.SpecGraphService;
  const files = yield* WorkspaceFileSystem.WorkspaceFileSystem;
  const lock = yield* KeyedLock.make<string>();
  const checkPath = Effect.fn("SpecGraphMutations.checkPath")(function* (
    cwd: string,
    relative: string,
  ) {
    const invalid = () =>
      new SpecGraphError({ reason: "not_indexable", paths: [relative.slice(0, 4096)] });
    if (
      NodePath.isAbsolute(relative) ||
      relative.includes(":") ||
      !relative.toLowerCase().endsWith(".md")
    )
      return yield* invalid();
    const segments = relative.replaceAll("\\", "/").split("/");
    if (
      segments.some(
        (segment) =>
          !segment ||
          segment === "." ||
          segment === ".." ||
          SpecGraphService.IGNORED_SPEC_DIRECTORIES.has(segment.toLowerCase()),
      )
    )
      return yield* invalid();
    let current = NodePath.resolve(cwd);
    for (const [index, segment] of segments.entries()) {
      current = NodePath.join(current, segment);
      const stat = yield* Effect.tryPromise({
        try: () =>
          NodeFSP.lstat(current).catch((cause) => {
            if ((cause as NodeJS.ErrnoException).code === "ENOENT") return null;
            throw cause;
          }),
        catch: (cause) => new SpecGraphError({ reason: "io_error", paths: [relative], cause }),
      });
      if (stat?.isSymbolicLink()) return yield* invalid();
      if (index < segments.length - 1 && stat) {
        if (!stat.isDirectory()) return yield* invalid();
        const nested = yield* Effect.promise(() =>
          NodeFSP.lstat(NodePath.join(current, ".git")).then(
            () => true,
            () => false,
          ),
        );
        if (nested) return yield* invalid();
      }
    }
  });
  const failure = (cause: unknown) =>
    isSpecGraphError(cause) ? cause : new SpecGraphError({ reason: "io_error", paths: [], cause });
  const commit = Effect.fn("SpecGraphMutations.commit")(function* <R>(
    input: {
      cwd: string;
      relativePath: string;
      mode: "create" | "replace" | "remove";
      contents?: string;
      expectedVersion?: string;
    },
    authorize: Authorization<R>,
  ) {
    if (input.contents !== undefined && !isIndexableContent(input.contents))
      return yield* new SpecGraphError({ reason: "not_indexable", paths: [input.relativePath] });
    yield* checkPath(input.cwd, input.relativePath);
    yield* files
      .mutateFile(input, authorize.pipe(Effect.andThen(checkPath(input.cwd, input.relativePath))))
      .pipe(Effect.mapError(failure));
    yield* service.invalidate(input.cwd);
  });
  return SpecGraphMutations.of({
    create: Effect.fn("SpecGraphMutations.create")((input, authorize) =>
      lock.withLock(
        NodePath.resolve(input.cwd),
        Effect.gen(function* () {
          yield* authorize;
          yield* service.assertNewId(input.cwd, input.id);
          const frontmatter: Frontmatter = { id: input.id, type: input.type, title: input.title };
          for (const key of ["status", "parent"] as const)
            if (input[key]) frontmatter[key] = input[key]!;
          for (const [key, value] of [
            ["depends-on", input.dependsOn],
            ["references", input.references],
            ["implements", input.implements],
            ["covers", input.covers],
            ["tags", input.tags],
          ] as const)
            if (value?.length) frontmatter[key] = [...value];
          const contents =
            serializeFrontmatter(frontmatter) +
            `\n# ${input.title}\n\n## Responsibility\n\n## Boundaries\n`;
          yield* commit(
            { cwd: input.cwd, relativePath: input.path, mode: "create", contents },
            authorize,
          );
          return {
            id: input.id,
            path: input.path,
            contentVersion: SpecGraphService.specContentVersion(contents),
            changed: true,
          };
        }),
      ),
    ),
    update: Effect.fn("SpecGraphMutations.update")((input, authorize) =>
      lock.withLock(
        NodePath.resolve(input.cwd),
        Effect.gen(function* () {
          yield* authorize;
          const record = yield* service.record(input);
          if (!record.complete)
            return yield* new SpecGraphError({ reason: "scan_incomplete", paths: [] });
          if (SpecGraphService.specContentVersion(record.content) !== input.expectedVersion)
            return yield* new SpecGraphError({ reason: "content_conflict", paths: [record.path] });
          if (
            Object.keys(input.set ?? {}).some((key) => input.remove?.includes(key)) ||
            Object.entries(input.addList ?? {}).some(([key, values]) =>
              values?.some((value) =>
                input.removeList?.[
                  key as keyof NonNullable<SpecUpdateInput["removeList"]>
                ]?.includes(value),
              ),
            )
          )
            return yield* new SpecGraphError({ reason: "invalid_request", paths: [record.path] });
          const result = updateFrontmatterText(record.content, input);
          if ("error" in result)
            return yield* new SpecGraphError({ reason: "invalid_request", paths: [record.path] });
          const changed = record.content !== result.content;
          if (changed)
            yield* commit(
              {
                cwd: input.cwd,
                relativePath: record.path,
                mode: "replace",
                contents: result.content,
                expectedVersion: input.expectedVersion,
              },
              authorize,
            );
          return {
            id: input.id,
            path: record.path,
            contentVersion: SpecGraphService.specContentVersion(result.content),
            changed,
          };
        }),
      ),
    ),
    delete: Effect.fn("SpecGraphMutations.delete")((input, authorize) =>
      lock.withLock(
        NodePath.resolve(input.cwd),
        Effect.gen(function* () {
          yield* authorize;
          const record = yield* service.record(input);
          if (!record.complete)
            return yield* new SpecGraphError({ reason: "scan_incomplete", paths: [] });
          yield* commit(
            {
              cwd: input.cwd,
              relativePath: record.path,
              mode: "remove",
              expectedVersion: input.expectedVersion,
            },
            authorize,
          );
          return { id: input.id, path: record.path, changed: true };
        }),
      ),
    ),
  });
});

export const layer = Layer.effect(SpecGraphMutations, make);
