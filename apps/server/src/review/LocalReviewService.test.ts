import { assert, it } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as Effect from "effect/Effect";
import * as Deferred from "effect/Deferred";
import * as DateTime from "effect/DateTime";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { ProjectId, ThreadId, RunId, TurnItemId, MessageId } from "@t3tools/contracts/baseSchemas";
import { TextGenerationError } from "@t3tools/contracts/git";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as Settings from "../serverSettings.ts";
import * as Store from "../persistence/LocalReviews.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import * as Projects from "../orchestration-v2/ProjectStore.ts";
import * as Projections from "../orchestration-v2/ProjectionStore.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import * as Snapshot from "./LocalReviewSnapshot.ts";
import * as Reviews from "./LocalReviewService.ts";
import { makeTurnItem } from "../../testkit/PersistenceFixtures.ts";

it.effect(
  "a review returns immediately, persists its checked verdict and binds findings to its thread",
  () =>
    Effect.gen(function* () {
      const received = yield* Deferred.make<void>();
      const answer = yield* Deferred.make<{
        inspectionComplete: true;
        verdict: "request_changes";
        summary: string;
        findings: ReadonlyArray<{
          severity: "bug";
          body: string;
          path: string;
          startLine: number;
          findingId?: string;
        }>;
      }>();
      const threadId = ThreadId.make("thread");
      const projectId = ProjectId.make("project");
      let calls = 0;
      let resolvedId: string | undefined;
      let sends = 0;
      let snapshotVersion = "v1";
      let invalidResolution = false;
      let inspectionBlocked = false;
      let evidenceUnread = false;
      let withEvidence = false;
      let documentFinding = false;
      let awaitCancellation = false;
      let batched = false;
      let splitFileBatches = false;
      let splitSecondPartResolves = true;
      let lastBatchBlocked = false;
      let requirement = "Keep the previous document when saving fails.";
      const capturedAt = DateTime.makeUnsafe("2026-01-01T00:00:00Z");
      const cancellableStarted = yield* Deferred.make<void>();
      const layer = Reviews.layer.pipe(
        Layer.provideMerge(Store.layer.pipe(Layer.provideMerge(Sqlite.layerMemory))),
        Layer.provide(NodeCrypto.layer),
        Layer.provideMerge(Settings.ServerSettingsService.layerTest()),
        Layer.provide(
          Layer.mock(ThreadManagement.ThreadManagementService)({
            sendToThread: (input) =>
              Effect.sync(() => {
                sends++;
                assert.strictEqual(input.mode, "queue");
                assert.include(input.text, "finding-");
                return {
                  run: { id: RunId.make("fix-run") },
                } as ThreadManagement.ThreadManagementSendResult;
              }),
          }),
        ),
        Layer.provide(
          Layer.mock(Projects.ProjectStoreV2)({
            getShell: () =>
              Effect.succeedSome({
                id: projectId,
                title: "Project",
                workspaceRoot: "/project",
                defaultModelSelection: null,
                scripts: [],
                createdAt: "2026-01-01T00:00:00Z",
                updatedAt: "2026-01-01T00:00:00Z",
              }),
          }),
        ),
        Layer.provide(
          Layer.mock(Projections.ProjectionStoreV2)({
            getTimelinePage: (_threadId, options) =>
              Effect.succeed({
                items:
                  options.afterPosition === -1
                    ? [
                        {
                          position: 0,
                          sourceThreadId: threadId,
                          sourceItemId: TurnItemId.make("request"),
                          visibility: "local",
                          item: makeTurnItem(threadId, TurnItemId.make("request"), capturedAt, {
                            messageId: MessageId.make("request"),
                            type: "user_message",
                            createdBy: "user",
                            creationSource: "web",
                            inputIntent: "turn_start",
                            text: requirement,
                            attachments: [],
                          }),
                        },
                      ]
                    : [
                        {
                          position: 1,
                          sourceThreadId: threadId,
                          sourceItemId: TurnItemId.make("issue-context"),
                          visibility: "local",
                          item: makeTurnItem(
                            threadId,
                            TurnItemId.make("issue-context"),
                            capturedAt,
                            {
                              type: "dynamic_tool",
                              toolName: "get_issue",
                              input: { number: 123 },
                              output: {
                                acceptance: "A failed save must not discard the original bytes.",
                                verboseLog: "noise-".repeat(20_000),
                                tailMarker: "issue-tail-marker",
                              },
                            },
                          ),
                        },
                        {
                          position: 2,
                          sourceThreadId: threadId,
                          sourceItemId: TurnItemId.make("command-context"),
                          visibility: "local",
                          item: makeTurnItem(
                            threadId,
                            TurnItemId.make("command-context"),
                            capturedAt,
                            {
                              type: "command_execution",
                              input: "vp test",
                              exitCode: 0,
                              output: `${"stdout-line\n".repeat(8_000)}all focused tests passed`,
                            },
                          ),
                        },
                      ],
                totalItems: 3,
                hasMore: options.afterPosition === -1,
                hasEarlier: false,
              } satisfies Projections.ProjectionTimelinePage),
            getThreadShell: () =>
              Effect.succeed({
                id: threadId,
                projectId,
                worktreePath: null,
              } as OrchestrationV2ThreadShell),
            getThreadRecords: <K extends Projections.ProjectionRecordField>() =>
              Effect.succeed({
                checkpointScopes: [],
                checkpoints: [],
              } as unknown as Projections.ProjectionRecords<K>),
          }),
        ),
        Layer.provide(
          Layer.succeed(
            Snapshot.LocalReviewSnapshot,
            Snapshot.LocalReviewSnapshot.of({
              prepare: (input) => {
                assert.isAtMost(new TextEncoder().encode(input.taskContext ?? "").length, 64_000);
                assert.include(input.taskContext, requirement);
                assert.include(
                  input.taskContext,
                  "A failed save must not discard the original bytes.",
                );
                assert.include(input.taskContext, "issue-tail-marker");
                assert.include(input.taskContext, "all focused tests passed");
                assert.notInclude(input.taskContext, "noise-".repeat(2_000));
                assert.notInclude(input.taskContext, "stdout-line\n".repeat(1_000));
                return Effect.succeed({
                  cwd: "/snapshot",
                  version: snapshotVersion,
                  context: "A fixed diff",
                  paths: ["a.ts"],
                  ...(batched
                    ? {
                        scope: {
                          paths: splitFileBatches ? 2 : 3,
                          excluded: 0,
                          inventoryBytes: 100,
                          batches: 3,
                          completedBatches: 0,
                          directories: [],
                        },
                        batches: (splitFileBatches
                          ? [
                              { path: "0.ts", context: "batch-0" },
                              { path: "0.ts", context: "batch-1" },
                              { path: "2.ts", context: "batch-2" },
                            ]
                          : [
                              { path: "0.ts", context: "batch-0" },
                              { path: "1.ts", context: "batch-1" },
                              { path: "2.ts", context: "batch-2" },
                            ]
                        ).map(({ path, context }) => ({
                          repository: "root",
                          paths: [path],
                          prepare: Effect.succeed({
                            cwd: "/snapshot",
                            context,
                            evidence: {
                              version: snapshotVersion,
                              tool: {
                                name: "review_evidence",
                                description: "Read evidence",
                                inputSchema: {},
                              },
                              call: () => Effect.succeed("{}"),
                              statistics: Effect.succeed({ reads: 1, bytes: 1, complete: true }),
                              assertComplete: Effect.void,
                            },
                          }),
                        })),
                      }
                    : {}),
                  ...(documentFinding
                    ? {
                        repositories: [
                          {
                            key: "root",
                            cwd: "/project",
                            version: snapshotVersion,
                            checkout: "/snapshot",
                          },
                        ],
                      }
                    : {}),
                  ...(evidenceUnread || withEvidence
                    ? {
                        evidence: {
                          version: snapshotVersion,
                          tool: {
                            name: "review_evidence",
                            description: "Read evidence",
                            inputSchema: {},
                          },
                          call: () => Effect.succeed("{}"),
                          statistics: Effect.succeed({
                            reads: evidenceUnread ? 0 : 1,
                            bytes: evidenceUnread ? 0 : 1,
                            complete: !evidenceUnread,
                          }),
                          assertComplete: evidenceUnread
                            ? Effect.fail(
                                new TextGenerationError({
                                  operation: "generateLocalReview",
                                  detail: "Evidence was not read.",
                                }),
                              )
                            : Effect.void,
                        },
                      }
                    : {}),
                });
              },
              isCurrent: () => Effect.succeed(true),
              isGitRepository: () => Effect.succeed(true),
            }),
          ),
        ),
        Layer.provide(
          Layer.mock(TextGeneration.TextGeneration)({
            generateLocalReview: (input) =>
              Effect.gen(function* () {
                yield* (
                  input.onDiagnostics?.({
                    phase: "investigation",
                    cliVersion: "0.175.0",
                    commandsCompleted: 1,
                    eventsObserved: 1,
                    commandsFailed: inspectionBlocked ? 1 : 0,
                    eventsTruncated: false,
                    ...(input.evidence
                      ? {
                          evidence: {
                            protocol: "v1" as const,
                            ...(yield* input.evidence.statistics),
                          },
                        }
                      : {}),
                    ...(inspectionBlocked ? { refusal: "policy" as const } : {}),
                  }) ?? Effect.void
                );
                if (awaitCancellation) {
                  yield* Deferred.succeed(cancellableStarted, undefined);
                  return yield* Effect.never.pipe(
                    Effect.onInterrupt(
                      () =>
                        input.onDiagnostics?.({
                          phase: "output",
                          eventsObserved: 99,
                          commandsCompleted: 99,
                          commandsFailed: 99,
                          eventsTruncated: true,
                          refusal: "policy",
                          failure: "interrupted",
                        }) ?? Effect.void,
                    ),
                  );
                }
                if (batched) {
                  calls++;
                  if (lastBatchBlocked && input.context === "batch-2")
                    return {
                      verdict: "blocked",
                      inspectionComplete: false,
                      summary: "Last batch blocked",
                      findings: [],
                    };
                  if (splitFileBatches) {
                    if (resolvedId) {
                      const shouldResolve =
                        input.context === "batch-0" ||
                        (input.context === "batch-1" && splitSecondPartResolves);
                      return {
                        verdict: "approve",
                        inspectionComplete: true,
                        summary: "Verified split part",
                        findings: [],
                        ...(shouldResolve ? { resolvedFindingIds: [resolvedId] } : {}),
                      };
                    }
                    return input.context === "batch-0"
                      ? {
                          verdict: "request_changes",
                          inspectionComplete: true,
                          summary: "Part 1 defect",
                          findings: [
                            {
                              severity: "bug",
                              path: "0.ts",
                              startLine: 10,
                              body: "Part 1 defect",
                            },
                          ],
                        }
                      : input.context === "batch-1"
                        ? {
                            verdict: "request_changes",
                            inspectionComplete: true,
                            summary: "Part 2 defect",
                            findings: [
                              {
                                severity: "bug",
                                path: "0.ts",
                                startLine: 25_000,
                                body: "Part 2 defect",
                              },
                            ],
                          }
                        : {
                            verdict: "request_changes",
                            inspectionComplete: true,
                            summary: "Related source finding on split file",
                            findings: [
                              {
                                severity: "bug",
                                path: "0.ts",
                                startLine: 99,
                                body: "Should be ignored from non-owning batch",
                              },
                            ],
                          };
                  }
                  return input.context === "batch-0" || input.context === "batch-2"
                    ? {
                        verdict: "request_changes",
                        inspectionComplete: true,
                        summary: "Defect in first batch",
                        findings: [
                          {
                            severity: "bug",
                            path: "0.ts",
                            body:
                              input.context === "batch-0"
                                ? "First batch defect"
                                : "Same defect found through related source",
                          },
                        ],
                      }
                    : {
                        verdict: "approve",
                        inspectionComplete: true,
                        summary: "Batch complete",
                        findings: [],
                      };
                }
                return yield* ++calls === 1
                  ? Deferred.succeed(received, undefined).pipe(
                      Effect.andThen(Deferred.await(answer)),
                    )
                  : Effect.succeed({
                      verdict: inspectionBlocked
                        ? ("blocked" as const)
                        : documentFinding
                          ? ("request_changes" as const)
                          : ("approve" as const),
                      inspectionComplete: !inspectionBlocked,
                      summary: "No new problems",
                      findings: documentFinding
                        ? [
                            {
                              severity: "risk" as const,
                              body: "Truncation destroys the previous document on failure.",
                              repository: "design",
                            },
                          ]
                        : [],
                      ...(invalidResolution
                        ? { resolvedFindingIds: ["unknown-finding"] }
                        : resolvedId
                          ? { resolvedFindingIds: [resolvedId] }
                          : {}),
                    });
              }),
          }),
        ),
      );
      yield* Effect.gen(function* () {
        const reviews = yield* Reviews.LocalReviewService;
        const settings = yield* Settings.ServerSettingsService;
        const sql = yield* SqlClient.SqlClient;
        yield* sql`INSERT INTO local_review_policies (thread_id, policy_json) VALUES (${threadId}, ${JSON.stringify({ automatic: false, autoFix: false, maxFixRounds: 1, modelSelection: null })})`;
        yield* settings.updateSettings({
          localReview: { automatic: true, autoFix: true, maxFixRounds: 4, modelSelection: null },
        });
        assert.isTrue((yield* reviews.policy(threadId)).automatic);
        yield* settings.updateSettings({
          projectSettingsOverrides: {
            [projectId]: {
              localReview: {
                automatic: false,
                autoFix: false,
                maxFixRounds: 2,
                modelSelection: null,
              },
            },
          },
        });
        assert.isFalse((yield* reviews.policy(threadId)).automatic);
        assert.strictEqual((yield* reviews.policy(threadId)).maxFixRounds, 2);
        assert.strictEqual(
          (yield* reviews
            .configure({
              threadId,
              policy: { automatic: true, autoFix: false, maxFixRounds: 1, modelSelection: null },
            })
            .pipe(Effect.flip)).reason,
          "unsupported",
        );
        assert.strictEqual((yield* reviews.configure({ threadId, policy: null })).maxFixRounds, 2);

        const created = yield* reviews.start({
          threadId,
          requestId: "one",
          target: { kind: "changes", sourceKind: "working-tree" },
          modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "test" },
          intent: "Handle empty input",
        });
        assert.strictEqual(created.status, "queued");
        yield* Deferred.await(received);
        yield* Deferred.succeed(answer, {
          inspectionComplete: true,
          verdict: "request_changes",
          summary: "An empty input throws",
          findings: [
            {
              severity: "bug",
              body: "Empty input dereferences undefined.",
              path: "a.ts",
              startLine: 2,
              findingId: "model-generated-label",
            },
          ],
        });
        const completed = yield* reviews.awaitResult({ threadId, reviewId: created.id });
        assert.strictEqual(completed.verdict, "request_changes");
        assert.strictEqual(completed.findings.length, 1);
        assert.match(completed.findings[0]!.id, /^finding-/);
        assert.strictEqual(completed.version, "v1");
        yield* reviews.requestFix({ threadId, reviewId: completed.id });
        yield* reviews.requestFix({ threadId, reviewId: completed.id });
        assert.strictEqual(sends, 1);
        const summaries = yield* reviews.watch(threadId).pipe(Stream.take(1), Stream.runCollect);
        assert.propertyVal(summaries[0]?.[0], "fixRunId", "fix-run");
        assert.propertyVal(summaries[0]?.[0], "fixRounds", 1);
        const store = yield* Store.LocalReviews;
        const cached = {
          ...created,
          id: "older-approved",
          requestId: "older-approved",
          status: "completed" as const,
          version: "v1",
          verdict: "approve" as const,
          summary: "Old approval",
          fixRounds: 0,
        };
        yield* store.create(cached);
        const oldApproval = yield* reviews.get({ threadId, reviewId: cached.id });
        assert.strictEqual(oldApproval.status, "failed");
        assert.strictEqual(oldApproval.verdict, null);
        assert.strictEqual(oldApproval.failure, "blocked");
        const afterLegacy = yield* reviews.start(
          { ...created, requestId: "legacy-cache" },
          "automatic",
        );
        assert.strictEqual(
          (yield* reviews.awaitResult({ threadId, reviewId: afterLegacy.id })).verdict,
          "request_changes",
        );
        const previous = yield* store.get({ threadId, reviewId: created.id });
        yield* store.replace(previous, { ...previous, fixRounds: 3 });
        const retry = yield* reviews.start(
          {
            ...created,
            requestId: "retry",
            previousReviewId: created.id,
          },
          "automatic",
        );
        const checked = yield* reviews.awaitResult({ threadId, reviewId: retry.id });
        assert.strictEqual(checked.verdict, "request_changes");
        assert.strictEqual(checked.fixRounds, 3);
        assert.strictEqual(checked.findings[0]?.id, completed.findings[0]?.id);
        resolvedId = checked.findings[0]!.id;
        yield* reviews.updateFinding({
          threadId,
          reviewId: retry.id,
          findingId: resolvedId,
          state: "addressed",
          reason: "Fixed empty input guard",
        });
        invalidResolution = true;
        const invalid = yield* reviews.start({
          ...created,
          requestId: "invalid",
          previousReviewId: retry.id,
        });
        assert.strictEqual(
          (yield* reviews.awaitResult({ threadId, reviewId: invalid.id })).failure,
          "invalid_output",
        );
        invalidResolution = false;
        resolvedId = undefined;
        const recovery = yield* reviews.start({
          ...created,
          requestId: "recovery",
          previousReviewId: invalid.id,
        });
        const recovered = yield* reviews.awaitResult({ threadId, reviewId: recovery.id });
        assert.strictEqual(recovered.verdict, "request_changes");
        assert.strictEqual(recovered.findings[0]?.id, completed.findings[0]?.id);
        assert.strictEqual(recovered.fixRounds, 3);
        resolvedId = recovered.findings[0]!.id;
        const final = yield* reviews.start({
          ...created,
          requestId: "final",
          previousReviewId: recovery.id,
        });
        const approved = yield* reviews.awaitResult({ threadId, reviewId: final.id });
        assert.strictEqual(approved.verdict, "approve");
        assert.strictEqual(approved.findings[0]?.state, "resolved");
        const verifiedAgain = yield* reviews.start({
          ...created,
          requestId: "verified-again",
          previousReviewId: final.id,
        });
        assert.strictEqual(
          (yield* reviews.awaitResult({ threadId, reviewId: verifiedAgain.id })).verdict,
          "approve",
        );
        const callsBeforeCache = calls;
        const unchanged = yield* reviews.start(
          { ...created, requestId: "cached-final", previousReviewId: final.id },
          "automatic",
        );
        const reused = yield* reviews.awaitResult({ threadId, reviewId: unchanged.id });
        assert.strictEqual(reused.verdict, "approve");
        assert.strictEqual(reused.fixRounds, 3);
        assert.strictEqual(calls, callsBeforeCache);
        resolvedId = undefined;
        snapshotVersion = "design:first";
        const design = yield* reviews.start(
          { ...created, requestId: "design-one", target: { kind: "design", text: "First design" } },
          "automatic",
        );
        yield* reviews.awaitResult({ threadId, reviewId: design.id });
        const beforeChangedDesign = calls;
        snapshotVersion = "design:second";
        const revised = yield* reviews.start(
          {
            ...created,
            requestId: "design-two",
            target: { kind: "design", text: "Revised design" },
          },
          "automatic",
        );
        yield* reviews.awaitResult({ threadId, reviewId: revised.id });
        assert.strictEqual(calls, beforeChangedDesign + 1);
        documentFinding = true;
        const designInRepository = yield* reviews.start({
          ...created,
          requestId: "design-repository",
          target: { kind: "design", text: "Truncate before replacement" },
        });
        const designResult = yield* reviews.awaitResult({
          threadId,
          reviewId: designInRepository.id,
        });
        assert.strictEqual(designResult.status, "completed");
        assert.strictEqual(designResult.verdict, "request_changes");
        documentFinding = false;
        withEvidence = true;
        snapshotVersion = "v1";
        const beforeEvidence = calls;
        const upgraded = yield* reviews.start(
          { ...created, requestId: "evidence-cache-upgrade", previousReviewId: final.id },
          "automatic",
        );
        const freshEvidence = yield* reviews.awaitResult({ threadId, reviewId: upgraded.id });
        assert.strictEqual(freshEvidence.verdict, "approve");
        assert.strictEqual(calls, beforeEvidence + 1);
        assert.strictEqual(freshEvidence.diagnostics?.evidence?.complete, true);
        const cachedEvidence = yield* reviews.start(
          { ...created, requestId: "evidence-cache-reuse", previousReviewId: upgraded.id },
          "automatic",
        );
        assert.strictEqual(
          (yield* reviews.awaitResult({ threadId, reviewId: cachedEvidence.id })).diagnostics
            ?.evidence?.complete,
          true,
        );
        assert.strictEqual(calls, beforeEvidence + 1);
        requirement = "Saving must also preserve file permissions.";
        const changedIntent = yield* reviews.start(
          { ...created, requestId: "changed-context", previousReviewId: upgraded.id },
          "automatic",
        );
        yield* reviews.awaitResult({ threadId, reviewId: changedIntent.id });
        assert.strictEqual(calls, beforeEvidence + 2);
        withEvidence = false;
        evidenceUnread = true;
        const uninspected = yield* reviews.start({
          ...created,
          requestId: "unread-approval",
          previousReviewId: retry.id,
        });
        const rejectedApproval = yield* reviews.awaitResult({ threadId, reviewId: uninspected.id });
        assert.strictEqual(rejectedApproval.status, "failed");
        assert.strictEqual(rejectedApproval.failure, "blocked");
        assert.strictEqual(rejectedApproval.verdict, null);
        assert.strictEqual(rejectedApproval.findings[0]?.id, completed.findings[0]?.id);
        evidenceUnread = false;
        inspectionBlocked = true;
        const denied = yield* reviews.start({
          ...created,
          requestId: "blocked",
          previousReviewId: retry.id,
        });
        const incomplete = yield* reviews.awaitResult({ threadId, reviewId: denied.id });
        assert.strictEqual(incomplete.status, "failed");
        assert.strictEqual(incomplete.verdict, null);
        assert.strictEqual(incomplete.failure, "blocked");
        assert.strictEqual(incomplete.fixRounds, 3);
        assert.strictEqual(incomplete.findings[0]?.id, completed.findings[0]?.id);
        assert.strictEqual(incomplete.inspectionComplete, false);
        assert.strictEqual(incomplete.diagnostics?.refusal, "policy");
        assert.strictEqual(incomplete.diagnostics?.commandsFailed, 1);
        const reloaded = yield* reviews.get({ threadId, reviewId: denied.id });
        assert.deepStrictEqual(reloaded.diagnostics, incomplete.diagnostics);
        assert.isString(reloaded.diagnostics?.serverVersion);
        inspectionBlocked = false;
        batched = true;
        const batchReview = yield* reviews.start({ ...created, requestId: "batches" });
        const batchResult = yield* reviews.awaitResult({ threadId, reviewId: batchReview.id });
        assert.strictEqual(batchResult.verdict, "request_changes");
        assert.strictEqual(batchResult.findings[0]?.body, "First batch defect");
        assert.lengthOf(batchResult.findings, 1);
        assert.strictEqual(batchResult.diagnostics?.scope?.completedBatches, 3);
        lastBatchBlocked = true;
        const blockedBatches = yield* reviews.start({
          ...created,
          requestId: "last-batch-blocked",
          previousReviewId: batchReview.id,
        });
        const blockedResult = yield* reviews.awaitResult({ threadId, reviewId: blockedBatches.id });
        assert.strictEqual(blockedResult.status, "failed");
        assert.strictEqual(blockedResult.verdict, null);
        assert.strictEqual(blockedResult.diagnostics?.scope?.completedBatches, 2);
        assert.strictEqual(blockedResult.findings[0]?.id, batchResult.findings[0]?.id);
        lastBatchBlocked = false;
        splitFileBatches = true;
        const splitReview = yield* reviews.start({ ...created, requestId: "split-file-batches" });
        const splitResult = yield* reviews.awaitResult({ threadId, reviewId: splitReview.id });
        assert.strictEqual(splitResult.verdict, "request_changes");
        assert.deepStrictEqual(
          splitResult.findings.map((finding) => finding.body),
          ["Part 1 defect", "Part 2 defect"],
        );
        const splitFindingId = splitResult.findings[0]!.id;
        yield* reviews.updateFinding({
          threadId,
          reviewId: splitReview.id,
          findingId: splitFindingId,
          state: "addressed",
          reason: "Fixed part 1 defect",
        });
        yield* reviews.updateFinding({
          threadId,
          reviewId: splitReview.id,
          findingId: splitResult.findings[1]!.id,
          state: "dismissed",
          reason: "Dismissed part 2 defect",
        });
        resolvedId = splitFindingId;
        splitSecondPartResolves = false;
        const splitPartialResolve = yield* reviews.start({
          ...created,
          requestId: "split-file-partial-resolve",
          previousReviewId: splitReview.id,
        });
        const splitPartialResult = yield* reviews.awaitResult({
          threadId,
          reviewId: splitPartialResolve.id,
        });
        assert.strictEqual(splitPartialResult.verdict, "request_changes");
        assert.strictEqual(splitPartialResult.findings[0]?.state, "addressed");
        splitSecondPartResolves = true;
        const splitFullResolve = yield* reviews.start({
          ...created,
          requestId: "split-file-full-resolve",
          previousReviewId: splitPartialResolve.id,
        });
        const splitFullResult = yield* reviews.awaitResult({
          threadId,
          reviewId: splitFullResolve.id,
        });
        assert.strictEqual(splitFullResult.verdict, "approve");
        assert.strictEqual(splitFullResult.findings[0]?.state, "resolved");
        resolvedId = undefined;
        splitFileBatches = false;
        batched = false;
        awaitCancellation = true;
        inspectionBlocked = false;
        const cancellable = yield* reviews.start({ ...created, requestId: "cancel-diagnostics" });
        yield* Deferred.await(cancellableStarted);
        yield* reviews.cancel({ threadId, reviewId: cancellable.id });
        const cancelled = yield* reviews.get({ threadId, reviewId: cancellable.id });
        assert.strictEqual(cancelled.status, "cancelled");
        assert.strictEqual(cancelled.diagnostics?.phase, "investigation");
        assert.strictEqual(cancelled.diagnostics?.commandsFailed, 0);
        const failure = yield* reviews
          .get({ threadId: ThreadId.make("other"), reviewId: created.id })
          .pipe(Effect.flip);
        assert.strictEqual(failure.reason, "not_found");
      }).pipe(Effect.provide(layer));
    }),
);
