# T3 Code and Tabs desktop parity

Compared the local T3 snapshot (desktop package 0.1.12) with Tabs 2.10.0, starting at commit `31816cf53`. The requested product surfaces are desktop, the web client, and their server. The native phone application and T3 Connect are outside this comparison. Direct peer environments can pair via an address and a pairing code. T3’s shipped guest links depend on the excluded T3 Connect transport. The implementation keeps Tabs as the base so existing Code OSS, Exchange, Overmind, and workspace features continue to have their normal entry points.

## The reported failure

The screenshot shows a Codex thread with `/goa` typed. Both providers declare `goal`, its argument hint, and the same description. Both server adapters already implement goal commands. The regression was in the live web composer. Its trigger accepted six built-in names. It rejected `goa` before the active workspace's provider commands or skills could be searched. The shared parser already accepted a wider range of names, but the renderer used a separate implementation.

The corrected path uses one detector, ranks commands and invocable skills from the selected provider, and inserts the chosen command without submitting the message. A Chromium test mounts the full Tabs app, types `/goa`, checks the description, presses Enter and checks the draft. This covers both the symptom and the path that produced it. `/code` also reaches catalog search. Its results depend on the active provider and installed skills.

## Desktop feature comparison

| Surface | What a T3 user can do | What the comparison found in Tabs |
| --- | --- | --- |
| Command and skill discovery | Filter commands while typing, match a display name or fuzzy abbreviation, insert a skill inside prose, and hide skills from the slash menu while retaining the skill picker | Fixed the built-in prefix gate, second substring filter, position filtering, and unused preference. Tabs retains its own mode commands. Selecting /model opens the model picker and preserves the rest of the draft. A model name after /model at the start of a line still supports direct selection. Tests cover paths and currency amounts staying out of the menus. |
| Goals and running turns | See an objective, progress and status in the thread, distinguish a goal from ordinary work, and control it during a run | The server already projected the active provider's goal. Tabs discarded it in both the thread list and thread detail. The new client mapping, sidebar label and thread controls expose it. Codex goal controls are available during a turn. Tabs sends them as their own runs, puts deliberate goal changes ahead of older queued work when they interrupt, and keeps explicit Queue submissions in order. Tabs now imports native OpenCode 2 goal state on resume and reconnect from version 2.2.5 onward, handles goal-change events, and keeps the same turn open across successful executions while the goal is active. Adapter replay and Chromium tests cover goal state and composer behavior. Live provider verification remains open. |
| Session boundaries | Use `/clear` to put the next message in a fresh provider session in the same thread, keeping the transcript and diffs. A boundary prevents retries or provider switches from retrieving old context | Tabs now arms the next send for a fresh session via the menu, typed command, or workspace action. The boundary persists in the orchestration records while earlier messages remain visible. The server integration test exercises duplicate delivery, a reserved queued follow-up, a late provider event, a failed native resume and switching providers. Automatic fresh runs in scheduled workflows use a separate path. |
| Input and rich text | Style lists, headings, quotes and code blocks while editing. Add attachments to an individual agent question. Complete a pull request with `#` inside the chat prompt. Accept an optional suggested follow-up | Tabs has Markdown formatting shortcuts, citations, prompt recall, ordinary attachments and provider questions. Chat file chips now batch metadata from the thread’s environment, use the server’s file and directory classification, and preserve source line and column when opened. Typing `#` in a Tabs chat now searches the project’s pull requests and inserts a Markdown link, with exact-number lookup for older results. The opt-in Suggest next prompt setting uses native Codex and Claude suggestions. Tab or clicking fills an empty draft and Escape dismisses the suggestion. The rich-text document model remains open. Individual questions now support attaching, pasting, and dropping files, including attachment-only answers. Live provider prompts receive file references and message-backed prompts send the files through the provider attachment pipeline. Answered question files appear in the work log. |
| Thread activity and accessibility | Choose which tool calls remain in the timeline, use Zen mode, hear status/messages/steps at a selected verbosity, and put the active status in the window title | Tabs renders command activity and failure details. Tabs now has polite status announcements for the active thread and an opt-in window title that distinguishes approval from a question. The activity preference can hide successful calls or routine work and keep one assistant response per turn. Find and citation navigation reveal the full timeline. Tabs now offers status-only, intermediate-message, and tool-step announcement levels. T3 has finer Zen behavior during live work and handles more cases where attempts are superseded or detail arrives late. |
| Browser | Pick an address-bar search engine, supply a custom search template, manage profiles, and decide where to open links | Tabs already has profiles, a start page, local ports, history and link targets. The right panel hardcoded Google, while the workspace browser treated search terms as addresses. The right panel, workspace browser and custom website tabs now read the same setting, with six engines, a validated custom template and a DuckDuckGo default. Explicit Quick Actions search templates retain their meaning. Preview focus now controls address, reload, Find and zoom shortcuts in the browser and its embedded content. Mod+Shift+J closes the focused right-panel Browser, and Mod+Alt+Shift+J toggles that panel from Agents. Elsewhere, Mod+Shift+J switches Chat and CLI. |
| Terminal | Cycle previous/next in the focused terminal surface and configure close confirmation | The starting Tabs command list lacked both traversal commands. The shared drawer now resolves both platform shortcuts in the focused surface, including embedded terminals, and traverses split groups in their displayed order. Close confirmation is configurable and applies to the focused keyboard action and close buttons. Tabs now offers side-by-side and stacked splits across its grouped terminal surfaces. Mod+Shift+D stacks a focused terminal group, and the toolbar can switch its orientation. Existing profiles with no saved direction open side by side. |
| Projects and worktrees | Discover nested repositories, approve outside folders, review a project across repos, and manage multi-repository task folders and their layout commands | Tabs already handles worktrees, branches, Code OSS workspaces and project overrides. Project Settings now discovers independent Git repositories inside the registered project on its own environment and offers a rescan. Discovery reads workspace-file labels, honors `ignoreRepositories` in `tabs.json` or `t3.json`, and excludes out-of-root paths, linked checkouts and submodules. Users can explicitly add a folder by browsing the project’s environment, entering a path, or accepting a suggestion from a workspace file. Tabs stores the canonical path, shows missing folders, and removes tracking without deleting files. The `tabs project add` CLI accepts repeated `--track` flags. Local Codex and Claude turns revalidate approved external folders before applying them. Tabs keeps a single-repository worktree isolated from the original project’s external folders. New worktree chats can provision a durable task folder with selected repositories on the same branch. Tabs keeps their project-relative paths, binds the thread to the task folder, and can restore missing checkouts. The Changes panel lets users select each checkout and uses its saved base ref for branch and commit review. Aggregated turn checkpoints, task-folder retention, and approved layout commands remain open. |
| Issues | Bind an issue tracker to a project, search issues, read and write comments, change state, create an issue, and link work to threads | Tabs includes PR review and testing triage. Baseline lacked the issue domain, tracker bindings, two thread issue-link commands and the T3 issue routes. The new Issues dialog supports GitHub and Linear list/search, details, comments, create/edit/status, URL lookup and linking an issue to a Tabs thread. Agent work now includes saved active and archived conversations linked to the same issue across projects on that environment. The create flow now lists GitHub and Linear templates. Templates prefill issue text and metadata, GitHub honors repository settings for blank issues, and Linear structured forms open in Linear. Issue filters and create and edit forms also suggest the active repository or team’s labels and assignees, while keeping manual entry. GitHub and Linear details show tracker events alongside comments, including state, title, label and assignee changes. GitHub cross-references link to their source, and history failures leave comments available. Other hosts, multiple issue links per conversation and attachments remain open. Adapter and browser tests use fixtures. Tabs now shows, adds and removes reactions on GitHub and Linear issues and comments, using the same accessible reaction controls as pull request review. |
| Pull requests and reviews | Browse host changes, filter by provider details, inspect change breakdown and branch commits, and refresh linked threads | Tabs already implements multiple PR hosts, reviewing, approvals, labels, comments, and reference completion. Tabs now lists commits in the desktop Changes panel’s Branch view, with a branch-range overview and a selected commit diff. Tabs now shows a line-count breakdown in PR rows, details, link previews, and thread-linked PRs. GitHub and GitLab provide the underlying counts. Code, tests, mocks, generated files and docs follow the T3 classifier, with Tabs Chromium fixtures counted as tests. The regular diff panel and PR files views share the hide-test setting and retain a requested file. The search field now suggests repository labels, authors and PR references, and can open a numbered PR outside the currently loaded page. Label discovery covers GitHub, GitLab, Forgejo and GitCafe. Author and reference options use each host’s existing capabilities. Linked conversation lists now refresh when titles, links, archive status, or activity change. PR views report observed state so the server can recheck it at the host and reconcile linked conversations. The breakdown on T3’s TanStack Source provider remains open. Host capability and authorization differences need per-host tests. Tabs now has a setting to keep threads with an attached or branch pull request active through inactivity cleanup. Merge and close still follow their existing rule, and unresolved links keep their protection. |
| Durable workflows | Start versioned scripts, checkpoint steps, await questions/signals, resume after a server restart, and follow runs from the app | Tabs has scheduled tasks, webhooks, Git workflows and Claude thread-launch scripts. T3 also has an independent workflow engine, store, triggers, CLI, and management UI. Tabs now has a SQLite-backed workflow runtime, Settings and thread Automations entry points, local agent steps, definition editing, manual and triggered starts, questions, cancellation, and resumption. The SQLite test restarts while a question is pending. `tabs workflow` now connects to the running local server to start, list, show, resume and cancel runs, see open questions and hooks, and answer a named question with `signal`. The CLI now also filters by status and tag on the server, sends generic and buffered signals by run/wait or workflow/channel, accepts a caller-supplied retry ID, withdraws questions, and reads, writes and deletes workflow store keys. Authenticated environment MCP clients can now operate durable workflows through `t3_workflow`, with the same read, operate and hook access scopes as the WebSocket routes. Workflow mail, linked-environment dispatch and T3’s separate MCP OAuth flow remain open. |
| Sharing and remote environments | Share one thread with a guest, accept guest messages and attachments, pair two environments, and browse or answer linked work | Tabs includes local, SSH and relay connection code. Direct peer linking and linked-thread operations remain open. T3’s guest route, guest messages and guest link revocation use T3 Connect. Offering that workflow in Tabs would require a direct or separately hosted guest transport. |
| Providers, authentication and MCP | Sign in to a provider's MCP server from the app, render MCP Apps resources, and manage provider-specific account methods | Existing Tabs provider drivers include Codex, Claude, Kiro, fx, Muse and others. Provider package layout differs. Tabs now offers MCP sign-in from the conversation for Codex and Claude. Codex accepts its browser completion or an exact, state-matched loopback callback. Claude accepts a pasted callback and reconnects to the MCP server. Fixtures cover the provider handshakes and in-app notice. Codex’s managed ChatGPT setup now shows and removes incomplete registrations in provider settings. Completed sign-ins and live sessions are kept. The four MCP Apps calls and other provider account differences remain open. |
| Models, usage and secrets | Configure model fallbacks and text generators, manage several accounts, check secret references and view account limits | Tabs already has model favorites, account-specific settings, usage views and 1Password references. The composer now offers `/usage-limits` when it has data for the active provider and displays the account windows without sending an agent turn. Tabs now accepts thread title instructions for initial and regenerated titles, including project settings overrides. Source Control settings now list downloaded local Ollama models and keep manual model entry. T3 also lists models from separately configured text-generation endpoints and can test a prompt there. Custom endpoint discovery, model fallback, and additional per-purpose generation settings remain open. Secret forms and live account behavior need a credentialed comparison. |
| Administration and storage | Apply machine-wide settings locks, cap broad permission modes, restrict providers, inspect/reclaim database space from the app, and configure retention | Tabs has permission modes, telemetry, storage cleanup, recovery UI and maintenance scripts. Tabs Worktrees & Storage now reports SQLite allocation and unused pages. Profiles that support incremental vacuum can reclaim a bounded number of free pages online. Tabs leaves existing database modes in place. T3’s managed policy, its offline compaction and restart path, and its cleanup reports remain open. Each collector URL now has a Check action that probes the edited traces, metrics, or logs endpoint and reports acceptance, HTTP rejection, or a connection failure. |
| Localization and presentation | Choose among English and nine other UI locales, configure math rendering, select which details appear in a thread, and customize sidebar density | T3 has locale catalogs and a language preference across its web client and shared strings. Tabs has its own appearance, theme, font and accessibility controls. Tabs still needs equivalent locale catalogs, language and several display settings. Reasoning effort display now switches between words and bars in both model picker layouts, with special workflow levels shown by name. The math option supports single and double dollars, TeX parentheses and brackets, and fenced math. The parser preserves prices, inline code, and pipes inside a table formula. An unfinished math fence stays readable as code until it closes. Tabs retains its existing enabled default and renders with KaTeX and MathML. T3 defaults the setting to off and uses SVG. |
| Desktop integration, devices and updates | Handle external browser/prompt links, register for HTML files, connect test devices, and recover after desktop/server version skew | Both projects have desktop, device, preview and update code. T3 has distinct desktop activation, triage-source preparation and device-host capabilities. Tabs also has a device toolkit and embedded Code OSS. Native OS registration, real device input, signing and updater behavior still require platform tests. |
| Reliability and history | Reconnect, recover interrupted runs, migrate old transcripts, replay queues, search thread output incrementally, and preserve edits across provider switches | Tabs already has durable message intake, recovery and session-wide search. Snooze presets can now use relative delays, time today or tomorrow, and a local weekday/time. The menu filters expired or duplicate wake times and begins relative delays when chosen. Tabs Find now queries persisted messages outside the loaded timeline. It cancels superseded queries, returns up to 50 matching messages in newest-first order, and opens older context while the live conversation stays in place. It now searches displayed user prompts and rendered assistant Markdown, including phrases across inline formatting, and navigates individual matches within an older message after fetching its context once. Streamed counts, proposed-plan indexing, exact generated math, Mermaid and custom file-label matching, command-output subscriptions, and further handoff boundaries remain open. Tabs Force stop now targets the run selected by the user, settles it when the provider sends no terminal event, and protects successor runs and other threads that share a runtime. Matching queue and history semantics requires restart, cancellation and reconnect tests. |

Source entry points for the comparison include the T3 user guides for [the composer](../../../t3code-main/docs/user/composer.md), [workflows](../../../t3code-main/docs/user/workflows.md), [multi-repository projects](../../../t3code-main/docs/user/multi-repo-projects.md), [guest links](../../../t3code-main/docs/user/guest-links.md) and [managed policy](../../../t3code-main/docs/user/managed-policy.md). These guides live in the local reference snapshot. In Tabs, the relevant sources include [the live composer](../tabs-app/apps/web/src/components/ChatView.tsx), [the Codex adapter](../tabs-app/apps/server/src/orchestration-v2/Adapters/CodexAdapterV2.ts), [the web read model](../tabs-app/apps/web/src/state/readModelTransitions.ts), [browser settings](../tabs-app/apps/web/src/components/settings/BrowserProfilesSettings.tsx) and [the terminal drawer](../tabs-app/apps/web/src/components/ThreadTerminalDrawer.tsx).

## Verification so far

- The full-app Chromium fixtures exercise Codex command discovery and selection, usage limits without dispatch, fresh sessions, pull request lookup, browser search, and thread status announcements.
- Simulated-provider tests exercise context isolation across running and queued sends, duplicate intake, persistent restart, failed resume, provider switches, and stale notifications. Tests retain the original transcript for reading.
- Workflow smoke connected to a real temporary Tabs server over authenticated WebSocket and triggered a workflow by HTTP webhook. SQLite restart recovery and Chromium workflow management also passed.
- Issue tracker adapters and browser flows passed against fixtures. Live GitHub and Linear accounts were outside the test harness.
- The integrated desktop build passed from the isolated worktree. The latest build included the provider MCP sign-in wiring. Repository-wide `vp check` reported four formatting differences in untouched desktop and marketing files at the starting revision. The changed files passed targeted formatting checks. An initial full run hit two ACP timeouts. The serial run cleared those timeouts and exposed four migration assertions that still expected migration 61. The updated migration tests passed, and a 60-test rerun also verified the authorization and thread-title cases that had failed while files were changing.

- Chromium tests cover all four math delimiters, fenced formulas, table pipes, literals, disabled rendering and MathML output. Focused Codex and Claude sign-in verification passed after synchronizing fixture delivery and making an empty Codex callback wait for the provider.

- Integrated validation of the branch review, storage, slash picker and math changes passed all 16 typecheck tasks, all 18 workspace test tasks on a serial retry, and all four desktop build tasks. The server portion passed 8,411 tests and skipped 35. The first run timed out on a web terminal test that passed both its focused retry and the serial workspace run.
- Persisted conversation search passed 70 focused server and authorization tests. Chromium opens a result outside the loaded transcript and checks that a canceled query cannot display its late result. The full workspace run with persisted search passed all 18 tasks. Its server portion passed 8,414 tests and skipped 35. The reproduction of a child process that ignores SIGTERM confirms Codex is reaped by the configured deadline.

- Vertical split passed 52 focused unit tests and the grouped Chromium run alongside Markdown and Find. A full-app Chromium fixture confirms that the second stop click calls Force stop with the same confirmed run and reports the shared-runtime result. Server fixtures exercise stale run IDs, same-ID runtime replacement, and leased work belonging to a successor.

- The active-turn Codex goal change passed all 25 steering integration cases, three focused Chromium cases, server typecheck, and all four desktop build tasks. The browser cases cover deliberate goal changes and explicit Queue submissions.

- Native OpenCode goals passed 110 adapter and steering tests and seven focused Chromium tests. The Chromium cases cover explicit Queue and an older OpenCode server. Workspace typecheck passed all 16 tasks and the desktop build passed all four tasks at that point.
- A subsequent full run surfaced a regression in the Force stop event guard. A restart supersedes the old attempt before its provider turn ends. Tabs now accepts the old turn's terminal update only while that exact turn is still unsettled and its attempt is superseded. The replay, restart, MCP delegation, Force stop, and editor launch suites passed together (205 tests). The previous full run also overlapped ongoing edits.

- Project repository discovery and authorization passed 21 focused server tests. Eleven related schema and RPC coverage tests passed. The Chromium component and Project Settings suites passed nine cases, including an environment-specific request and a rescan after the result changes. A temporary Tabs server passed authenticated discovery, a live change to project exclusions and rejection of an unknown project ID.

- A built CLI and temporary server completed a workflow smoke. It covered start idempotency, listing and filters, show, questions and answers, hooks, cancellation and resuming a paused run. Twenty related server tests passed.

- Integrated validation passed all 18 workspace test tasks, 16 typecheck tasks, and four desktop build tasks. The server suite passed 8,441 tests and skipped 35. The first workspace retry caught the shared project schema test’s old property list, which was updated to include `ignoreRepositories`. The repository-wide formatting gate still reports the four existing desktop and marketing files.

- Folder tracking passed the live authenticated workspace RPC smoke, 11 Chromium project settings cases, and the web bridge suite (59 tests). The focused runtime policy and Codex and Claude adapter suites passed all 304 tests, including worktree isolation and the provider permission configuration. The bundled project CLI passed repeatable flags, canonical persistence and rejection of a missing folder without creating the project.
- Rendered-text Find passed 30 projection tests, 47 Markdown and prompt tests and 10 focused Chromium cases. Browser fixtures verify navigation between occurrences inside the same older message without fetching its context again.
- The bundled workflow CLI passed authenticated smoke cases for buffered channel and direct wait signals, idempotent signal retries, question withdrawal, store operations and server-side list filters. Twenty-two targeted workflow authorization, contract and runtime tests passed.

- Task-folder launch, persistence, Git lifecycle, provider policy, migrations and context contracts passed 55 focused server tests on a fresh checkout session. The Chromium composer and Changes suites passed six targeted worktree and repository cases. A temporary server previously provisioned primary, nested and separately approved repositories in one task folder, verified branch and layout, and returned the same result on repeat.

## Latest worktree delivery

The collector connection check, issue reactions, PR change breakdown, test-file filter alignment, issue templates, PR and issue suggestions, and the effort display setting, workflow MCP controls, linked PR updates, and preview controls were added after the verification listed above. They are ready for manual validation in the isolated Tabs worktree. Issue reactions use the authenticated tracker account and check that a comment belongs to the selected issue before changing it. The collector check uses the draft URL, sends an empty OTLP payload, and leaves earlier results hidden after the URL changes.

## Remaining product work

- PR review still differs in some host capabilities. The composer branch selector and sidebar checkout details now read a lightweight live branch stream for the effective checkout, including detached or unavailable worktrees. Existing full status continues to supply counts and PR information. Repository sign-in, app access, and starred repositories remain open.
- Preview now applies tab appearance and zoom, supports hard reload and selective cache or cookie clearing, and reports profile choices per connection. Full profile clearing uses local Electron IPC. Stop is available for listening processes owned by a Tabs terminal on macOS or Linux. Windows and external servers remain open. The Dock now uses a read-only terminal stream with bounded buffering and snapshot resync. Older servers use the existing attach route with restart disabled. Live command-output subscriptions are still separate work.

- Direct peer-environment linking remains open, along with machine-wide policy enforcement for settings and provider limits.
- Projects still need provider coverage beyond Codex and Claude, aggregate per-turn checkpoints, task-folder retention, and approvals for custom layout commands. Source control still needs issue hosts beyond GitHub and Linear, richer issue actions, and the remaining review and branch diagnostics behavior.
- Provider work still needs MCP Apps rendering and fuller authentication, text-generation and usage configuration.
- Side chats and subagent conversations now open in the configured main or side view. Modifier-click and middle-click use the alternate view for related conversation rows. Threads in peer environments still require the peer linking work. Desktop SnapShot now attaches to the active question when it accepts attachments. If the question changes during capture, the image returns to the originating thread draft. The @ picker and sidebar drag now insert same-environment conversation references into messages and typed answers. Workspace file drops also work in typed answers. Conversation references render as inline chips in message drafts and typed answers, and as links in sent chat prompts. Rich document editing, additional workspace context chips, and peer-thread references remain open. Typed answers from cancelled or expired questions now return to the thread draft without replacing existing text. Choosing a suggested answer also sets typed text aside in the thread draft. Restoring that text into the same question removes the set-aside copy when it can still be located. Question files now survive reload and return to the thread composer when the provider cancels or expires a request. The returned files stay recoverable until sent or removed. When browser storage is unavailable, attachments remain in memory for the session. Presentation still needs localization and additional per-device appearance details.
- Workflows still need linked-environment steps, mail, and the remaining MCP lifecycle behavior. Focused-thread Find needs T3’s streamed counts, proposed plans and full fidelity for generated rich content. Tabs bounds teardown of an owned Codex child that ignores SIGTERM. Force stop can confirm the exact native turn ended in shared Codex. OpenCode 2 reports an unsupported result when its shared or external server cannot safely stop the exact run. Desktop capabilities such as macOS default-browser registration require native platform verification.

Tabs now has the initial multi-repository lifecycle. It chooses repositories before first send, uses a matching base branch or the repository’s default, preserves task folder identity across retries, and displays each checkout’s uncommitted, branch and commit changes. Regular single-checkout cleanup skips the task root. An existing task can add an eligible repository from Changes, retaining the branch and existing checkouts. T3 also groups turn changes and rewind by repository, records which repository owns each pull request, and removes eligible checkouts as one task. Those paths remain open in Tabs.

Tabs already supports a preferred microphone order. Voice settings now also let users turn live transcription off for local models and transcribe after recording stops. T3’s singular microphone key is a legacy fallback for its ordered setting.

Queued user messages now offer Send now when the thread is stopped. The selected run starts in one transaction with its launch effect, schedule change, and command receipt. Other queued messages keep their order and schedules. Active threads and older servers keep Send next.

The audit compares source behavior and named interfaces. A green fixture proves the tested input and outcome. Live accounts, provider version differences, Windows/Linux desktop integration and assistive-technology behavior require their own validation.

## How to check the contract comparison

Run `bun scripts/compare-t3-contracts.ts /path/to/t3code-main` from `tabs-app`. It reads the TypeScript declarations in both copies. The output covers named WebSocket methods, the static keyboard lists including their spreads, orchestration command type tags, top-level settings, and differences in literal shortcut rules and setting defaults. The shortcut table shows literal rules in their declared order. A dash means the comparator found no literal rule. Computed rules and defaults require source review. An identical name still needs a working UI, compatible inputs, authorization and equivalent outcomes. Differently named paths can provide equivalent behavior, as Tabs' session-wide search illustrates.

At the starting revision both catalogs declared 171 common WebSocket method names. T3 had 88 additional names and Tabs had 161. Some methods cover multiple user workflows. Device and Connect-related names remain in the mechanical inventory to keep the comparison reproducible. The desktop findings above follow the requested exclusions. The [earlier comparison](t3-vs-tabs-comparison.md) records previous work on restart handling, providers, 1Password and pull-request hosts.

## Contract inventory during implementation
### Named WebSocket methods

259 T3 · 391 Tabs · 217 shared · 42 T3-only

- `agentFeedback.answerRequest`
- `device.easAccount`, `device.simlockIdentity`
- `guestShare.create`
- `issueTrackers.bindProject`, `issueTrackers.connect`, `issueTrackers.list`
- `mcpApps.callTool`, `mcpApps.readResource`, `mcpApps.toolInfo`, `mcpApps.updateModelContext`
- `orchestration.getThreadLinkMetadata`, `orchestration.getThreadTitles`, `orchestration.getWorktreeThreadIds`, `orchestration.searchThreadStream`, `orchestration.stopWorkflow`, `orchestration.subscribeCommandOutput`
- `peerLinks.answerRequest`, `peerLinks.link`, `peerLinks.list`, `peerLinks.names`, `peerLinks.pairClient`, `peerLinks.pairLink`, `peerLinks.subscribeThread`, `peerLinks.threadHistoryPage`, `peerLinks.threadItem`, `peerLinks.unlink`
- `preview.clearProfile`
- `projects.createFromThread`, `projects.listIgnoredFiles`
- `server.getNpmRelease`, `server.getStorageCleanupReport`, `server.prepareTriage`, `server.runStorageCleanup`
- `sourceControl.appAccess`, `sourceControl.signInCancel`, `sourceControl.signInStart`, `sourceControl.signInWait`, `sourceControl.star`, `sourceControl.starred`
- `workspace.approveLayoutCommands`, `workspace.layoutCommands`

### Static keyboard commands

91 T3 · 130 Tabs · 91 shared · 0 T3-only


### Literal type tags in the orchestration command union

63 T3 · 57 Tabs · 57 shared · 6 T3-only

- `subagent.stop`
- `thread.guest-message.dismiss`, `thread.guest-share.close`, `thread.issue.link`, `thread.issue.unlink`, `thread.tag.set`

### Top-level client settings

87 T3 · 116 Tabs · 79 shared · 8 T3-only

`boringSidebarEnabled`, `boringSidebarMultilineRows`, `htmlPreviewWidth`, `language`, `pullRequestLinksOpenInApp`, `threadDetailsItems`, `threadDetailsUsageEnabled`, `voiceMicrophone`

### Top-level server settings

90 T3 · 76 Tabs · 60 shared · 30 T3-only

`agentFeedback`, `cloudSpeechCredentials`, `compactIdleThreads`, `defaultAppearance`, `defaultAppearanceSetAt`, `easDeviceHosts`, `enablePreviewTunnel`, `fallbackModelSelection`, `fastWorktreeCheckout`, `favorites`, `ghqCloneLayout`, `guestSharingEnabled`, `hiddenThreadTags`, `hideTaggedThreads`, `idleCompaction`, `keepAwakeWhileAgentsWork`, `linkedEnvironmentsEnabled`, `offeredSourceControlProviders`, `providerModelPreferences`, `requireConnectDeviceApproval`, `reviewGuideInstructions`, `reviewGuideModelSelection`, `reviewGuidesEnabled`, `simlockDeviceHosts`, `simlockDeviceHostsEnabled`, `sourceControlHosts`, `speechPostProcessingModelSelection`, `textGenerators`, `usageHistoryRetentionDays`, `usageModelFilter`

### Different literal defaults on shared settings

| Scope | Setting | T3 | Tabs |
| --- | --- | --- | --- |
| client | `followUpBehavior` | `"steer"` | `"queue"` |
| client | `mathRenderingEnabled` | `false` | `true` |
| client | `sidebarWorkingShelfEnabled` | `true` | `false` |
| server | `continueThreadsAfterServerUpdate` | `true` | `false` |

### Different literal default shortcut rules

| Command | T3 | Tabs |
| --- | --- | --- |
| `appearance.cycle` | `mod+alt+shift+a when !terminalFocus` | `mod+alt+t` |
| `chat.newLocal` | `mod+shift+n when !terminalFocus` | `mod+shift+l when !terminalFocus` |
| `chat.newWithoutProject` | `mod+alt+n when !terminalFocus` | `mod+alt+shift+n when !terminalFocus` |
| `commandPalette.toggle` | `mod+k when !terminalFocus` | `mod+p` |
| `composer.branch` | `mod+shift+g when !terminalFocus` | `mod+alt+g when !terminalFocus` |
| `composer.effort` | `mod+shift+e when !terminalFocus` | `mod+alt+shift+e when !terminalFocus` |
| `composer.host` | `mod+shift+h when !terminalFocus` | `mod+alt+h when !terminalFocus` |
| `composer.mode` | `mod+shift+a when !terminalFocus` | `mod+alt+p when !terminalFocus` |
| `composer.previousWorktree` | `mod+shift+l when !terminalFocus` | `mod+alt+j when !terminalFocus` |
| `composer.sendAlternate` | `mod+enter when composerFocus && turnRunning` | `mod+shift+enter when !terminalFocus` |
| `composer.sendAndNewThread` | `mod+alt+enter when composerFocus && !draftThreadRoute` | `mod+alt+enter when !terminalFocus` |
| `composer.sendBackground` | `mod+enter when composerFocus && draftThreadRoute`<br>`mod+alt+enter when composerFocus && draftThreadRoute` | `mod+alt+shift+enter when !terminalFocus` |
| `composer.stash` | `mod+s when !terminalFocus` | `mod+alt+s when !terminalFocus` |
| `composer.workspace` | `mod+shift+x when !terminalFocus` | `mod+alt+o when !terminalFocus` |
| `editor.openFavorite` | `mod+o` | `mod+shift+f` |
| `filePicker.toggle` | `mod+p when !terminalFocus` | — |
| `modelPicker.nextProvider` | `mod+shift+arrowdown when modelPickerOpen` | `mod+] when modelPickerOpen` |
| `modelPicker.previousProvider` | `mod+shift+arrowup when modelPickerOpen` | `mod+[ when modelPickerOpen` |
| `preview.find` | `mod+f when previewFocus` | `mod+alt+f when !terminalFocus`<br>`mod+f when previewFocus` |
| `preview.toggle` | `mod+shift+j` | `mod+shift+j when previewFocus`<br>`mod+alt+shift+j when !terminalFocus` |
| `preview.zoomIn` | `mod+= when previewFocus`<br>`mod++ when previewFocus` | `mod+= when previewFocus`<br>`mod++ when previewFocus`<br>`mod+shift+= when previewFocus` |
| `projectSearch.toggle` | `mod+shift+f when !terminalFocus` | — |
| `pullRequest.copyNumber` | `mod+shift+k when !terminalFocus` | `mod+alt+c when !terminalFocus` |
| `rightPanel.close` | `mod+w when !terminalFocus` | `mod+alt+w when !terminalFocus` |
| `rightPanel.new` | `mod+t when rightPanelOpen && !terminalFocus` | `mod+alt+n when !terminalFocus` |
| `rightPanel.toggle` | `mod+alt+b` | `mod+alt+b when !terminalFocus` |
| `sidebar.toggle` | `mod+b` | — |
| `theme.select` | `mod+alt+a when !terminalFocus` | `mod+alt+y` |
| `themeEditor.toggle` | `mod+alt+shift+t` | `mod+alt+e` |
| `thread.editQueuedMessage` | `alt+arrowup when composerFocus` | `mod+alt+q when !terminalFocus` |
| `thread.next` | `mod+shift+]` | — |
| `thread.previous` | `mod+shift+[` | — |
| `thread.steerQueuedMessage` | `mod+shift+enter when !terminalFocus` | `mod+alt+shift+q when !terminalFocus` |
| `thread.undo` | `mod+z when !terminalFocus && !editableFocus` | `mod+z when !terminalFocus` |
| `threadPanel.toggle` | `mod+shift+b when !terminalFocus` | `mod+alt+d when !terminalFocus` |
| `usage.cost` | `c when usagePageOpen` | `mod+alt+shift+c` |
| `usage.limits` | `l when usagePageOpen` | `mod+alt+l` |
| `usage.open` | `mod+u when !terminalFocus` | `mod+alt+u` |
| `usage.period.day` | `mod+shift+1 when usagePageOpen` | `mod+alt+shift+d` |
| `usage.period.month` | `mod+shift+3 when usagePageOpen` | `mod+alt+shift+m` |
| `usage.period.quarter` | `mod+shift+4 when usagePageOpen` | `mod+alt+shift+q` |
| `usage.period.week` | `mod+shift+2 when usagePageOpen` | `mod+alt+shift+w` |
| `usage.tokens` | `t when usagePageOpen` | `mod+alt+shift+t` |
| `view.reopenClosed` | `mod+shift+t` | `mod+shift+t when shellChromeFocus` |
| `workspace.focusNext` | `f6`<br>`mod+f6` | `f6` |
| `workspace.focusPrevious` | `shift+f6`<br>`mod+shift+f6` | `shift+f6` |
