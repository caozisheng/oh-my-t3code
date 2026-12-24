import { resolveLocalReviewModelSelection } from "@t3tools/shared/serverSettings";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as Scope from "effect/Scope";
import * as Base64Url from "effect/encoding/Base64Url";
import {
  isDelegatedAppThread,
  type OrchestrationV2DomainEvent,
} from "@t3tools/contracts/orchestrationV2";
import type { LocalReview, LocalReviewTarget } from "@t3tools/contracts/localReview";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import * as Reviews from "./LocalReviewService.ts";
import * as Store from "../persistence/LocalReviews.ts";
import * as Projections from "../orchestration-v2/ProjectionStore.ts";
import * as Threads from "../orchestration-v2/ThreadManagementService.ts";
import * as Settings from "../serverSettings.ts";
import { forkParked } from "../serverActivation.ts";
import { shouldReviewCompletedRun } from "./localReviewEligibility.ts";

export class LocalReviewAutomation extends Context.Service<
  LocalReviewAutomation,
  {
    readonly start: Effect.Effect<void>;
  }
>()("t3/review/LocalReviewAutomation") {}

const make = Effect.gen(function* () {
  const reviews = yield* Reviews.LocalReviewService;
  const store = yield* Store.LocalReviews;
  const projections = yield* Projections.ProjectionStoreV2;
  const threads = yield* Threads.ThreadManagementService;
  const settings = yield* Settings.ServerSettingsService;
  const scope = yield* Effect.scope;
  const started = yield* Ref.make(false);
  const handleResult = Effect.fn("LocalReviewAutomation.handleResult")(
    function* (review: LocalReview) {
      const policy = yield* reviews.policy(review.threadId);
      if (
        policy.autoFix &&
        review.verdict === "request_changes" &&
        !review.fixRunId &&
        (review.fixRounds ?? 0) < policy.maxFixRounds
      )
        yield* reviews.requestFix({ threadId: review.threadId, reviewId: review.id });
    },
    Effect.catchCause((cause) => Effect.logWarning("Automatic review fix stopped", { cause })),
  );
  const handleEvent = Effect.fn("LocalReviewAutomation.handleEvent")(
    function* (event: OrchestrationV2DomainEvent) {
      if (
        event.type !== "checkpoint.captured" &&
        event.type !== "provider-thread.updated" &&
        event.type !== "runtime-request.updated" &&
        event.type !== "turn-item.updated" &&
        event.type !== "thread.pull-request-synced" &&
        event.type !== "run.updated"
      )
        return;
      if (
        event.type === "turn-item.updated" &&
        event.payload.status !== "completed" &&
        event.payload.status !== "failed" &&
        event.payload.status !== "cancelled" &&
        event.payload.status !== "interrupted"
      )
        return;
      if (
        event.type === "checkpoint.captured" &&
        (event.payload.status !== "ready" || !event.runId || event.payload.ordinalWithinScope === 0)
      )
        return;
      const thread = yield* projections.getThreadShell(event.threadId);
      if (
        !thread ||
        isDelegatedAppThread(thread) ||
        !thread.latestRunId ||
        thread.activeRunId ||
        thread.pendingRuntimeRequest ||
        (thread.pendingBackgroundTasks?.length ?? 0) > 0 ||
        (event.type === "checkpoint.captured" && thread.latestRunId !== event.runId)
      )
        return;
      const runId = thread.latestRunId;
      const policy = yield* reviews.policy(event.threadId);
      const fixed = yield* store.fixForRun(event.threadId, runId);
      if (!policy.automatic && !fixed) return;
      const requestId = `auto-${Base64Url.encode(runId)}`;
      if (yield* store.findRequest(event.threadId, requestId)) return;
      const records = yield* projections.getThreadRecords(event.threadId, [
        "checkpointScopes",
        "checkpoints",
        "runs",
        "plans",
        "messages",
      ]);
      const run = records.runs.find((entry) => entry.id === runId);
      const checkpoint = records.checkpoints.find((entry) => entry.id === run?.checkpointId);
      if (
        !checkpoint ||
        checkpoint.status !== "ready" ||
        checkpoint.ordinalWithinScope === 0 ||
        checkpoint.runId !== runId
      )
        return;
      const checkpointScope = records.checkpointScopes.find(
        (entry) => entry.id === checkpoint.scopeId,
      );
      if (checkpointScope?.kind !== "root_run") return;
      if (
        !run ||
        !shouldReviewCompletedRun({
          status: run.status,
          checkpointId: run.checkpointId,
          activeRunId: thread.activeRunId,
          pendingChildren:
            (thread.pendingBackgroundTasks?.length ?? 0) + (thread.pendingRuntimeRequest ? 1 : 0),
          queuedRuns: records.runs.filter(
            (entry) => entry.status === "queued" || entry.status === "preparing",
          ).length,
          interrupted: Boolean(thread.latestRunStopRequested),
          hasChanges:
            Boolean(fixed) ||
            records.checkpoints.some(
              (checkpoint) => checkpoint.ordinalWithinScope > 0 && checkpoint.files.length > 0,
            ),
        })
      )
        return;
      let target: LocalReviewTarget = { kind: "changes", sourceKind: "thread" };
      if (fixed?.target.kind === "design") {
        const plan = records.plans.findLast(
          (entry) => entry.kind === "proposed_plan" && entry.runId === run.id,
        );
        if (!plan || plan.kind !== "proposed_plan" || plan.markdown === fixed.target.text) return;
        target = { kind: "design", text: plan.markdown };
      }
      const previous =
        fixed ??
        (yield* store.list(event.threadId)).find(
          (review) =>
            review.status === "completed" &&
            review.target.kind === target.kind &&
            (review.target.kind === "design" ||
              (review.target.sourceKind === "thread" && review.repository === undefined)),
        );
      const defaults = resolveProjectSettings(
        yield* settings.getSettings,
        thread.projectId,
      ).settings;
      const modelSelection = fixed?.modelSelection ?? resolveLocalReviewModelSelection(defaults);
      if (previous?.target.kind === "changes" && target.kind === "changes") {
        target = {
          ...target,
          ...(previous.target.excludePaths ? { excludePaths: previous.target.excludePaths } : {}),
        };
      }
      const message = records.messages.find((entry) => entry.id === run.userMessageId);
      yield* reviews.start(
        {
          threadId: event.threadId,
          requestId,
          target,
          modelSelection,
          intent: previous?.intent ?? `${thread.title}\n${message?.text ?? ""}`.slice(0, 80_000),
          ...(previous ? { previousReviewId: previous.id } : {}),
          ...(fixed?.repository ? { repository: fixed.repository } : {}),
        },
        "automatic",
      );
    },
    Effect.catchCause((cause) => Effect.logWarning("Automatic local review skipped", { cause })),
  );

  return LocalReviewAutomation.of({
    start: Effect.gen(function* () {
      if (yield* Ref.getAndSet(started, true)) return;
      yield* reviews.onCompleted(handleResult);
      yield* forkParked(Stream.runForEach(threads.streamDomainEvents, handleEvent)).pipe(
        Effect.provideService(Scope.Scope, scope),
      );
    }),
  });
});

export const layer = Layer.effect(LocalReviewAutomation, make);
