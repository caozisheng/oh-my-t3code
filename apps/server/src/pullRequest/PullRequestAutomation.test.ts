import { assert, it } from "@effect/vitest";
import { RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2ServerCommand,
  OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as Queue from "effect/Queue";
import * as Deferred from "effect/Deferred";
import * as Projections from "../orchestration-v2/ProjectionStore.ts";
import * as Threads from "../orchestration-v2/ThreadManagementService.ts";
import * as Automation from "./PullRequestAutomation.ts";

it.effect(
  "queues one guarded delivery continuation only after successful, settled implementation",
  () =>
    Effect.gen(function* () {
      const threadId = ThreadId.make("delivery");
      const runId = RunId.make("implementation");
      const commands: OrchestrationV2ServerCommand[] = [];
      const baseline = {
        id: threadId,
        latestRunId: runId,
        activeRunId: null,
        archivedAt: null,
        deletedAt: null,
        settledOverride: null,
        interactionMode: "default",
        runtimeMode: "full-access",
        lineage: { relationshipToParent: null },
        pullRequestAutomation: { create: true, fixCi: true, merge: false },
        pendingBackgroundTasks: [],
        latestRunStopRequested: false,
        pendingRuntimeRequest: null,
      } as unknown as OrchestrationV2ThreadShell;
      let thread = baseline;
      let status = "completed";
      let messageId = "user-message";
      let scopeKind = "root_run";
      const events =
        yield* Queue.unbounded<
          import("@t3tools/contracts/orchestrationV2").OrchestrationV2DomainEvent
        >();
      const delivered = yield* Deferred.make<void>();
      let awaitDelivery = false;
      const layer = Automation.layer.pipe(
        Layer.provide(
          Layer.mock(Projections.ProjectionStoreV2)({
            getThreadShell: () => Effect.succeed(thread),
            listPullRequestAutomationThreadIds: () => Effect.succeed([threadId]),
            getThreadRecords: <K extends Projections.ProjectionRecordField>() =>
              Effect.succeed({
                runs: [{ id: runId, status, checkpointId: "checkpoint", userMessageId: messageId }],
                checkpoints: [
                  { runId, scopeId: "scope", ordinalWithinScope: 1, files: ["src/app.ts"] },
                ],
                checkpointScopes: [{ id: "scope", kind: scopeKind }],
              } as unknown as Projections.ProjectionRecords<K>),
          }),
        ),
        Layer.provide(
          Layer.mock(Threads.ThreadManagementService)({
            streamDomainEvents: Stream.fromQueue(events),
            dispatch: (command) =>
              Effect.sync(() => {
                commands.push(command);
                return { sequence: 1, storedEvents: [] };
              }).pipe(
                Effect.tap(() =>
                  awaitDelivery ? Deferred.succeed(delivered, undefined) : Effect.void,
                ),
              ),
          }),
        ),
      );
      yield* Effect.gen(function* () {
        const automation = yield* Automation.PullRequestAutomation;
        yield* automation.afterRun(threadId, runId);
        assert.equal(commands.length, 1);
        const command = commands[0];
        assert.equal(command?.type, "message.dispatch");
        if (command?.type !== "message.dispatch") return;
        assert.equal(command.pullRequestAutomationAfterRunId, runId);
        assert.equal(command.createdBy, "system");
        assert.equal(command.creationSource, "server");
        assert.include(command.text, "pull_request_create");
        assert.include(command.text, "watch_pull_request");
        for (const patch of [
          { activeRunId: RunId.make("new-run") },
          { latestRunId: RunId.make("new-run") },
          { latestRunStopRequested: true },
          { interactionMode: "plan" },
          { pendingRuntimeRequest: {} },
          { pendingBackgroundTasks: [{}] },
          { lineage: { relationshipToParent: "subagent" } },
          { pullRequestAutomation: { create: false, fixCi: false, merge: false } },
        ]) {
          thread = { ...baseline, ...patch } as OrchestrationV2ThreadShell;
          yield* automation.afterRun(threadId, runId);
        }
        thread = baseline;
        status = "cancelled";
        yield* automation.afterRun(threadId, runId);
        status = "completed";
        for (messageId of ["pr-automation:implementation", "message:pr-watch:news"]) {
          yield* automation.afterRun(threadId, runId);
        }
        assert.equal(commands.length, 1);
        messageId = "user-message";
        scopeKind = "manual";
        yield* automation.afterRun(threadId, runId);
        assert.equal(commands.length, 2);
        thread = {
          ...baseline,
          pendingBackgroundTasks: [{ kind: "background_task" }],
        } as unknown as OrchestrationV2ThreadShell;
        yield* automation.start;
        assert.equal(commands.length, 2);
        thread = baseline;
        awaitDelivery = true;
        yield* Queue.offer(events, {
          type: "provider-thread.updated",
          threadId,
        } as import("@t3tools/contracts/orchestrationV2").OrchestrationV2DomainEvent);
        yield* Deferred.await(delivered);
        assert.equal(commands.length, 3);
      }).pipe(Effect.provide(layer));
    }),
);
