import {
  scopeProjectRef,
  scopedThreadKey,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT } from "gt-react";

import { isElectron } from "../../env";
import { workspaceAreaProps } from "../../lib/workspaceFocus";
import { useProject, useQuietThreadShells } from "../../state/entities";
import { useEnvironment } from "../../state/environments";
import { resolveThreadStatusPill } from "../Sidebar.logic";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "../ui/empty";
import { ScrollArea } from "../ui/scroll-area";
import { SidebarInset } from "../ui/sidebar";
import { DashboardThreadCard } from "./DashboardThreadCard";
import { DashboardThreadDetails } from "./DashboardThreadDetails";

export function DashboardPage() {
  const gt = useGT();
  const threads = useQuietThreadShells()
    .filter((thread) => thread.archivedAt === null)
    .toSorted((a, b) => b.createdAt.localeCompare(a.createdAt));

  return (
    <SidebarInset
      {...workspaceAreaProps("dashboard", 1, gt`Dashboard`)}
      role="main"
      className="h-dvh min-h-0 overflow-hidden"
    >
      <WorkspacePageHeader electron={isElectron}>
        <h1 className="text-sm font-medium">
          <T>Dashboard</T>
        </h1>
      </WorkspacePageHeader>
      {threads.length === 0 ? (
        <Empty className="flex-1">
          <EmptyHeader>
            <EmptyTitle>
              <T>No sessions yet</T>
            </EmptyTitle>
            <EmptyDescription>
              <T>Your unarchived sessions will appear here.</T>
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <ScrollArea className="min-h-0 flex-1" aria-label={gt`Sessions`}>
          <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,20rem),1fr))] items-start gap-4 p-4">
            {threads.map((thread) => (
              <DashboardSession
                key={scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id))}
                thread={thread}
              />
            ))}
          </div>
        </ScrollArea>
      )}
    </SidebarInset>
  );
}

function DashboardSession({ thread }: { thread: EnvironmentThreadShell }) {
  const gt = useGT();
  const navigate = useNavigate();
  const project = useProject(scopeProjectRef(thread.environmentId, thread.projectId));
  const environment = useEnvironment(thread.environmentId);
  const subtitle = `${project?.title ?? gt`No project`} · ${environment?.label ?? thread.environmentId}`;

  return (
    <DashboardThreadCard
      title={thread.title}
      subtitle={subtitle}
      status={resolveThreadStatusPill({ thread })}
      onOpen={() => {
        void navigate({
          to: "/$environmentId/$threadId",
          params: { environmentId: thread.environmentId, threadId: thread.id },
        });
      }}
    >
      <DashboardThreadDetails thread={thread} />
    </DashboardThreadCard>
  );
}
