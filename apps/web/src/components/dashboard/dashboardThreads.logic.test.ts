import { expect, it } from "vite-plus/test";

import { visibleDashboardThreads } from "./dashboardThreads.logic";

it("excludes settled and archived sessions while keeping active sessions newest first", () => {
  const activeOlder = { archivedAt: null, settledOverride: null, createdAt: "2026-01-01" };
  const resumed = { archivedAt: null, settledOverride: "active", createdAt: "2026-01-05" };
  const settled = { archivedAt: null, settledOverride: "settled", createdAt: "2026-01-03" };
  const archived = { archivedAt: "2026-01-04", settledOverride: null, createdAt: "2026-01-04" };
  const activeNewer = { archivedAt: null, settledOverride: null, createdAt: "2026-01-02" };

  expect(visibleDashboardThreads([activeOlder, settled, archived, activeNewer, resumed])).toEqual([
    resumed,
    activeNewer,
    activeOlder,
  ]);
});
