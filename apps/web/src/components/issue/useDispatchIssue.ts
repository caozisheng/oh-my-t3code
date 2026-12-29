import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { IssueListEntry } from "@t3tools/contracts/issue";
import { msg, useMessages } from "gt-react";
import { useNewThreadHandler } from "~/hooks/useHandleNewThread";
import { useEnvironmentScope } from "~/state/session";
import { ISSUE_DISPATCH_PROMPT } from "./issueDispatchPrompt";
import { toastManager } from "../ui/toast";

export function useDispatchIssue(environmentId: EnvironmentId) {
  const m = useMessages();
  const newThread = useNewThreadHandler();
  const allowed = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  if (!allowed) return null;
  return ({
    projectId,
    tracker,
    host,
    scope,
    key,
    displayKey,
    title,
    url,
  }: Pick<
    IssueListEntry,
    "projectId" | "tracker" | "host" | "scope" | "key" | "displayKey" | "title" | "url"
  >) =>
    newThread(scopeProjectRef(environmentId, projectId), {
      prompt: m(ISSUE_DISPATCH_PROMPT),
      issue: { environmentId, projectId, tracker, host, scope, key, displayKey, title, url },
    }).catch(() => {
      toastManager.add({ type: "error", title: m(msg("T3 Code could not open a new thread.")) });
    });
}
