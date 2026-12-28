import { CommandId, MessageId, type RunId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  isDelegatedAppThread,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
import { isPullRequestWatchTask } from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as Scope from "effect/Scope";
import * as Projections from "../orchestration-v2/ProjectionStore.ts";
import * as Threads from "../orchestration-v2/ThreadManagementService.ts";
import { forkParked } from "../serverActivation.ts";
import { sourceControlDefinitions } from "../sourceControl/sourceControlDefinitions.ts";
import {
  threadPullRequestKeysEqual,
  threadPullRequestsOf,
} from "../sourceControl/threadPullRequests.ts";
import { pullRequestAutomationInstructions } from "./pullRequestAutomationInstructions.ts";
import type { PullRequestTarget } from "./pullRequestTarget.ts";
import * as PullRequestWatchService from "./PullRequestWatchService.ts";

export class PullRequestAutomation extends Context.Service<
  PullRequestAutomation,
  {
    readonly afterRun: (threadId: ThreadId, runId: RunId) => Effect.Effect<void>;
    readonly start: Effect.Effect<void>;
  }
>()("t3/pullRequest/PullRequestAutomation") {}

const isAutomatedMessageId = (userMessageId: string) =>
  userMessageId.startsWith("pr-automation:") ||
  userMessageId.startsWith("message:pr-watch:") ||
  userMessageId.startsWith("local-review-fix:");

const hasDeliverableChanges = (
  runId: RunId,
  records: Pick<
    Projections.ProjectionRecords<"checkpoints" | "checkpointScopes">,
    "checkpoints" | "checkpointScopes"
  >,
) =>
  records.checkpoints.some(
    (checkpoint) =>
      checkpoint.runId === runId &&
      checkpoint.ordinalWithinScope > 0 &&
      checkpoint.files.length > 0 &&
      records.checkpointScopes.some(
        (entry) =>
          entry.id === checkpoint.scopeId && (entry.kind === "root_run" || entry.kind === "manual"),
      ),
  );

function automationWatchTarget(thread: OrchestrationV2ThreadShell): {
  readonly target: PullRequestTarget;
  readonly until: "checks" | "merged";
} | null {
  const policy = thread.pullRequestAutomation;
  if (!policy?.create || !policy.fixCi) return null;
  const links = threadPullRequestsOf(thread);
  const branchPr = thread.branchPullRequest ?? null;
  const parsedBranchKey =
    branchPr === null
      ? undefined
      : sourceControlDefinitions.parseChangeRequestUrl(branchPr.url)?.link;
  const existing =
    branchPr !== null
      ? links.find(
          (link) =>
            link.url === branchPr.url ||
            (parsedBranchKey !== undefined && threadPullRequestKeysEqual(link, parsedBranchKey)) ||
            (link.number === branchPr.number &&
              link.repository.toLowerCase() === branchPr.repository.toLowerCase()),
        )
      : links.findLast(
          (link) =>
            link.source === "created" &&
            (link.snapshot === null ||
              (link.snapshot.state === "open" &&
                (thread.branch === null || link.snapshot.headBranch === thread.branch))),
        );
  if (branchPr === null && existing === undefined) return null;
  if (existing?.source === "stack-dismissed") return null;
  if (existing?.snapshot?.state === "merged" || existing?.snapshot?.state === "closed") {
    return null;
  }
  if (existing?.watch === undefined && existing?.endedWatch !== undefined) return null;
  const until = policy.merge ? ("merged" as const) : ("checks" as const);
  if (existing?.watch !== undefined && (!policy.merge || existing.watch.until === "merged")) {
    return null;
  }
  const target: PullRequestTarget =
    branchPr !== null
      ? {
          url: branchPr.url,
          repository: branchPr.repository,
          number: branchPr.number,
        }
      : {
          url: existing!.url,
          repository: existing!.repository,
          number: existing!.number,
          host: existing!.host,
        };
  return { target, until };
}

const make = Effect.gen(function* () {
  const projections = yield* Projections.ProjectionStoreV2;
  const threads = yield* Threads.ThreadManagementService;
  const watches = yield* PullRequestWatchService.PullRequestWatchService;
  const scope = yield* Effect.scope;
  const started = yield* Ref.make(false);
  const blockedRuns = new Map<ThreadId, RunId>();
  const ensureWatch = Effect.fn("PullRequestAutomation.ensureWatch")(
    function* (
      threadId: ThreadId,
      options?: { readonly allowCompletedImplementationRun?: boolean },
    ) {
      const thread = yield* projections.getThreadShell(threadId);
      if (
        !thread ||
        !thread.latestRunId ||
        isDelegatedAppThread(thread) ||
        thread.lineage.sideChat === true ||
        thread.activeRunId !== null ||
        thread.latestRunStopRequested ||
        thread.pendingRuntimeRequest ||
        (thread.pendingBackgroundTasks ?? []).some((task) => !isPullRequestWatchTask(task)) ||
        thread.archivedAt !== null ||
        thread.deletedAt !== null ||
        thread.settledOverride === "settled" ||
        thread.interactionMode !== "default"
      )
        return;
      const candidate = automationWatchTarget(thread);
      if (candidate === null) return;
      const records = yield* projections.getThreadRecords(
        threadId,
        ["runs", "checkpoints", "checkpointScopes"],
        { runIds: [thread.latestRunId] },
      );
      const latestRun = records.runs.find((entry) => entry.id === thread.latestRunId);
      if (
        !latestRun ||
        latestRun.status !== "completed" ||
        records.runs.some((entry) => entry.status === "queued" || entry.status === "preparing")
      )
        return;
      if (!isAutomatedMessageId(latestRun.userMessageId)) {
        if (latestRun.checkpointId === null) return;
        if (
          options?.allowCompletedImplementationRun !== true &&
          hasDeliverableChanges(latestRun.id, records)
        ) {
          return;
        }
      }
      yield* watches.setWatching({
        threadId,
        target: candidate.target,
        watching: true,
        until: candidate.until,
      });
    },
    Effect.catchCause((cause) =>
      Effect.logWarning("Pull request automation watch skipped", { cause }),
    ),
  );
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
        records.runs.some((entry) => entry.status === "queued" || entry.status === "preparing")
      )
        return;
      if (
        run.checkpointId !== null &&
        !isAutomatedMessageId(run.userMessageId) &&
        hasDeliverableChanges(runId, records)
      ) {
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
        return;
      }
      yield* ensureWatch(threadId);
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
              event.type === "thread.pull-request-synced" ||
              event.type === "thread.pull-request-link-updated"
            ) {
              yield* ensureWatch(event.threadId);
            } else if (event.type === "thread.metadata-updated") {
              yield* ensureWatch(event.threadId, { allowCompletedImplementationRun: true });
            } else {
              if (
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
              if (event.type === "run.updated" && event.payload.status === "completed") {
                yield* ensureWatch(event.threadId);
              }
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
