# Review local work

Open a thread's changes and choose **AI review** to check its work before sharing it. For a proposed plan, choose **Review design** on its card. Describe the intended result and select a reviewer model that can inspect code read-only. The reviewer can differ from the agent that wrote the code. A push or pull request is not required.

Choose a scope that matches the question you want answered:

| Scope               | What it reviews                                                                                                                                                       | When to use it                                                      |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| Thread changes      | The difference between the thread's baseline and latest saved checkpoints, including captured repositories. Work after the latest checkpoint is outside that version. | Check the work captured for this thread.                            |
| Branch changes      | Changes since the common ancestor of the selected base and the current branch, including the current working tree.                                                    | Check the branch's combined result against its base.                |
| Local commit        | One selected commit against its first parent, or the empty tree for an initial commit. Later working tree edits are excluded.                                         | Check an individual commit, including one that has not been pushed. |
| Uncommitted changes | The current working tree against HEAD, combining staged, unstaged and new files included in the snapshot.                                                             | Check local edits before committing them.                           |

Branch changes are broader than the branch's committed changes. Use **Local commit** when you want to exclude later edits. In a workspace with multiple repositories, select a repository for a local commit review.

The result applies to the version shown in the review. **Check version** checks whether local changes have made it outdated. Open findings remain visible until they are independently verified or dismissed with a reason. **Fix findings** queues them for the original agent; **Review again** checks the next version. Approval does not commit your work or accept a design on your behalf.

Choose a reviewer and set defaults in **Settings → Source control & issues → Local review**, or override them in a thread's review controls. Project defaults override environment defaults, and thread overrides take precedence. Reset the reviewer to use the inherited model. Currently Codex and Claude Code support independent read-only investigation; other providers can still write the code being reviewed.

| Option                     | Behavior                                                                                                                                                                                                                             |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Review after completion    | Automatically reviews captured thread changes after an agent run completes and its checkpoint is ready, provided no queued runs, pending requests or child work remain. Failed or interrupted runs do not trigger it. Initially off. |
| Automatically fix findings | After a completed review requests changes, queues the findings for the original thread's agent. It can act on a manual review even when review after completion is off. Initially off.                                               |
| Maximum fix rounds         | Limits automatic repair requests in the review chain. The default is 3, with a range of 1–10. Re-review and retries retain the count. At the limit, outstanding findings stay visible for manual action.                             |

The automatic cycle is review → repair in the original thread → checkpoint → re-review. A repair triggers re-review even when **Review after completion** is off. A failed or blocked review stops that cycle. Turning off **Automatically fix findings** stops further automatic repair requests; it does not cancel a repair already queued. The round limit applies to automatic repairs; **Fix findings** remains an explicit manual action.

If background work is still pending when the completion checkpoint arrives, automatic review can be skipped. Once that work has finished, start **AI review** manually.

A review first captures a fixed version, then invokes the reviewer, then records its conclusion and findings. Capturing a review leaves your branch, index and working files intact. The reviewer inspects that captured version with read-only tools. The original agent performs any requested repairs under its existing permissions. Only independent verification resolves an addressed finding; an agent saying it fixed the issue is insufficient.

On web and desktop, **AI review** is available in the command palette and can be assigned a shortcut in **Settings → Keybindings**. On mobile, open a finding to view its repository file at the reported line.

Web and desktop also show **AI review** in session details. It follows review progress and the original agent's queued or running repair, then shows the reviewed version's result or a failure. Click the status to open the review panel. Hide it in **Settings → Appearance → Thread details** or the details card's right-click menu, and drag its grip to change its position. With automation enabled and no review yet, it shows **Waiting for review**; without automation or any reviews, the item stays hidden.

A reviewer that cannot read the required files or patch reports a blocked review, never approval. For example, **approval request failed** means the required investigation could not finish, even if no findings were reported. Check read access on the environment running the reviewer, then review again. Updating a remote client alone does not update that environment's review service. Approvals created before inspection confirmation was required must also be reviewed again.

Large text patches are kept complete and read from a snapshot file in chunks. This removes the inline patch size restriction, but does not guarantee that every review can finish: changed-file inventories and combined context remain bounded, binary changes are unsupported, and provider access or time limits can still stop investigation. A snapshot preparation failure happens before model invocation; check the selected range and repository rather than assuming a different model will help. Failed, cancelled and blocked reviews never count as approval.
