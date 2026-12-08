# Review local work

Open a thread's changes and choose **AI review** to check its work before sharing it. Choose the thread's changes, uncommitted changes, a branch range or a local commit. For a proposed plan, choose **Review design** on its card. Describe the intended result and select a reviewer model that can inspect code read-only. A push or pull request is not required.

The result applies to the version shown in the review. **Check version** checks whether local changes have made it outdated. Open findings remain visible until they are independently verified or dismissed with a reason. **Fix findings** queues them for the original agent; **Review again** checks the next version. Approval does not commit your work or accept a design on your behalf.

Automatic review and automatic fixing are off initially. Choose a reviewer and set defaults in **Settings → Source control & issues → Local review**, or override them in a thread's review controls. Reset the reviewer to use the inherited model. Automatic fixing has a maximum number of rounds and stops when it reaches that limit. Failed or cancelled reviews never count as approval.

On web and desktop, **AI review** is available in the command palette and can be assigned a shortcut in **Settings → Keybindings**. On mobile, open a finding to view its repository file at the reported line.

A reviewer that cannot read the required files or patch reports a blocked review, never approval. Check read access in the connected environment, then review again. Approvals created before inspection confirmation was required must also be reviewed again.
