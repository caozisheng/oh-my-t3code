import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { PullRequestAutomationPolicy } from "@t3tools/contracts/orchestrationV2";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useGT } from "gt-react";
import { useState } from "react";
import { useQuietThreadShell } from "../../state/entities";
import { useEnvironmentScope } from "../../state/session";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { useEnvironmentShellStatus } from "../../state/shell";
import { Switch } from "../ui/switch";
import { useComposerDraftStore, type DraftId } from "../../composerDraftStore";

export function ThreadPullRequestAutomation({
  threadRef,
  draftId,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly draftId?: DraftId;
}) {
  const gt = useGT();
  const thread = useQuietThreadShell(threadRef);
  const canOperate = useEnvironmentScope(threadRef.environmentId, AuthOrchestrationOperateScope);
  const update = useAtomCommand(threadEnvironment.updateMetadata, "pull request automation");
  const [saving, setSaving] = useState(false);
  const connection = useEnvironmentShellStatus(threadRef.environmentId);
  const draft = useComposerDraftStore((state) =>
    draftId ? state.draftThreadsByThreadKey[draftId] : undefined,
  );
  const policy = (draftId ? draft?.pullRequestAutomation : thread?.pullRequestAutomation) ?? {
    create: false,
    fixCi: false,
    merge: false,
  };
  const change = async (key: keyof PullRequestAutomationPolicy, enabled: boolean) => {
    const next = { ...policy, [key]: enabled };
    if (!next.create) {
      next.fixCi = false;
      next.merge = false;
    }
    if (!next.fixCi) next.merge = false;
    if (draftId) {
      useComposerDraftStore
        .getState()
        .setDraftThreadContext(draftId, { pullRequestAutomation: next });
      return;
    }
    setSaving(true);
    await update({
      environmentId: threadRef.environmentId,
      input: {
        threadId: threadRef.threadId,
        pullRequestAutomation: next,
      },
    });
    setSaving(false);
  };
  if (
    (!draftId && !thread) ||
    thread?.lineage.relationshipToParent === "subagent" ||
    thread?.lineage.sideChat
  )
    return null;
  const rows = [
    { key: "create" as const, label: gt`Create PR/MR after implementation`, disabled: false },
    { key: "fixCi" as const, label: gt`Fix CI failures and conflicts`, disabled: !policy.create },
    { key: "merge" as const, label: gt`Merge after CI passes`, disabled: !policy.fixCi },
  ];
  return (
    <div className="flex flex-col gap-2 px-2 py-2" role="group" aria-label={gt`PR/MR automation`}>
      {rows.map((row) => (
        <label key={row.key} className="flex items-center justify-between gap-2 text-xs">
          <span>{row.label}</span>
          <Switch
            size="sm"
            checked={policy[row.key]}
            aria-label={row.label}
            disabled={!canOperate || saving || row.disabled || connection !== "live"}
            onCheckedChange={(enabled) => void change(row.key, enabled)}
          />
        </label>
      ))}
    </div>
  );
}
