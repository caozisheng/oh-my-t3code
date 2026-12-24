import * as NodeServices from "@effect/platform-node/NodeServices";
import { it, expect } from "@effect/vitest";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { SpecGraphError } from "@t3tools/contracts/specGraph";
import type { OrchestrationProjectShell } from "@t3tools/contracts/orchestrationProject";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import type * as Tool from "effect/ai/Tool";
import * as ServerConfig from "../../../config.ts";
import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../../../project/ProjectService.ts";
import * as SpecGraphService from "../../../spec/SpecGraphService.ts";
import * as SpecGraphMutations from "../../../spec/SpecGraphMutations.ts";
import * as KnownWorkspaces from "../../../workspace/KnownWorkspaces.ts";
import * as WorkspaceEntries from "../../../workspace/WorkspaceEntries.ts";
import * as WorkspaceFileSystem from "../../../workspace/WorkspaceFileSystem.ts";
import * as WorkspaceFolders from "../../../workspace/WorkspaceFolders.ts";
import * as WorkspacePaths from "../../../workspace/WorkspacePaths.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { liveThreadShell } from "../../McpToolAccess.testkit.ts";
import * as SpecHandlers from "./handlers.ts";
import * as SpecMcpService from "./SpecMcpService.ts";
import { SpecToolkit } from "./tools.ts";

const makeHarness = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fs.makeTempDirectoryScoped();
  const other = yield* fs.makeTempDirectoryScoped();
  const shell = yield* Ref.make(liveThreadShell(ThreadId.make("spec-test")));
  const initial = yield* Ref.get(shell);
  const project: OrchestrationProjectShell = {
    id: initial.projectId,
    title: "Spec fixture",
    workspaceRoot: root,
    defaultModelSelection: null,
    scripts: [],
    repositoryIdentity: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
  const invocation: McpInvocationContext.McpInvocationScope = {
    environmentId: EnvironmentId.make("spec-test"),
    requestNamespace: "spec-test",
    thread: {
      threadId: initial.id,
      providerSessionId: "spec-test",
      providerInstanceId: initial.providerInstanceId!,
    },
    client: undefined,
    capabilities: new Set(["specs"]),
    issuedAt: 1,
  };
  const folders = Layer.mock(WorkspaceFolders.WorkspaceFolders)({
    forThread: () => Effect.succeed({ folders: [], extraRoots: [] }),
  });
  const dependencies = Layer.mergeAll(
    Layer.mock(ThreadManagement.ThreadManagementService)({ getThreadShell: () => Ref.get(shell) }),
    Layer.mock(ProjectService.ProjectService)({ getShell: () => Effect.succeedSome(project) }),
    folders,
    WorkspaceFileSystem.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          WorkspacePaths.layer,
          Layer.mock(KnownWorkspaces.KnownWorkspaces)({ assertContains: () => Effect.void }),
          Layer.mock(WorkspaceEntries.WorkspaceEntries)({ refresh: () => Effect.void }),
        ),
      ),
    ),
    SpecGraphService.layer,
  );
  const services = Layer.mergeAll(SpecMcpService.layer, SpecGraphMutations.layer).pipe(
    Layer.provideMerge(dependencies),
  );
  const context = yield* Layer.build(services);
  const toolkit = yield* SpecToolkit.pipe(
    Effect.provide(McpToolAccess.HandlersLayer.layer(SpecHandlers.layer)),
    Effect.provide(context),
  );
  const call = <Name extends keyof typeof SpecToolkit.tools>(
    name: Name,
    input: Parameters<typeof toolkit.handle<Name>>[1],
    scope = invocation,
  ) =>
    toolkit.handle(name, input).pipe(
      Stream.unwrap,
      Stream.runCollect,
      Effect.map((chunk) => chunk.at(-1)!.result as Tool.Success<(typeof SpecToolkit.tools)[Name]>),
      Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
      Effect.provide(context),
    );
  const mutations = yield* SpecGraphMutations.SpecGraphMutations.pipe(Effect.provide(context));
  return { fs, path, root, other, shell, invocation, call, mutations };
});

it.layer(
  Layer.mergeAll(
    NodeServices.layer,
    ServerConfig.ServerConfig.layerTest(process.cwd(), { prefix: "t3-spec-mcp-" }).pipe(
      Layer.provide(NodeServices.layer),
    ),
  ),
)("spec MCP integration", (it) => {
  it.effect(
    "creates, updates and deletes through MCP with real workspace writes and versions",
    () =>
      Effect.gen(function* () {
        const h = yield* makeHarness;
        const created = yield* h.call("spec_create", {
          path: "specs/one.md",
          id: "one",
          type: "module-design",
          title: "One",
        });
        expect(created.changed).toBe(true);
        const current = yield* h.call("spec_get", { id: "one" });
        const updated = yield* h.call("spec_update", {
          id: "one",
          expectedVersion: current.contentVersion,
          addList: { tags: ["new"] },
          set: { title: "Updated" },
        });
        expect(updated.changed).toBe(true);
        const stale = yield* h
          .call("spec_delete", { id: "one", expectedVersion: current.contentVersion })
          .pipe(Effect.flip);
        expect(stale).toMatchObject({ reason: "content_conflict" });
        const next = yield* h.call("spec_get", { id: "one" });
        expect(next.node).toMatchObject({ title: "Updated", tags: ["new"] });
        expect(
          yield* h.call("spec_update", {
            id: "one",
            expectedVersion: next.contentVersion,
            addList: { tags: ["new"] },
          }),
        ).toMatchObject({ changed: false });
        yield* h.call("spec_delete", { id: "one", expectedVersion: next.contentVersion });
        expect(yield* h.fs.exists(h.path.join(h.root, "specs/one.md"))).toBe(false);
      }),
  );

  it.effect(
    "refuses Plan, supervised, read-only, stale owners and roots outside the calling thread",
    () =>
      Effect.gen(function* () {
        const h = yield* makeHarness;
        const input = { path: "one.md", id: "one", type: "module-design" as const, title: "One" };
        const original = yield* Ref.get(h.shell);
        for (const change of [
          { interactionMode: "plan" as const },
          { runtimeMode: "approval-required" as const },
          { activeRunId: null },
        ]) {
          yield* Ref.set(h.shell, { ...original, ...change });
          expect(yield* h.call("spec_create", input).pipe(Effect.flip)).toMatchObject({
            _tag: expect.stringMatching(/SpecGraphError|OrchestratorMcpFailure/),
          });
        }
        yield* Ref.set(h.shell, original);
        expect(
          yield* h
            .call("spec_create", input, {
              ...h.invocation,
              client: { sessionId: "reader", label: "Reader", access: "read-only" },
            })
            .pipe(Effect.flip),
        ).toMatchObject({ code: "capability_denied" });
        expect(
          yield* h.call("spec_create", { ...input, folderPath: h.other }).pipe(Effect.flip),
        ).toMatchObject({ reason: "outside_workspace" });
        expect(
          yield* h
            .call("spec_get", { id: "one" }, { ...h.invocation, capabilities: new Set() })
            .pipe(Effect.flip),
        ).toMatchObject({ reason: "capability_denied" });
        expect(
          yield* h
            .call("spec_create", input, {
              ...h.invocation,
              runtimeModeCeiling: "approval-required",
            })
            .pipe(Effect.flip),
        ).toMatchObject({ reason: "capability_denied" });
        expect(yield* h.fs.exists(h.path.join(h.root, "one.md"))).toBe(false);
      }),
  );

  it.effect(
    "rechecks authorization before commit and rejects ignored or oversized spec writes",
    () =>
      Effect.gen(function* () {
        const h = yield* makeHarness;
        const attempts = yield* Ref.make(0);
        const authorization = Ref.getAndUpdate(attempts, (n) => n + 1).pipe(
          Effect.flatMap((n) =>
            n === 0
              ? Effect.void
              : Effect.fail(new SpecGraphError({ reason: "capability_denied", paths: [] })),
          ),
        );
        expect(
          yield* h.mutations
            .create(
              {
                cwd: h.root,
                path: "blocked.md",
                id: "blocked",
                title: "Blocked",
                type: "module-design",
              },
              authorization,
            )
            .pipe(Effect.flip),
        ).toMatchObject({ reason: "capability_denied" });
        expect(yield* h.fs.exists(h.path.join(h.root, "blocked.md"))).toBe(false);
        yield* h.fs.makeDirectory(h.path.join(h.root, "nested/.git"), { recursive: true });
        for (const path of ["node_modules/SPEC.md", "nested/SPEC.md", "../SPEC.md"]) {
          expect(
            yield* h
              .call("spec_create", { path, id: "one", title: "One", type: "module-design" })
              .pipe(Effect.flip),
          ).toMatchObject({ reason: "not_indexable" });
        }
        expect(
          yield* h
            .call("spec_create", {
              path: "big.md",
              id: "big",
              title: "Big",
              type: "module-design",
              tags: ["x".repeat(20_000)],
            })
            .pipe(Effect.flip),
        ).toMatchObject({ reason: "not_indexable" });
      }),
  );
});
