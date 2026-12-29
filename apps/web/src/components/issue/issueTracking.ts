import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { IssueState, ThreadIssueKey, threadIssueKeyOf } from "@t3tools/contracts/issue";
import * as Schema from "effect/Schema";
import { useLocalStorage, writeLocalStorageValue } from "~/hooks/useLocalStorage";

const trackedIssues = Schema.Array(
  Schema.Struct({
    ...ThreadIssueKey.fields,
    environmentId: EnvironmentId,
    projectId: ProjectId,
    url: Schema.String,
    title: Schema.String,
    displayKey: Schema.String,
    state: Schema.optional(IssueState),
    stage: Schema.Literals(["tracking", "archived"]),
  }),
);
export type TrackedIssue = (typeof trackedIssues.Type)[number];
export type TrackingStage = TrackedIssue["stage"];
type Reference = Omit<TrackedIssue, "stage">;
const storageKey = "t3.issues.tracking.v1";

export function trackingKey(issue: ThreadIssueKey & { environmentId: EnvironmentId }) {
  return JSON.stringify([issue.environmentId, threadIssueKeyOf(issue)]);
}

export function useTrackedIssues() {
  return useLocalStorage(storageKey, [], trackedIssues)[0];
}

export function setIssueTracking(issue: Reference, stage: TrackingStage | null) {
  writeLocalStorageValue(
    storageKey,
    (items) => {
      const id = trackingKey(issue);
      const rest = items.filter((item) => trackingKey(item) !== id);
      if (!stage) return rest;
      // A detail can contain private discussion and attachments. Persist only the reference.
      const { environmentId, projectId, tracker, host, scope, key, displayKey, title, url } = issue;
      const state = issue.state ?? items.find((item) => trackingKey(item) === id)?.state;
      return [
        {
          environmentId,
          projectId,
          tracker,
          host,
          scope,
          key,
          displayKey,
          title,
          url,
          state,
          stage,
        },
        ...rest,
      ];
    },
    [],
    trackedIssues,
    { keepRejected: true },
  );
}
