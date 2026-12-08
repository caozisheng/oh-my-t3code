import { useAtomValue } from "@effect/atom-react";
import {
  AuthFilesystemReadScope,
  type ScopedThreadRef,
  type ModelSelection,
} from "@t3tools/contracts";
import { useState } from "react";
import { View } from "react-native";
import { LocalReviewModelPicker } from "./LocalReviewModelPicker";
import { T, useGT, useMessages } from "gt-react-native";
import { localReviewFailureMessages } from "@t3tools/shared/localReviewCopy";
import { AppText as Text } from "../../components/ui/AppText";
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
  const [modelOverride, setModelOverride] = useState<ModelSelection | null>(null);
  const [baseRef, setBaseRef] = useState("");
  const [source, setSource] = useState<"thread" | "working-tree" | "branch-range" | "commit">(
    "thread",
  );
  const [policyRevision, setPolicyRevision] = useState("");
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
  const configure = useAtomCommand(reviewEnvironment.configureReview);
  const policy = useEnvironmentQuery(
    expanded
      ? reviewEnvironment.reviewPolicy({
          environmentId: threadRef.environmentId,
          input: { threadId: threadRef.threadId, revision: policyRevision },
        })
      : null,
  );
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
  const settings = config?.settings;
  const outdated =
    details.data?.current === false ||
    (design !== undefined &&
      details.data?.target.kind === "design" &&
      details.data.target.text !== design);
  const selection =
    modelOverride ??
    policy.data?.modelSelection ??
    settings?.localReview.modelSelection ??
    settings?.reviewGuideModelSelection ??
    settings?.sourceControlWriterModelSelection ??
    settings?.textGenerationModelSelection;
  const running = latest?.status === "queued" || latest?.status === "running";
  const savePolicy = async (change: {
    automatic?: boolean;
    autoFix?: boolean;
    maxFixRounds?: number;
  }) => {
    if (!policy.data || !selection) return;
    const result = await configure({
      environmentId: threadRef.environmentId,
      input: {
        threadId: threadRef.threadId,
        policy: { ...policy.data, ...change, modelSelection: selection },
      },
    });
    if (result._tag === "Success") setPolicyRevision(uuidv4());
  };
  const submit = (rereview = false) => {
    if (!selection || !thread) return;
    void start({
      environmentId: threadRef.environmentId,
      input: {
        threadId: threadRef.threadId,
        requestId: uuidv4(),
        intent: thread.title,
        modelSelection: selection,
        ...(rereview && latest ? { previousReviewId: latest.id } : {}),
        target: design
          ? { kind: "design", text: design }
          : source === "branch-range"
            ? { kind: "changes", sourceKind: source, baseRef }
            : source === "commit"
              ? { kind: "changes", sourceKind: source, commitSha: baseRef }
              : { kind: "changes", sourceKind: source },
      },
    });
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
            onSelect={setModelOverride}
          />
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
          <Button
            size="compact"
            label={gt`Start review`}
            disabled={!allowed || !selection || running}
            onPress={() => submit()}
          />
          {policy.data ? (
            <View className="gap-2">
              <Button
                size="compact"
                tone="text"
                disabled={!allowed}
                label={
                  policy.data.automatic
                    ? gt`Turn off automatic review`
                    : gt`Review after completion`
                }
                onPress={() => void savePolicy({ automatic: !policy.data!.automatic })}
              />
              <Button
                size="compact"
                tone="text"
                disabled={!allowed}
                label={
                  policy.data.autoFix
                    ? gt`Turn off automatic fixes`
                    : gt`Automatically fix findings`
                }
                onPress={() => void savePolicy({ autoFix: !policy.data!.autoFix })}
              />
              <Button
                size="compact"
                tone="text"
                disabled={!allowed}
                label={gt`Maximum fix rounds: ${{ rounds: policy.data.maxFixRounds }}`}
                onPress={() =>
                  Dialog.prompt({
                    title: gt`Maximum fix rounds`,
                    initialValue: String(policy.data!.maxFixRounds),
                    confirmText: gt`Save`,
                    onConfirm: (value) => {
                      const rounds = Number(value);
                      if (Number.isInteger(rounds) && rounds >= 1 && rounds <= 10)
                        void savePolicy({ maxFixRounds: rounds });
                    },
                  })
                }
              />
            </View>
          ) : null}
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
          {details.data?.failure ? (
            <Text accessibilityRole="alert">
              {m(localReviewFailureMessages[details.data.failure])}
            </Text>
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
            <View key={finding.id} className="gap-1 rounded-lg border border-border p-2">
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
              disabled={!allowed}
              onPress={() => submit(true)}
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
