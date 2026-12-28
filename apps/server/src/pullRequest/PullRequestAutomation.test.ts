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
import type { PullRequestTarget } from "./pullRequestTarget.ts";
import * as PullRequestWatchService from "./PullRequestWatchService.ts";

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
        Layer.provide(
          Layer.mock(PullRequestWatchService.PullRequestWatchService)({
            setWatching: () => Effect.die("unexpected watch"),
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

it.effect(
  "registers and upgrades the host PR watch when repair automation settles without restarting ended watches",
  () =>
    Effect.gen(function* () {
      const threadId = ThreadId.make("delivery-watch");
      const runId = RunId.make("delivery-run");
      const watchCalls: Array<{
        readonly threadId: ThreadId;
        readonly target: PullRequestTarget;
        readonly watching: boolean;
        readonly until?: "checks" | "merged" | undefined;
      }> = [];
      const prUrl = "https://github.com/t3tools/t3code/pull/42";
      const branchPullRequest = {
        number: 42,
        title: "Fix host PR watch",
        url: prUrl,
        baseBranch: "main",
        headBranch: "feat/watch",
        state: "open",
        repository: "t3tools/t3code",
      };
      const baseline = {
        id: threadId,
        branch: "feat/watch",
        latestRunId: runId,
        activeRunId: null,
        archivedAt: null,
        deletedAt: null,
        settledOverride: null,
        interactionMode: "default",
        runtimeMode: "full-access",
        lineage: { relationshipToParent: null },
        pullRequestAutomation: { create: true, fixCi: true, merge: false },
        branchPullRequest,
        pullRequests: [],
        pendingBackgroundTasks: [],
        latestRunStopRequested: false,
        pendingRuntimeRequest: null,
      } as unknown as OrchestrationV2ThreadShell;
      let thread = baseline;
      let messageId = "pr-automation:implementation";
      const events =
        yield* Queue.unbounded<
          import("@t3tools/contracts/orchestrationV2").OrchestrationV2DomainEvent
        >();
      let watched = yield* Deferred.make<void>();
      const layer = Automation.layer.pipe(
        Layer.provide(
          Layer.mock(Projections.ProjectionStoreV2)({
            getThreadShell: () => Effect.succeed(thread),
            listPullRequestAutomationThreadIds: () => Effect.succeed([]),
            getThreadRecords: <K extends Projections.ProjectionRecordField>() =>
              Effect.succeed({
                runs: [
                  {
                    id: runId,
                    status: "completed",
                    checkpointId: "checkpoint",
                    userMessageId: messageId,
                  },
                ],
                checkpoints: [
                  { runId, scopeId: "scope", ordinalWithinScope: 1, files: ["src/app.ts"] },
                ],
                checkpointScopes: [{ id: "scope", kind: "root_run" }],
              } as unknown as Projections.ProjectionRecords<K>),
          }),
        ),
        Layer.provide(
          Layer.mock(Threads.ThreadManagementService)({
            streamDomainEvents: Stream.fromQueue(events),
            dispatch: () => Effect.die("unexpected continuation dispatch"),
          }),
        ),
        Layer.provide(
          Layer.mock(PullRequestWatchService.PullRequestWatchService)({
            setWatching: (input) =>
              Effect.sync(() => {
                watchCalls.push(input);
                return {
                  providerId: "github",
                  host: "github.com",
                  repository: "t3tools/t3code",
                  number: 42,
                  url: prUrl,
                  watching: true,
                  wasWatching: false,
                } as unknown as Effect.Success<
                  ReturnType<
                    PullRequestWatchService.PullRequestWatchService["Service"]["setWatching"]
                  >
                >;
              }).pipe(Effect.tap(() => Deferred.succeed(watched, undefined))),
          }),
        ),
      );
      yield* Effect.gen(function* () {
        const automation = yield* Automation.PullRequestAutomation;
        yield* automation.start;

        yield* automation.afterRun(threadId, runId);
        assert.deepEqual(watchCalls, [
          {
            threadId,
            target: { url: prUrl, repository: "t3tools/t3code", number: 42 },
            watching: true,
            until: "checks",
          },
        ]);

        const storedChecksLink = {
          providerId: "github",
          host: "github.com",
          repository: "t3tools/t3code",
          number: 42,
          url: prUrl,
          source: "created",
          createdAt: "2026-12-28T00:00:00.000Z",
          updatedAt: "2026-12-28T00:00:00.000Z",
          snapshot: null,
          watch: { startedAt: "2026-12-28T00:00:00.000Z", lastFingerprint: "fp-1" },
        };
        thread = {
          ...baseline,
          pullRequests: [storedChecksLink],
          pendingBackgroundTasks: [
            { taskId: "pull-request-watch:github:t3tools/t3code#42", kind: "monitor" },
          ],
        } as unknown as OrchestrationV2ThreadShell;
        yield* automation.afterRun(threadId, runId);
        assert.equal(watchCalls.length, 1);

        watched = yield* Deferred.make<void>();
        messageId = "user-message";
        thread = {
          ...thread,
          pullRequestAutomation: { create: true, fixCi: true, merge: true },
        } as unknown as OrchestrationV2ThreadShell;
        yield* Queue.offer(events, {
          type: "thread.metadata-updated",
          threadId,
        } as import("@t3tools/contracts/orchestrationV2").OrchestrationV2DomainEvent);
        yield* Deferred.await(watched);
        assert.equal(watchCalls.length, 2);
        assert.equal(watchCalls[1]?.until, "merged");

        thread = {
          ...baseline,
          pullRequestAutomation: { create: true, fixCi: true, merge: true },
          pullRequests: [
            {
              ...storedChecksLink,
              watch: undefined,
              endedWatch: { endedAt: "2026-12-28T00:05:00.000Z", reason: "manual" },
            },
          ],
        } as unknown as OrchestrationV2ThreadShell;
        messageId = "pr-automation:implementation";
        yield* automation.afterRun(threadId, runId);
        assert.equal(watchCalls.length, 2);
      }).pipe(Effect.provide(layer));
    }),
);
