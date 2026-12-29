import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { msg, useMessages } from "gt-react";
import type { DraftIssue } from "~/composerDraftStore";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { issueEnvironment } from "~/state/issues";
import { threadEnvironment } from "~/state/threads";
import { useAtomCommand } from "~/state/use-atom-command";
import { setIssueTracking } from "../issue/issueTracking";
import { toastManager } from "../ui/toast";

export function useLinkDispatchedIssue(environmentId: EnvironmentId) {
  const m = useMessages();
  const link = useAtomCommand(threadEnvironment.linkIssue, { reportFailure: false });
  return async (threadId: ThreadId, projectId: ProjectId, issue: DraftIssue) => {
    const {
      environmentId: source,
      projectId: sourceProject,
      title,
      url,
      displayKey,
      ...key
    } = issue;
    const result = await link({
      environmentId,
      input: {
        threadId,
        ...key,
        title,
        url,
        displayKey,
        source: "manual",
        projectId: source === environmentId ? sourceProject : projectId,
      },
    });
    if (result._tag === "Failure") {
      toastManager.add({
        type: "warning",
        title: m(msg("Could not link the issue")),
        description: url,
      });
      return;
    }
    setIssueTracking(issue, "tracking");
    appAtomRegistry.refresh(issueEnvironment.linkedThreads({ environmentId, input: key }));
  };
}
