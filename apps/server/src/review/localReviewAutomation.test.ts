import { describe, expect, it } from "vite-plus/test";
import { shouldReviewCompletedRun } from "./localReviewEligibility.ts";
import { it as effectIt, assert } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as Deferred from "effect/Deferred";
import {
  ThreadId,
  ProviderInstanceId,
  type LocalReview,
  type LocalReviewStartInput,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts";
import * as Reviews from "./LocalReviewService.ts";
import * as Automation from "./LocalReviewAutomation.ts";
import * as Store from "../persistence/LocalReviews.ts";
import * as Projections from "../orchestration-v2/ProjectionStore.ts";
import * as Threads from "../orchestration-v2/ThreadManagementService.ts";
import * as Settings from "../serverSettings.ts";

describe("automatic local review eligibility", () => {
  const complete = {
    status: "completed",
    checkpointId: "checkpoint",
    activeRunId: null,
    pendingChildren: 0,
    queuedRuns: 0,
    interrupted: false,
    hasChanges: true,
  };
  it("waits for a settled checkpoint and skips interruption, pending work and empty changes", () => {
    expect(shouldReviewCompletedRun(complete)).toBe(true);
    for (const patch of [
      { status: "failed" },
      { checkpointId: null },
      { activeRunId: "run" },
      { pendingChildren: 1 },
      { queuedRuns: 1 },
      { interrupted: true },
      { hasChanges: false },
    ]) {
      expect(shouldReviewCompletedRun({ ...complete, ...patch })).toBe(false);
    }
  });
});

effectIt.effect("ordinary automatic continuations retain the latest compatible review", () =>
  Effect.gen(function* () {
    const started = yield* Deferred.make<LocalReviewStartInput>();
    const threadId = ThreadId.make("thread");
    const base: LocalReview = {
      id: "previous",
      requestId: "previous",
      threadId,
      target: {
        kind: "changes",
        sourceKind: "thread",
        baseRef: "baseline",
        headRef: "old-checkpoint",
      },
      intent: "Original task",
      modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "test" },
      status: "completed",
      version: "old",
      createdAt: "2026-01-01",
      updatedAt: "2026-01-01",
      verdict: "request_changes",
      summary: "Unresolved",
      findings: [],
      failure: null,
    };
    const layer = Automation.layer.pipe(
      Layer.provide(
        Layer.mock(Reviews.LocalReviewService)({
          onCompleted: () => Effect.void,
          policy: () =>
            Effect.succeed({
              automatic: true,
              autoFix: false,
              maxFixRounds: 3,
              modelSelection: base.modelSelection,
            }),
          start: (input) => Deferred.succeed(started, input).pipe(Effect.as(base)),
        }),
      ),
      Layer.provide(
        Layer.mock(Store.LocalReviews)({
          fixForRun: () => Effect.succeed(null),
          list: () =>
            Effect.succeed([
              {
                ...base,
                id: "other-scope",
                target: { kind: "changes", sourceKind: "commit", commitSha: "a".repeat(40) },
              },
              base,
            ]),
        }),
      ),
      Layer.provide(
        Layer.mock(Projections.ProjectionStoreV2)({
          getThreadShell: () =>
            Effect.succeed({
              id: threadId,
              title: "Continuation",
              latestRunId: "run",
              activeRunId: null,
              lineage: { relationshipToParent: null },
            } as OrchestrationV2ThreadShell),
          getThreadRecords: <K extends Projections.ProjectionRecordField>() =>
            Effect.succeed({
              checkpointScopes: [{ id: "scope", kind: "root_run" }],
              checkpoints: [{ ordinalWithinScope: 1, files: ["a.ts"] }],
              runs: [
                {
                  id: "run",
                  status: "completed",
                  checkpointId: "checkpoint",
                  userMessageId: "message",
                },
              ],
              messages: [{ id: "message", text: "User repaired the issue" }],
              plans: [],
            } as unknown as Projections.ProjectionRecords<K>),
        }),
      ),
      Layer.provide(
        Layer.mock(Threads.ThreadManagementService)({
          streamDomainEvents: Stream.make({
            type: "checkpoint.captured",
            threadId,
            runId: "run",
            payload: { status: "ready", ordinalWithinScope: 1, scopeId: "scope" },
          } as OrchestrationV2DomainEvent),
        }),
      ),
      Layer.provide(Settings.ServerSettingsService.layerTest()),
    );
    yield* Effect.gen(function* () {
      yield* (yield* Automation.LocalReviewAutomation).start;
      const input = yield* Deferred.await(started);
      assert.strictEqual(input.previousReviewId, base.id);
      assert.strictEqual(input.intent, base.intent);
    }).pipe(Effect.provide(layer));
  }),
);

effectIt.effect(
  "automatic fixes stop at the inherited delivered-round limit and stay off when disabled",
  () =>
    Effect.gen(function* () {
      let listener: (review: LocalReview) => Effect.Effect<void> = () =>
        Effect.die("Listener was not installed");
      let enabled = true;
      const fixes: string[] = [];
      const layer = Automation.layer.pipe(
        Layer.provide(
          Layer.mock(Reviews.LocalReviewService)({
            onCompleted: (value) =>
              Effect.sync(() => {
                listener = value;
              }),
            policy: () =>
              Effect.succeed({
                automatic: true,
                autoFix: enabled,
                maxFixRounds: 3,
                modelSelection: null,
              }),
            requestFix: ({ reviewId }) =>
              Effect.sync(() => {
                fixes.push(reviewId);
                return review;
              }),
          }),
        ),
        Layer.provide(Layer.mock(Store.LocalReviews)({})),
        Layer.provide(Layer.mock(Projections.ProjectionStoreV2)({})),
        Layer.provide(
          Layer.mock(Threads.ThreadManagementService)({ streamDomainEvents: Stream.empty }),
        ),
        Layer.provide(Settings.ServerSettingsService.layerTest()),
      );
      const review: LocalReview = {
        id: "review",
        requestId: "request",
        threadId: ThreadId.make("thread"),
        target: { kind: "design", text: "Design" },
        intent: "Task",
        modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "test" },
        status: "completed",
        version: "v1",
        createdAt: "2026-01-01",
        updatedAt: "2026-01-01",
        verdict: "request_changes",
        summary: "A bug",
        findings: [],
        failure: null,
      };
      yield* Effect.gen(function* () {
        yield* (yield* Automation.LocalReviewAutomation).start;
        yield* listener({ ...review, fixRounds: 2 });
        yield* listener({ ...review, fixRounds: 3 });
        yield* listener({ ...review, verdict: "approve" });
        enabled = false;
        yield* listener(review);
        assert.deepStrictEqual(fixes, ["review"]);
      }).pipe(Effect.provide(layer));
    }),
);
