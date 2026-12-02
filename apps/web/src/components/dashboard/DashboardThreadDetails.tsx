import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { resolveProvidersForCwd } from "@t3tools/client-runtime/providerSkills";
import {
  deriveLatestContextWindowSnapshot,
  latestProviderTurnTokenUsage,
} from "@t3tools/client-runtime/state/context-window";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { DEFAULT_RESOLVED_KEYBINDINGS } from "@t3tools/shared/keybindings";
import { resolveProjectScripts } from "@t3tools/shared/projectScripts";
import { AsyncResult } from "effect/reactivity";
import { useGT } from "gt-react";
import { useRef, useState } from "react";

import { useLogicalProjectEnvironments } from "../../hooks/useLogicalProjectEnvironments";
import { useEnvironmentSettings } from "../../hooks/useSettings";
import { findLatestTaskList } from "../../session-logic";
import {
  useProject,
  useQuietThreadProjection,
  useQuietThreadVisibleTurnItems,
  useServerConfigs,
  useThreadError,
} from "../../state/entities";
import { useEnvironmentProviders } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { vcsEnvironment } from "../../state/vcs";
import { BackgroundThreadContext } from "../chat/backgroundThread";
import { ThreadDetailsPanel } from "../chat/ThreadDetailsPanel";
import { PopoverCreateHandle } from "../ui/popover";

const ignoreAction = () => {};
const ignoreScriptAction = async () => AsyncResult.success(undefined);

export function DashboardThreadDetails({ thread }: { thread: EnvironmentThreadShell }) {
  const gt = useGT();
  const threadRef = scopeThreadRef(thread.environmentId, thread.id);
  const project = useProject(scopeProjectRef(thread.environmentId, thread.projectId));
  const detail = useQuietThreadProjection(threadRef);
  const error = useThreadError(threadRef);
  const items = useQuietThreadVisibleTurnItems(threadRef);
  const serverConfig = useServerConfigs().get(thread.environmentId);
  const settings = useEnvironmentSettings(thread.environmentId);
  const environments = useLogicalProjectEnvironments(project, false);
  const cwd = thread.worktreePath ?? project?.workspaceRoot ?? null;
  const providers = resolveProvidersForCwd(
    useEnvironmentProviders().get(thread.environmentId) ?? [],
    cwd,
  );
  const gitStatus = useEnvironmentQuery(
    cwd === null
      ? null
      : vcsEnvironment.status({ environmentId: thread.environmentId, input: { cwd } }),
  );
  const anchor = useRef<Element | null>(null);
  const [handle] = useState(() => PopoverCreateHandle());
  const projection = detail?.projection ?? null;

  if (projection === null) {
    return (
      <p role="status" className="px-4 py-3 text-xs text-muted-foreground">
        {error ? gt`Session details are unavailable.` : gt`Loading session details…`}
      </p>
    );
  }

  const providerThread = projection.providerThreads.find(
    (entry) => entry.id === projection.thread.activeProviderThreadId,
  );
  const contextWindow = deriveLatestContextWindowSnapshot(
    items,
    latestProviderTurnTokenUsage(projection.providerTurns, projection, providerThread),
    providerThread,
  );

  return (
    <BackgroundThreadContext value={true}>
      <ThreadDetailsPanel
        readOnly
        anchor={anchor}
        handle={handle}
        environmentId={thread.environmentId}
        threadId={thread.id}
        projectId={thread.projectId}
        worktreePath={thread.worktreePath}
        isServerThread
        composerDraftTarget={threadRef}
        activeProjectName={project?.title}
        activeProjectScripts={project ? resolveProjectScripts(settings, project) : undefined}
        preferredScriptId={null}
        keybindings={serverConfig?.keybindings ?? DEFAULT_RESOLVED_KEYBINDINGS}
        availableEditors={serverConfig?.availableEditors ?? []}
        showOpenInPicker
        openInShortcutEnabled={false}
        gitCwd={cwd}
        workspaceMutationId={null}
        isGitRepo={gitStatus.data?.isRepo ?? false}
        offersWorkspaceModes={gitStatus.data?.isRepo ?? false}
        envLocked
        availableEnvironments={environments}
        onEnvModeChange={ignoreAction}
        envMode={thread.worktreePath === null ? "local" : "worktree"}
        startFromOrigin={false}
        onStartFromOriginChange={ignoreAction}
        onComposerFocusRequest={ignoreAction}
        onRunProjectScript={ignoreAction}
        onAddProjectScript={ignoreScriptAction}
        onUpdateProjectScript={ignoreScriptAction}
        onDeleteProjectScript={ignoreScriptAction}
        usage={{
          providerInstanceId:
            thread.runtime?.providerInstanceId ?? thread.modelSelection.instanceId,
          model: thread.modelSelection.model,
          providers,
          sources: serverConfig?.usageLimitSources ?? [],
          contextWindow,
        }}
        taskList={findLatestTaskList(projection)}
      />
    </BackgroundThreadContext>
  );
}
