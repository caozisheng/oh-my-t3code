import { SpecGraphError } from "@t3tools/contracts/specGraph";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../../../project/ProjectService.ts";
import * as WorkspaceFolders from "../../../workspace/WorkspaceFolders.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import { loadCaller, assertFullAccess, assertLiveCaller } from "../../threadAccess.ts";

export class SpecMcpService extends Context.Service<
  SpecMcpService,
  {
    readonly root: (
      scope: McpInvocationContext.McpInvocationScope,
      folderPath?: string,
    ) => Effect.Effect<string, SpecGraphError>;
    readonly authorizeWrite: (
      scope: McpInvocationContext.McpInvocationScope,
    ) => Effect.Effect<void, SpecGraphError>;
  }
>()("t3/mcp/toolkits/spec/SpecMcpService") {}

const make = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const folders = yield* Effect.serviceOption(WorkspaceFolders.WorkspaceFolders);
  const projects = yield* ProjectService.ProjectService;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const refusal = (cause?: unknown) =>
    new SpecGraphError({
      reason: "capability_denied",
      paths: [],
      ...(cause === undefined ? {} : { cause }),
    });
  const callerFor = (scope: McpInvocationContext.McpInvocationScope) =>
    loadCaller().pipe(
      Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
      Effect.provideService(ThreadManagementService.ThreadManagementService, threads),
      Effect.mapError(refusal),
    );
  const root = Effect.fn("SpecMcpService.root")(function* (
    scope: McpInvocationContext.McpInvocationScope,
    folderPath?: string,
  ) {
    if (!scope.thread || !scope.capabilities.has("specs")) return yield* refusal();
    const caller = yield* callerFor(scope);
    if (!caller.caller) return yield* refusal();
    const thread = caller.caller;
    const project = yield* projects.getShell(thread.projectId).pipe(Effect.mapError(refusal));
    if (Option.isNone(project)) return yield* refusal();
    const cwd = thread.worktreePath ?? project.value.workspaceRoot;
    const workspace = Option.isSome(folders)
      ? yield* folders.value
          .forThread({ projectId: thread.projectId, worktreePath: thread.worktreePath })
          .pipe(Effect.mapError(refusal))
      : { folders: [] };
    const roots = [cwd, ...workspace.folders.map((folder) => folder.path)];
    const candidate = folderPath === undefined ? cwd : path.resolve(cwd, folderPath);
    const real = yield* fs.realPath(candidate).pipe(Effect.mapError(refusal));
    const allowed = yield* Effect.forEach(roots, (root) =>
      fs.realPath(root).pipe(Effect.orElseSucceed(() => "")),
    );
    if (!allowed.includes(real))
      return yield* new SpecGraphError({ reason: "outside_workspace", paths: [] });
    return real;
  });
  const authorizeWrite = Effect.fn("SpecMcpService.authorizeWrite")(function* (
    scope: McpInvocationContext.McpInvocationScope,
  ) {
    if (!scope.thread || !scope.capabilities.has("specs")) return yield* refusal();
    const caller = yield* callerFor(scope);
    yield* assertLiveCaller(caller);
    yield* assertFullAccess(
      caller,
      "Spec writes require Full access and Default interaction mode.",
    );
    if (caller.scope.runtimeModeCeiling && caller.scope.runtimeModeCeiling !== "full-access")
      return yield* refusal();
    const client = caller.scope.client;
    if (
      client &&
      (client.access !== "full-access" ||
        (client.narrowedTo &&
          (client.narrowedTo.runtimeMode !== "full-access" ||
            client.narrowedTo.interactionMode !== "default")))
    )
      return yield* refusal();
  }, Effect.mapError(refusal));
  return SpecMcpService.of({ root, authorizeWrite });
});
export const layer = Layer.effect(SpecMcpService, make);
