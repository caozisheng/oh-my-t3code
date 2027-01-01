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

Workspace editor saves compare the revisions the client read with the current file
under a per-file lock, preserving a newer disk edit instead of overwriting it. A
repeated save of the same content succeeds, and existing UTF-8 byte-order marks
survive. Saves through hard-linked paths also serialize on the shared inode,
always acquiring the path lock first. Specification mutations keep their version
checks and atomic replacement through the same workspace path boundaries.

## Application identity

Desktop, web, and both mobile clients use `Oh-My-T3code` as the application display
name, retaining their existing channel suffixes. Launch metadata, in-app wordmarks,
and the documentation and marketing sites use the same capitalization. The desktop
renderer receives its runtime brand through the preload bridge. Windows uses a
distinct OMT3 installer identity, install directory, uninstall entry and update
cache so it can coexist with T3 Code. The apps can open the same user data and
local environment in turn. Windows packages follow the OMT3 release channel
and identify the source release by its commit. A local packaging change does
not assign a new release version. Other platforms retain their application IDs.

Oh-My-T3code uses a bright blue (`#008CFF`) rail-style OMT3 icon on a square canvas.
The foreground spans the full width and height without an outer transparent margin;
the letter openings remain transparent. The same normalized vector geometry drives
web, desktop and both mobile clients, including monochrome notification and widget
templates. General icon exports preserve alpha. Apple launcher and touch artwork
uses an opaque white backplate; macOS and Android adaptive launchers apply their
platform safe areas separately, rather than embedding those margins in the master.
Notification images fill their own canvas. Existing icon export commands regenerate
the distributed assets and check that they agree with their sources.

## Execution boundaries

Desktop thread pop-outs share the main renderer's connections, drafts and thread
state and show their own files, diffs, terminal and thread details. Closing a
pop-out returns its thread and stored panels to the main window. Conversation
panels open the conversation's own page while a thread is popped out. File
selections can be quoted into that thread's composer or annotated with comments.
Trusted custom frontends
can replace the desktop renderer while the existing backend and agents continue
running. Frontend selection is local to the device and preserves its connections.

Browser tool guidance is delivered only to provider sessions with browser access,
including when access changes during a conversation. ACP first-turn and mode-change
prompts place `<user_request>` ahead of signed `<t3_code_instructions>` so provider
compaction preserves the user's request, while the fork's `<t3_code_session>`
guidance continues on later prompts independently of browser and device guidance.
Passkey requests in server-hosted browser tabs fail after a 30-second timeout rather than
hanging indefinitely. Desktop local environment sessions renew before expiry and
re-authenticate when another device revokes the local session.

Windows desktop releases keep the unpacked payload within 160 files. Windows
packaging skips prepared server bytecode, whose file count grows with the loaded
server module graph; the server uses its writable user cache at runtime. macOS
and Linux retain prepared bytecode generation. Release checks cover ASAR structure,
required native files and packaged runtime probes. The Windows workflow builds
the desktop and Linux x64 and arm64 SSH runtimes from one commit and publishes the archives with
their SHA-256 checksums. The Windows installer also carries the x64 archive.

SSH pairing reuses a responsive host service and its matching CLI when available,
using atomic remote install and launch locks with serialized stale-lock removal.
When a host needs a runtime and the remote download fails, the desktop can transfer
the matching bundled or downloaded archive over SSH. Both ends verify its checksum
before use. Closing a tunnel leaves an independently running host service intact.

Windows standalone CLI distributions are built manually from the selected Git ref
on a Windows x64 runner. The ZIP includes the embedded Node runtime, web client,
resource monitor and native runtime dependencies so the target machine needs no
Node.js or npm installation. Provider CLIs and their authentication remain external.
Before publication, the extracted package must report the expected version and
serve its web client with an empty `PATH`. Windows CLI release publishes the
unsigned ZIP under `cli-windows-v<version>.<sha8>`, bound to the full source commit.
New releases remain drafts until upload succeeds; retries replace the matching
release's ZIP and reject a mismatched tag. CLI releases never replace the repository's
latest release or its desktop updater feed. Actions artifacts remain available for
30 days alongside the published release.

GitHub Release identities combine the corresponding upstream application version
and exactly eight source commit characters with a dot, such as `0.1.15.01234567`.
Desktop tags use `v<identity>`; Android and macOS keep their platform prefixes.
Desktop installation versions use the same identity as legal SemVer
`X.Y.Z-g<sha8>`. Release metadata and updater manifests bind that version to the
full source commit. Packaged stable Windows x64 fork builds discover candidates
through a five-second unauthenticated GitHub `releases/latest` request shortly
after startup readiness and then on a jittered six-hour cadence. Only a
published stable `vX.Y.Z.<sha8>` tag with the exact existing Windows installer and
`latest.yml` is accepted. Numeric `X.Y.Z` determines ordering, and a different SHA
at the same triplet is an update. Lower triplets are never offered. The validated
tag pins electron-updater's generic feed to that release; the manifest's internal
version and full commit must match its tag. Electron continues to own installer
checksum verification, downloads and coordinated installation. This Windows path
does not request release identity documents or GitHub commit comparisons, and
failed discovery is reported as a failed check rather than as up-to-date. Mock
updates, managed mirrors, other platforms and other channels keep their existing
feed and comparison paths.

On those existing paths, packaged desktop identity embeds the full commit so the
updater can verify ancestry against the installed build. The updater rejects
mismatched identities, upstream version regressions and commits that GitHub cannot
prove are descendants of the installed commit; hashes never determine version
order. Identity document requests follow bounded HTTP redirects to GitHub's release
asset storage before checking the final status and validating metadata; a redirect
loop or an invalid final document still fails the check. Download replacement,
recovery and remote update targets use that same ordering. Ancestry checks request
a later comparison page: GitHub repeats the commit relationship summary there
without the first page's file patches, so a large source change does not force the
updater to download diffs within its identity-check timeout. Request traces
distinguish release metadata from commit comparison failures.
Legacy builds with independent
three-part versions can transition by their embedded full commit rather than by
their unrelated version number. Older installed updater code needs a manual
upgrade to adopt this comparison. Existing three-part release metadata remains
readable; a repeated release must retain its version and full source identity.

Linux desktop releases manually add x64 AppImage and Debian packages to an
existing published stable release. An omitted identity selects the most recently
published stable release without ordering commit hashes. Builds use that release's
source tag and internal version and verify its full commit and database compatibility
metadata before uploading packages, then the Linux updater feed. Retries replace
Linux assets while preserving Windows assets, compatibility metadata and latest
release selection. Linux and Windows workflows serialize publication to shared
stable releases through one concurrency group. Linux ARM64 is outside this
workflow's scope. User-owned extracted AppImage installations offer a manual
update from the fork's releases page instead of invoking the installer, and Linux
`.deb` automatic updates verify `dpkg` ownership of the running executable so
repackaged or unmarked copies stay disabled. The shell installer parses minified
GitHub release responses and preserves a desktop app's `t3` launcher when its
release triplet is newer than the default stable channel. The Linux release invokes the dedicated packaging command,
which selects x64; the workflow supplies version and output settings without
repeating the command's architecture option.

Desktop updates offer available releases without automatically downloading them on
metered connections or machines that the backend has not measured as always on; an explicit
download remains available. They prepare downloads
before asking to restart and bound automatic retries for repeated failed offers
across restarts, persisting pending install
and restart markers alongside packaged feed metadata. Installation consumes
the prepared version without refreshing it to a newer release during confirmation;
if its cached file is missing, recovery downloads a compatible version again.
Remote update preparation applies the fork's version comparison within one release
track and compares core versions across tracks across both available offers and
downloaded builds, evaluating download acceptance against the refreshed feed offer
before transferring bytes and bounding stale feed answers so neither an older feed
offer nor a cached build below the requested target can be downloaded or reported
ready to install. A stable release cleared by
a guarded track switch remains on offer across later update checks until the
installed build leaves its current track. On non-macOS platforms, desktop builds
can also keep agents running in the system tray when closing the window. Linux
URL handlers atomically update desktop entries and preserve the launching
installation's T3CODE_HOME alongside the fork's display name.

Server release discovery keeps OMT3's stable GitHub release source and validates
its compatibility metadata. Successful lookups, including an absent release,
are cached briefly; failed requests expire immediately so a retry can recover
without waiting for the successful-result cache lifetime.

Android APK releases identify builds by mobile application version and source commit.
Different commits publish to distinct tags even when the app version is unchanged.
Retries reuse the matching release and replace its APK asset; new releases remain
drafts until the upload succeeds. Release lookup errors stop publication, and old
version-only releases remain available.

macOS desktop releases are manually built from main for Apple Silicon only. The
workflow uses the existing ARM64 desktop packager to produce a DMG and ZIP without
Developer ID signing or notarization. Version-and-commit tags isolate these
downloads from the Windows stable updater release. Retries replace the same
release's assets; new releases stay drafts until both uploads succeed and never
replace the repository's latest release.

The server serializes intent into durable events and runs side effects after the
transaction commits. Assistant citation markers are expanded centrally during
prompt context assembly and continuation preparation before provider adapters
receive turn text. Provider adapters own protocol differences and load their
execution code and SDKs on first use; capability discovery does not initialize
every provider. Lazy text generation forwards local review requests while the
provider's existing read-only investigation declaration still gates reviewer
selection. Clients render shared contracts and persisted state rather than independently deciding when a
task has settled. Provider execution ending and workspace finalization are separate
milestones; finalization must preserve Stop, cancellation and rollback behavior,
recording late-captured interrupt and completion timestamps at the provider
turn's terminal timestamp while failed `SPEC.md` synchronization still settles
the run as failed and schedules bounded correction.
When rollback replaces a provider's native session, recovery carries forward only
kept runs and their history. Handoff coverage ends at the last kept run, and the
replacement session starts the resumed turn with the current delivery policy.
Rewinding marks all discarded checkpoints stale, including failed snapshots and
linked project roots, so later rewinds do not warn about already restored work.
Rewinding past a clear boundary discards its native session and restores inherited
context. When proxy variables are configured, the server's HTTP/1.1 proxy
dispatcher and merged provider instance environments preserve existing `NO_PROXY`
entries and `*`, consolidate case-insensitive `NO_PROXY` spellings on Windows, and
append missing IPv4 and IPv6 loopback hosts so local authenticated T3 MCP
connections bypass HTTP proxies while proxy-free environments remain unchanged.
Codex turns retain their source attribution across continuations, isolate
slow session resumes per thread, ignore late MCP startup reports from already
unloaded threads, unsubscribe and resume a native thread before the next turn
after a T3 MCP startup failure without surfacing user sign-in notices or
weakening MCP elicitation checks, send restart continuation prompts to the
provider, and stop subagents that outlive their finished root turn. OpenCode turns
close active blocks when the OpenCode server exits, preserve shared MCP servers
until the last session unloads, let Stop end dropped turns,
report lost background subagents without leaving threads waiting on them, and
continue answering after older database restores. Providers that opt out of native
subagents route subagent work through `delegate_task` while retaining the fork's
`<t3_code_session>` guidance on follow-up prompts, and agents can delegate tasks
into another project on the same machine with inherited or discovered worktree
repositories. Antigravity turns stop continuing aborted planner streams, recover
stuck EOF sessions, and treat stalled blank replies as failures rather than
completed runs. ACP registry adapters recognize
quota errors with their reset times, and chat command output renders normalized
text without full terminal-screen emulation. Cancelling a workflow step
after a restart stops its own rerun. Checkpoint ref updates bypass repository Git
hooks, and storage cleanup removes deleted threads' checkpoint refs even when live
refs exceed listing limits. Rollbacks without enough disk room for database
snapshots wait rather than terminating the service. In-turn stream retries drop unfinished partial replies superseded by a
later reply while keeping completed, latest and asynchronous non-empty replies;
empty Codex assistant messages are omitted rather than published or treated as
superseding a non-empty reply.
Queued requests that wait for a result remain attached to the selected message
when Send now interrupts checkpoint work. Editing a queued message preserves its
existing context mentions when the run starts and the edit returns to the composer.
Removing a queued request reports cancellation to its caller. Deleting a thread or tearing down a manual checkout preserves task folders and
nested worktrees still used by another thread, including archived threads, until
those threads are deleted. Worktree handoffs resume automatically on the next turn,
and environment moves interrupted by a restart resume once an archived thread is
unarchived.

Experimental thread groups organize related threads across projects and linked
machines when enabled on each host. Web, desktop and both mobile clients manage group membership.
Disabling the setting hides groups without discarding them.
The Nitro client also provides its thread's activity view and title actions.
Direct pairing of a route discovered through T3 Connect creates a renewable host
pairing bound to the device's session key, so the route can survive relay outages.
Signing out or switching Connect accounts removes these routes from the client.
Loopback hosts linked through T3 Connect expose listeners on available private
interfaces only while the link is enabled. Linux virtual-machine detection and
cloud metadata detection exclude virtual hosts' private LANs from automatic
discovery while retaining tailnet addresses; an explicit LAN bind remains
available. Only addresses with a successful listener are advertised, live config
discovery streams updated endpoints as links open or close, and plain-HTTP
Tailscale IP endpoints are omitted when Tailscale Serve owns the backend port
over HTTPS. Metadata
probing is a host dependency so listener tests cover cloud and local environments
without contacting a real metadata endpoint.

OMT3 builds use the public T3 Connect settings from the example configuration
when no custom Clerk or relay settings are present. Builders can disable these
defaults with `OMT3_CONNECT_DEFAULTS=0`. A custom deployment supplies its own
configuration as a unit to avoid mixing tenants and relays.

People connected through a direct local or Tailscale route can upload files up to
2 GiB. Relay routes and agent attachment tools retain the 50 MiB file limit.
Persisted attachments encode larger files with a capped legacy size and a separate
full size, allowing older readers to keep loading the thread.

Usage limit displays on web and both mobile clients can show consumption instead
of remaining allowance through the shared Appearance preference. The preference
changes bar direction and labels while preserving the provider's underlying quota.

A continuation after T3 interrupts a failed provider turn identifies the server
failure, so the agent does not mistake it for a person's request to stop. Stopping
a pull request watch reports an existing snooze that still keeps the thread out
of the inbox. Fork PR guidance preserves upstream's explicit user opt-out (unlinking
PRs and unsettling the thread before merging when the user wants no PR links or
wants the thread kept open after merges) while continuing to monitor newly created
implementation PRs until merge or closure and using host PR tools when available.
Initial turn starts join waiting steers arriving during worktree setup alongside
the delivery session wrapper for threads with pull request automation, and thread
shells carry both `pullRequestAutomation` and `lastResultAt` so quiet scheduled runs
do not hide unread results.

Terminal startup keeps the fork's reservation against overlapping workspace
restores and uses the shared folder lease with a separate terminal startup lock,
passing bounded history-tail limits without joining full output buffers.
An unrelated Git commit or push therefore does not delay opening a terminal,
while operations that rewrite its workspace still exclude startup.

Startup refuses databases with incompatible recorded migrations before opening
them for writes. Desktop surfaces that refusal without repeated restart attempts;
recovery offers retain the fork's verified release identity and commit ancestry
rather than ordering commit hashes. Recreated worktrees undo interrupted worktree
removals and retain pending setup on disk across failed hooks, stopped turns and
restarts, including project-local worktrees. Non-macOS servers advertise
`createWorktreeAhead` to prepare early worktrees while typing, while ensuring the
worktree parent directory exists before moving an early worktree or checking out a
new one.

Task lists retain nested steps and stop showing a completed reporter run as active;
a resumed reporter run restores its recorded task statuses.

Composer undo history survives switching chats. Web and desktop let Tab and
Shift+Tab indent every selected list line, keep queued follow-ups in order between
turns, and retain the followed chat position as panels resize. Find in thread
remains responsive for long literal search patterns and supports stepping through
matches with the platform's forward and backward find shortcuts.
Web, desktop and both mobile
clients let users disable image attachment resizing, preserving original images
when selected, and keep attachments in the order they were added across asynchronous
preparation. Terminal composition previews input-method text at the cursor
before committing it to the shell.

Automatic project pulls operate on tracked default branches without local commits.
Their background status fetches catch up after another Git operation releases a
busy remote. Onboarding preserves an existing origin URL rather than replacing
the repository's identity.
Repeated Git status failures back off separately for each checkout; slow scans
also delay their next attempt, keeping unavailable or large workspaces from
continually consuming background Git capacity.

Repository discovery starts at depth zero for the project root and scans two
levels by default. Independent repositories with a `.git` file remain discoverable;
linked worktrees and declared submodules follow the repository that owns their history.
Default discovery prunes ignored folders when their symlinks cannot change which
repository is retained, and shares submodule declarations within each discovery.
Environments and project overrides can set a depth from one
to twenty and choose whether to descend into repositories. The server bounds both
the directory walk and concurrent filesystem probes, retains tracked repositories
when the depth decreases while deduplicating Windows repository paths case-insensitively,
and resolves real paths when guarding busy checkouts across symlinked tracked folders. Task folders persist their base branch so
repositories added later start from that base while existing repositories stay on
the thread's renamed branch. Web
and desktop let users change the depth directly for all connected environments
that advertise support, with narrower scopes available for individual overrides.
Both mobile clients show scan depth and nested repository controls when every
target in the current selection supports repository scan settings. Narrowing a
mixed selection to a supported environment enables editing for that scope,
subject to the user's write permissions and managed settings.

Worktree creation settings expose Start from new worktree as a switch over the
existing default workspace mode. Enabling it selects a fresh worktree for new
sessions; disabling it selects the local checkout. It shares environment and
project overrides, persistence and remote synchronization with the Threads
workspace setting and the workspace choices in both mobile clients. Explicit
per-session choices remain authoritative. Existing non-Git fallback and the first
thread exception for newly created name-only projects continue to apply.

In web and desktop drafts, the workspace menu and details panel list worktrees
from loaded, unarchived conversations in the same project and environment.
Each path appears once, newest activity first, excluding the current worktree.
The previous-worktree shortcut selects the first entry. Reusing a worktree
changes the draft target without checking out a branch or creating a worktree.
Selecting a previous worktree shows its branch in
the current workspace control and menu. When the branch is unknown, the
worktree folder identifies the selection. The full path remains available on
hover, and the details panel can copy it without changing the selection.

Between turns, a conversation using its project's local checkout can create and
switch to a fresh worktree on the same environment. Web and desktop offer the
action in session details, and both mobile clients offer it when moving a thread.
Web and desktop move threads between projects through the project picker while
retaining the confirmation dialog for continuing without a project and for
mid-chat worktree isolation.

Confirmation closes the dialog or sheet as soon as the request starts. The client
tracks preparation by environment and thread, so navigation leaves the request
running and returning to that thread restores its progress. While a move is
pending, clients subscribe to its latest project check, fetch, checkout, submodule
and setup-script stages. Checkout percentages come from Git. Move progress is
isolated from retained launch snapshots and launch cancellation. The move ends
when the workspace is bound and script startup has been handled, without waiting
for the script to exit.

During preparation the draft stays editable and inline worktree setup cards
scope live elapsed-time ticks to the thread's owning environment. The affected
thread pauses sending to avoid routing
a turn to the old checkout. Other conversations keep their send controls.
The pending state clears when the request settles, and a failed setup script has
its own warning when the checkout is already ready.

Creation uses the project's configured start-from-origin policy and leaves
uncommitted and untracked files in the checkout. The server checks for unfinished
work and pending checkpoint capture before binding the new workspace. The same
thread retains its conversation, and subsequent turns open their provider session
in the new directory.

Web and desktop Add provider uses the two-step provider and details wizard while
retaining the `oh-my-pi` local ACP preset (`omp acp`) with editable command and
arguments directly from the provider step.

Conversation timelines put the last finished turn's average output tokens per
second at the trailing edge of its work timer. When another turn is working, its
live timer carries the value labeled as the previous turn. A finished turn with
no work timer shows the metric below its reply. The rate is tied to the measured
run so that an older completed timer cannot pick up a newer turn's value.

The client computes that rate from the thread outline by dividing the main
agent's recorded output tokens by the run's elapsed time from start to completion.
Tool execution and waits inside that interval contribute to the elapsed time.
Child work and local commands contribute no tokens. The metric appears only for
a successful single-attempt run with complete root-provider output usage, a
positive output count and a positive elapsed duration. A newer finished run that
does not meet those conditions clears the displayed rate.

Generated branch names have a bounded response wait so a stalled naming request
cannot block an agent from starting on its temporary branch. Shared text-generation
runners enforce that wait unless the provider times its own response separately
from startup. Read-only local review capability remains an independent declaration.
Custom naming receives the project title and the actual worktree HEAD as reference
data after checkout, so project/issue/SHA instructions do not depend on the model
guessing repository identity or reading files. Providers preserve the complete
custom name, including case, without adding a prefix or suffix; branch rename
appends a free numeric suffix when that name is already taken. Generation or
rename failures keep the temporary branch and report a concise failure summary
in the thread without echoing the generation prompt. Codex background text
generation explicitly disables approval prompts while keeping its read-only
sandbox, including when user launch arguments request human approval. When a
non-investigation text-generation request fails before exhausting its response
wait, generation tries up to two distinct ready fallback selections—for branch
naming, preferring the configured general text-generation model and the
session's own model without turn-only reasoning options before other ready
text-generation providers or live snapshot models. Codex fallback deduplication
tracks both the requested slug and the effective catalog-dispatched model so an
unlisted default slug cannot re-invoke a custom model that already failed. When
no fallback succeeds, branch naming retries transient overload, rate-limit,
connection or MCP-list precheck failures once while skipping retries for
timeouts, authentication or quota refusals, and missing-channel errors. If
fallback settings cannot be read or every eligible candidate fails or times out,
the request fails with the primary error and preserves the temporary branch.

The chat's right panel keeps project issue browsing and workspace specifications
alongside pull requests. Its Add panel surface menu lists Specs directly below
Side chat; selecting Specs opens the workspace specifications in the right panel.
The Subagents panel groups related agent threads and opens their inspectors on web
and mobile. Child agents also appear inline with the work they perform; the mobile
timeline exposes their inspector from that work and counts active workflow agents
directly without a duplicate standalone subagents pill segment. Web keeps Subagents, Issues and Specs as distinct panel surfaces; the
React Native inspector supports both Agents and Specs without replacing either
route, while the Nitro thread view refreshes its read-only `specStatus` query across
workspace mutations. Shared lineage state resolves related threads across connected environments.
A subagent opened in a web side panel has a titled header and read-only status bar,
while keeping its composer and side-chat-only actions unavailable.
Pull request lists and details and issue details load on
demand, so opening a thread does not load those panels before they are needed.
Public forge pull request links remain on their own host even inside self-hosted
projects.

Web and desktop can dispatch an issue from its row or details into a normal
new-thread draft. Dispatch fills an empty composer with an editable, localized
request to address the issue and report the results and verification. Changing
the interface language updates unchanged suggestions in unsent issue drafts,
including drafts outside the current view. Edited text stays as written. Removing
the issue clears the unchanged suggestion and preserves edited instructions.
The sidebar identifies drafts by issue key and title until the suggestion is
edited. The reference keeps the source environment and project for viewing
the issue as the user changes the execution target. The
usual project defaults and workspace choices apply. Opening the draft starts
no work and makes no tracker changes.

Sending includes the issue scope, key, title and URL alongside the user's
instructions. Each successful launch independently requests a thread link on
the execution server. A failed link must not retry the launch. Project IDs
are local to a server, so a different execution server reads through its own
target project. Issue details match visible loaded threads across environments
by tracker identity without broadcasting the issue to other servers.

Web and desktop keep personal issue tracking and archives in client-local
storage, scoped to the source environment and tracker identity. The project
panel shows only its own references. Saving a link requires a successful
preview through an existing project on the same tracker host. A new repository
on that host can be read without changing the project's sources. Only the
issue reference, display key, title, URL, last known issue state and tracking
state are retained.
Successful dispatch links start or resume tracking. Archiving, restoring and
removing a tracked issue leave the remote issue, conversations and worktrees
unchanged.

When the composer context strip is visible, web and desktop show the last
completed turn's average output rate immediately before the repository badges
and branch control. At every width the strip shows just the number and TPS
unit, with the full localized label on hover. With the strip hidden, the timeline retains the rate.
The two placements share the same complete root usage and elapsed-time checks.

Thread details expose Repositories as an independent visibility choice. Existing
Git actions preferences seed its initial visibility; later changes to Git actions
preserve the repository section's visibility. Todo and Specs remain available.
When an open details popover fits beside a preview, it moves into the inline card
and stays visible. Its popover flag clears, so returning to a narrower layout does
not reopen the popup until the user asks.
The chat status groups watched pull requests into one activity indicator across
clients. Relay activity updates are bounded per environment, and hosts back off
when the relay reports that the environment has reached its limit.

Linked GitLab issues refresh their summaries in bounded batches without loading
each issue's discussion. Opening an issue still loads its full details on demand;
self-hosted HTTP protocol and port resolution continue to apply to both paths,
keying detail caches by the configured source origin or the binding's request
authority (`host[:port]`). Automatic GitLab bindings on a custom HTTP port reuse
a portless `glab` login from its configuration file when its saved `api_host`
targets that exact `host:port`, while retaining explicit `GITLAB_API_HOST`
isolation and remote HTTP protocol inference.
GitLab settings can add read-only project issue list URLs to an environment.
The GitLab provider row expands to show sources grouped by project. Adding several URLs previews new repositories and skips duplicates. Removal is confirmed per project. Each project retains its own list alongside
automatic bindings. Sources use the URL's scheme, authority and nested namespace,
deduplicate within the visible projects, and never grant write access. For an
explicit port on a configured issue source, a bare hostname login is reused only if its configured API
authority and protocol match. Removing a URL ends that binding on the next read.

For SSH remotes, the GitLab CLI uses the saved login's API endpoint without
carrying the SSH port into API calls. Explicit API addresses keep their ports.
The issue list skips inactive connections when another source is connected,
while preserving actionable errors and offline feedback for an offline-only scope.

GitLab merge request watches fingerprint individual job identities, statuses and
failure allowances alongside pipeline totals and downstream pipeline states. A
retry or a different failing job triggers fresh CI details even when aggregate
counts stay unchanged. Job reads stay bounded; incomplete job pages cannot claim
complete coverage and keep detail polling active while work is pending.
Merge request API calls recover a matching checkout remote's HTTP protocol and
custom port when a saved host contains only its hostname. Fingerprints, CI details
and comments use that same cached address resolution, so existing watches can
establish their baseline on self-hosted GitLab without being recreated. Explicit
origins remain authoritative; protocol inference for a specified port requires a
remote on that same authority.

Web and desktop session details expose opt-in PR/MR delivery beside project
scripts. Each session persists three switches: create after implementation, repair
CI failures and conflicts, and merge after CI passes. They default off; repair
requires creation and merge requires repair. Turning off a prerequisite clears its
dependent stages. New session drafts retain their policy across reloads and carry
it into the first run, including multi-model sends. Remote clients use the same
guarded thread metadata command.
The host queues delivery after a successful implementation checkpoint with changes
in the root workspace or a tracked repository, once no active work, child tasks or
pending requests remain. Blocked delivery is reconsidered when that work settles. A durable
command identity, startup recovery and an atomic current-run check prevent duplicate delivery and
reject stale work after Stop or a newer request. Delivery and PR-watch turns do
not start another delivery cycle. Provider turns receive the current policy when
their final prompt is composed, including portable history and session recovery,
and use existing forge operations and persistent PR/MR watches. When creation and
CI repair are enabled on an idle default-mode session with no non-watch background
work, the host also ensures an active watch on the session's open branch or
created PR/MR across run completion, PR sync and link updates, policy metadata
updates, and startup recovery—upgrading checks watches to merge watches when
automatic merge is enabled while skipping closed, merged, stack-dismissed, or
previously ended watches.
CI repair does not require a client to remain connected. Merge authorization still
requires complete passing checks on the current head and respects repository
approvals and branch protection. Missing credentials and unsupported forge
operations remain visible blockers; local AI review alone grants none of these
permissions.

Forge and issue tracker drivers load when their operations first need them.
Repository identity refinement only loads the driver that claimed the repository,
or tries the available drivers when no provider has claimed it. This keeps unrelated
integrations out of server startup while preserving provider-specific behavior.

Agents can create, list and delete Home Screen widgets through the owning server.
Widget content and updates remain bound to that environment; mobile clients select
and render the same persisted widgets, and thread history includes widget results.
Unsupported clients report their platform limitation without discarding the widget.

Mobile attachment flows support taking a photo, and the Nitro client supports
image galleries, video previews and document attachments. Native pickers prepare
uploads before sending; photo imports stream to files, and document selection
avoids leaving redundant temporary copies.

On web and desktop, moving the pointer from a sidebar link badge into its
preview keeps the preview in place. Hiding the row's hover actions can move
the badge without shifting the preview under the pointer.

Web, desktop and both mobile clients expose `Wrapped 2026` through the shared
`wrappedHistory` capability, command palette and route navigation while `T3Wordmark`
continues to render OMT3's rail mark. Web and desktop keep a dedicated Dashboard
button in the sidebar footer alongside Settings, Pull requests, Issues, Usage,
Wrapped 2026 and update controls. The footer accommodates those utility buttons and
update controls at the minimum sidebar width, including the manual update notice.
CommandPalette stays lazy-loaded behind its host wrapper while keeping thread
context drag overlays mounted.

On web and desktop, a Dashboard session card with keyboard or pointer focus
shows a continuous white border above its header and scrollable contents. It
replaces the running-session gold outline until focus leaves the card. Wheel
input over the selected card scrolls only that card. Elsewhere it scrolls the
dashboard. Escape clears the selection, and double-click or Enter opens the session.

Both mobile clients expose Dashboard as a main navigation tab, immediately after
chats in the default order. Its existing session cards open threads and Back
returns to Dashboard. The Settings index no longer lists Dashboard as a settings
page; navigation preferences continue to control tab order and visibility.
Nitro Dashboard uses the shared navigator in collapsed mode, preserving its
single-stack Back behavior while presenting detail sheets through the same
navigation machinery as the other tabs and highlighting its overflow row in
Settings split views when Dashboard is placed in overflow.

React Native Dashboard session cards show a gold breathing outline while their
resolved status is working or preparing. The outline animates opacity on the
native driver without fading card content or blocking list interactions. It stops
when the card unmounts, Dashboard loses focus, or the app becomes inactive;
reduced-motion users see a steady outline. Idle and attention-required sessions
keep their ordinary borders. The Nitro Dashboard retains its static card styling
until its renderer exposes an accessible repeating animation primitive.

Web and desktop sidebar hover cards keep their established position as the pointer
enters them, even when row actions move the trigger. The card stays open while the
pointer is inside it.

New projects offer spec-graph enabled by default, creating and committing a minimal
root `SPEC.md`; disabling the creation option omits it. Imported folders are never
scaffolded. The filesystem remains authoritative: valid `id` and `type` frontmatter
in the selected workspace root's `SPEC.md` enables spec-graph, without a persisted
flag. Session details show read-only status from a bounded root-file read on opening,
without directory scans or polling. Workspace changes and explicit Specs refreshes
recheck status, so adding a root specification later enables the graph. Web and
desktop expose status beside Specs; mobile exposes the same status in its available
Specs surfaces. Read failures remain unavailable rather than claiming disabled.

Specification reads are bounded. Ordinary Markdown without opening frontmatter is
identified from a bounded prefix; oversized or unreadable spec candidates keep the
scan incomplete and block structural writes. Missing workspace roots fail rather
than appearing as valid empty graphs. Reads report incomplete scans and clipped
results, preserve relationship identities, and include completed tasks when callers
explicitly select task specs, completed status, or completed-task visibility.
Workspace directory listings combine `SpecGraphService` metadata with Git-index
filtering in large repositories and separate-git-dir checkouts so `check-ignore`
probes only untracked children rather than re-checking tracked paths, and extracted
translation catalogs across web, desktop and the shared mobile catalog remain
synchronized with current client message keys.

## Code and specification synchronization

For a workspace folder with spec-graph enabled, code changes require its root
`SPEC.md` to describe the resulting functionality, boundaries and design. Related
specifications continue to own their detailed decisions. A user request to
initialize or rebuild spec-graph creates a root specification with unique `id` and
`type` frontmatter. Ordinary code changes in disabled folders do not create specs
or require synchronization. An enabled baseline continues to require synchronization
if its root specification is deleted or damaged during the change.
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

CI build and test dependency installation uses responsive HTTPS Ubuntu mirrors
with bounded connection waits and failover. Both hosted Ubuntu and Blacksmith
mirror lists receive that configuration before package downloads begin.
CI checks formatting, lint and types together using the workspace's Effect-aware
checker, while desktop builds run independently. Mobile tests run separately when
both mobile and desktop packages are selected, preventing their transforms from
competing with desktop compilation. CI uses shallow sparse checkouts
and fork test-result caching while gating sharded server tests through the shared
`changes` job and retaining GitHub-hosted Ubuntu runners, bounded
mirror failover for build dependencies, conditional release-script tests when
upstream release workflows are absent, and the fork's `android_build` job.
Contract consumers import their owning modules through explicit package subpaths,
including the fork's specification and local review contracts. There is no root
contract barrel. Effect modules likewise use direct namespace imports, keeping
server and client dependency graphs limited to the modules they consume.
Long-running client-runtime benchmark tests declare an explicit test budget so
hosted runner scheduling does not turn a completed virtual-time benchmark into
a default timeout failure.

The shared session database uses upstream migration identities so T3 Code and
OMT3 can read the same history. Startup recognizes the contiguous legacy OMT3
sequence beginning with LocalReviews at 134 by both number and name. It snapshots
the file before realigning that history in a transaction. Unknown sequences
remain subject to the compatibility check. OMT3 stores local reviews and policies
in a sibling `omt3.sqlite` database and imports existing review records from the
shared database read-only on first initialization. Server updates on btrfs and XFS
back up the database before stopping the server, and startup progress identifies
the large fold-index, widget-output, turn-usage and turn-planning migrations
before they run.

Migration modules load on demand and each migration commits independently, with
bounded file prefetching on macOS and Linux before heavy index builds (including
migration 185) on large databases. The shared history includes indexes and cleanup
claims for active thread groups, webhook delivery order, guest shares, run updates,
workflow runs, live forks, timeline history, legacy command receipts, CJK message
search, provider native thread lookups, provider turn usage, pending merge-back
transfers, remote delegated tasks, turn planning, live window reads, task-folder
base branches, deleted worktrees, pull request watch candidates, remote results,
deleted thread cleanup claims, latest authored messages, reduced event-index writes,
resuming messages, running native subagents, refreshed multiline and quoted
inline-code message search text, shared-session subagent lookups, persisted
agent thread-launch completion notices, subagent thread lookups and run-instance
execution order (through migration 192, with long-migration
warnings for 184–186 and 188). Upgrading through the current migration head preserves indexed webhook
delivery order without a temporary sort. Legacy OMT3 databases that already contain
some or all of these indexes keep their progress during alignment. CLI access to a
current database leaves WAL checkpointing and maintenance to its running server.
Schema upgrades, including legacy fork alignment, require the server ownership lock
before they change the database.

Transport RPC groups share the same guarded domain services across clients, including the
fork's specification and local review operations and Settings guest-share management, while provider turns keep both
scheduled response context and session delivery automation instructions. External
MCP clients require source-control write scope to create or mutate tracker issues
while keeping read access to bounded issue bodies and paginated issue comments.
Web theme tokens pair OMT3's `--color-brand-mark` (`#008cff`) with explicit
zero-chroma `oklch` neutral overrides for older Chromium engines, hidden models are
excluded from `@` composer suggestions across clients, and Android mobile connects
through the native `t3-web-socket` OkHttp client with raised per-host concurrency.
Committed
agent context budgets track the combined system-prompt append, developer-context and
MCP tool-list byte sizes across upstream and fork toolkits so instruction or schema
growth stays explicit. Maintenance
exposes agent feedback with on-request collection by default, and the CLI provides
read-only usage commands. Managed policy compatibility baselines include the fork's
local review, repository scan and project-local worktree settings so policy
validation and locks cover every manageable environment setting. Dashboard session
details resolve provider usage through the shared environment usage state,
composer silent selection updates preserve collapsed cursor snapshots without
overwriting persisted per-draft selection ranges, and
right-panel file previews settle line-reveal requests, carry over dialog reveal
identities when moving a file from the preview dialog to the right panel, and
keep recent Office document previews and file surface identities scoped per
workspace root across multi-repository workspaces.
The upstream ban on mocks in new tests also applies to this fork. Its existing
mock-based regression suites remain in the explicit legacy baseline, preserving
their coverage while new suites use real layers, Story tests or scenarios;
orchestration scenario runners wait for a pending user-input request's projected
question turn item before filtering shared multi-provider fixture answers
against its question identifiers, SQLite worker batch assertions ignore
background WAL checkpoint notifications and non-query control messages, and real
Cursor SDK protocol tests omit host sandbox flags, drain cancelled runs, and
isolate synthetic bearer tokens per test on the shared loopback backend so
suites pass deterministically on GitHub-hosted Ubuntu runners and Windows
checkouts without unprivileged user-namespace sandboxes or cross-test stream
retries.
CI jobs whose sparse checkouts omit native mobile modules run filtered workspace
installs matching the checked-out desktop, web, server, script and root packages
so frozen-lockfile installation succeeds without fetching excluded local modules.

Temporary Git failures during scheduled thread preparation remain retryable, so a
one-time task is not lost when fetching its worktree fails. Cleaning up a resumable
thread's worktree records its checked-out branch or detached commit, and continuing
the thread restores that checkout. Checkpoint rollback preserves local files the
turn did not change, including files protected by earlier ignore rules.

## Local review

Complete patches stream to temporary files tied to the immutable snapshot. The review domain serves those patches, repository manifests and pinned source through a scoped read-only evidence interface with explicit pagination. Repository keys separate equal paths, and Git object reads provide both base and head content without following checkout symlinks or exposing arbitrary filesystem paths. Changed-path, numstat and binary inventories are parsed as streams; a single file's patch exceeding the per-batch patch budget splits on hunk, line or UTF-8 boundaries into ordered, bounded patch-part batches with file headers, continuation line numbers and manifest part metadata rather than failing or truncating. Splitting advances past file and opening hunk headers before falling back to UTF-8 codepoint boundaries, so a single oversized line never emits a header-only batch or corrupts multi-byte characters. Exceeding the inventory or single-file safety cap produces a scope-limit failure with measured values and the bounded scope directory rather than truncating the range. A review records selected and explicitly excluded path counts and the largest directories, omitting batch totals until batching completes and surfacing the bounded limit directory in translated web and React Native scope-limit diagnostics. User-selected path exclusions apply consistently to the patch and required evidence; reference repositories remain included by default. Large ranges split into ordered, bounded model invocations against the same pinned snapshot, isolating high-line-count files before binary splitting so neighboring small files stay grouped while keeping each batch's path count, line count and patch byte budget within a single reviewer turn's inspection capacity. Every batch must complete its evidence protocol before findings can be reconciled or approval granted. A changed path's findings belong to the batch or patch-part batches that own that path for finding reconciliation and resolution; findings discovered through related source in non-owning batches do not duplicate that path’s findings. Failed and cancelled later batches retain predecessor findings without granting approval. Combined legacy text context exceeding the inline budget remains available as a scoped file. Clients distinguish snapshot preparation, interruption, reviewer invocation and invalid results so a failure before invocation does not advise changing models.

The large-patch file inventory uses Schema encoding so filenames remain unambiguous
and encoding failures remain part of snapshot preparation's typed error channel.

Binary review includes a scoped metadata file with each changed path's immutable
base and head object IDs, modes and byte sizes; added and deleted sides are explicit.
Git metadata is read in bounded batches without loading blob contents into command
output, while the text patch excludes binary payloads. The evidence interface
streams bounded byte ranges from base and head objects into hexadecimal results,
including deleted objects. Reviewers also inspect asset integration. A shorter
version may end before a requested range; that side returns
an explicit empty EOF result while the other side can still supply added bytes.
Metadata or headers alone do not prove correctness; content checks beyond the interface's
capabilities remain blocked. A policy denial never authorizes a different access path.

Evidence page limits are desired sizes that the server caps before allocating or
reading, rather than permission checks that reject a larger request. Server-capped
UTF-8 text pages stay well within the dedicated adapter's raised tool-output
token budget, so native truncation cannot silently replace the paging contract.
The evidence tool description, dedicated developer instructions and shared
evidence-protocol review prompt all require bounded one-or-two-page outputs per
tool or JavaScript execution rather than concatenating multi-page context,
patches or files into a single output that host truncation would clip. Mandatory
manifest and patch pagination carries explicit continuation offsets before page
content. Binary queries return a targeted range from both versions and do not
advertise a cursor that requires reading the entire asset; header-only tasks need
only their specified bytes. Its execution module loads only when a dedicated review is invoked.

Codex review uses a dedicated ephemeral app-server session in a scratch directory,
with no execution environment, a read-only sandbox and no interactive approvals.
Only the review evidence callback is handled by the host. Existing MCP servers,
plugins and hooks are disabled, and the session receives review-specific base and
developer instructions rather than the coding conversation or delivery policy.
The owning environment captures a handoff-sized bounded digest of the thread's
visible messages, plans and tool results for manual and automatic reviews,
applying shared command-output tail truncation and UTF-16-safe head-and-tail
excerpts on dynamic-tool payloads before incremental timeline selection so
verbose tool logs cannot crowd out task requirements or overload per-batch
inspection. Incremental selection carries omitted item counts and omitted item
identities across timeline pages, preserves earlier task requirements as well as
recent outcomes, marks omitted history, and serves the resulting digest as
paginated evidence in every review batch. Reviewers must finish
reading this context before concluding, but do not execute workflow commands from
it. Missing essential requirements remain a blocker. Cached conclusions also bind
to the captured context, so unchanged code cannot reuse approval after the task
requirements change.
Project instructions are accessible as pinned evidence, not as authority to run
PR operations. Required runtime capabilities must work under the existing managed
policy; startup failure has no fallback to shell investigation or another model.
An unavailable requested model fails before invocation instead of using the
catalog's default model while displaying the original selection.
The first evidence-protocol implementation supports Codex. Claude remains available
for other text-generation tasks but is not advertised as a local reviewer until it
implements this protocol; other providers remain unsupported for local review.

The server records which manifest entries and patch byte intervals were served,
merges duplicate reads, and requires complete manifest/patch coverage plus explicit
binary inspection before accepting a model conclusion. Missing pages, failed reads,
an exhausted or closed evidence scope and model inspection claims without actual
reads cannot yield approval or reconcile findings. Design review applies the same
rule to its design document instead of requiring a code patch. Coverage proves
delivery of evidence, not the quality of the model's understanding or tests it did
not run. Search results state their scan and match bounds; callers can use file
pagination to finish the inspection. Cancellation closes the evidence scope along
with the existing reviewer process and snapshot cleanup.

Automatic result reuse under the evidence protocol requires a prior completed
evidence record; legacy inspection claims alone cannot skip the new runtime.
Reused records keep that evidence provenance. Previous findings reach the reviewer
as structured review data independently of snapshot text, so repairs can verify
and resolve the original identities. Model output distinguishes locationless
design findings from source findings with a path; a finding cannot carry line
numbers without a source path. The final domain validation remains authoritative.
Locationless design findings may refer to the design document without naming an
actual repository; the document's virtual identity is not a source location.
Snapshot diffs, object metadata and object contents all disable Git replace refs
so a later replacement cannot change the evidence behind a captured object ID.

Preparing the immutable review checkout has no command deadline because a large
repository can take longer to materialize than an ordinary Git operation. This
exception applies only to that checkout command; other Git commands retain their
deadlines. The checkout remains interruptible: cancelling the review stops Git
and runs the snapshot's scoped worktree cleanup.

Local review independently checks an explicit design version or local Git changes without requiring a push or pull request. Changes can come from a thread's checkpoint range, an uncommitted working tree, a branch range or a local commit. A local commit target is one selected commit against its first parent; branch-range and thread targets cover multiple commits. A review captures immutable checkouts and repository identities before invoking a read-only structured reviewer. Capturing does not commit to the user's branch or alter their index. Incomplete inputs fail rather than becoming an approval. Fresh change reviews require an actual diff; re-reviews can inspect an empty diff when repairing a finding restores the baseline.

Review state and finding identities belong to the server and survive client reconnects. Model-provided labels identify existing findings only when they match a persisted ID; new findings receive server identities. Clients subscribe to bounded summaries and request full details when inspecting a review, showing both the checked version and each finding's verification state. A conclusion belongs to the captured version; current-workspace checks mark changed content outdated, and design cards compare the checked text with the displayed plan. Re-review uses the current design text and preserves unresolved finding identities. An agent claiming to have addressed an issue does not close it; independent confirmation or a recorded user dismissal is required. Cached results cannot skip outstanding predecessor findings or reset the current chain's repair count or reuse a different design's approval.

The review domain persists intent before starting its supervised provider effect, following the existing independent review-guide execution boundary. Database upgrades create the review storage alongside existing state, preserving V2 preview import progress and making repeat migration runs a no-op. Database compare-and-replace guards terminal writes. Cancellation prevents late results from replacing the record; startup interrupts runs whose process was lost instead of replaying a model invocation. Failed and cancelled attempts retain predecessor findings, and retries recover the last completed predecessor so failure cannot discard unresolved issues or repair rounds.

Failed review details may retain server-authored diagnostics alongside the review
summary. They identify the last preparation or invocation stage and the server
version. The Codex runner adds its CLI version when available, capped event and
command counts, terminal runner failures and normalized refusal hints. Dedicated
reviews additionally retain the evidence protocol, actual read/byte counts and
manifest, patch and binary coverage in details. These values come from the server's
evidence session. They survive reload through the existing guarded record storage;
older records need no backfill. Command counts stay zero when no commands execute.
Legacy Codex JSON events are bounded before parsing, with incomplete collection
marked explicitly. Command-output hints
(including tool-policy wording) remain distinct from CLI error events; either is
observational evidence, not proof that a policy decision was correct. The model's
summary is never parsed as diagnostic evidence.

Diagnostics are optional for older records and providers without Codex event data.
They are saved through the review's guarded record replacement, so late callbacks
cannot replace cancellation or a terminal result. Raw commands, command output,
file paths and credentials are not persisted in runner diagnostics; scope details retain bounded directory counts, bounded limit directories and user-selected exclusions. Diagnostic collection does not expand
the read-only reviewer's permissions or grant approval. Web and React Native review
failure cards show the detail fields with translated labels; bounded summary
subscriptions remain unchanged. Web and React Native surfaces also display scope counts, exclusions, the largest directories and live completed-batch progress while a review runs and after a limit failure.

Automatic review and automatic repair are opt-in through Local review settings. Review starts after the latest completed root run has a ready checkpoint and has no queued work, pending requests or child tasks. Completion, request resolution, terminal tool items, PR-watch updates and background-task updates re-evaluate readiness, so work finishing after checkpoint capture still triggers review. A durable request identity allows at most one automatic review per run. Failed, interrupted and delegated runs do not trigger automatic review. Both user-driven continuations and system-requested repairs carry forward the latest compatible review. Repair goes through the original thread's guarded queue with a durable command identity. Re-review inherits the delivered repair count, and the configured limit stops autonomous repair while leaving findings visible.

### Review boundaries

Transport handlers decode, authorize and call domain service methods. Review execution, snapshots, findings and repair coordination stay on the owning environment; remote clients and relay connections use the same RPC and subscriptions. Coding providers and reviewer providers are independent. A reviewer must actually support read-only investigation; unsupported selections fail rather than silently selecting a different provider.

Manual review controls show the pending start request and display a rejected request
in the review panel even when no review record was created. Shared client error
messages explain missing checkpoint history and offer explicit alternative review
ranges; a failed start remains retryable without implying that inspection began.

Environment and project Local review settings select the session reviewer and automation policy; project settings override environment defaults. Retired thread overrides no longer affect this policy, and legacy attempts to save an override fail explicitly while resetting one remains supported. The review policy is persisted as one complete settings value so sparse default removal cannot discard fields required to reload it. Reviewer fallback models use the same project scope as the policy, and Reviewer model pickers in both Settings and the Changes review panel announce their setting label ahead of the active model name while App settings search omits the removed update-track row. Changes retains its AI review entry, manual model and range selection, and explicit start action. Automation switches and repair limits live in Settings instead of the review panel. Web and desktop session details, command palette and the configurable review.open keyboard command open that same review panel. Results show progress, verdict and failure states, outstanding findings by severity, file locations and finding actions; cancellation, repair and re-review remain available. Review history keeps earlier attempts inspectable. Design cards retain explicit read-only review with a per-invocation reviewer choice. Mobile keeps manual change review controls and displays the same result distinctions; Nitro UI consumes the shared server policy without a new configuration surface. Mobile findings open the owning repository's file and line through the existing file viewer.

Bulk reviewer selection checks model availability and review capability on each
selected environment, and skips environments that cannot run the chosen reviewer.
Resetting the reviewer remains available across all selected environments.

Without an explicit reviewer in Local review settings, the effective project
settings supply the review guide model, then the source control writer model,
then the text generation model. A repair's automatic re-review keeps the reviewer
recorded for that repair. Manual model selection applies to the requested review
without creating a thread policy override. A manual override is labelled and can
be reset to Settings; changing the effective Settings selection discards an
older manual override, including when the settings later return to that value. The panel and automatic runner use the same project-scoped
reviewer fallback order and preserve its model options. Re-review from the web panel retains
the earlier review's repository restriction so it checks the same repository scope
against the new captured version.

Web and desktop thread details include an independently hideable and reorderable
AI review item, enabled by default in Appearance settings and the card's context
menu. It shows review progress, queued or running repairs, and the last reviewed
version's result. An empty thread with review automation enabled shows waiting;
one without automation or reviews takes no space. Repair activity is bound to the
recorded repair run, so ordinary thread work cannot impersonate a repair and a
failed or cancelled repair cannot remain shown as running. The indicator consumes
bounded review summaries and existing thread state, without fetching full findings
or checking Git currentness in the background. Clicking it opens the existing
change review panel. Without filesystem read permission, the item renders nothing
and issues no review queries, including when the session can write source control.
Review updates also refresh the effective thread policy, allowing a
policy change from another client to update an empty thread's waiting state.
Environment disconnection and review or policy query failures replace the activity
label with an unavailable state. Repair tracking also requires a live thread
projection without a subscription error; cached runs cannot claim that repairs
are still active while that subscription is unavailable. Opening the review panel
retains its requested expansion while the panel loads.

Review does not authorize a commit, push, pull request or user acceptance of a design. It does not introduce a Git commit gate or a TODO auto-commit policy. Reviewer tools do not modify source files; requested fixes run with the original agent's existing permission policy. Paths are validated per repository so equal filenames in separate repositories remain distinct.

Reviewer output must explicitly confirm completed inspection. A blocked verdict,
or an incomplete inspection even when labelled approve, fails the review with no
approval and preserves prior findings and repair counts. Only a completed inspection's
approve or request_changes verdict can enter the final finding reconciliation.
Required reads denied by
permissions must be reported as blocked, without escalation or invented findings.
Headless Codex investigation retains its read-only sandbox and disables interactive
approval requests. Approvals from the earlier protocol lack inspection confirmation
and are exposed as failed until reviewed again; automatic review cannot reuse them.
