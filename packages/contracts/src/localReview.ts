import * as Schema from "effect/Schema";
import { GitRefName, PositiveInt, ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";
import { ModelSelection } from "./modelSelection.ts";

const ReviewText = TrimmedNonEmptyString.check(Schema.isMaxLength(80_000));
const ReviewId = Schema.String.check(Schema.isPattern(/^[\w-]{1,160}$/));
const FindingPath = Schema.String.check(Schema.isMaxLength(2048));

export const LocalReviewScope = Schema.Struct({
  paths: Schema.Int,
  excluded: Schema.Int,
  inventoryBytes: Schema.Number,
  batches: Schema.Int,
  completedBatches: Schema.Int,
  directories: Schema.Array(Schema.Struct({ directory: Schema.String, paths: Schema.Int })).check(
    Schema.isMaxLength(16),
  ),
  limit: Schema.optionalKey(
    Schema.Struct({
      kind: Schema.Literals(["inventory_bytes", "patch_bytes", "paths", "findings"]),
      actual: Schema.Number,
      maximum: Schema.Number,
      directory: Schema.optionalKey(Schema.String),
    }),
  ),
});
export type LocalReviewScope = typeof LocalReviewScope.Type;

export const LocalReviewDiagnostics = Schema.Struct({
  phase: Schema.Literals(["snapshot", "setup", "cli_probe", "mcp_list", "investigation", "output"]),
  cliVersion: Schema.optionalKey(
    Schema.String.check(
      Schema.isMaxLength(80),
      Schema.isPattern(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/),
    ),
  ),
  serverVersion: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(80))),
  commandsCompleted: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 1_000_000 })),
  commandsFailed: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 1_000_000 })),
  eventsObserved: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 1_000_000 })),
  eventsTruncated: Schema.Boolean,
  scope: Schema.optionalKey(LocalReviewScope),
  evidence: Schema.optionalKey(
    Schema.Struct({
      protocol: Schema.Literal("v1"),
      reads: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 2000 })),
      bytes: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 32_000_000 })),
      complete: Schema.Boolean,
      coverage: Schema.optionalKey(
        Schema.Struct({
          manifest: Schema.Struct({ read: Schema.Int, total: Schema.Int }),
          patches: Schema.Array(
            Schema.Struct({ repository: Schema.String, read: Schema.Int, total: Schema.Int }),
          ).check(Schema.isMaxLength(32)),
          binaries: Schema.Struct({ read: Schema.Int, total: Schema.Int }),
        }),
      ),
    }),
  ),
  refusal: Schema.optionalKey(Schema.Literals(["policy", "sandbox", "permission", "approval"])),
  refusalSource: Schema.optionalKey(Schema.Literals(["command_output", "cli_error"])),
  failure: Schema.optionalKey(
    Schema.Literals(["mcp_list", "spawn", "timeout", "cli_exit", "invalid_output", "interrupted"]),
  ),
});
export type LocalReviewDiagnostics = typeof LocalReviewDiagnostics.Type;

export const LocalReviewPolicy = Schema.Struct({
  automatic: Schema.Boolean,
  autoFix: Schema.Boolean,
  maxFixRounds: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 10 })),
  modelSelection: Schema.NullOr(ModelSelection),
});
export type LocalReviewPolicy = typeof LocalReviewPolicy.Type;
export const DEFAULT_LOCAL_REVIEW_POLICY: LocalReviewPolicy = {
  automatic: false,
  autoFix: false,
  maxFixRounds: 3,
  modelSelection: null,
};
export const LocalReviewConfigureInput = Schema.Struct({
  threadId: ThreadId,
  policy: Schema.NullOr(LocalReviewPolicy),
});
export type LocalReviewConfigureInput = typeof LocalReviewConfigureInput.Type;

export const LocalReviewFindingOutput = Schema.Struct({
  severity: Schema.Literals(["bug", "risk", "debt"]),
  body: TrimmedNonEmptyString.check(Schema.isMaxLength(4000)),
  path: Schema.optionalKey(FindingPath),
  startLine: Schema.optionalKey(PositiveInt),
  endLine: Schema.optionalKey(PositiveInt),
  findingId: Schema.optionalKey(ReviewId),
  repository: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(2048))),
}).check(
  Schema.makeFilter((finding) => {
    const path = finding.path;
    if (
      path !== undefined &&
      (!path ||
        path.includes("\\") ||
        path.includes(":") ||
        path.startsWith("/") ||
        path.split("/").some((part) => part === ".." || !part))
    )
      return false;
    if (finding.startLine !== undefined && path === undefined) return false;
    return (
      finding.endLine === undefined ||
      (finding.startLine !== undefined && finding.endLine >= finding.startLine)
    );
  }),
);

export const LocalReviewOutput = Schema.Struct({
  verdict: Schema.Literals(["approve", "request_changes", "blocked"]),
  inspectionComplete: Schema.Boolean,
  summary: TrimmedNonEmptyString.check(Schema.isMaxLength(8000)),
  findings: Schema.Array(LocalReviewFindingOutput).check(Schema.isMaxLength(100)),
  resolvedFindingIds: Schema.optionalKey(Schema.Array(ReviewId).check(Schema.isMaxLength(100))),
}).check(
  Schema.makeFilter((output) =>
    output.verdict === "blocked"
      ? !output.inspectionComplete &&
        output.findings.length === 0 &&
        (output.resolvedFindingIds?.length ?? 0) === 0
      : output.inspectionComplete &&
        (output.verdict === "approve" ? output.findings.length === 0 : output.findings.length > 0),
  ),
);
export type LocalReviewOutput = typeof LocalReviewOutput.Type;

export const LocalReviewTarget = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("design"), text: ReviewText }),
  Schema.Struct({
    kind: Schema.Literal("changes"),
    sourceKind: Schema.Literals(["working-tree", "branch-range", "commit", "thread"]),
    baseRef: Schema.optionalKey(GitRefName),
    headRef: Schema.optionalKey(GitRefName),
    commitSha: Schema.optionalKey(Schema.String.check(Schema.isPattern(/^[0-9a-f]{40,64}$/))),
    excludePaths: Schema.optionalKey(
      Schema.Array(
        TrimmedNonEmptyString.check(
          Schema.isMaxLength(2048),
          Schema.isPattern(/^(?!\/)(?!.*(?:^|\/)\.{1,2}(?:\/|$))[^\\:\x00-\x1f]+$/),
        ),
      ).check(Schema.isMaxLength(32)),
    ),
  }),
]);
export type LocalReviewTarget = typeof LocalReviewTarget.Type;

export const LocalReviewStartInput = Schema.Struct({
  threadId: ThreadId,
  requestId: ReviewId,
  target: LocalReviewTarget,
  modelSelection: ModelSelection,
  intent: ReviewText,
  previousReviewId: Schema.optionalKey(ReviewId),
  repository: Schema.optionalKey(TrimmedNonEmptyString),
});
export type LocalReviewStartInput = typeof LocalReviewStartInput.Type;

export const LocalReviewRef = Schema.Struct({ threadId: ThreadId, reviewId: ReviewId });
export type LocalReviewRef = typeof LocalReviewRef.Type;

export const LocalReviewFinding = LocalReviewFindingOutput.mapFields((fields) => ({
  ...fields,
  id: ReviewId,
  state: Schema.Literals(["open", "addressed", "resolved", "dismissed"]),
  reason: Schema.optionalKey(ReviewText),
}));
export type LocalReviewFinding = typeof LocalReviewFinding.Type;

export const LocalReview = Schema.Struct({
  id: ReviewId,
  threadId: ThreadId,
  requestId: ReviewId,
  target: LocalReviewTarget,
  modelSelection: ModelSelection,
  intent: ReviewText,
  status: Schema.Literals(["queued", "running", "completed", "failed", "cancelled"]),
  createdAt: Schema.String,
  updatedAt: Schema.String,
  version: Schema.String,
  taskContextVersion: Schema.optionalKey(Schema.String),
  verdict: Schema.NullOr(Schema.Literals(["approve", "request_changes"])),
  summary: Schema.String,
  findings: Schema.Array(LocalReviewFinding),
  failure: Schema.NullOr(
    Schema.Literals([
      "interrupted",
      "provider",
      "snapshot",
      "scope_limit",
      "invalid_output",
      "blocked",
    ]),
  ),
  inspectionComplete: Schema.optionalKey(Schema.Boolean),
  diagnostics: Schema.optionalKey(LocalReviewDiagnostics),
  previousReviewId: Schema.optionalKey(ReviewId),
  current: Schema.optionalKey(Schema.Boolean),
  fixRounds: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
  fixRunId: Schema.optionalKey(Schema.String),
  fixRequested: Schema.optionalKey(Schema.Boolean),
  automatic: Schema.optionalKey(Schema.Boolean),
  repositories: Schema.optionalKey(
    Schema.Array(Schema.Struct({ key: Schema.String, cwd: Schema.String, version: Schema.String })),
  ),
  repository: Schema.optionalKey(TrimmedNonEmptyString),
});
export type LocalReview = typeof LocalReview.Type;

export const LocalReviewThreadInput = Schema.Struct({ threadId: ThreadId });
export const LocalReviewSummary = Schema.Struct({
  id: ReviewId,
  threadId: ThreadId,
  kind: Schema.Literals(["design", "changes"]),
  status: LocalReview.fields.status,
  verdict: LocalReview.fields.verdict,
  summary: Schema.String,
  findingCount: Schema.Int,
  updatedAt: Schema.String,
  version: Schema.String,
  fixRunId: LocalReview.fields.fixRunId,
  fixRounds: LocalReview.fields.fixRounds,
});
export type LocalReviewSummary = typeof LocalReviewSummary.Type;

export const LocalReviewFindingUpdateInput = Schema.Struct({
  ...LocalReviewRef.fields,
  findingId: ReviewId,
  state: Schema.Literals(["addressed", "dismissed"]),
  reason: ReviewText,
});
export type LocalReviewFindingUpdateInput = typeof LocalReviewFindingUpdateInput.Type;

export class LocalReviewError extends Schema.TaggedError<LocalReviewError>()("LocalReviewError", {
  reason: Schema.Literals([
    "not_found",
    "unsupported",
    "busy",
    "empty",
    "incomplete",
    "scope_limit",
    "storage",
    "snapshot",
    "provider",
    "invalid_output",
    "stale",
  ]),
  scope: Schema.optionalKey(LocalReviewScope),
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message() {
    return `Local review failed: ${this.reason}.`;
  }
}
