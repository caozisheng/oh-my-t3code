import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useGT, useMessages } from "gt-react";
import { XIcon } from "lucide-react";
import {
  type ComposerThreadTarget,
  type DraftIssue,
  useComposerDraftStore,
} from "~/composerDraftStore";
import { useRightPanelStore } from "~/rightPanelStore";
import { ISSUE_DISPATCH_PROMPT } from "../issue/issueDispatchPrompt";
import { issueTrackerPresentation } from "../issue/issuePresentation";
import { Button } from "../ui/button";

export function ComposerIssue({
  issue,
  target,
  threadRef,
}: {
  issue: DraftIssue;
  target: ComposerThreadTarget;
  threadRef: ScopedThreadRef;
}) {
  const gt = useGT();
  const m = useMessages();
  const { Icon } = issueTrackerPresentation(issue.tracker);
  return (
    <div className="mb-2 flex w-fit max-w-full items-center gap-1 rounded-lg border bg-muted/40 pr-1">
      <button
        type="button"
        className="flex min-w-0 items-center gap-2 rounded-md px-2.5 py-1.5 text-left hover:bg-accent"
        aria-label={gt`Issue ${{ key: issue.displayKey }}: ${{ title: issue.title }}`}
        onClick={() => useRightPanelStore.getState().openIssue(threadRef, issue)}
      >
        <Icon aria-hidden className="size-5 shrink-0" />
        <span className="min-w-0">
          <span className="block truncate text-muted-foreground text-xs">
            <span className="mr-1.5 font-medium text-foreground">{issue.displayKey}</span>
            {issue.scope}
          </span>
          <span className="block truncate font-medium text-sm">{issue.title}</span>
        </span>
      </button>
      <Button
        type="button"
        size="icon-xs"
        variant="ghost"
        aria-label={gt`Remove issue reference`}
        onClick={() => {
          const store = useComposerDraftStore.getState();
          if (store.getComposerDraft(target)?.prompt === m(ISSUE_DISPATCH_PROMPT)) {
            store.setPrompt(target, "");
          }
          store.setIssue(target, undefined);
        }}
      >
        <XIcon aria-hidden className="size-3.5" />
      </Button>
    </div>
  );
}
