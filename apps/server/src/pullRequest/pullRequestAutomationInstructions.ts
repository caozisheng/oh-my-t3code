import type { PullRequestAutomationPolicy } from "@t3tools/contracts/orchestrationV2";

export function pullRequestAutomationInstructions(policy: PullRequestAutomationPolicy | undefined) {
  return [
    "Session pull request / merge request automation (current user configuration; replaces earlier configuration):",
    policy?.create
      ? "The user enabled automatic PR/MR creation for completed implementation. The host sends a delivery continuation after implementation finishes. In that continuation, verify the completed changes, commit and push this task's changes on its feature branch, and call pull_request_create, reusing an existing PR/MR for that branch. Do not publish unrelated changes or work on the default branch. Read the checkout's forge identity and use its supported tools; report missing credentials or unsupported operations without retry loops. This setting is explicit authorization for this delivery workflow."
      : "Automatic PR/MR creation is disabled. Earlier automation settings do not authorize committing, pushing or creating a PR/MR. Follow the user's explicit instructions.",
    policy?.fixCi
      ? `After creating or updating the PR/MR, call watch_pull_request with until: "${policy.merge ? "merged" : "checks"}" and end the turn. On host wakes, inspect failures and conflicts, fix real problems, run appropriate checks and push fixes; keep watching without polling or sleeps. Do not repeat an unsuccessful fix indefinitely; report external blockers. Review feedback must be verified before acting.`
      : "Automatic CI/conflict repair is disabled. Do not start or continue that work on the authority of an earlier automation setting. Unwatch an automation watch when handing back.",
    policy?.merge
      ? "Automatic merge is enabled. Before merging, read the latest PR/MR and check details: require complete CI results, no pending/action-required/failing checks, at least one passed check, no unresolved review requests and a mergeable current head. Merge that exact head using the configured merge method, without bypassing approvals or branch protection. If blocked, keep the watch until merged or report the blocker. Do not treat absent or incomplete checks as success."
      : "Automatic merge is disabled. Do not merge or enable forge auto-merge on the authority of an earlier automation setting. Passing CI hands the work back to the user.",
  ].join("\n");
}
