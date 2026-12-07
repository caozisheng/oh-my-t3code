import { useAtomValue } from "@effect/atom-react";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import {
  DASHBOARD_STATUS_LABELS,
  visibleDashboardThreads,
} from "@t3tools/client-runtime/state/dashboard-threads";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { resolveThreadListStatus } from "@t3tools/client-runtime/state/thread-status";
import { msg } from "gt-i18n";
import { useNavigation, type StackNavigationProp } from "nitro-ui-navigation";
import { Text, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import type { DetailRoutes } from "../../routes.ts";
import { environmentCatalog } from "../../state/environments.ts";
import { environmentProjects, environmentThreadShells } from "../../state/threads.ts";
import { NavigationBar } from "../../ui/NavigationBar.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { ScrollPage } from "../../ui/ScrollPage.tsx";
import { useTheme } from "../../ui/theme.ts";

export function DashboardScreen() {
  const m = useMessages();
  const theme = useTheme();
  const threads = visibleDashboardThreads(
    useAtomValue(environmentThreadShells.quietThreadShellsAtom),
  );

  return (
    <View layout={{ flex: 1 }} style={{ background: theme.screen }}>
      <NavigationBar itemStyle="standard" />
      <ScrollPage paddingTop={16} paddingBottom={24} paddingHorizontal={16} gap={16}>
        {threads.length === 0 ? (
          <View layout={{ padding: 20, gap: 8 }}>
            <Text fontSize={19} fontWeight="bold" color={theme.foreground}>
              {m(msg("No sessions yet"))}
            </Text>
            <Text fontSize={15} color={theme.secondary} numberOfLines={0}>
              {m(msg("Your unarchived sessions will appear here."))}
            </Text>
          </View>
        ) : (
          threads.map((thread) => (
            <DashboardCard
              key={JSON.stringify([thread.environmentId, thread.id])}
              thread={thread}
            />
          ))
        )}
      </ScrollPage>
    </View>
  );
}

function DashboardCard({ thread }: { readonly thread: EnvironmentThreadShell }) {
  const m = useMessages();
  const theme = useTheme();
  const navigation = useNavigation<StackNavigationProp<DetailRoutes>>();
  const project = useAtomValue(
    environmentProjects.projectAtom(scopeProjectRef(thread.environmentId, thread.projectId)),
  );
  const label = useAtomValue(
    environmentCatalog.catalogValueAtom,
    (catalog) => catalog.entries.get(thread.environmentId)?.target.label ?? thread.environmentId,
  );
  const status = m(DASHBOARD_STATUS_LABELS[resolveThreadListStatus(thread)]);

  return (
    <Pressable
      onPress={() =>
        navigation.push("Thread", {
          environmentId: thread.environmentId,
          threadId: thread.id,
          title: thread.title,
          subtitle: `${project?.title ?? m(msg("No project"))} · ${label}`,
        })
      }
      layout={{ padding: 18, gap: 12 }}
      style={{ background: theme.groupedCard, cornerRadius: 22 }}
    >
      <View layout={{ gap: 4 }}>
        <Text fontSize={18} fontWeight="bold" color={theme.foreground} numberOfLines={2}>
          {thread.title}
        </Text>
        <Text fontSize={14} color={theme.secondary} numberOfLines={2}>
          {`${project?.title ?? m(msg("No project"))} · ${label}`}
        </Text>
      </View>
      <Text fontSize={14} fontWeight="medium" color={theme.primary}>
        {status}
      </Text>
      <View layout={{ gap: 4 }}>
        {thread.branch ? (
          <Text fontSize={14} color={theme.foreground} numberOfLines={1}>
            {m(msg`Branch: ${{ branch: thread.branch }}`)}
          </Text>
        ) : null}
        <Text fontSize={14} color={theme.secondary} numberOfLines={2}>
          {m(msg`Model: ${{ model: thread.modelSelection.model }}`)}
        </Text>
      </View>
    </Pressable>
  );
}
