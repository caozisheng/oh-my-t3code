import { useAtomValue } from "@effect/atom-react";
import { resolveLocalReviewActivity } from "@t3tools/client-runtime/local-review-activity";
import { AuthFilesystemReadScope } from "@t3tools/contracts/auth";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useGT } from "gt-react";
import { CircleCheckIcon, CircleXIcon, Clock3Icon, ScanLineIcon, WrenchIcon } from "lucide-react";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { useRightPanelStore } from "../../rightPanelStore";
import {
  useQuietThreadProjection,
  useQuietThreadShell,
  useThreadError,
  useThreadStatus,
} from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import { localReviewExpandedAtom, reviewEnvironment } from "../../state/review";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { ThreadDetailsControl } from "./ThreadDetailsControl";
import { ThreadDetailsSection } from "./ThreadDetailsSection";
import { THREAD_DETAILS_PANEL_ICON_CLASS } from "./threadDetailsPanelStyles";

export function ThreadDetailsLocalReview({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  const gt = useGT();
  const canRead = useEnvironmentScope(threadRef.environmentId, AuthFilesystemReadScope);
  const thread = useQuietThreadShell(threadRef);
  const projection = useQuietThreadProjection(canRead ? threadRef : null);
  const threadStatus = useThreadStatus(canRead ? threadRef : null);
  const threadError = useThreadError(canRead ? threadRef : null);
  const config = useAtomValue(serverEnvironment.configValueAtom(threadRef.environmentId));
  const defaults = config?.settings;
  const inherited =
    (thread ? defaults?.projectSettingsOverrides[thread.projectId]?.localReview : undefined) ??
    defaults?.localReview;
  const reviews = useEnvironmentQuery(
    canRead
      ? reviewEnvironment.localReviews({
          environmentId: threadRef.environmentId,
          input: { threadId: threadRef.threadId },
        })
      : null,
  );
  const policy = useEnvironmentQuery(
    canRead
      ? reviewEnvironment.reviewPolicy({
          environmentId: threadRef.environmentId,
          input: {
            threadId: threadRef.threadId,
            revision: `${inherited?.automatic}:${inherited?.autoFix}:${inherited?.maxFixRounds}`,
          },
        })
      : null,
  );
  const review = reviews.data?.find((entry) => entry.kind === "changes") ?? null;
  const activity = resolveLocalReviewActivity({
    review,
    policy: policy.data ?? inherited ?? null,
    runs: projection?.projection.runs ?? [],
    runsSynchronized: threadStatus === "live" && threadError === null,
  });
  if (!canRead || (!activity && !reviews.error && !policy.error)) return null;
  const disconnected =
    thread?.connectionPhase !== undefined && thread.connectionPhase !== "connected";
  const failed = Boolean(reviews.error || policy.error);
  const label =
    disconnected || activity === "unavailable"
      ? gt`Status unavailable`
      : failed
        ? gt`Review status unavailable`
        : activity === "reviewing"
          ? gt`Reviewing…`
          : activity === "waiting_fix"
            ? gt`Waiting to fix findings`
            : activity === "fixing"
              ? gt`Fixing findings`
              : activity === "waiting_review"
                ? gt`Waiting for review`
                : activity === "approved"
                  ? gt`Approved version`
                  : activity === "changes_requested"
                    ? gt`Findings need attention`
                    : activity === "fix_failed"
                      ? gt`Fix failed`
                      : activity === "fix_cancelled"
                        ? gt`Fix cancelled`
                        : activity === "cancelled"
                          ? gt`Review cancelled`
                          : gt`Review failed`;
  const Icon =
    activity === "fixing"
      ? WrenchIcon
      : activity === "reviewing"
        ? ScanLineIcon
        : activity === "approved"
          ? CircleCheckIcon
          : activity === "failed" || activity === "fix_failed"
            ? CircleXIcon
            : Clock3Icon;
  return (
    <ThreadDetailsSection
      headingId="thread-details-review-heading"
      title={gt`AI review`}
      separated={false}
    >
      <div role="status" aria-live="polite" data-review-activity={activity}>
        <ThreadDetailsControl
          title={review?.summary || label}
          tone={activity === "failed" || activity === "fix_failed" ? "destructive" : "default"}
          onClick={() => {
            appAtomRegistry.set(
              localReviewExpandedAtom(`${threadRef.environmentId}:${threadRef.threadId}:changes`),
              true,
            );
            useRightPanelStore.getState().open(threadRef, "diff");
          }}
        >
          <Icon className={THREAD_DETAILS_PANEL_ICON_CLASS} aria-hidden />
          <span className="min-w-0 truncate">{label}</span>
        </ThreadDetailsControl>
      </div>
    </ThreadDetailsSection>
  );
}
