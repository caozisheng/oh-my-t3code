import { useAtom, useAtomValue } from "@effect/atom-react";
import {
  AuthFilesystemReadScope,
  type LocalReviewTarget,
  type LocalReviewPolicy,
  type ModelSelection,
  type ProjectId,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { T, useGT, useMessages } from "gt-react";
import { localReviewFailureMessages } from "@t3tools/shared/localReviewCopy";
import { useState } from "react";
import { reviewEnvironment, localReviewExpandedAtom } from "../../state/review";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { useEnvironmentQuery } from "../../state/query";
import { useEnvironmentScope } from "../../state/session";
import { providerInstanceEntriesFor } from "../../providerInstances";
import { getTextGenerationModelOptionsByInstance } from "../../modelSelection";
import { ProviderModelPicker } from "../chat/ProviderModelPicker";
import { Button } from "../ui/button";
import { Textarea } from "../ui/textarea";
import { Input } from "../ui/input";
import { Badge } from "../ui/badge";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { randomUUID } from "../../lib/utils";
import { DEFAULT_UNIFIED_SETTINGS } from "@t3tools/contracts/settings";
import { Switch } from "../ui/switch";

export function LocalReviewPanel({
  threadRef,
  projectId,
  intent,
  design,
  repository,
  onSelectFile,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly projectId: ProjectId | null;
  readonly intent: string;
  readonly design?: string;
  readonly repository?: string | undefined;
  readonly onSelectFile?: (path: string, repository?: string) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const [expanded, setExpanded] = useAtom(
    localReviewExpandedAtom(
      `${threadRef.environmentId}:${threadRef.threadId}:${design ? "design" : "changes"}`,
    ),
  );
  const [selection, setSelection] = useState<ModelSelection | null>(null);
  const [instructions, setInstructions] = useState(intent);
  const [baseRef, setBaseRef] = useState("");
  const [source, setSource] = useState<"working-tree" | "branch-range" | "thread" | "commit">(
    "thread",
  );
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const config = useAtomValue(serverEnvironment.configValueAtom(threadRef.environmentId));
  const canStart = useAtomValue(
    reviewEnvironment.startReview.permissionAtom(threadRef.environmentId),
  );
  const canRead = useEnvironmentScope(threadRef.environmentId, AuthFilesystemReadScope);
  const start = useAtomCommand(reviewEnvironment.startReview);
  const cancel = useAtomCommand(reviewEnvironment.cancelReview);
  const update = useAtomCommand(reviewEnvironment.updateReviewFinding);
  const fix = useAtomCommand(reviewEnvironment.requestReviewFix);
  const configure = useAtomCommand(reviewEnvironment.configureReview);
  const [policyRevision, setPolicyRevision] = useState("");
  const [dismissReason, setDismissReason] = useState("");
  const policy = useEnvironmentQuery(
    expanded
      ? reviewEnvironment.reviewPolicy({
          environmentId: threadRef.environmentId,
          input: { threadId: threadRef.threadId, revision: policyRevision },
        })
      : null,
  );
  const runs = useEnvironmentQuery(
    canRead && expanded
      ? reviewEnvironment.localReviews({
          environmentId: threadRef.environmentId,
          input: { threadId: threadRef.threadId },
        })
      : null,
  );
  const latest =
    runs.data?.find((run) => run.id === selectedId) ??
    runs.data?.find((run) => run.kind === (design ? "design" : "changes"));
  const details = useEnvironmentQuery(
    latest
      ? reviewEnvironment.getReview({
          environmentId: threadRef.environmentId,
          input: {
            threadId: threadRef.threadId,
            reviewId: latest.id,
            revision: `${latest.status}:${latest.updatedAt}`,
          },
        })
      : null,
  );
  const settings = config?.settings;
  const outdated =
    details.data?.current === false ||
    (design !== undefined &&
      details.data?.target.kind === "design" &&
      details.data.target.text !== design);
  const selected =
    selection ??
    policy.data?.modelSelection ??
    settings?.localReview.modelSelection ??
    settings?.reviewGuideModelSelection ??
    settings?.sourceControlWriterModelSelection ??
    settings?.textGenerationModelSelection;
  const entries =
    config && settings ? providerInstanceEntriesFor(config.providers, settings, projectId) : [];
  const models =
    config && settings && selected
      ? getTextGenerationModelOptionsByInstance(
          DEFAULT_UNIFIED_SETTINGS,
          config.providers,
          selected.instanceId,
          selected.model,
        )
      : new Map();
  const running =
    runs.data?.some((run) => run.status === "queued" || run.status === "running") ?? false;
  const submit = async (target?: LocalReviewTarget) => {
    if (!selected || busy || !instructions.trim()) return;
    setBusy(true);
    const result = await start({
      environmentId: threadRef.environmentId,
      input: {
        threadId: threadRef.threadId,
        requestId: randomUUID(),
        modelSelection: selected,
        intent: instructions,
        ...(!design && source !== "thread" && repository ? { repository } : {}),
        ...(target && details.data ? { previousReviewId: details.data.id } : {}),
        target: design
          ? { kind: "design", text: design }
          : (target ?? {
              kind: "changes",
              sourceKind: source,
              ...(source === "branch-range"
                ? { baseRef }
                : source === "commit"
                  ? { commitSha: baseRef }
                  : {}),
            }),
      },
    });
    setBusy(false);
    if (result._tag === "Success") setSelectedId(result.value.id);
  };
  const savePolicy = async (change: Partial<LocalReviewPolicy>) => {
    if (!policy.data || !selected) return;
    const result = await configure({
      environmentId: threadRef.environmentId,
      input: {
        threadId: threadRef.threadId,
        policy: { ...policy.data, modelSelection: selected, ...change },
      },
    });
    if (result._tag === "Success") setPolicyRevision(randomUUID());
  };
  return (
    <section className="max-h-[60%] shrink-0 overflow-y-auto border-b border-border/70 px-3 py-2">
      <Button
        size="xs"
        variant="outline"
        onClick={() => setExpanded(!expanded)}
        aria-expanded={expanded}
      >
        {design ? gt`Review design` : gt`AI review`}
      </Button>
      {expanded ? (
        <div className="mt-3 flex flex-col gap-3">
          <p className="text-xs text-muted-foreground">
            <T>Review a fixed local version. No push or pull request is needed.</T>
          </p>
          {selected ? (
            <ProviderModelPicker
              environmentId={threadRef.environmentId}
              activeInstanceId={selected.instanceId}
              model={selected.model}
              lockedProvider={null}
              instanceEntries={entries}
              modelOptionsByInstance={models}
              triggerAriaLabel={gt`Reviewer model`}
              getModelDisabledReason={(instanceId) =>
                config?.providers.find((entry) => entry.instanceId === instanceId)
                  ?.supportsLocalReview === true
                  ? null
                  : gt`This provider cannot review code read-only.`
              }
              onInstanceModelChange={(instanceId, model) => setSelection({ instanceId, model })}
            />
          ) : null}
          <Textarea
            aria-label={gt`Review objective`}
            value={instructions}
            onChange={(event) => setInstructions(event.target.value)}
            placeholder={gt`What should this change accomplish?`}
          />
          {!design ? (
            <div className="flex flex-col gap-2">
              <Select
                items={[
                  { value: "thread", label: gt`Thread changes` },
                  { value: "working-tree", label: gt`Uncommitted changes` },
                  { value: "branch-range", label: gt`Branch changes` },
                  { value: "commit", label: gt`Local commit` },
                ]}
                value={source}
                onValueChange={(value) => {
                  if (
                    value === "working-tree" ||
                    value === "branch-range" ||
                    value === "thread" ||
                    value === "commit"
                  ) {
                    setSource(value);
                    setBaseRef("");
                  }
                }}
              >
                <SelectTrigger aria-label={gt`Review range`}>
                  <SelectValue />
                </SelectTrigger>
                <SelectPopup>
                  <SelectItem value="thread">{gt`Thread changes`}</SelectItem>
                  <SelectItem value="working-tree">{gt`Uncommitted changes`}</SelectItem>
                  <SelectItem value="branch-range">{gt`Branch changes`}</SelectItem>
                  <SelectItem value="commit">{gt`Local commit`}</SelectItem>
                </SelectPopup>
              </Select>
              {source === "branch-range" || source === "commit" ? (
                <Input
                  aria-label={source === "commit" ? gt`Commit SHA` : gt`Base ref`}
                  value={baseRef}
                  onChange={(event) => setBaseRef(event.target.value)}
                  placeholder={gt`Base branch or commit`}
                />
              ) : null}
            </div>
          ) : null}
          <div className="flex flex-wrap gap-2">
            <Button
              size="xs"
              disabled={
                !canStart ||
                busy ||
                running ||
                !selected ||
                !instructions.trim() ||
                (!design && source === "branch-range" && !baseRef.trim()) ||
                (!design && source === "commit" && !/^[0-9a-f]{40,64}$/.test(baseRef))
              }
              onClick={() => void submit()}
            >{gt`Start review`}</Button>
            {latest && (latest.status === "running" || latest.status === "queued") ? (
              <Button
                size="xs"
                variant="outline"
                disabled={!canStart}
                onClick={() =>
                  void cancel({
                    environmentId: threadRef.environmentId,
                    input: { threadId: threadRef.threadId, reviewId: latest.id },
                  })
                }
              >{gt`Cancel review`}</Button>
            ) : null}
          </div>
          {policy.data ? (
            <div className="flex flex-col gap-2 text-xs">
              <label className="flex items-center justify-between gap-3">
                <T>Review after completion</T>
                <Switch
                  checked={policy.data.automatic}
                  disabled={!canStart}
                  onCheckedChange={(automatic) => void savePolicy({ automatic })}
                />
              </label>
              <label className="flex items-center justify-between gap-3">
                <T>Automatically fix findings</T>
                <Switch
                  checked={policy.data.autoFix}
                  disabled={!canStart}
                  onCheckedChange={(autoFix) => void savePolicy({ autoFix })}
                />
              </label>
              <label className="flex items-center justify-between gap-3">
                <T>Maximum fix rounds</T>
                <Input
                  type="number"
                  min={1}
                  max={10}
                  value={policy.data.maxFixRounds}
                  disabled={!canStart}
                  onChange={(event) => {
                    const maxFixRounds = Number(event.target.value);
                    if (Number.isInteger(maxFixRounds) && maxFixRounds >= 1 && maxFixRounds <= 10)
                      void savePolicy({ maxFixRounds });
                  }}
                />
              </label>
            </div>
          ) : null}
          {runs.error || details.error ? (
            <p role="alert" className="text-xs text-destructive">
              {runs.error ?? details.error}
            </p>
          ) : null}
          {latest ? (
            <div className="flex flex-col gap-2 text-xs">
              <Badge variant="secondary">
                {latest.status === "running" || latest.status === "queued"
                  ? gt`Reviewing…`
                  : latest.status === "failed"
                    ? gt`Review failed`
                    : latest.status === "cancelled"
                      ? gt`Review cancelled`
                      : latest.verdict === "approve"
                        ? gt`Approved version`
                        : gt`Changes requested`}
              </Badge>
              <p>{latest.summary}</p>
              {outdated ? (
                <p
                  role="status"
                  className="text-muted-foreground"
                >{gt`Changes were made after this review. Review the new version before relying on this approval.`}</p>
              ) : null}
              <Button
                variant="ghost"
                size="xs"
                onClick={details.refresh}
              >{gt`Check version`}</Button>
              {details.data?.failure ? (
                <p role="alert">{m(localReviewFailureMessages[details.data.failure])}</p>
              ) : null}
              {details.data?.version ? (
                <p className="break-all text-muted-foreground">{gt`Reviewed version: ${{ version: details.data.version }}`}</p>
              ) : null}
              {details.data?.findings.map((finding) => (
                <div key={finding.id} className="rounded-lg border border-border p-2">
                  {finding.path && onSelectFile ? (
                    <Button
                      variant="ghost"
                      size="xs"
                      onClick={() => onSelectFile(finding.path!, finding.repository)}
                    >
                      {finding.repository ? `${finding.repository} / ` : ""}
                      {finding.path}
                      {finding.startLine ? `:${finding.startLine}` : ""}
                    </Button>
                  ) : (
                    <p className="font-medium">
                      {finding.repository ? `${finding.repository} / ` : ""}
                      {finding.path}
                      {finding.startLine ? `:${finding.startLine}` : ""}
                    </p>
                  )}
                  <p className="whitespace-pre-wrap">{finding.body}</p>
                  <p className="mt-1 text-muted-foreground">
                    {finding.state === "open"
                      ? gt`Open`
                      : finding.state === "addressed"
                        ? gt`Awaiting verification`
                        : finding.state === "dismissed"
                          ? gt`Dismissed`
                          : gt`Resolved`}
                  </p>
                  {finding.state === "open" && canStart ? (
                    <Button
                      variant="ghost"
                      size="xs"
                      onClick={() =>
                        void update({
                          environmentId: threadRef.environmentId,
                          input: {
                            threadId: threadRef.threadId,
                            reviewId: latest.id,
                            findingId: finding.id,
                            state: "addressed",
                            reason: "Marked addressed by user; requires re-review.",
                          },
                        })
                      }
                    >{gt`Mark addressed`}</Button>
                  ) : null}
                  {(finding.state === "open" || finding.state === "addressed") && canStart ? (
                    <Button
                      variant="ghost"
                      size="xs"
                      disabled={!dismissReason.trim()}
                      onClick={() =>
                        void update({
                          environmentId: threadRef.environmentId,
                          input: {
                            threadId: threadRef.threadId,
                            reviewId: latest.id,
                            findingId: finding.id,
                            state: "dismissed",
                            reason: dismissReason,
                          },
                        })
                      }
                    >{gt`Dismiss with reason`}</Button>
                  ) : null}
                </div>
              ))}
              {details.data?.findings.length ? (
                <Input
                  aria-label={gt`Dismissal reason`}
                  value={dismissReason}
                  onChange={(event) => setDismissReason(event.target.value)}
                  placeholder={gt`Explain why a finding should be dismissed`}
                />
              ) : null}
              {!running && latest.verdict === "request_changes" ? (
                <Button
                  size="xs"
                  disabled={!canStart || outdated || Boolean(details.data?.fixRunId)}
                  onClick={() =>
                    void fix({
                      environmentId: threadRef.environmentId,
                      input: { threadId: threadRef.threadId, reviewId: latest.id },
                    })
                  }
                >
                  {details.data?.fixRunId ? gt`Fix queued` : gt`Fix findings`}
                </Button>
              ) : null}
              {!running && details.data ? (
                <Button
                  size="xs"
                  variant="outline"
                  disabled={!canStart || busy}
                  onClick={() => void submit(details.data?.target)}
                >{gt`Review again`}</Button>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
