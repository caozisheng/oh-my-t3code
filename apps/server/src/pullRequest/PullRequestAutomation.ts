import { CommandId, MessageId, type RunId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import { isDelegatedAppThread } from "@t3tools/contracts/orchestrationV2";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as Scope from "effect/Scope";
import * as Projections from "../orchestration-v2/ProjectionStore.ts";
import * as Threads from "../orchestration-v2/ThreadManagementService.ts";
import { forkParked } from "../serverActivation.ts";
import { pullRequestAutomationInstructions } from "./pullRequestAutomationInstructions.ts";

export class PullRequestAutomation extends Context.Service<
  PullRequestAutomation,
  {
    readonly afterRun: (threadId: ThreadId, runId: RunId) => Effect.Effect<void>;
    readonly start: Effect.Effect<void>;
  }
>()("t3/pullRequest/PullRequestAutomation") {}

const make = Effect.gen(function* () {
  const projections = yield* Projections.ProjectionStoreV2;
  const threads = yield* Threads.ThreadManagementService;
  const scope = yield* Effect.scope;
  const started = yield* Ref.make(false);
  const blockedRuns = new Map<ThreadId, RunId>();
  const afterRun = Effect.fn("PullRequestAutomation.afterRun")(
    function* (threadId: ThreadId, runId: RunId) {
      const thread = yield* projections.getThreadShell(threadId);
      if (
        thread?.pullRequestAutomation?.create &&
        thread.latestRunId === runId &&
        !thread.latestRunStopRequested &&
        !isDelegatedAppThread(thread) &&
        thread.archivedAt === null &&
        thread.deletedAt === null &&
        (thread.pendingRuntimeRequest || (thread.pendingBackgroundTasks?.length ?? 0) > 0)
      ) {
        blockedRuns.set(threadId, runId);
      } else {
        blockedRuns.delete(threadId);
      }
      if (
        !thread?.pullRequestAutomation?.create ||
        isDelegatedAppThread(thread) ||
        thread.lineage.sideChat === true ||
        thread.latestRunId !== runId ||
        thread.activeRunId !== null ||
        thread.latestRunStopRequested ||
        thread.pendingRuntimeRequest ||
        (thread.pendingBackgroundTasks?.length ?? 0) > 0 ||
        thread.archivedAt !== null ||
        thread.deletedAt !== null ||
        thread.settledOverride === "settled" ||
        thread.interactionMode !== "default"
      )
        return;
      const records = yield* projections.getThreadRecords(
        threadId,
        ["runs", "checkpoints", "checkpointScopes"],
        { runIds: [runId] },
      );
      const run = records.runs.find((entry) => entry.id === runId);
      if (
        !run ||
        run.status !== "completed" ||
        run.checkpointId === null ||
        run.userMessageId.startsWith("pr-automation:") ||
        run.userMessageId.startsWith("message:pr-watch:") ||
        run.userMessageId.startsWith("local-review-fix:") ||
        records.runs.some((entry) => entry.status === "queued" || entry.status === "preparing") ||
        !records.checkpoints.some(
          (checkpoint) =>
            checkpoint.runId === runId &&
            checkpoint.ordinalWithinScope > 0 &&
            checkpoint.files.length > 0 &&
            records.checkpointScopes.some(
              (entry) =>
                entry.id === checkpoint.scopeId &&
                (entry.kind === "root_run" || entry.kind === "manual"),
            ),
        )
      )
        return;
      yield* threads.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make(`pr-automation:${runId}`),
        messageId: MessageId.make(`pr-automation:${runId}`),
        threadId,
        pullRequestAutomationAfterRunId: runId,
        createdBy: "system",
        creationSource: "server",
        dispatchMode: { type: "queue_after_active" },
        attachments: [],
        text: `${pullRequestAutomationInstructions(thread.pullRequestAutomation)}\n\nImplementation has finished. Execute the enabled delivery stages now. First check the latest session configuration; if an option was disabled, do not execute that stage. Summarize the PR/MR and remaining blockers.`,
      });
    },
    Effect.catchCause((cause) => Effect.logWarning("Pull request automation skipped", { cause })),
  );
  return PullRequestAutomation.of({
    afterRun,
    start: Effect.gen(function* () {
      if (yield* Ref.getAndSet(started, true)) return;
      yield* forkParked(
        Stream.runForEach(threads.streamDomainEvents, (event) =>
          Effect.gen(function* () {
            if (
              event.type === "checkpoint.captured" &&
              event.runId &&
              event.payload.status === "ready" &&
              event.payload.ordinalWithinScope > 0
            ) {
              yield* afterRun(event.threadId, event.runId);
            } else if (
              event.type === "provider-thread.updated" ||
              event.type === "subagent.updated" ||
              event.type === "runtime-request.updated" ||
              event.type === "turn-item.updated" ||
              event.type === "node.updated" ||
              event.type === "run.updated"
            ) {
              const runId = blockedRuns.get(event.threadId);
              if (runId !== undefined) yield* afterRun(event.threadId, runId);
            }
          }).pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("Pull request automation update skipped", { cause }),
            ),
          ),
        ),
      ).pipe(Effect.provideService(Scope.Scope, scope));
      yield* Effect.gen(function* () {
        const threadIds = yield* projections.listPullRequestAutomationThreadIds();
        yield* Effect.forEach(
          threadIds,
          (threadId) =>
            Effect.gen(function* () {
              const thread = yield* projections.getThreadShell(threadId);
              if (thread?.latestRunId) yield* afterRun(threadId, thread.latestRunId);
            }),
          { concurrency: 4, discard: true },
        );
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("Pull request automation recovery skipped", { cause }),
        ),
      );
    }),
  });
});

export const layer = Layer.effect(PullRequestAutomation, make);
