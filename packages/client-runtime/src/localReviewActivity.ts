import type { LocalReviewPolicy, LocalReviewSummary } from "@t3tools/contracts/localReview";
import type { OrchestrationV2Run } from "@t3tools/contracts/orchestrationV2";

export function resolveLocalReviewActivity(input: {
  readonly review: Pick<
    LocalReviewSummary,
    "status" | "verdict" | "findingCount" | "fixRunId"
  > | null;
  readonly policy: Pick<LocalReviewPolicy, "automatic" | "autoFix"> | null;
  readonly runs: ReadonlyArray<Pick<OrchestrationV2Run, "id" | "status">>;
  readonly runsSynchronized?: boolean;
}) {
  const { review } = input;
  if (!review) return input.policy?.automatic || input.policy?.autoFix ? "waiting_review" : null;
  if (review.status === "queued" || review.status === "running") return "reviewing";
  if (review.status === "failed") return "failed";
  if (review.status === "cancelled") return "cancelled";
  if (review.fixRunId && input.runsSynchronized === false) return "unavailable";
  const repair = review.fixRunId ? input.runs.find((run) => run.id === review.fixRunId) : undefined;
  if (repair) {
    switch (repair.status) {
      case "queued":
      case "preparing":
        return "waiting_fix";
      case "starting":
      case "running":
      case "waiting":
        return "fixing";
      case "completed":
        return "waiting_review";
      case "failed":
        return "fix_failed";
      case "cancelled":
      case "interrupted":
      case "rolled_back":
        return "fix_cancelled";
    }
  }
  return review.verdict === "approve" && review.findingCount === 0
    ? "approved"
    : "changes_requested";
}
