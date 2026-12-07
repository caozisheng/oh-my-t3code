---
id: t3-code
type: product
title: T3 Code
---

# T3 Code

T3 Code lets users run coding agents with their existing provider subscriptions and
control their work from web, desktop and mobile clients. Execution and workspace
files belong to the connected environment. Remote clients, relays and tunnels
carry authenticated commands and state; they do not substitute their own local
filesystem or credentials.

## Application identity

Oh-My-t3code uses a bright blue (`#008CFF`) rail-style OMT3 icon on a square canvas.
The foreground spans the full width and height without an outer transparent margin;
the letter openings remain transparent. The same normalized vector geometry drives
web, desktop and both mobile clients, including monochrome notification and widget
templates. General icon exports preserve alpha. Apple launcher and touch artwork
uses an opaque white backplate; macOS and Android adaptive launchers apply their
platform safe areas separately, rather than embedding those margins in the master.
Notification images fill their own canvas. Existing icon export commands regenerate
the distributed assets and check that they agree with their sources.

## Execution boundaries

The server serializes intent into durable events and runs side effects after the
transaction commits. Provider adapters own protocol differences. Clients render
shared contracts and persisted state rather than independently deciding when a
task has settled. Provider execution ending and workspace finalization are separate
milestones; finalization must preserve Stop, cancellation and rollback behavior.

The chat's right panel keeps project issue browsing and workspace specifications
alongside pull requests. Pull request lists and details and issue details load on
demand, so opening a thread does not load those panels before they are needed.

Forge and issue tracker drivers load when their operations first need them.
Repository identity refinement only loads the driver that claimed the repository,
or tries the available drivers when no provider has claimed it. This keeps unrelated
integrations out of server startup while preserving provider-specific behavior.

Mobile attachment flows support taking a photo, and the Nitro client supports
image galleries, video previews and document attachments. Native pickers prepare
uploads before sending; photo imports stream to files, and document selection
avoids leaving redundant temporary copies.

Specification reads are bounded. Ordinary Markdown without opening frontmatter is
identified from a bounded prefix; oversized or unreadable spec candidates keep the
scan incomplete and block structural writes. Missing workspace roots fail rather
than appearing as valid empty graphs. Reads report incomplete scans and clipped
results, preserve relationship identities, and include completed tasks when callers
explicitly select task specs, completed status, or completed-task visibility.

## Code and specification synchronization

Code changes require the changed workspace folder's root `SPEC.md` to describe the
resulting functionality, boundaries and design. Related specifications continue to
own their detailed decisions. A missing root specification must be created with a
unique `id` and a `type` in YAML frontmatter so it participates in the spec graph.
Read-only and documentation-only turns do not require a specification edit.

The environment checks code and specification changes against the turn's captured
baseline before workspace finalization succeeds. A frontmatter-only edit, comment,
whitespace change or unchanged body cannot satisfy the prose requirement. The spec
graph must be complete and free of structural errors. Imported Git changes are
excluded from the code changes attributed to the agent.

A failed check records a visible error and fails the run. For a main thread in
Full access and Default mode, the server can request at most two correction turns.
Corrections retain the original code baseline, so a documentation-only correction
must still satisfy the original code change. Stop, cancellation, a newer user turn,
archival or a permission change must prevent an obsolete correction from starting.
Delegated tasks report the failure to their parent for recovery rather than
starting an independent correction after their result has been delivered.

The automatic check proves a substantive body change and a valid graph, not the
semantic correctness of natural-language prose. The agent must inspect the final
diff, describe the actual behavior, and report any remaining blocker honestly.
