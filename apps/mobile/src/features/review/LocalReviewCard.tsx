import { useAtomValue } from "@effect/atom-react";
import { localReviewErrorMessage } from "@t3tools/client-runtime/errors";
import { parseLocalReviewExcludedPaths } from "@t3tools/client-runtime/local-review-scope";
import {
  atomCommandFailureMessage,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { AuthFilesystemReadScope } from "@t3tools/contracts/auth";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import * as Equal from "effect/Equal";
import { resolveLocalReviewModelSelection } from "@t3tools/shared/serverSettings";
import { useState } from "react";
import { View } from "react-native";
import { LocalReviewModelPicker } from "./LocalReviewModelPicker";
import { T, useGT, useMessages } from "gt-react-native";
import { localReviewFailureMessages } from "@t3tools/shared/localReviewCopy";
import {
  localReviewDiagnosticsCopy,
  localReviewScopeCopy,
} from "@t3tools/shared/localReviewDiagnosticsCopy";
import { AppText as Text, AppTextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { reviewEnvironment } from "../../state/review";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { useEnvironmentQuery } from "../../state/query";
import { useEnvironmentScope } from "../../state/session";
import { useQuietThreadShell } from "../../state/entities";
import { uuidv4 } from "../../lib/uuid";
import { useNavigation } from "@react-navigation/native";

export function LocalReviewCard({
  threadRef,
  design,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly design?: string;
}) {
  const gt = useGT();
  const m = useMessages();
  const navigation = useNavigation();
  const [expanded, setExpanded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);
  const [modelOverride, setModelOverride] = useState<{
    context: string;
    inherited: ModelSelection;
    value: ModelSelection;
  } | null>(null);
  const [baseRef, setBaseRef] = useState("");
  const [excludedPaths, setExcludedPaths] = useState("");
  const [source, setSource] = useState<"thread" | "working-tree" | "branch-range" | "commit">(
    "thread",
  );
  const config = useAtomValue(serverEnvironment.configValueAtom(threadRef.environmentId));
  const thread = useQuietThreadShell(threadRef);
  const allowed = useAtomValue(
    reviewEnvironment.startReview.permissionAtom(threadRef.environmentId),
  );
  const canRead = useEnvironmentScope(threadRef.environmentId, AuthFilesystemReadScope);
  const start = useAtomCommand(reviewEnvironment.startReview);
  const cancel = useAtomCommand(reviewEnvironment.cancelReview);
  const fix = useAtomCommand(reviewEnvironment.requestReviewFix);
  const update = useAtomCommand(reviewEnvironment.updateReviewFinding);
  const runs = useEnvironmentQuery(
    expanded && canRead
      ? reviewEnvironment.localReviews({
          environmentId: threadRef.environmentId,
          input: { threadId: threadRef.threadId },
        })
      : null,
  );
  const latest = runs.data?.find((review) => review.kind === (design ? "design" : "changes"));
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
  const settings = config
    ? resolveProjectSettings(config.settings, thread?.projectId ?? null).settings
    : undefined;
  const outstanding =
    details.data?.findings.filter(
      (finding) => finding.state === "open" || finding.state === "addressed",
    ) ?? [];
  const outdated =
    details.data?.current === false ||
    (design !== undefined &&
      details.data?.target.kind === "design" &&
      details.data.target.text !== design);
  const inherited = settings ? resolveLocalReviewModelSelection(settings) : null;
  const selectionContext = `${threadRef.environmentId}:${threadRef.threadId}:${design ? "design" : "changes"}`;
  const hasOverride =
    modelOverride?.context === selectionContext && Equal.equals(modelOverride.inherited, inherited);
  if (modelOverride && !hasOverride) setModelOverride(null);
  const selection = hasOverride ? modelOverride.value : inherited;
  const running = latest?.status === "queued" || latest?.status === "running";
  const submit = async (rereview = false) => {
    if (!selection || !thread || busy) return;
    setStartError(null);
    setBusy(true);
    const result = await start({
      environmentId: threadRef.environmentId,
      input: {
        threadId: threadRef.threadId,
        requestId: uuidv4(),
        intent: thread.title,
        modelSelection: selection,
        ...(rereview && latest ? { previousReviewId: latest.id } : {}),
        target: design
          ? { kind: "design", text: design }
          : rereview && details.data
            ? details.data.target
            : source === "branch-range"
              ? {
                  kind: "changes",
                  sourceKind: source,
                  baseRef,
                  excludePaths: parseLocalReviewExcludedPaths(excludedPaths),
                }
              : source === "commit"
                ? {
                    kind: "changes",
                    sourceKind: source,
                    commitSha: baseRef,
                    excludePaths: parseLocalReviewExcludedPaths(excludedPaths),
                  }
                : {
                    kind: "changes",
                    sourceKind: source,
                    excludePaths: parseLocalReviewExcludedPaths(excludedPaths),
                  },
        ...(rereview && details.data?.repository ? { repository: details.data.repository } : {}),
      },
    });
    setBusy(false);
    if (result._tag === "Failure")
      setStartError(
        localReviewErrorMessage(squashAtomCommandFailure(result), m) ??
          atomCommandFailureMessage(result, m),
      );
  };
  return (
    <View className="gap-2 border-b border-border px-4 py-3">
      <Button
        size="compact"
        tone="secondary"
        label={design ? gt`Review design` : gt`AI review`}
        onPress={() => setExpanded(!expanded)}
      />
      {expanded ? (
        <>
          <Text className="text-xs text-muted-foreground">
            <T>Review a fixed local version. No push or pull request is needed.</T>
          </Text>
          <LocalReviewModelPicker
            environmentId={threadRef.environmentId}
            projectId={thread?.projectId}
            selection={selection}
            disabled={!allowed}
            onSelect={(value) => {
              if (inherited) setModelOverride({ context: selectionContext, inherited, value });
            }}
          />
          {hasOverride ? (
            <Button
              size="compact"
              tone="text"
              label={gt`Use settings`}
              onPress={() => setModelOverride(null)}
            />
          ) : null}
          {!design ? (
            <Button
              size="compact"
              tone="text"
              label={
                source === "thread"
                  ? gt`Thread changes`
                  : source === "working-tree"
                    ? gt`Uncommitted changes`
                    : source === "commit"
                      ? gt`Local commit`
                      : gt`Branch changes`
              }
              onPress={() =>
                Dialog.prompt({
                  title: gt`Review range`,
                  message: gt`Enter thread, working-tree, a base branch, or a full commit SHA.`,
                  initialValue:
                    source === "thread"
                      ? "thread"
                      : source === "working-tree"
                        ? "working-tree"
                        : baseRef,
                  confirmText: gt`Select`,
                  onConfirm: (value) => {
                    const ref = value.trim();
                    setSource(
                      ref === "thread"
                        ? "thread"
                        : ref === "working-tree"
                          ? "working-tree"
                          : /^[0-9a-f]{40,64}$/.test(ref)
                            ? "commit"
                            : "branch-range",
                    );
                    setBaseRef(ref);
                  },
                })
              }
            />
          ) : null}
          {!design ? (
            <>
              <AppTextInput
                accessibilityLabel={gt`Excluded review paths`}
                placeholder={gt`Optional: paths to exclude, one per line (e.g. .repos)`}
                value={excludedPaths}
                onChangeText={setExcludedPaths}
                multiline
                autoCapitalize="none"
                autoCorrect={false}
                editable={allowed && !running && !busy}
              />
              <Text className="text-xs text-muted-foreground">
                <T>
                  All changed paths are included unless explicitly excluded. Large ranges use
                  separate model calls in batches; approval requires every batch to complete.
                </T>
              </Text>
            </>
          ) : null}
          <Button
            size="compact"
            label={busy ? gt`Starting review…` : gt`Start review`}
            loading={busy}
            disabled={!allowed || !selection || running}
            onPress={() => void submit()}
          />
          {startError ? <Text accessibilityRole="alert">{startError}</Text> : null}
          {running && latest ? (
            <Button
              size="compact"
              tone="text"
              label={gt`Cancel review`}
              disabled={!allowed}
              onPress={() =>
                void cancel({
                  environmentId: threadRef.environmentId,
                  input: { threadId: threadRef.threadId, reviewId: latest.id },
                })
              }
            />
          ) : null}
          {latest ? (
            <Text>
              {running
                ? gt`Reviewing…`
                : latest.status === "failed"
                  ? gt`Review failed`
                  : latest.status === "cancelled"
                    ? gt`Review cancelled`
                    : latest.verdict === "approve"
                      ? gt`Approved version`
                      : gt`Changes requested`}
            </Text>
          ) : null}
          {latest?.summary ? <Text>{latest.summary}</Text> : null}
          {details.data ? (
            <View className="gap-1 rounded-lg border border-border bg-card p-3">
              <Text>{gt`Bugs: ${{ count: outstanding.filter((finding) => finding.severity === "bug").length }}`}</Text>
              <Text>{gt`Risks: ${{ count: outstanding.filter((finding) => finding.severity === "risk").length }}`}</Text>
              <Text>{gt`Debt: ${{ count: outstanding.filter((finding) => finding.severity === "debt").length }}`}</Text>
            </View>
          ) : null}
          {latest?.status === "completed" && details.data && outstanding.length === 0 ? (
            <Text>{gt`No outstanding findings.`}</Text>
          ) : null}
          {details.data?.failure ? (
            <View accessibilityRole="alert" className="gap-1">
              <Text>{m(localReviewFailureMessages[details.data.failure])}</Text>
              {details.data.diagnostics ? (
                <View className="gap-1 rounded-lg border border-border bg-card p-3">
                  <Text className="font-semibold">{gt`Review diagnostics`}</Text>
                  {localReviewDiagnosticsCopy(details.data.diagnostics).map((message) => (
                    <Text
                      key={typeof message === "string" ? message : message.$_hash}
                      className="text-xs text-muted-foreground"
                    >
                      {m(message)}
                    </Text>
                  ))}
                </View>
              ) : null}
            </View>
          ) : null}
          {details.data?.diagnostics?.scope ? (
            <View className="gap-1 rounded-lg border border-border bg-card p-3">
              {localReviewScopeCopy(details.data.diagnostics.scope).map((message) => (
                <Text key={m(message)} className="text-xs text-muted-foreground">
                  {m(message)}
                </Text>
              ))}
              {details.data.target.kind === "changes" &&
              details.data.target.excludePaths?.length ? (
                <Text>{gt`Excluded paths: ${{ paths: details.data.target.excludePaths.join(", ") }}`}</Text>
              ) : null}
            </View>
          ) : null}
          {details.data ? (
            <Text className="text-xs text-muted-foreground">{gt`Reviewer model: ${{ model: details.data.modelSelection.model }}`}</Text>
          ) : null}
          {details.data?.version ? (
            <Text className="text-xs text-muted-foreground" selectable>
              {gt`Reviewed version: ${{ version: details.data.version }}`}
            </Text>
          ) : null}
          {outdated ? (
            <Text>
              <T>
                Changes were made after this review. Review the new version before relying on this
                approval.
              </T>
            </Text>
          ) : null}
          {latest ? (
            <Button
              tone="text"
              size="compact"
              label={gt`Check version`}
              onPress={details.refresh}
            />
          ) : null}
          {runs.error || details.error ? (
            <Text accessibilityRole="alert">{runs.error ?? details.error}</Text>
          ) : null}
          {details.data?.findings.map((finding) => (
            <View key={finding.id} className="gap-2 rounded-lg border border-border bg-card p-3">
              <Text className="font-semibold">
                {finding.severity === "bug"
                  ? gt`Bug`
                  : finding.severity === "risk"
                    ? gt`Risk`
                    : gt`Debt`}
              </Text>
              <Text className="font-medium">
                {finding.repository ? `${finding.repository} / ` : ""}
                {finding.path}
                {finding.startLine ? `:${finding.startLine}` : ""}
              </Text>
              {finding.path ? (
                <Button
                  size="compact"
                  tone="text"
                  label={gt`Open`}
                  onPress={() =>
                    navigation.navigate("ThreadFile", {
                      environmentId: threadRef.environmentId,
                      threadId: threadRef.threadId,
                      path: finding.path!.split("/"),
                      ...(finding.startLine ? { line: String(finding.startLine) } : {}),
                      ...(details.data?.repositories?.find(
                        (repository) => repository.key === finding.repository,
                      )?.cwd
                        ? {
                            cwd: details.data.repositories.find(
                              (repository) => repository.key === finding.repository,
                            )!.cwd,
                          }
                        : {}),
                    })
                  }
                />
              ) : null}
              <Text>{finding.body}</Text>
              <Text className="text-xs text-muted-foreground">
                {finding.state === "open"
                  ? gt`Open`
                  : finding.state === "addressed"
                    ? gt`Awaiting verification`
                    : finding.state === "dismissed"
                      ? gt`Dismissed`
                      : gt`Resolved`}
              </Text>
              {allowed && finding.state === "open" ? (
                <Button
                  size="compact"
                  tone="text"
                  label={gt`Mark addressed`}
                  onPress={() =>
                    void update({
                      environmentId: threadRef.environmentId,
                      input: {
                        threadId: threadRef.threadId,
                        reviewId: latest!.id,
                        findingId: finding.id,
                        state: "addressed",
                        reason: "Marked addressed by user; requires re-review.",
                      },
                    })
                  }
                />
              ) : null}
              {allowed && (finding.state === "open" || finding.state === "addressed") ? (
                <Button
                  size="compact"
                  tone="text"
                  label={gt`Dismiss with reason`}
                  onPress={() =>
                    Dialog.prompt({
                      title: gt`Dismissal reason`,
                      initialValue: "",
                      confirmText: gt`Dismiss`,
                      onConfirm: (reason) => {
                        if (reason.trim())
                          void update({
                            environmentId: threadRef.environmentId,
                            input: {
                              threadId: threadRef.threadId,
                              reviewId: latest!.id,
                              findingId: finding.id,
                              state: "dismissed",
                              reason,
                            },
                          });
                      },
                    })
                  }
                />
              ) : null}
            </View>
          ))}
          {latest && !running ? (
            <Button
              size="compact"
              label={gt`Review again`}
              loading={busy}
              disabled={!allowed}
              onPress={() => void submit(true)}
            />
          ) : null}
          {latest?.verdict === "request_changes" && !running ? (
            <Button
              size="compact"
              label={details.data?.fixRunId ? gt`Fix queued` : gt`Fix findings`}
              disabled={!allowed || outdated || Boolean(details.data?.fixRunId)}
              onPress={() =>
                void fix({
                  environmentId: threadRef.environmentId,
                  input: { threadId: threadRef.threadId, reviewId: latest.id },
                })
              }
            />
          ) : null}
        </>
      ) : null}
    </View>
  );
}
