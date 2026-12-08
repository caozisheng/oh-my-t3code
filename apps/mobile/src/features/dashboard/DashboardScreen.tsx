import { useAtomValue } from "@effect/atom-react";
import { LegendList } from "@legendapp/list/react-native";
import { StackActions, useNavigation } from "@react-navigation/native";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import {
  DASHBOARD_STATUS_LABELS,
  visibleDashboardThreads,
} from "@t3tools/client-runtime/state/dashboard-threads";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { resolveThreadListStatus } from "@t3tools/client-runtime/state/thread-status";
import { useGT, useMessages } from "gt-react-native";
import { Pressable, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text } from "../../components/ui/AppText";
import { EmptyState } from "../../components/ui/EmptyState";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { environmentCatalog } from "../../connection/catalog";
import { useProject } from "../../state/entities";
import { environmentThreadShells } from "../../state/threads";
import { SettingsScreen } from "../settings/components/SettingsScreen";

export function DashboardScreen(props: { readonly workspaceRoot?: boolean }) {
  const gt = useGT();
  const insets = useSafeAreaInsets();
  const threads = visibleDashboardThreads(
    useAtomValue(environmentThreadShells.quietThreadShellsAtom),
  );

  return (
    <SettingsScreen title={gt`Dashboard`} workspaceRoot={props.workspaceRoot}>
      <LegendList
        data={threads}
        keyExtractor={(thread) => JSON.stringify([thread.environmentId, thread.id])}
        estimatedItemSize={180}
        renderItem={({ item }) => <DashboardCard thread={item} />}
        renderScrollComponent={ScreenScrollView}
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={{ padding: 16, paddingBottom: Math.max(insets.bottom, 16) + 16 }}
        ListEmptyComponent={
          <EmptyState
            title={gt`No sessions yet`}
            detail={gt`Your unarchived sessions will appear here.`}
          />
        }
      />
    </SettingsScreen>
  );
}

function DashboardCard({ thread }: { readonly thread: EnvironmentThreadShell }) {
  const gt = useGT();
  const m = useMessages();
  const navigation = useNavigation();
  const project = useProject(scopeProjectRef(thread.environmentId, thread.projectId));
  const label = useAtomValue(
    environmentCatalog.catalogValueAtom,
    (catalog) => catalog.entries.get(thread.environmentId)?.target.label ?? thread.environmentId,
  );
  const status = m(DASHBOARD_STATUS_LABELS[resolveThreadListStatus(thread)]);
  const subtitle = `${project?.title ?? gt`No project`} · ${label}`;

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${thread.title}, ${subtitle}, ${status}`}
      onPress={() =>
        navigation.dispatch(
          StackActions.push("Thread", {
            environmentId: thread.environmentId,
            threadId: thread.id,
          }),
        )
      }
      className="mb-4 gap-3 rounded-[22px] border border-border bg-card p-4 active:bg-subtle"
    >
      <View className="gap-1">
        <Text textRole="headline" className="font-t3-bold" numberOfLines={2}>
          {thread.title}
        </Text>
        <Text textRole="footnote" className="text-foreground-muted" numberOfLines={2}>
          {subtitle}
        </Text>
      </View>
      <Text
        textRole="footnote"
        className="self-start rounded-lg bg-subtle px-2 py-1 font-t3-medium"
      >
        {status}
      </Text>
      <View className="gap-1">
        {thread.branch ? (
          <Text textRole="footnote" numberOfLines={1}>
            {gt`Branch: ${{ branch: thread.branch }}`}
          </Text>
        ) : null}
        <Text textRole="footnote" className="text-foreground-muted" numberOfLines={2}>
          {gt`Model: ${{ model: thread.modelSelection.model }}`}
        </Text>
      </View>
    </Pressable>
  );
}
