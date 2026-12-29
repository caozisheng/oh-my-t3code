import type { EnvironmentIssueEntry } from "@t3tools/client-runtime/issue-list";
import { formatCount } from "@t3tools/shared/usageFormat";
import { MessageSquareIcon } from "lucide-react";
import { IssueTrackingButton } from "./IssueTrackingButton";
import { setIssueTracking, type TrackingStage } from "./issueTracking";
import { memo } from "react";
import { useGT } from "gt-react";
import { contextMenuSourceOf } from "~/contextMenuSource";
import { readLocalApi } from "~/localApi";
import { useDispatchIssue } from "./useDispatchIssue";

import { useFormattingLocale } from "~/i18n/I18nProvider";
import { cn } from "~/lib/utils";

import {
  PULL_REQUEST_PAGE_ROW_CLASS,
  PULL_REQUEST_ROW_CLASS,
  PULL_REQUEST_ROW_NUMBER_CLASS,
  PullRequestRowAuthor,
  PullRequestRowLines,
} from "../pullRequest/PullRequestListRow";
import {
  PullRequestLabelChip,
  PullRequestActorAvatar,
} from "../pullRequest/pullRequestPresentation";
import { IssueStateGlyph, issueTrackerPresentation } from "./issuePresentation";

export type IssueRowTarget = Pick<
  EnvironmentIssueEntry,
  "environmentId" | "projectId" | "tracker" | "host" | "scope" | "key" | "url"
>;

/** The page row in the pull-request list's shape: state glyph, then key and title over meta. */
function IssueRowImpl({
  entry,
  selected,
  stage,
  showScope,
  showTracker,
  environmentLabel,
  onSelect,
  onIntent,
}: {
  entry: EnvironmentIssueEntry;
  selected: boolean;
  stage: TrackingStage | undefined;
  /** Only when the list spans more than one scope, where the key alone is ambiguous. */
  showScope: boolean;
  /** Only when the list spans more than one tracker or host. */
  showTracker: boolean;
  /** Names the server this row was read from, where the list spans more than one. */
  environmentLabel?: string | undefined;
  onSelect: (entry: IssueRowTarget) => void;
  onIntent?: (entry: IssueRowTarget | null) => void;
}) {
  const locale = useFormattingLocale();
  const gt = useGT();
  const dispatchIssue = useDispatchIssue(entry.environmentId);
  const tracker = issueTrackerPresentation(entry.tracker);
  return (
    <div
      className={cn(
        "group/issue flex items-center rounded-md [content-visibility:auto] [contain-intrinsic-block-size:56.5px]",
        // The browser anchors scrolling on the selected row; a write that moves it to the top
        // would drag the list there with it.
        selected
          ? "bg-accent [overflow-anchor:none] forced-colors:outline-2 forced-colors:outline-solid forced-colors:-outline-offset-2"
          : "hover:bg-accent/60",
      )}
    >
      <button
        type="button"
        aria-current={selected ? "true" : undefined}
        onClick={() => onSelect(entry)}
        onContextMenu={(event) => {
          const api = readLocalApi();
          if (!api) return;
          event.preventDefault();
          event.stopPropagation();
          void api.contextMenu
            .show(
              [
                ...(dispatchIssue ? [{ id: "dispatch", label: gt`Dispatch task` }] : []),
                {
                  id: "track",
                  label:
                    stage === "archived"
                      ? gt`Resume tracking`
                      : stage === "tracking"
                        ? gt`Archive issue`
                        : gt`Track issue`,
                },
                ...(stage ? [{ id: "remove", label: gt`Stop tracking` }] : []),
                { id: "open", label: gt`Open issue` },
              ],
              { x: event.clientX, y: event.clientY },
              contextMenuSourceOf(event),
            )
            .then((choice) => {
              if (choice === "dispatch") void dispatchIssue?.(entry);
              if (choice === "track")
                setIssueTracking(entry, stage === "tracking" ? "archived" : "tracking");
              if (choice === "remove") setIssueTracking(entry, null);
              if (choice === "open") onSelect(entry);
            });
        }}
        onPointerEnter={() => onIntent?.(entry)}
        onPointerLeave={(event) => {
          if (event.currentTarget !== document.activeElement) onIntent?.(null);
        }}
        onFocus={() => onIntent?.(entry)}
        onBlur={(event) => {
          if (!event.currentTarget.matches(":hover")) onIntent?.(null);
        }}
        className={cn(
          PULL_REQUEST_ROW_CLASS,
          PULL_REQUEST_PAGE_ROW_CLASS,
          "@container/issue-row-meta",
        )}
      >
        <IssueStateGlyph state={entry.state} />
        <PullRequestRowLines
          number={<span className={PULL_REQUEST_ROW_NUMBER_CLASS}>{entry.displayKey}</span>}
          title={entry.title}
          status={
            <>
              {entry.assignees.length > 0 ? (
                <span className="flex items-center -space-x-1">
                  {entry.assignees.slice(0, 3).map((assignee) => (
                    <PullRequestActorAvatar
                      key={assignee.login}
                      actor={assignee}
                      className="ring-1 ring-background"
                    />
                  ))}
                </span>
              ) : null}
              {entry.commentCount > 0 ? (
                <span className="inline-flex items-center gap-0.5 tabular-nums">
                  <MessageSquareIcon aria-hidden className="size-3" />
                  {formatCount(entry.commentCount, locale)}
                </span>
              ) : null}
            </>
          }
          meta={
            <>
              <PullRequestRowAuthor actor={entry.author} />
              {showTracker ? (
                <span className="inline-flex shrink-0 items-center gap-1">
                  <tracker.Icon aria-hidden className="size-3" />
                  <span className="sr-only">{tracker.providerName}</span>
                </span>
              ) : null}
              {showScope ? <span className="truncate">{entry.scope}</span> : null}
              {environmentLabel ? (
                <span dir="auto" className="truncate">
                  {environmentLabel}
                </span>
              ) : null}
              {entry.labels.length > 0 ? (
                <span className="hidden min-w-0 items-center gap-1 @xl/issue-row-meta:flex">
                  {entry.labels.slice(0, 3).map((label, index) => (
                    <PullRequestLabelChip key={label.name} label={label}>
                      {index === 2 && entry.labels.length > 3 ? (
                        <span className="shrink-0">+{entry.labels.length - 3}</span>
                      ) : null}
                    </PullRequestLabelChip>
                  ))}
                </span>
              ) : null}
            </>
          }
          updatedAt={entry.updatedAt}
          layout="page"
        />
      </button>
      <div
        className={cn(
          "mr-1",
          !stage &&
            "[@media(hover:hover)]:opacity-0 group-hover/issue:opacity-100 group-focus-within/issue:opacity-100",
        )}
      >
        <IssueTrackingButton stage={stage} issue={entry} />
      </div>
    </div>
  );
}

export const IssueRow = memo(IssueRowImpl);
