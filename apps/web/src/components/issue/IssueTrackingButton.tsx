import { useGT } from "gt-react";
import { ArchiveIcon, BookmarkIcon, ArchiveRestoreIcon, BookmarkMinusIcon } from "lucide-react";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import {
  setIssueTracking,
  trackingKey,
  useTrackedIssues,
  type TrackedIssue,
  type TrackingStage,
} from "./issueTracking";

type Reference = Omit<TrackedIssue, "stage">;

export function DetailTrackingButton({ issue }: { issue: Reference }) {
  const items = useTrackedIssues();
  return (
    <IssueTrackingButton
      issue={issue}
      stage={items.find((item) => trackingKey(item) === trackingKey(issue))?.stage}
    />
  );
}

export function IssueTrackingButton({
  issue,
  stage,
}: {
  issue: Reference;
  stage: TrackingStage | undefined;
}) {
  const gt = useGT();
  const archived = stage === "archived";
  if (!stage)
    return (
      <SharedTooltipTrigger
        label={gt`Track issue`}
        render={
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label={gt`Track issue`}
            onClick={() => setIssueTracking(issue, "tracking")}
          />
        }
      >
        <BookmarkIcon aria-hidden className="size-3.5" />
      </SharedTooltipTrigger>
    );
  const label = archived
    ? gt({ context: "issue tracking" })`Archived`
    : gt({ context: "issue tracking" })`Tracking`;
  return (
    <Menu>
      <MenuTrigger render={<Button variant="ghost" size="icon-xs" aria-label={label} />}>
        {archived ? (
          <ArchiveIcon aria-hidden className="size-3.5" />
        ) : (
          <BookmarkIcon aria-hidden className="size-3.5 fill-current text-primary" />
        )}
      </MenuTrigger>
      <MenuPopup align="end">
        <MenuItem onClick={() => setIssueTracking(issue, archived ? "tracking" : "archived")}>
          {archived ? <ArchiveRestoreIcon aria-hidden /> : <ArchiveIcon aria-hidden />}
          {archived ? gt`Resume tracking` : gt`Archive issue`}
        </MenuItem>
        <MenuItem onClick={() => setIssueTracking(issue, null)}>
          <BookmarkMinusIcon aria-hidden />
          {gt`Stop tracking`}
        </MenuItem>
      </MenuPopup>
    </Menu>
  );
}
