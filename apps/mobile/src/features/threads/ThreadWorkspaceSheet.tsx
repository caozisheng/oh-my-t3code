import { useAtomValue } from "@effect/atom-react";
import { StackActions, useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { threadCanStartHandoff } from "@t3tools/client-runtime/state/peerLinks";
import { worktreeIsolationPendingAtom } from "@t3tools/client-runtime/state/projects";
import { threadCanIsolateWorktree } from "@t3tools/client-runtime/state/thread-repositories";
import { isMoveThreadTarget } from "@t3tools/client-runtime/state/project-grouping";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { msg, T, useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { Platform, Pressable, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { ProjectFavicon } from "../../components/ProjectFavicon";
import { AppBar } from "../../components/ui/AppBar";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { SheetHeader } from "../../components/ui/SheetHeader";
import { cn } from "../../lib/cn";
import { scopedThreadKey } from "../../lib/scopedEntities";
import { useProject, useProjects } from "../../state/entities";
import { projectEnvironment } from "../../state/projects";
import { useEnvironmentQuery } from "../../state/query";
import { environmentServerConfigsAtom } from "../../state/server";
import { environmentThreadShells } from "../../state/threads";
import { setThreadComposerError } from "../../state/thread-composer-error";
import { useAtomCommand } from "../../state/use-atom-command";
import { vcsEnvironment } from "../../state/vcs";
import { useProjectsInSidebarOrder } from "../home/projects-in-sidebar-order";
import { useCanMoveThreadWorkspace, type useMissingWorkspace } from "./useThreadWorkspace";

type WorkspaceTarget = {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly mode: "project" | "scratch";
};

export function MissingWorkspaceCard({
  thread,
  workspace,
}: {
  readonly thread: EnvironmentThreadShell;
  readonly workspace: NonNullable<ReturnType<typeof useMissingWorkspace>>;
}) {
  const gt = useGT();
  const navigation = useNavigation();
  const permitted = useCanMoveThreadWorkspace(thread.environmentId);
  const canMove =
    permitted &&
    thread.archivedAt === null &&
    thread.lineage.relationshipToParent !== "subagent" &&
    threadCanStartHandoff(thread.handoff);
  const open = (mode: WorkspaceTarget["mode"]) =>
    navigation.navigate("ThreadWorkspace", {
      environmentId: thread.environmentId,
      threadId: thread.id,
      mode,
    });

  return (
    <View className="mb-2 gap-2 rounded-2xl border border-warning-border bg-warning p-3">
      <Text accessibilityRole="alert" className="font-t3-medium text-warning-foreground">
        <T>Workspace folder missing</T>
      </Text>
      <Text className="font-mono text-xs text-warning-foreground">{workspace.path}</Text>
      {canMove ? (
        <View className="gap-2">
          <Button
            label={workspace.changeProject ? gt`Change project folder` : gt`Choose folder`}
            onPress={() =>
              navigation.dispatch(
                StackActions.push("ThreadWorkspaceFolder", {
                  environmentId: thread.environmentId,
                  threadId: thread.id,
                  mode: workspace.changeProject ? "project-directory" : "directory",
                }),
              )
            }
          />
          {thread.lineage.sideChat !== true ? (
            <Button label={gt`Continue without project`} onPress={() => open("scratch")} />
          ) : null}
        </View>
      ) : null}
      <Button
        label={workspace.checking ? gt`Checking…` : gt`Check again`}
        disabled={workspace.checking}
        tone="text"
        onPress={workspace.check}
      />
    </View>
  );
}

export function ThreadWorkspaceSheet({ route }: StaticScreenProps<WorkspaceTarget>) {
  const { environmentId, threadId, mode } = route.params;
  const gt = useGT();
  const m = useMessages();
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const thread = useAtomValue(environmentThreadShells.threadShellAtom({ environmentId, threadId }));
  const current = useProject(thread ? scopeProjectRef(environmentId, thread.projectId) : null);
  const projects = useProjectsInSidebarOrder(
    useProjects().filter(
      (project) => !project.isScratch && isMoveThreadTarget(project, environmentId, thread),
    ),
  );
  const move = useAtomCommand(projectEnvironment.moveThreadWorkspace, { reportFailure: false });
  const isolate = useAtomCommand(projectEnvironment.isolateThreadWorktree, {
    reportFailure: false,
  });
  const canIsolate = useAtomValue(
    projectEnvironment.isolateThreadWorktree.permissionAtom(environmentId),
  );
  const supportsIsolation = useAtomValue(
    environmentServerConfigsAtom,
    (configs) =>
      configs.get(environmentId)?.environment.capabilities.threadWorktreeIsolation === true,
  );
  const isolationProject =
    mode === "project" &&
    canIsolate &&
    supportsIsolation &&
    threadCanIsolateWorktree(thread) &&
    current &&
    !current.isScratch
      ? current
      : null;
  const checkout = useEnvironmentQuery(
    isolationProject
      ? vcsEnvironment.status({
          environmentId,
          input: { cwd: isolationProject.workspaceRoot, omitWorkingTreeFiles: true },
        })
      : null,
  );
  const showNewWorktree =
    isolationProject !== null &&
    (checkout.data?.isRepo === true || (isolationProject.trackedFolders?.length ?? 0) > 0);
  const isolating = useAtomValue(worktreeIsolationPendingAtom({ environmentId, threadId }));
  const [selection, setSelection] = useState<ProjectId | "scratch" | "new-worktree" | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const source = thread?.worktreePath ?? current?.workspaceRoot;
  const close = () => navigation.goBack();
  const title = mode === "scratch" ? gt`Continue without project` : gt`Move thread to project`;
  const submit = async () => {
    const target =
      mode === "scratch" || selection === "scratch"
        ? ({ type: "scratch" } as const)
        : selection === null || selection === "new-worktree"
          ? null
          : ({ type: "project", projectId: selection } as const);
    const createWorktree = selection === "new-worktree" && showNewWorktree;
    if (pending || isolating || (target === null && !createWorktree)) return;
    if (target === null) {
      const resultPromise = isolate({ environmentId, input: { threadId } });
      close();
      const result = await resultPromise;
      const threadKey = scopedThreadKey(environmentId, threadId);
      if (result._tag === "Failure") {
        if (isAtomCommandInterrupted(result)) return;
        setThreadComposerError(
          threadKey,
          errorDisplayMessage(squashAtomCommandFailure(result), m) ??
            gt`Could not change the workspace.`,
        );
      } else if (result.value.setupError !== null) {
        setThreadComposerError(
          threadKey,
          `${gt`Worktree ready, setup script failed`} · ${result.value.setupError}`,
        );
      }
      return;
    }
    setPending(true);
    setError(null);
    const result = await move({ environmentId, input: { threadId, target } });
    setPending(false);
    if (result._tag === "Failure") {
      setError(
        errorDisplayMessage(squashAtomCommandFailure(result), m) ??
          gt`Could not change the workspace.`,
      );
    } else if (navigation.isFocused()) {
      close();
    }
  };
  const content = (
    <ScrollView
      className="flex-1"
      contentInsetAdjustmentBehavior={Platform.OS === "ios" ? "automatic" : "never"}
      contentContainerClassName="gap-4 px-5 pt-4"
      contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 16) }}
      keyboardShouldPersistTaps="handled"
    >
      <Text className="text-sm text-foreground-secondary">
        {mode === "scratch" ? (
          <T>This thread will continue in an empty folder. Its conversation stays here.</T>
        ) : (
          <T>The conversation stays with the thread. Files stay in their current folder.</T>
        )}
      </Text>
      {mode === "project" && source ? (
        <View className="gap-1">
          <Text className="font-t3-medium">
            <T>Current folder</T>
          </Text>
          <Text className="font-mono text-xs text-foreground-secondary">{source}</Text>
        </View>
      ) : null}
      {mode === "project" ? (
        <View className="gap-2">
          {showNewWorktree ? (
            <Pressable
              accessibilityRole="radio"
              accessibilityLabel={m(msg("New worktree"))}
              accessibilityState={{ checked: selection === "new-worktree" }}
              disabled={pending}
              onPress={() => setSelection("new-worktree")}
              className={cn(
                "gap-1 rounded-xl border p-3",
                selection === "new-worktree" ? "border-primary bg-subtle" : "border-subtle-strong",
              )}
            >
              <Text className="font-t3-medium">{m(msg("New worktree"))}</Text>
              <Text className="text-xs text-foreground-secondary">
                {m(msg("Uncommitted and untracked files stay in the current checkout."))}
              </Text>
            </Pressable>
          ) : null}
          {projects.map((project) => (
            <Pressable
              key={project.id}
              accessibilityRole="radio"
              accessibilityLabel={`${project.title}, ${project.workspaceRoot}`}
              accessibilityState={{ checked: selection === project.id }}
              disabled={pending}
              onPress={() => setSelection(project.id)}
              className={cn(
                "gap-1 rounded-xl border p-3",
                selection === project.id ? "border-primary bg-subtle" : "border-subtle-strong",
              )}
            >
              <View className="flex-row items-center gap-2">
                <ProjectFavicon
                  environmentId={project.environmentId}
                  faviconPath={project.faviconPath}
                  projectIcon={project.projectIcon}
                  projectTitle={project.title}
                  size={18}
                  workspaceRoot={project.workspaceRoot}
                />
                <Text className="flex-1 font-t3-medium">{project.title}</Text>
              </View>
              <Text className="font-mono text-xs text-foreground-secondary">
                {project.workspaceRoot}
              </Text>
            </Pressable>
          ))}
          {!current?.isScratch ? (
            <Pressable
              accessibilityRole="radio"
              accessibilityLabel={gt`No project`}
              accessibilityState={{ checked: selection === "scratch" }}
              disabled={pending}
              onPress={() => setSelection("scratch")}
              className={cn(
                "flex-row items-center gap-2 rounded-xl border p-3",
                selection === "scratch" ? "border-primary bg-subtle" : "border-subtle-strong",
              )}
            >
              <SymbolView
                name="text.bubble"
                size={18}
                tintColorClassName="accent-icon-muted"
                type="monochrome"
              />
              <Text className="flex-1 font-t3-medium">
                <T>No project</T>
              </Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}
      {error ? (
        <Text accessibilityRole="alert" className="text-sm text-danger-foreground">
          {error}
        </Text>
      ) : null}
      <Button
        label={
          mode === "scratch"
            ? gt`Continue`
            : selection === "new-worktree"
              ? m(msg("Create worktree"))
              : gt`Move thread`
        }
        tone="primary"
        onPress={() => void submit()}
        loading={pending}
        disabled={
          isolating ||
          (mode === "project" &&
            (selection === null || (selection === "new-worktree" && !showNewWorktree)))
        }
        fullWidth
      />
    </ScrollView>
  );
  return Platform.OS === "ios" ? (
    <View collapsable={false} className="flex-1 bg-sheet">
      <SheetHeader presentation="native" title={title} onClose={close} />
      {content}
    </View>
  ) : (
    <View collapsable={false} className="flex-1 bg-header">
      <AppBar sheet title={title} hideBottomBorder onBack={close} />
      <ScreenContent>{content}</ScreenContent>
    </View>
  );
}
