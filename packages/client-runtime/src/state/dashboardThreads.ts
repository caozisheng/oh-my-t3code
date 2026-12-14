import { msg, type Msg } from "gt-i18n";

import type { EnvironmentThreadShell } from "./shell.ts";
import type { ThreadListStatus } from "./threadStatus.ts";

type DashboardThread = Pick<EnvironmentThreadShell, "archivedAt" | "createdAt" | "settledOverride">;

export function visibleDashboardThreads<T extends DashboardThread>(
  threads: ReadonlyArray<T>,
): ReadonlyArray<T> {
  return threads
    .filter((thread) => thread.archivedAt === null && thread.settledOverride !== "settled")
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export const DASHBOARD_STATUS_LABELS = {
  connecting: msg({ context: "connection status" })`Connecting`,
  reconnecting: msg({ context: "connection status" })`Reconnecting`,
  offline: msg({ context: "connection status" })`Offline`,
  approval: msg({ context: "thread status, waiting for approval" })`Approval`,
  input: msg({ context: "thread status, waiting for user input" })`Input`,
  action: msg({
    context: "thread status, the agent waits until the user does something outside the thread",
  })`Needs you`,
  request: msg({ context: "thread status, a guest request is waiting" })`Request`,
  preparing: msg({ context: "thread status, its workspace is being set up" })`Setting up`,
  working: msg({ context: "thread status" })`Working`,
  waiting: msg({ context: "thread status" })`Waiting`,
  failed: msg({ context: "thread status" })`Failed`,
  limited: msg({ context: "thread status, usage limit reached" })`Limited`,
  ready: msg("Ready"),
} satisfies Readonly<Record<ThreadListStatus, string | Msg>>;
