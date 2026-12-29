import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as FiberMap from "effect/FiberMap";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Digest from "effect/crypto/Digest";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import { CommandId, MessageId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  LocalReviewError,
  LocalReviewOutput,
  LocalReviewFinding,
  LocalReviewDiagnostics,
  type LocalReview,
  type LocalReviewRef,
  type LocalReviewStartInput,
  type LocalReviewSummary,
  type LocalReviewFindingUpdateInput,
  type LocalReviewPolicy,
  type LocalReviewConfigureInput,
} from "@t3tools/contracts/localReview";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import {
  historicalMessage,
  limitCommandOutput,
  renderHistory,
  selectHistory,
} from "@t3tools/provider-core/server/handoffBudget";
import * as LocalReviews from "../persistence/LocalReviews.ts";
import * as Projections from "../orchestration-v2/ProjectionStore.ts";
import * as Projects from "../orchestration-v2/ProjectStore.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import * as Snapshot from "./LocalReviewSnapshot.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as Settings from "../serverSettings.ts";
import { normalizeProjectPathForComparison } from "@t3tools/shared/path";
import packageJson from "../../package.json" with { type: "json" };
const decodeDiagnostics = Schema.decodeEffect(LocalReviewDiagnostics);

export class LocalReviewService extends Context.Service<
  LocalReviewService,
  {
    readonly start: (
      input: LocalReviewStartInput,
      trigger?: "automatic",
    ) => Effect.Effect<LocalReview, LocalReviewError>;
    readonly get: (input: LocalReviewRef) => Effect.Effect<LocalReview, LocalReviewError>;
    readonly cancel: (input: LocalReviewRef) => Effect.Effect<LocalReview, LocalReviewError>;
    readonly updateFinding: (
      input: LocalReviewFindingUpdateInput,
    ) => Effect.Effect<LocalReview, LocalReviewError>;
    readonly watch: (
      threadId: ThreadId,
    ) => Stream.Stream<ReadonlyArray<LocalReviewSummary>, LocalReviewError>;
    readonly awaitResult: (input: LocalReviewRef) => Effect.Effect<LocalReview, LocalReviewError>;
    readonly requestFix: (input: LocalReviewRef) => Effect.Effect<LocalReview, LocalReviewError>;
    readonly policy: (threadId: ThreadId) => Effect.Effect<LocalReviewPolicy, LocalReviewError>;
    readonly configure: (
      input: LocalReviewConfigureInput,
    ) => Effect.Effect<LocalReviewPolicy, LocalReviewError>;
    readonly onCompleted: (
      listener: (review: LocalReview) => Effect.Effect<void>,
    ) => Effect.Effect<void>;
  }
>()("t3/review/LocalReviewService") {}

const now = DateTime.now.pipe(Effect.map(DateTime.formatIso));
const encodeFindings = Schema.encodeEffect(Schema.fromJsonString(Schema.Array(LocalReviewFinding)));
const encodeFindingKey = Schema.encodeEffect(Schema.fromJsonString(Schema.Array(Schema.Unknown)));
const decodeOutput = Schema.decodeEffect(LocalReviewOutput);
const encodeContext = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));
const TASK_CONTEXT_BUDGET_BYTES = 64_000;
const MAX_REVIEW_DYNAMIC_TOOL_CHARS = 4_000;
const limitDynamicToolText = (text: string): string => {
  if (text.length <= MAX_REVIEW_DYNAMIC_TOOL_CHARS) return text;
  const half = Math.floor((MAX_REVIEW_DYNAMIC_TOOL_CHARS - 16) / 2);
  const head = text.slice(0, half).replace(/[\uD800-\uDBFF]$/u, "");
  const tail = text.slice(-half).replace(/^[\uDC00-\uDFFF]/u, "");
  return `${head}\n[truncated]\n${tail}`;
};
const terminal = (status: LocalReview["status"]) => status !== "queued" && status !== "running";
const checkedReview = (review: LocalReview): LocalReview =>
  review.status === "completed" &&
  review.verdict === "approve" &&
  review.inspectionComplete !== true
    ? {
        ...review,
        status: "failed",
        verdict: null,
        failure: "blocked",
        summary:
          "This approval did not confirm a completed inspection. Review again before relying on it.",
      }
    : review;
const summary = (record: LocalReview): LocalReviewSummary => {
  const review = checkedReview(record);
  return {
    id: review.id,
    threadId: review.threadId,
    kind: review.target.kind,
    status: review.status,
    verdict: review.verdict,
    summary: review.summary,
    version: review.version,
    updatedAt: review.updatedAt,
    findingCount: review.findings.filter(
      (finding) => finding.state === "open" || finding.state === "addressed",
    ).length,
    ...(review.fixRunId === undefined ? {} : { fixRunId: review.fixRunId }),
    ...(review.fixRounds === undefined ? {} : { fixRounds: review.fixRounds }),
  };
};

const make = Effect.gen(function* () {
  const store = yield* LocalReviews.LocalReviews;
  const projections = yield* Projections.ProjectionStoreV2;
  const projects = yield* Projects.ProjectStoreV2;
  const generation = yield* TextGeneration.TextGeneration;
  const snapshots = yield* Snapshot.LocalReviewSnapshot;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const settings = yield* Settings.ServerSettingsService;
  const random = yield* SecureRandom.SecureRandom;
  const digest = yield* Digest.Digest;
  const fibers = yield* FiberMap.make<string, void, never>();
  const changes = yield* PubSub.unbounded<ThreadId>();
  const lock = yield* Semaphore.make(1);
  let completedListener: (review: LocalReview) => Effect.Effect<void> = () => Effect.void;
  yield* store.interruptRunning;
  const publish = (threadId: ThreadId) => PubSub.publish(changes, threadId).pipe(Effect.asVoid);
  const workspace = Effect.fn("LocalReviewService.workspace")(function* (threadId: ThreadId) {
    const thread = yield* projections
      .getThreadShell(threadId)
      .pipe(Effect.mapError((cause) => new LocalReviewError({ reason: "not_found", cause })));
    if (!thread) return yield* new LocalReviewError({ reason: "not_found" });
    const project = yield* projects
      .getShell(thread.projectId)
      .pipe(Effect.mapError((cause) => new LocalReviewError({ reason: "not_found", cause })));
    if (Option.isNone(project)) return yield* new LocalReviewError({ reason: "not_found" });
    return { projectId: thread.projectId, cwd: thread.worktreePath ?? project.value.workspaceRoot };
  });
  const policy = Effect.fn("LocalReviewService.policy")(function* (threadId: ThreadId) {
    const location = yield* workspace(threadId);
    const defaults = yield* settings.getSettings.pipe(
      Effect.mapError((cause) => new LocalReviewError({ reason: "storage", cause })),
    );
    return resolveProjectSettings(defaults, location.projectId).settings.localReview;
  });
  const isCurrent = Effect.fn("LocalReviewService.isCurrent")(function* (
    review: LocalReview,
    cwd: string,
  ) {
    const repositories = review.repositories ?? [{ key: "root", cwd, version: review.version }];
    const current = yield* Effect.forEach(repositories, (repository, index) =>
      snapshots.isCurrent({
        cwd: repository.cwd,
        id: `${review.id}-${index}`,
        version: repository.version,
      }),
    );
    return current.every(Boolean);
  });
  const requestFix: LocalReviewService["Service"]["requestFix"] = Effect.fn(
    "LocalReviewService.requestFix",
  )(function* (ref) {
    const location = yield* workspace(ref.threadId);
    return yield* lock.withPermit(
      Effect.gen(function* () {
        const previous = yield* store.get(ref);
        if (previous.fixRunId) return checkedReview(previous);
        if (previous.status !== "completed" || previous.verdict !== "request_changes")
          return yield* new LocalReviewError({ reason: "unsupported" });
        if (previous.target.kind === "changes" && !(yield* isCurrent(previous, location.cwd)))
          return yield* new LocalReviewError({ reason: "stale" });
        const open = previous.findings.filter(
          (finding) => finding.state === "open" || finding.state === "addressed",
        );
        if (open.length === 0) return yield* new LocalReviewError({ reason: "empty" });
        const pending = { ...previous, fixRequested: true, updatedAt: yield* now };
        if (!(yield* store.replace(previous, pending)))
          return yield* new LocalReviewError({ reason: "busy" });
        const findings = yield* encodeFindings(open).pipe(
          Effect.mapError((cause) => new LocalReviewError({ reason: "invalid_output", cause })),
        );
        const sent = yield* threads
          .sendToThread({
            projectId: location.projectId,
            threadId: ref.threadId,
            commandId: CommandId.make(`local-review-fix:${previous.id}`),
            messageId: MessageId.make(`local-review-fix:${previous.id}`),
            mode: "queue",
            createdBy: "system",
            creationSource: "server",
            attachments: [],
            text: `Address the independently reviewed findings below for this task: ${previous.intent}\nReview ${previous.id}, version ${previous.version}. Verify each finding against current files before making changes; report conflicts with newer work. Do not commit, push, or create a PR as part of this fix request. After fixing each issue, call update_review_finding with reviewId ${previous.id}, its persisted findingId, state addressed and the evidence. Do not dismiss issues without the user's request.\n${findings}`,
          })
          .pipe(Effect.mapError((cause) => new LocalReviewError({ reason: "provider", cause })));
        const accepted = {
          ...pending,
          fixRunId: sent.run.id,
          fixRounds: (previous.fixRounds ?? 0) + 1,
          updatedAt: yield* now,
        };
        if (!(yield* store.replace(pending, accepted)))
          return yield* new LocalReviewError({ reason: "storage" });
        yield* publish(ref.threadId);
        return accepted;
      }),
    );
  });
  const captureTaskContext = Effect.fn("LocalReviewService.captureTaskContext")(function* (
    threadId: ThreadId,
  ) {
    const coverage =
      "Captured review thread, oldest first. Omitted history is unavailable evidence.";
    let selected = selectHistory({
      messages: [],
      coverage,
      budget: TASK_CONTEXT_BUDGET_BYTES,
    });
    let afterPosition = -1;
    let throughPosition: number | undefined;
    while (true) {
      const page = yield* projections.getTimelinePage(threadId, {
        afterPosition,
        limit: 32,
        view: "activity",
      });
      throughPosition ??= page.totalItems;
      const messages = [];
      for (const row of page.items) {
        if (row.position >= throughPosition) break;
        const message = historicalMessage(limitCommandOutput(row.item));
        if (!message) continue;
        messages.push(
          row.item.type === "dynamic_tool"
            ? {
                ...message,
                text: limitDynamicToolText(
                  yield* encodeContext({
                    tool: row.item.toolName,
                    input: row.item.input,
                    output: row.item.output,
                    outputExpired: row.item.outputExpired,
                  }),
                ),
              }
            : message,
        );
      }
      selected = selectHistory({
        messages: [...selected.messages, ...messages],
        coverage,
        omittedItems: selected.omittedItems,
        omittedItemIds: selected.omittedItemIds,
        budget: TASK_CONTEXT_BUDGET_BYTES,
      });
      const last = page.items.at(-1);
      if (!page.hasMore || !last || last.position >= throughPosition - 1) break;
      afterPosition = last.position;
    }
    return renderHistory(selected.messages, selected.context);
  });
  const execute = Effect.fn("LocalReviewService.execute")(function* (
    queued: LocalReview,
    location: {
      cwd: string;
      projectId: import("@t3tools/contracts/baseSchemas").ProjectId;
      repositories: ReadonlyArray<Snapshot.ReviewRepositoryTarget>;
    },
  ) {
    let current: LocalReview = {
      ...queued,
      status: "running" as const,
      diagnostics: {
        phase: "snapshot" as const,
        commandsCompleted: 0,
        commandsFailed: 0,
        eventsObserved: 0,
        eventsTruncated: false,
        serverVersion: packageJson.version.slice(0, 80),
      } satisfies LocalReviewDiagnostics,
      updatedAt: yield* now,
    };
    if (!(yield* store.replace(queued, current))) return;
    yield* publish(queued.threadId);
    const work = Effect.gen(function* () {
      const taskContext = yield* captureTaskContext(queued.threadId).pipe(
        Effect.mapError((cause) => new LocalReviewError({ reason: "snapshot", cause })),
      );
      const taskContextVersion = yield* digest.digestHex(
        Digest.sha256,
        new TextEncoder().encode(taskContext),
      );
      const snapshot = yield* snapshots.prepare({
        cwd: location.cwd,
        id: queued.id,
        target: queued.target,
        taskContext,
        repositories: location.repositories,
        ...(queued.previousReviewId ? { allowEmpty: true } : {}),
        onScope: Effect.fn("LocalReviewService.recordScope")(function* (scope) {
          const next = {
            ...current,
            diagnostics: { ...current.diagnostics!, scope },
            updatedAt: yield* now,
          };
          if (yield* store.replace(current, next)) {
            current = next;
            yield* publish(queued.threadId);
          }
        }),
      });
      const versioned = {
        ...current,
        version: snapshot.version,
        taskContextVersion,
        ...(snapshot.repositories
          ? {
              repositories: snapshot.repositories.map(({ key, cwd, version }) => ({
                key,
                cwd,
                version,
              })),
            }
          : {}),
        updatedAt: yield* now,
      };
      if (!(yield* store.replace(current, versioned))) return;
      current = versioned;
      yield* publish(queued.threadId);
      const predecessor = queued.previousReviewId
        ? yield* store.get({ threadId: queued.threadId, reviewId: queued.previousReviewId })
        : null;
      if (queued.automatic) {
        const prior = (yield* store.list(queued.threadId)).find(
          (review) =>
            review.id !== queued.id &&
            (!predecessor ||
              (review.id === predecessor.id &&
                !predecessor.findings.some(
                  (finding) => finding.state === "open" || finding.state === "addressed",
                ))) &&
            review.target.kind === queued.target.kind &&
            review.status === "completed" &&
            review.inspectionComplete === true &&
            (!snapshot.evidence ||
              (review.diagnostics?.evidence?.protocol === "v1" &&
                review.diagnostics.evidence.complete)) &&
            (queued.target.kind !== "design" ||
              (review.target.kind === "design" && review.target.text === queued.target.text)) &&
            review.version.split(":")[0] === snapshot.version.split(":")[0] &&
            review.version.split(":").slice(2).join(":") ===
              snapshot.version.split(":").slice(2).join(":") &&
            review.intent === queued.intent &&
            review.taskContextVersion === taskContextVersion &&
            Equal.equals(
              review.target.kind === "changes" ? (review.target.excludePaths ?? []) : [],
              queued.target.kind === "changes" ? (queued.target.excludePaths ?? []) : [],
            ) &&
            Equal.equals(review.modelSelection, queued.modelSelection) &&
            Equal.equals(
              review.repositories?.map((repo) => ({
                key: repo.key,
                base: repo.version.split(":")[0],
                tree: repo.version.split(":").slice(2),
              })),
              versioned.repositories?.map((repo) => ({
                key: repo.key,
                base: repo.version.split(":")[0],
                tree: repo.version.split(":").slice(2),
              })),
            ),
        );
        if (prior) {
          yield* store.replace(current, {
            ...current,
            status: "completed",
            inspectionComplete: true,
            verdict: prior.findings.some(
              (finding) => finding.state === "open" || finding.state === "addressed",
            )
              ? "request_changes"
              : prior.verdict,
            summary: `Unchanged since the previous review. ${prior.summary}`,
            findings: prior.findings,
            ...(prior.diagnostics ? { diagnostics: prior.diagnostics } : {}),
            fixRounds: current.fixRounds ?? 0,
            updatedAt: yield* now,
          });
          return;
        }
      }
      const invoking = {
        ...current,
        diagnostics: {
          phase: "setup" as const,
          serverVersion: packageJson.version.slice(0, 80),
          commandsCompleted: 0,
          commandsFailed: 0,
          eventsObserved: 0,
          eventsTruncated: false,
          ...(snapshot.scope ? { scope: snapshot.scope } : {}),
        },
      };
      if (!(yield* store.replace(current, invoking))) return;
      current = invoking;
      const previousFindings = queued.previousReviewId
        ? (yield* store.get({ threadId: queued.threadId, reviewId: queued.previousReviewId }))
            .findings
        : undefined;
      const batches = snapshot.batches ?? [
        { repository: undefined, paths: snapshot.paths, prepare: Effect.succeed(snapshot) },
      ];
      const outputs: LocalReviewOutput[] = [];
      const findingsByKey = new Map<string, LocalReviewOutput["findings"][number]>();
      const hasMatchingBatch = (repository: string | undefined, filePath: string) =>
        batches.some((batch) => batch.repository === repository && batch.paths.includes(filePath));
      const belongsToBatch = (finding: LocalReviewFinding, index: number) => {
        if (!snapshot.batches || !finding.path) return true;
        const repository = finding.repository ?? "root";
        if (hasMatchingBatch(repository, finding.path)) {
          const batch = batches[index];
          return (
            batch !== undefined &&
            batch.repository === repository &&
            batch.paths.includes(finding.path)
          );
        }
        const fallback = batches.findIndex((batch) => batch.repository === repository);
        return index === Math.max(0, fallback);
      };
      for (const [index, batch] of batches.entries()) {
        const batchOutput = yield* Effect.gen(function* () {
          const prepared = yield* batch.prepare;
          const batchFindings = previousFindings?.filter((finding) =>
            belongsToBatch(finding, index),
          );
          const raw = yield* generation
            .generateLocalReview({
              cwd: prepared.cwd,
              projectCwd: location.cwd,
              projectId: location.projectId,
              kind: queued.target.kind,
              intent: queued.intent,
              context: prepared.context,
              ...(prepared.evidence ? { evidence: prepared.evidence } : {}),
              ...(batchFindings ? { previousFindings: batchFindings } : {}),
              modelSelection: queued.modelSelection,
              onDiagnostics: Effect.fn("LocalReviewService.recordDiagnostics")(
                function* (value: LocalReviewDiagnostics) {
                  const diagnostics = yield* decodeDiagnostics(value).pipe(
                    Effect.mapError(
                      (cause) => new LocalReviewError({ reason: "invalid_output", cause }),
                    ),
                  );
                  const next = {
                    ...current,
                    diagnostics: {
                      ...diagnostics,
                      serverVersion: packageJson.version.slice(0, 80),
                      ...(current.diagnostics?.scope ? { scope: current.diagnostics.scope } : {}),
                    },
                    updatedAt: yield* now,
                  };
                  if (Equal.equals(current.diagnostics, next.diagnostics)) return;
                  if (yield* store.replace(current, next)) {
                    current = next;
                    yield* publish(queued.threadId);
                  }
                },
                Effect.catchTags({
                  LocalReviewError: () =>
                    Effect.logWarning("Could not persist local review diagnostics", {
                      reviewId: queued.id,
                    }),
                }),
              ),
            })
            .pipe(Effect.mapError((cause) => new LocalReviewError({ reason: "provider", cause })));
          let batchOutput = yield* decodeOutput(raw).pipe(
            Effect.mapError((cause) => new LocalReviewError({ reason: "invalid_output", cause })),
          );
          if (
            batchOutput.resolvedFindingIds?.some(
              (id) =>
                !batchFindings?.some(
                  (finding) =>
                    finding.id === id &&
                    (finding.state === "addressed" || finding.state === "resolved"),
                ),
            )
          )
            return yield* new LocalReviewError({ reason: "invalid_output" });
          if (prepared.evidence && batchOutput.verdict !== "blocked") {
            const inspected = yield* prepared.evidence.assertComplete.pipe(Effect.result);
            if (inspected._tag === "Failure")
              batchOutput = {
                verdict: "blocked",
                inspectionComplete: false,
                summary:
                  "The reviewer did not read all required pinned evidence. This review grants no approval.",
                findings: [],
                resolvedFindingIds: [],
              };
          }
          return batchOutput;
        }).pipe(Effect.scoped);
        const normalizedOutput = {
          ...batchOutput,
          findings: batchOutput.findings
            .map((finding) =>
              batch.repository && finding.path && !finding.repository
                ? { ...finding, repository: batch.repository }
                : finding,
            )
            .filter((finding) => {
              if (!snapshot.batches || !finding.path) return true;
              if (!hasMatchingBatch(finding.repository, finding.path)) return true;
              return batch.repository === finding.repository && batch.paths.includes(finding.path);
            }),
        };
        for (const finding of normalizedOutput.findings) {
          const key =
            (previousFindings?.some((entry) => entry.id === finding.findingId)
              ? finding.findingId
              : undefined) ??
            (yield* encodeFindingKey([
              finding.repository,
              finding.path,
              finding.startLine,
              finding.severity,
              finding.body,
            ]).pipe(
              Effect.mapError((cause) => new LocalReviewError({ reason: "invalid_output", cause })),
            ));
          findingsByKey.set(key, finding);
        }
        if (findingsByKey.size > 100)
          return yield* new LocalReviewError({
            reason: "scope_limit",
            ...(current.diagnostics?.scope
              ? {
                  scope: {
                    ...current.diagnostics.scope,
                    limit: { kind: "findings", actual: findingsByKey.size, maximum: 100 },
                  },
                }
              : {}),
          });
        outputs.push(normalizedOutput);
        if (batchOutput.verdict === "blocked") break;
        if (current.diagnostics?.scope) {
          const next = {
            ...current,
            diagnostics: {
              ...current.diagnostics,
              scope: { ...current.diagnostics.scope, completedBatches: outputs.length },
            },
            updatedAt: yield* now,
          };
          if (!(yield* store.replace(current, next))) return;
          current = next;
          yield* publish(queued.threadId);
        }
      }
      const blocked = outputs.find((output) => output.verdict === "blocked");
      const resolvedFindingIds = (previousFindings ?? [])
        .filter((finding) => {
          const relevant = outputs.filter((_, index) => belongsToBatch(finding, index));
          return (
            relevant.length > 0 &&
            relevant.every((output) => output.resolvedFindingIds?.includes(finding.id))
          );
        })
        .map((finding) => finding.id);
      const output: LocalReviewOutput = blocked ?? {
        verdict: findingsByKey.size > 0 ? "request_changes" : "approve",
        inspectionComplete: true,
        summary:
          outputs.length === 1
            ? outputs[0]!.summary
            : `Reviewed ${outputs.length} batches.\n${outputs
                .map((entry, index) => `${index + 1}. ${entry.summary}`)
                .join("\n")
                .slice(0, 7800)}`,
        findings: [...findingsByKey.values()],
        resolvedFindingIds,
      };
      if (output.verdict === "blocked") {
        yield* store.replace(current, {
          ...current,
          status: "failed",
          verdict: null,
          failure: "blocked",
          inspectionComplete: false,
          summary: output.summary,
          updatedAt: yield* now,
        });
        return;
      }
      const verdict = output.verdict;
      yield* lock.withPermit(
        Effect.gen(function* () {
          const previous = queued.previousReviewId
            ? yield* store.get({ threadId: queued.threadId, reviewId: queued.previousReviewId })
            : null;
          const resolved = new Set(output.resolvedFindingIds ?? []);
          if (
            [...resolved].some(
              (id) =>
                !previous?.findings.some(
                  (f) => f.id === id && (f.state === "addressed" || f.state === "resolved"),
                ),
            )
          )
            return yield* new LocalReviewError({
              reason: "invalid_output",
              cause: {
                detail: "Unknown or unaddressed resolved finding",
                resolved: [...resolved],
                previous: previous?.findings.map(({ id, state }) => ({ id, state })),
              },
            });
          const findings = yield* Effect.forEach(output.findings, (finding) =>
            Effect.gen(function* () {
              const normalizedFinding = { ...finding };
              if (
                queued.target.kind === "design" &&
                finding.path === undefined &&
                finding.repository === "design" &&
                !snapshot.repositories?.some((repo) => repo.key === "design")
              )
                delete normalizedFinding.repository;
              const repository =
                normalizedFinding.repository ??
                (snapshot.repositories?.length === 1 ? snapshot.repositories[0]?.key : undefined);
              if (
                snapshot.repositories &&
                ((snapshot.repositories.length > 1 &&
                  repository === undefined &&
                  !(queued.target.kind === "design" && finding.path === undefined)) ||
                  (repository !== undefined &&
                    !snapshot.repositories.some((entry) => entry.key === repository)))
              )
                return yield* new LocalReviewError({
                  reason: "invalid_output",
                  cause: {
                    detail: "Unknown finding repository",
                    repository,
                    keys: snapshot.repositories.map((entry) => entry.key),
                  },
                });
              const { findingId, ...detail } = normalizedFinding;
              const existing = previous?.findings.find((entry) => entry.id === findingId);
              return {
                ...detail,
                ...(repository ? { repository } : {}),
                id: existing?.id ?? `finding-${yield* random.uuidV4()}`,
                state: "open" as const,
              };
            }),
          );
          const reported = new Set(findings.map((finding) => finding.id));
          const inherited = (previous?.findings ?? [])
            .filter(
              (finding) =>
                !reported.has(finding.id) &&
                (finding.state === "open" || finding.state === "addressed"),
            )
            .map((finding) =>
              resolved.has(finding.id) ? { ...finding, state: "resolved" as const } : finding,
            );
          const combined = [...findings, ...inherited];
          if (combined.length > 100) return yield* new LocalReviewError({ reason: "incomplete" });
          const blocked = combined.some(
            (finding) => finding.state === "open" || finding.state === "addressed",
          );
          yield* store.replace(current, {
            ...current,
            status: "completed",
            inspectionComplete: true,
            verdict: blocked ? "request_changes" : verdict,
            summary:
              verdict === "approve" && blocked
                ? "Earlier findings still need independent verification."
                : output.summary,
            findings: combined,
            updatedAt: yield* now,
          });
        }),
      );
    }).pipe(
      Effect.scoped,
      Effect.catch((error) =>
        Effect.logWarning("Local review failed", {
          reviewId: queued.id,
          reason: error.reason,
          cause: error.cause,
        }).pipe(
          Effect.andThen(
            store
              .replace(current, {
                ...current,
                status: "failed",
                failure:
                  error.reason === "scope_limit"
                    ? "scope_limit"
                    : error.reason === "provider"
                      ? "provider"
                      : error.reason === "invalid_output"
                        ? "invalid_output"
                        : "snapshot",
                ...(error.scope
                  ? { diagnostics: { ...current.diagnostics!, scope: error.scope } }
                  : {}),
                updatedAt: current.updatedAt,
              })
              .pipe(Effect.asVoid),
          ),
        ),
      ),
    );
    yield* work;
    yield* publish(queued.threadId);
    const result = yield* store.get({ threadId: queued.threadId, reviewId: queued.id });
    if (result.status === "completed") yield* completedListener(result);
  });
  const watch: LocalReviewService["Service"]["watch"] = (threadId) =>
    Stream.unwrap(
      Effect.gen(function* () {
        yield* workspace(threadId);
        const queue = yield* PubSub.subscribe(changes);
        const list = store.list(threadId).pipe(Effect.map((reviews) => reviews.map(summary)));
        return Stream.concat(
          Stream.fromEffect(list),
          Stream.fromSubscription(queue).pipe(
            Stream.filter((id) => id === threadId),
            Stream.mapEffect(() => list),
          ),
        );
      }),
    );
  const cancel: LocalReviewService["Service"]["cancel"] = Effect.fn("LocalReviewService.cancel")(
    function* (ref) {
      yield* workspace(ref.threadId);
      const previous = yield* store.get(ref);
      if (terminal(previous.status)) return checkedReview(previous);
      const cancelled = { ...previous, status: "cancelled" as const, updatedAt: yield* now };
      if (!(yield* store.replace(previous, cancelled))) return yield* cancel(ref);
      yield* FiberMap.remove(fibers, previous.id);
      yield* publish(ref.threadId);
      return cancelled;
    },
    Effect.uninterruptible,
  );
  return LocalReviewService.of({
    onCompleted: Effect.fn("LocalReviewService.onCompleted")((listener) =>
      Effect.sync(() => {
        completedListener = listener;
      }),
    ),
    requestFix,
    policy,
    configure: Effect.fn("LocalReviewService.configure")(function* (input) {
      yield* workspace(input.threadId);
      if (input.policy !== null) return yield* new LocalReviewError({ reason: "unsupported" });
      yield* store.configure(input.threadId, input.policy);
      yield* publish(input.threadId);
      return yield* policy(input.threadId);
    }),
    get: Effect.fn("LocalReviewService.get")(function* (ref) {
      const location = yield* workspace(ref.threadId);
      const record = checkedReview(yield* store.get(ref));
      if (record.status !== "completed" || record.target.kind === "design") return record;
      const current =
        record.target.sourceKind === "commit" ||
        (yield* isCurrent(record, location.cwd).pipe(Effect.orElseSucceed(() => false)));
      return { ...record, current };
    }),
    watch,
    start: Effect.fn("LocalReviewService.start")(function* (input, trigger) {
      const location = yield* workspace(input.threadId);
      return yield* lock.withPermit(
        Effect.gen(function* () {
          const existing = yield* store.list(input.threadId);
          const duplicate = yield* store.findRequest(input.threadId, input.requestId);
          if (duplicate) return checkedReview(duplicate);
          let target = input.target;
          const repositories: Snapshot.ReviewRepositoryTarget[] = [];
          const records = yield* projections
            .getThreadRecords(input.threadId, ["checkpointScopes", "checkpoints"])
            .pipe(Effect.mapError((cause) => new LocalReviewError({ reason: "snapshot", cause })));
          if (target.kind === "changes" && target.sourceKind === "thread") {
            for (const scope of records.checkpointScopes.filter(
              (entry) => entry.kind === "root_run" || entry.repositoryPath !== undefined,
            )) {
              if (!(yield* snapshots.isGitRepository(scope.cwd))) continue;
              const ready = records.checkpoints
                .filter(
                  (checkpoint) => checkpoint.scopeId === scope.id && checkpoint.status === "ready",
                )
                .toSorted((a, b) => a.ordinalWithinScope - b.ordinalWithinScope);
              const baseline = ready.find(
                (checkpoint) => checkpoint.ordinalWithinScope === 0 || checkpoint.runId === null,
              );
              const end = ready.at(-1);
              if (!baseline || !end) return yield* new LocalReviewError({ reason: "incomplete" });
              if (
                records.checkpoints.some(
                  (checkpoint) =>
                    checkpoint.scopeId === scope.id &&
                    checkpoint.ordinalWithinScope > end.ordinalWithinScope &&
                    checkpoint.status !== "ready",
                )
              )
                return yield* new LocalReviewError({ reason: "incomplete" });
              if (end.ordinalWithinScope === baseline.ordinalWithinScope) continue;
              repositories.push({
                key: scope.repositoryPath ?? "root",
                cwd: scope.cwd,
                target: {
                  kind: "changes",
                  sourceKind: "thread",
                  ...(target.excludePaths ? { excludePaths: target.excludePaths } : {}),
                  baseRef: baseline.ref,
                  headRef: end.ref,
                },
              });
            }
            if (!repositories[0]) return yield* new LocalReviewError({ reason: "empty" });
            target = repositories[0].target;
          } else {
            const candidates = [
              { key: "root", cwd: location.cwd },
              ...records.checkpointScopes
                .filter((scope) => scope.repositoryPath !== undefined)
                .map((scope) => ({ key: scope.repositoryPath!, cwd: scope.cwd })),
            ];
            const seen = new Set<string>();
            for (const candidate of candidates) {
              const normalized = normalizeProjectPathForComparison(candidate.cwd);
              if (seen.has(normalized)) continue;
              seen.add(normalized);
              if (
                input.repository &&
                input.repository !== candidate.key &&
                normalizeProjectPathForComparison(input.repository) !== normalized
              )
                continue;
              if (yield* snapshots.isGitRepository(candidate.cwd))
                repositories.push({ ...candidate, target });
            }
            if (
              (repositories.length === 0 && target.kind !== "design") ||
              (target.kind === "changes" &&
                target.sourceKind === "commit" &&
                repositories.length > 1)
            )
              return yield* new LocalReviewError({ reason: "unsupported" });
          }
          let fixRounds = 0;
          let previousReviewId = input.previousReviewId;
          let inheritedFindings: LocalReview["findings"] = [];
          if (input.previousReviewId) {
            let previous = yield* store.get({
              threadId: input.threadId,
              reviewId: input.previousReviewId,
            });
            fixRounds = previous.fixRounds ?? 0;
            while (
              (previous.status === "failed" || previous.status === "cancelled") &&
              previous.previousReviewId
            ) {
              previous = yield* store.get({
                threadId: input.threadId,
                reviewId: previous.previousReviewId,
              });
              fixRounds = Math.max(fixRounds, previous.fixRounds ?? 0);
            }
            if (
              previous.target.kind === "changes" &&
              input.target.kind === "changes" &&
              !Equal.equals(previous.target.excludePaths ?? [], input.target.excludePaths ?? [])
            )
              return yield* new LocalReviewError({ reason: "unsupported" });
            if (previous.target.kind !== input.target.kind)
              return yield* new LocalReviewError({ reason: "unsupported" });
            previousReviewId = previous.id;
            inheritedFindings = previous.findings;
          }
          if (existing.some((review) => !terminal(review.status)))
            return yield* new LocalReviewError({ reason: "busy" });
          const at = yield* now;
          const queued = yield* store.create({
            ...input,
            ...(previousReviewId ? { previousReviewId } : {}),
            target,
            id: `review-${yield* random.uuidV4()}`,
            status: "queued",
            createdAt: at,
            updatedAt: at,
            version: "",
            verdict: null,
            summary: "",
            findings: inheritedFindings,
            failure: null,
            fixRounds,
            automatic: trigger === "automatic",
          });
          yield* FiberMap.run(
            fibers,
            queued.id,
            execute(queued, { ...location, repositories }).pipe(
              Effect.catchCause((cause) => Effect.logError("Local review stopped", { cause })),
            ),
          );
          yield* publish(input.threadId);
          return queued;
        }),
      );
    }),
    cancel,
    updateFinding: Effect.fn("LocalReviewService.updateFinding")(function* (input) {
      yield* workspace(input.threadId);
      return yield* lock.withPermit(
        Effect.gen(function* () {
          const previous = yield* store.get(input);
          if (
            previous.status !== "completed" ||
            !previous.findings.some((f) => f.id === input.findingId)
          )
            return yield* new LocalReviewError({ reason: "not_found" });
          const next = {
            ...previous,
            updatedAt: yield* now,
            findings: previous.findings.map((finding) =>
              finding.id === input.findingId
                ? { ...finding, state: input.state, reason: input.reason }
                : finding,
            ),
          };
          if (!(yield* store.replace(previous, next)))
            return yield* new LocalReviewError({ reason: "busy" });
          yield* publish(input.threadId);
          return next;
        }),
      );
    }),
    awaitResult: Effect.fn("LocalReviewService.awaitResult")(function* (ref) {
      yield* watch(ref.threadId).pipe(
        Stream.filter((reviews) =>
          reviews.some((review) => review.id === ref.reviewId && terminal(review.status)),
        ),
        Stream.take(1),
        Stream.runDrain,
      );
      return checkedReview(yield* store.get(ref));
    }),
  });
});

export const layer = Layer.effect(LocalReviewService, make);
