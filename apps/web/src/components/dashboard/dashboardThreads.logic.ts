import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";

type DashboardThread = Pick<EnvironmentThreadShell, "archivedAt" | "createdAt" | "settledOverride">;

export function visibleDashboardThreads<T extends DashboardThread>(
  threads: ReadonlyArray<T>,
): ReadonlyArray<T> {
  return threads
    .filter((thread) => thread.archivedAt === null && thread.settledOverride !== "settled")
    .toSorted((a, b) => b.createdAt.localeCompare(a.createdAt));
}
