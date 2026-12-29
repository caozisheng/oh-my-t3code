import {
  hasUnseenCompletion,
  resolveThreadListRowStatus,
} from "@t3tools/client-runtime/state/thread-status";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { threadIssueKeyOf, type IssueSummary } from "@t3tools/contracts/issue";
import { useGT } from "gt-react";
import { SquarePenIcon, ArchiveIcon, BookmarkIcon } from "lucide-react";
import { useQuietThreadShells } from "~/state/entities";
import { issueEnvironment } from "~/state/issues";
import { useEnvironmentQueryData } from "~/state/query";
import { cn } from "~/lib/utils";
import { resolveThreadStatusPresentation } from "../sidebar/SidebarThreadRow";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Button } from "../ui/button";
import { Empty, EmptyHeader, EmptyTitle, EmptyMedia } from "../ui/empty";
import { type TrackedIssue, trackingKey, type TrackingStage } from "./issueTracking";
import { IssueTrackingButton } from "./IssueTrackingButton";
import { IssueStateGlyph, issueTrackerPresentation } from "./issuePresentation";
import { useDispatchIssue } from "./useDispatchIssue";
import { issuePanelReference } from "./useIssueIntentPrefetch";
import type { IssueRowTarget } from "./IssueRow";

export function TrackedIssueList({
  items,
  stage,
  labels,
  query,
  selected,
  onSelect,
  summaries,
  summaryEnabled,
}: {
  items: readonly TrackedIssue[];
  stage: TrackingStage;
  labels: ReadonlyMap<EnvironmentId, string>;
  query: string;
  selected: string | null;
  onSelect: (issue: IssueRowTarget) => void;
  summaries: ReadonlyMap<string, IssueSummary>;
  summaryEnabled: ReadonlySet<EnvironmentId>;
}) {
  const gt = useGT();
  const threads = useQuietThreadShells();
  const links = new Map<string, (typeof threads)[number]>();
  for (const thread of threads) {
    for (const link of thread.issues ?? []) {
      const id = threadIssueKeyOf(link);
      const previous = links.get(id);
      if (!previous || previous.updatedAt < thread.updatedAt) links.set(id, thread);
    }
  }
  const search = query.trim().toLowerCase();
  const rows = items.filter(
    (item) =>
      item.stage === stage &&
      (!search ||
        [
          item.scope,
          item.displayKey,
          item.url,
          item.title,
          summaries.get(trackingKey(item))?.title,
          labels.get(item.environmentId),
        ].some((field) => field?.toLowerCase().includes(search))),
  );
  if (!rows.length)
    return (
      <Empty>
        <EmptyHeader>
          <EmptyMedia>{stage === "tracking" ? <BookmarkIcon /> : <ArchiveIcon />}</EmptyMedia>
          <EmptyTitle>
            {search
              ? gt`No matching issues`
              : stage === "tracking"
                ? gt`No issues tracked yet`
                : gt`No archived issues`}
          </EmptyTitle>
        </EmptyHeader>
      </Empty>
    );
  return (
    <div className="divide-y">
      {rows.map((item) => {
        const id = trackingKey(item);
        const thread = links.get(threadIssueKeyOf(item));
        const status =
          thread &&
          resolveThreadStatusPresentation(gt, {
            status: resolveThreadListRowStatus(thread),
            goal: thread.goal?.status === "active",
            woke: false,
            unread: hasUnseenCompletion(thread),
          });
        return (
          <TrackedRow
            key={id}
            issue={item}
            summary={summaries.get(id)}
            readSummary={summaryEnabled.has(item.environmentId)}
            environmentLabel={labels.get(item.environmentId)}
            status={thread ? (status?.label ?? gt`Linked threads`) : null}
            selected={selected === id}
            onSelect={onSelect}
          />
        );
      })}
    </div>
  );
}

function TrackedRow({
  issue,
  summary,
  readSummary,
  environmentLabel,
  selected,
  status,
  onSelect,
}: {
  issue: TrackedIssue;
  summary: IssueSummary | undefined;
  readSummary: boolean;
  environmentLabel: string | undefined;
  selected: boolean;
  status: string | null;
  onSelect: (issue: IssueRowTarget) => void;
}) {
  const gt = useGT();
  const dispatch = useDispatchIssue(issue.environmentId);
  const remote = useEnvironmentQueryData(
    !summary && readSummary && issue.tracker === "gitlab"
      ? issueEnvironment.summary({
          environmentId: issue.environmentId,
          input: issuePanelReference(issue),
        })
      : null,
  );
  const current = summary ?? remote;
  const { Icon } = issueTrackerPresentation(issue.tracker);
  const state = current?.state ?? issue.state;
  const entry = { ...issue, state, title: current?.title ?? issue.title };
  return (
    <div className="py-1">
      <div
        className={cn(
          "flex items-center gap-1 rounded-md pr-1",
          selected ? "bg-accent" : "hover:bg-accent/60",
        )}
      >
        <button
          type="button"
          className="flex min-w-0 flex-1 items-center gap-2 rounded-md px-2 py-2 text-left"
          aria-current={selected || undefined}
          onClick={() => onSelect(entry)}
        >
          {state ? (
            <IssueStateGlyph state={state} />
          ) : (
            <Icon aria-hidden className="size-4 shrink-0" />
          )}
          <span className="flex min-w-0 flex-1 flex-col gap-1">
            <span className="flex min-w-0 items-baseline gap-1.5 text-sm">
              <span className="truncate font-medium">{entry.title}</span>
              <span className="shrink-0 text-xs text-muted-foreground">{issue.displayKey}</span>
            </span>
            <span className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
              {state && <Icon aria-hidden className="size-3.5 shrink-0" />}
              <span className="truncate" dir="auto">
                {issue.scope}
              </span>
              <span className="truncate">{environmentLabel}</span>
              {status && <span className="shrink-0">{status}</span>}
            </span>
          </span>
        </button>
        {dispatch && (
          <SharedTooltipTrigger
            label={gt`Dispatch task`}
            render={
              <Button
                aria-label={gt`Dispatch task`}
                size="icon-xs"
                variant="ghost"
                onClick={() => void dispatch(entry)}
              />
            }
          >
            <SquarePenIcon aria-hidden className="size-3.5" />
          </SharedTooltipTrigger>
        )}
        <IssueTrackingButton stage={issue.stage} issue={entry} />
      </div>
    </div>
  );
}
