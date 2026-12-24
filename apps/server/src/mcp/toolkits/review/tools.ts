import {
  LocalReview,
  LocalReviewStartInput,
  LocalReviewRef,
  LocalReviewFindingUpdateInput,
} from "@t3tools/contracts/localReview";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as Schema from "effect/Schema";
import * as McpSchema from "effect/ai/McpSchema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";
import * as Invocation from "../../McpInvocationContext.ts";
import * as Reviews from "../../../review/LocalReviewService.ts";
import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";

const shared = {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    Invocation.McpInvocationContext,
    Reviews.LocalReviewService,
    ThreadManagement.ThreadManagementService,
  ],
  success: LocalReview,
};
const RequestReview = Tool.make("request_review", {
  ...shared,
  description:
    "Start an independent read-only review of this thread's design or local changes. No commit, push or PR is needed. Give the task intent and choose the reviewer model explicitly. Returns a review id immediately; use read_review for the result. A failed or cancelled review is never approval. Review does not edit files.",
  parameters: Schema.Struct({
    requestId: LocalReviewStartInput.fields.requestId,
    target: LocalReviewStartInput.fields.target,
    intent: LocalReviewStartInput.fields.intent,
    modelSelection: LocalReviewStartInput.fields.modelSelection,
    previousReviewId: LocalReviewStartInput.fields.previousReviewId,
    repository: LocalReviewStartInput.fields.repository,
  }),
}).annotate(Tool.Destructive, false);
const ReadReview = Tool.make("read_review", {
  ...shared,
  description:
    "Read this thread's local review, its fixed version, verdict and findings. Completed approve applies only to that version; failed, cancelled or pending is not approval.",
  parameters: Schema.Struct({ reviewId: LocalReviewRef.fields.reviewId }),
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false);
const CancelReview = Tool.make("cancel_review", {
  ...shared,
  description:
    "Cancel this thread's pending local review. Keeps its record; late model results cannot approve it.",
  parameters: Schema.Struct({ reviewId: LocalReviewRef.fields.reviewId }),
}).annotate(Tool.Destructive, false);
const RequestFix = Tool.make("request_review_fix", {
  ...shared,
  description:
    "Queue this thread's persisted review findings for its original coding agent to fix. Use only when the user authorized fixes. Refuses changes made since review and never commits, pushes or creates a PR. Repeating this call keeps the same fix request.",
  parameters: Schema.Struct({ reviewId: LocalReviewRef.fields.reviewId }),
}).annotate(Tool.Destructive, false);
const UpdateFinding = Tool.make("update_review_finding", {
  ...shared,
  description:
    "Mark a finding in this thread's local review addressed after fixing it, or dismissed only when the user requested dismissal. Give the persisted finding id and a reason. Addressed means awaiting independent verification, not resolved.",
  parameters: Schema.Struct({
    reviewId: LocalReviewRef.fields.reviewId,
    findingId: LocalReviewFindingUpdateInput.fields.findingId,
    state: LocalReviewFindingUpdateInput.fields.state,
    reason: LocalReviewFindingUpdateInput.fields.reason,
  }),
}).annotate(Tool.Destructive, false);
export const ReviewToolkit = Toolkit.make(
  RequestReview.annotate(McpSchema.EnabledWhen, Invocation.hiddenFromOutsideClients),
  ReadReview.annotate(McpSchema.EnabledWhen, Invocation.hiddenFromOutsideClients),
  CancelReview.annotate(McpSchema.EnabledWhen, Invocation.hiddenFromOutsideClients),
  RequestFix.annotate(McpSchema.EnabledWhen, Invocation.hiddenFromOutsideClients),
  UpdateFinding.annotate(McpSchema.EnabledWhen, Invocation.hiddenFromOutsideClients),
);
