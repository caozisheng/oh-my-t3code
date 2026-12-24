import { useAtom, useAtomValue } from "@effect/atom-react";
import { localReviewErrorMessage } from "@t3tools/client-runtime/errors";
import { parseLocalReviewExcludedPaths } from "@t3tools/client-runtime/local-review-scope";
import {
  atomCommandFailureMessage,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { AuthFilesystemReadScope } from "@t3tools/contracts/auth";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import type { LocalReviewTarget } from "@t3tools/contracts/localReview";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { T, useGT, useMessages } from "gt-react";
import { localReviewFailureMessages } from "@t3tools/shared/localReviewCopy";
import {
  localReviewDiagnosticsCopy,
  localReviewScopeCopy,
} from "@t3tools/shared/localReviewDiagnosticsCopy";
import * as Equal from "effect/Equal";
import {
  resolveLocalReviewModelSelection,
  resolveModelPreferences,
} from "@t3tools/shared/serverSettings";
import { useQuietThreadShell } from "../../state/entities";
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
import { Alert, AlertDescription, AlertTitle } from "../ui/alert";
import {
  CircleCheckIcon,
  CircleXIcon,
  Clock3Icon,
  ScanLineIcon,
  ShieldAlertIcon,
} from "lucide-react";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { useClientSettings } from "../../hooks/useSettings";
import { formatDateTimeTimestamp } from "../../timestampFormat";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { randomUUID } from "../../lib/utils";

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
  const [selection, setSelection] = useState<{
    context: string;
    inherited: ModelSelection;
    value: ModelSelection;
  } | null>(null);
  const [instructions, setInstructions] = useState(intent);
  const [baseRef, setBaseRef] = useState("");
  const [excludedPaths, setExcludedPaths] = useState("");
  const [source, setSource] = useState<"working-tree" | "branch-range" | "thread" | "commit">(
    "thread",
  );
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);
  const config = useAtomValue(serverEnvironment.configValueAtom(threadRef.environmentId));
  const canStart = useAtomValue(
    reviewEnvironment.startReview.permissionAtom(threadRef.environmentId),
  );
  const canRead = useEnvironmentScope(threadRef.environmentId, AuthFilesystemReadScope);
  const start = useAtomCommand(reviewEnvironment.startReview);
  const cancel = useAtomCommand(reviewEnvironment.cancelReview);
  const update = useAtomCommand(reviewEnvironment.updateReviewFinding);
  const fix = useAtomCommand(reviewEnvironment.requestReviewFix);
  const [dismissReason, setDismissReason] = useState("");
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
  const thread = useQuietThreadShell(threadRef);
  const settings = config
    ? resolveProjectSettings(config.settings, projectId ?? thread?.projectId ?? null).settings
    : undefined;
  const clientSettings = useClientSettings((value) => value);
  const timestampFormat = clientSettings.timestampFormat;
  const mergedSettings = {
    ...clientSettings,
    ...(settings ?? DEFAULT_SERVER_SETTINGS),
    ...resolveModelPreferences(settings ?? DEFAULT_SERVER_SETTINGS, clientSettings),
  };
  const inherited = settings ? resolveLocalReviewModelSelection(settings) : null;
  const selectionContext = `${threadRef.environmentId}:${threadRef.threadId}:${design ? "design" : "changes"}`;
  const hasOverride =
    selection?.context === selectionContext && Equal.equals(selection.inherited, inherited);
  if (selection && !hasOverride) setSelection(null);
  const reviewHistory =
    runs.data?.filter((entry) => entry.kind === (design ? "design" : "changes")) ?? [];
  const outstanding =
    details.data?.findings.filter(
      (finding) => finding.state === "open" || finding.state === "addressed",
    ) ?? [];
  const bugs = outstanding.filter((finding) => finding.severity === "bug").length;
  const risks = outstanding.filter((finding) => finding.severity === "risk").length;
  const debt = outstanding.filter((finding) => finding.severity === "debt").length;
  const StatusIcon =
    latest?.status === "queued"
      ? Clock3Icon
      : latest?.status === "running"
        ? ScanLineIcon
        : latest?.status === "failed" || latest?.status === "cancelled"
          ? CircleXIcon
          : latest?.verdict === "approve"
            ? CircleCheckIcon
            : ShieldAlertIcon;
  const outdated =
    details.data?.current === false ||
    (design !== undefined &&
      details.data?.target.kind === "design" &&
      details.data.target.text !== design);
  const selected = hasOverride ? selection.value : inherited;
  const entries =
    config && settings ? providerInstanceEntriesFor(config.providers, settings, projectId) : [];
  const models =
    config && settings && selected
      ? getTextGenerationModelOptionsByInstance(
          mergedSettings,
          config.providers,
          selected.instanceId,
          selected.model,
        )
      : new Map();
  const running =
    runs.data?.some((run) => run.status === "queued" || run.status === "running") ?? false;
  const submit = async (target?: LocalReviewTarget) => {
    if (!selected || busy || !instructions.trim()) return;
    setStartError(null);
    setBusy(true);
    const result = await start({
      environmentId: threadRef.environmentId,
      input: {
        threadId: threadRef.threadId,
        requestId: randomUUID(),
        modelSelection: selected,
        intent: instructions,
        ...(target && details.data?.repository
          ? { repository: details.data.repository }
          : !design && source !== "thread" && repository
            ? { repository }
            : {}),
        ...(target && details.data ? { previousReviewId: details.data.id } : {}),
        target: design
          ? { kind: "design", text: design }
          : (target ?? {
              kind: "changes",
              sourceKind: source,
              excludePaths: parseLocalReviewExcludedPaths(excludedPaths),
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
    else
      setStartError(
        localReviewErrorMessage(squashAtomCommandFailure(result), m) ??
          atomCommandFailureMessage(result, m),
      );
  };
  const reviewForm = (
    <div className="flex flex-col gap-3">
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
          onInstanceModelChange={(instanceId, model) => {
            if (inherited)
              setSelection({
                context: selectionContext,
                inherited,
                value: { instanceId, model },
              });
          }}
        />
      ) : null}
      {hasOverride ? (
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <span>{gt`Model override for this review`}</span>
          <Button
            size="xs"
            variant="ghost"
            onClick={() => setSelection(null)}
          >{gt`Use settings`}</Button>
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">{gt`Using the reviewer from project or environment settings.`}</p>
      )}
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
          <Textarea
            aria-label={gt`Excluded review paths`}
            value={excludedPaths}
            onChange={(event) => setExcludedPaths(event.target.value)}
            placeholder={gt`Optional: paths to exclude, one per line (e.g. .repos)`}
          />
          <p className="text-xs text-muted-foreground">
            <T>
              All changed paths are included unless explicitly excluded. Large ranges use separate
              model calls in batches; approval requires every batch to complete.
            </T>
          </p>
        </div>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button
          size="xs"
          aria-busy={busy}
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
        >
          {busy ? gt`Starting review…` : gt`Start review`}
        </Button>
      </div>
    </div>
  );
  return (
    <section className="max-h-[60%] shrink-0 overflow-y-auto border-b border-border/70 px-3 py-2">
      <Button
        size="xs"
        variant="outline"
        onClick={() => setExpanded(!expanded)}
        aria-expanded={expanded}
      >
        <ScanLineIcon aria-hidden />
        {design ? gt`Review design` : gt`AI review`}
      </Button>
      {expanded ? (
        <div className="mt-3 flex flex-col gap-3">
          {reviewHistory.length > 1 ? (
            <Select
              value={latest?.id ?? null}
              onValueChange={(value) => setSelectedId(value)}
              items={reviewHistory.map((entry) => ({
                value: entry.id,
                label: `${formatDateTimeTimestamp(entry.updatedAt, timestampFormat)} · ${entry.status === "failed" ? gt`Review failed` : entry.status === "cancelled" ? gt`Review cancelled` : entry.status === "queued" ? gt`Queued` : entry.status === "running" ? gt`Reviewing…` : entry.verdict === "approve" ? gt`Approved version` : gt`Changes requested`}`,
              }))}
            >
              <SelectTrigger aria-label={gt`Review history`}>
                <SelectValue />
              </SelectTrigger>
              <SelectPopup>
                {reviewHistory.map((entry) => (
                  <SelectItem key={entry.id} value={entry.id}>
                    {formatDateTimeTimestamp(entry.updatedAt, timestampFormat)} ·{" "}
                    {entry.status === "failed"
                      ? gt`Review failed`
                      : entry.status === "cancelled"
                        ? gt`Review cancelled`
                        : entry.status === "queued"
                          ? gt`Queued`
                          : entry.status === "running"
                            ? gt`Reviewing…`
                            : entry.verdict === "approve"
                              ? gt`Approved version`
                              : gt`Changes requested`}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          ) : null}
          {runs.error || details.error ? (
            <p role="alert" className="text-xs text-destructive">
              {runs.error ?? details.error}
            </p>
          ) : null}
          {startError ? (
            <Alert size="compact" variant="error" role="alert">
              <AlertTitle>{gt`Review failed`}</AlertTitle>
              <AlertDescription>{startError}</AlertDescription>
            </Alert>
          ) : null}
          {latest ? (
            <div className="flex flex-col gap-2 text-xs">
              <Alert
                size="compact"
                variant={
                  latest.status === "failed"
                    ? "error"
                    : latest.status === "completed" && latest.verdict === "approve" && !outdated
                      ? "success"
                      : latest.status === "completed"
                        ? "warning"
                        : "info"
                }
                role="status"
              >
                <StatusIcon aria-hidden />
                <AlertTitle>
                  {latest.status === "queued"
                    ? gt`Queued`
                    : latest.status === "running"
                      ? gt`Reviewing…`
                      : latest.status === "failed"
                        ? gt`Review failed`
                        : latest.status === "cancelled"
                          ? gt`Review cancelled`
                          : latest.verdict === "approve"
                            ? gt`Approved version`
                            : gt`Changes requested`}
                </AlertTitle>
                <AlertDescription>
                  {latest.summary ||
                    (latest.status === "queued" || latest.status === "running"
                      ? gt`Review in progress. Findings will appear when inspection completes.`
                      : latest.status === "cancelled"
                        ? gt`This review was cancelled. No approval was granted.`
                        : latest.status === "failed"
                          ? gt`The review did not complete. No approval was granted.`
                          : null)}
                </AlertDescription>
              </Alert>
              {details.data ? (
                <div
                  className="flex flex-wrap items-center gap-2"
                  aria-label={gt`Outstanding findings`}
                >
                  <Badge variant="error">{gt`Bugs: ${{ count: bugs }}`}</Badge>
                  <Badge variant="warning">{gt`Risks: ${{ count: risks }}`}</Badge>
                  <Badge variant="secondary">{gt`Debt: ${{ count: debt }}`}</Badge>
                </div>
              ) : null}
              {latest.status === "completed" && details.data && outstanding.length === 0 ? (
                <p className="text-muted-foreground">{gt`No outstanding findings.`}</p>
              ) : null}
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
                <Alert size="compact" variant="error">
                  <AlertDescription>
                    {m(localReviewFailureMessages[details.data.failure])}
                    {details.data.diagnostics ? (
                      <div className="mt-2 flex flex-col gap-1 font-mono text-2xs">
                        <p>{gt`Review diagnostics`}</p>
                        {localReviewDiagnosticsCopy(details.data.diagnostics).map((message) => (
                          <p key={typeof message === "string" ? message : message.$_hash}>
                            {m(message)}
                          </p>
                        ))}
                      </div>
                    ) : null}
                  </AlertDescription>
                </Alert>
              ) : null}
              {details.data?.diagnostics?.scope ? (
                <div
                  className="flex flex-col gap-1 rounded-lg border border-border p-3 text-xs"
                  aria-label={gt`Review scope`}
                >
                  {localReviewScopeCopy(details.data.diagnostics.scope).map((message) => (
                    <p key={m(message)}>{m(message)}</p>
                  ))}
                  {details.data.target.kind === "changes" &&
                  details.data.target.excludePaths?.length ? (
                    <p className="break-all">{gt`Excluded paths: ${{ paths: details.data.target.excludePaths.join(", ") }}`}</p>
                  ) : null}
                </div>
              ) : null}
              {details.data ? (
                <p className="text-muted-foreground">{gt`Reviewer model: ${{ model: details.data.modelSelection.model }}`}</p>
              ) : null}
              {details.data?.version ? (
                <p className="break-all text-muted-foreground">{gt`Reviewed version: ${{ version: details.data.version }}`}</p>
              ) : null}
              {details.data?.findings.map((finding) => (
                <article
                  key={finding.id}
                  className="flex flex-col gap-2 rounded-lg border border-border bg-card p-3"
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge
                      variant={
                        finding.severity === "bug"
                          ? "error"
                          : finding.severity === "risk"
                            ? "warning"
                            : "secondary"
                      }
                    >
                      {finding.severity === "bug"
                        ? gt`Bug`
                        : finding.severity === "risk"
                          ? gt`Risk`
                          : gt`Debt`}
                    </Badge>
                    <span className="text-muted-foreground">
                      {finding.state === "open"
                        ? gt`Open`
                        : finding.state === "addressed"
                          ? gt`Awaiting verification`
                          : finding.state === "dismissed"
                            ? gt`Dismissed`
                            : gt`Resolved`}
                    </span>
                  </div>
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
                </article>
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
              {!running && details.data ? (
                <Button
                  size="xs"
                  variant="outline"
                  disabled={!canStart || busy}
                  aria-busy={busy}
                  onClick={() => void submit(details.data?.target)}
                >
                  {busy ? gt`Starting review…` : gt`Review again`}
                </Button>
              ) : null}
            </div>
          ) : null}
          {latest ? (
            <details>
              <summary className="cursor-pointer text-xs font-medium">{gt`Start another review`}</summary>
              <div className="mt-3">{reviewForm}</div>
            </details>
          ) : (
            reviewForm
          )}
        </div>
      ) : null}
    </section>
  );
}
