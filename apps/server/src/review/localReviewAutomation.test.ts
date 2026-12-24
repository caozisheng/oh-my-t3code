import { describe, expect, it } from "vite-plus/test";
import { shouldReviewCompletedRun } from "./localReviewEligibility.ts";
import { it as effectIt, assert } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as Deferred from "effect/Deferred";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { LocalReview, LocalReviewStartInput } from "@t3tools/contracts/localReview";
import type {
  OrchestrationV2DomainEvent,
  OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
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
    const drained = yield* Deferred.make<void>();
    const started: LocalReviewStartInput[] = [];
    let pendingChildren = true;
    let pendingRequest = true;
    let pendingCommand = true;
    let pendingWatch = true;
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
        excludePaths: [".repos"],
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
          start: (input) =>
            Effect.sync(() => {
              assert.isFalse(pendingChildren);
              assert.isFalse(pendingRequest);
              assert.isFalse(pendingCommand);
              assert.isFalse(pendingWatch);
              started.push(input);
              return base;
            }),
        }),
      ),
      Layer.provide(
        Layer.mock(Store.LocalReviews)({
          fixForRun: () => Effect.succeed(null),
          findRequest: () => Effect.succeed(started.length ? base : null),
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
              pendingBackgroundTasks:
                pendingChildren || pendingCommand || pendingWatch
                  ? [{ taskId: "child", kind: "subagent" }]
                  : [],
              pendingRuntimeRequest: pendingRequest ? { id: "request" } : null,
              lineage: { relationshipToParent: null },
            } as unknown as OrchestrationV2ThreadShell),
          getThreadRecords: <K extends Projections.ProjectionRecordField>() =>
            Effect.succeed({
              checkpointScopes: [{ id: "scope", kind: "root_run" }],
              checkpoints: [
                {
                  id: "checkpoint",
                  scopeId: "scope",
                  runId: "run",
                  status: "ready",
                  ordinalWithinScope: 1,
                  files: ["a.ts"],
                },
              ],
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
          streamDomainEvents: Stream.make(
            {
              type: "checkpoint.captured",
              threadId,
              runId: "run",
              payload: { status: "ready", ordinalWithinScope: 1, scopeId: "scope" },
            } as OrchestrationV2DomainEvent,
            {
              type: "provider-thread.updated",
              threadId,
              payload: {},
            } as OrchestrationV2DomainEvent,
            {
              type: "runtime-request.updated",
              threadId,
              payload: {},
            } as OrchestrationV2DomainEvent,
            {
              type: "turn-item.updated",
              threadId,
              payload: { status: "completed" },
            } as unknown as OrchestrationV2DomainEvent,
            {
              type: "thread.pull-request-synced",
              threadId,
              payload: {},
            } as OrchestrationV2DomainEvent,
            {
              type: "thread.pull-request-synced",
              threadId,
              payload: {},
            } as OrchestrationV2DomainEvent,
          ).pipe(
            Stream.rechunk(1),
            Stream.tap((event) =>
              Effect.sync(() => {
                if (event.type === "provider-thread.updated") pendingChildren = false;
                if (event.type === "runtime-request.updated") pendingRequest = false;
                if (event.type === "turn-item.updated") pendingCommand = false;
                if (event.type === "thread.pull-request-synced") pendingWatch = false;
              }),
            ),
            Stream.ensuring(Deferred.succeed(drained, undefined)),
          ),
        }),
      ),
      Layer.provide(
        Settings.ServerSettingsService.layerTest({
          localReview: { modelSelection: base.modelSelection },
        }),
      ),
    );
    yield* Effect.gen(function* () {
      yield* (yield* Automation.LocalReviewAutomation).start;
      yield* Deferred.await(drained);
      assert.lengthOf(started, 1);
      for (const input of started) {
        assert.strictEqual(input.previousReviewId, base.id);
        assert.strictEqual(input.intent, base.intent);
        assert.deepStrictEqual(input.modelSelection, base.modelSelection);
        assert.deepStrictEqual(input.target.kind === "changes" ? input.target.excludePaths : [], [
          ".repos",
        ]);
        assert.strictEqual(input.requestId, started[0]!.requestId);
      }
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
