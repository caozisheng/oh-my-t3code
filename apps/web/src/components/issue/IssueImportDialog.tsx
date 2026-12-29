import type { HeldIssuePage } from "@t3tools/client-runtime/issue-list";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/models";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useGT } from "gt-react";
import { useState } from "react";
import { useDebouncedValue } from "~/state/queries";
import { useEnvironmentQuery } from "~/state/query";
import { issueEnvironment } from "~/state/issues";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import {
  Dialog,
  DialogPopup,
  DialogTitle,
  DialogHeader,
  DialogPanel,
  DialogFooter,
  DialogClose,
} from "../ui/dialog";
import { IssueStateGlyph } from "./issuePresentation";
import { setIssueTracking, trackingKey, type TrackedIssue } from "./issueTracking";
import { issueImportTargets } from "./issuesSearch.logic";

export function IssueImportDialog({
  initialUrl,
  pages,
  projects,
  labels,
  items,
  onClose,
  onTrack,
}: {
  initialUrl: string;
  pages: ReadonlyMap<EnvironmentId, HeldIssuePage>;
  projects: readonly EnvironmentProject[];
  labels: ReadonlyMap<EnvironmentId, string>;
  items: readonly TrackedIssue[];
  onClose: () => void;
  onTrack: () => void;
}) {
  const gt = useGT();
  const [value, setValue] = useState(initialUrl);
  const [chosen, setChosen] = useState<EnvironmentId>();
  const url = useDebouncedValue(value.trim(), 300);
  const targets = issueImportTargets(
    url,
    projects,
    [...pages].map(([environmentId, page]) => ({
      environmentId,
      scopes: page.answer.scopes?.length ? page.answer.scopes : page.entries,
    })),
  );
  const target =
    targets.length === 1 ? targets[0] : targets.find((item) => item.environmentId === chosen);
  const preview = useEnvironmentQuery(target ? issueEnvironment.detail(target) : null);
  const issue =
    target &&
    preview.data &&
    url === value.trim() &&
    !preview.error &&
    URL.parse(preview.data.url)?.host === URL.parse(url)?.host
      ? { ...preview.data, environmentId: target.environmentId }
      : null;
  const stage = issue
    ? items.find((item) => trackingKey(item) === trackingKey(issue))?.stage
    : undefined;
  const label =
    stage === "archived"
      ? gt`Resume tracking`
      : stage === "tracking"
        ? gt`Already tracking`
        : gt`Track issue`;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogPopup>
        <DialogHeader>
          <DialogTitle>{gt`Add issue by link`}</DialogTitle>
        </DialogHeader>
        <DialogPanel>
          <Input
            aria-label={gt`Issue URL`}
            placeholder={gt`Paste an issue URL`}
            value={value}
            onChange={(event) => {
              setValue(event.target.value);
              setChosen(undefined);
            }}
          />
          {targets.length > 1 && (
            <div className="flex flex-wrap gap-2">
              {targets.map(({ environmentId }) => (
                <Button
                  key={environmentId}
                  variant={chosen === environmentId ? "default" : "outline"}
                  onClick={() => setChosen(environmentId)}
                >
                  {labels.get(environmentId)}
                </Button>
              ))}
            </div>
          )}
          {issue ? (
            <div className="flex items-start gap-2 rounded-lg border p-3 text-sm">
              <IssueStateGlyph state={issue.state} />
              <div className="min-w-0">
                <div className="truncate text-muted-foreground text-xs">
                  {issue.scope} {issue.displayKey} · {labels.get(issue.environmentId)}
                </div>
                <div className="mt-1 font-medium wrap-anywhere">{issue.title}</div>
              </div>
            </div>
          ) : url && url === value.trim() ? (
            <p className="text-sm text-muted-foreground" role="status">
              {preview.error ??
                (targets.length === 0 || preview.data
                  ? gt`Check the issue link and connect a project on the same host.`
                  : !target
                    ? gt`Choose an environment`
                    : gt`Loading issue…`)}
            </p>
          ) : null}
        </DialogPanel>
        <DialogFooter>
          <DialogClose render={<Button variant="outline" />}>{gt`Cancel`}</DialogClose>
          <Button
            disabled={!issue || stage === "tracking"}
            onClick={() => {
              if (issue) {
                setIssueTracking(issue, "tracking");
                onTrack();
              }
            }}
          >
            {label}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
