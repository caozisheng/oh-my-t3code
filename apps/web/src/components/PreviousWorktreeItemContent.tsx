import { HistoryIcon } from "lucide-react";

import { previousWorktreeName, type PreviousWorktreeSeed } from "./BranchToolbar.logic";
import { SharedTooltipTrigger } from "./ui/shared-tooltip";
import { MiddleTruncate } from "./ui/middle-truncate";

export function PreviousWorktreeItemContent({ worktree }: { worktree: PreviousWorktreeSeed }) {
  return (
    <SharedTooltipTrigger
      render={<span className="flex min-w-0 items-center gap-1.5" />}
      label={<bdi dir="ltr">{worktree.worktreePath}</bdi>}
    >
      <HistoryIcon className="size-3 shrink-0" />
      <MiddleTruncate value={previousWorktreeName(worktree)} showTitle={false} />
    </SharedTooltipTrigger>
  );
}
