# T3 parity: every UI change on `codex/t3-desktop-parity`

Built from `git diff main...HEAD` on `apps/web/src`: **68 new UI files and 123 changed ones** (tests excluded). Each item says where to find it and which file it lives in, so it can be redesigned one at a time.

How to mark: `[x]` keep as is, or **REDO** plus a note. Refer to items by number.

Legend: **NEW** = Codex added this surface. **CHANGED** = an existing surface Codex modified.

---

## A. Dialogs and full screens

1. [ ] **NEW · Issues dialog**: Quick Actions → Issues. `issues/IssuesDialog.tsx`
2. [ ] **NEW · Issue details pane** (comments, reactions, state, labels, assignees): inside 1. `issues/IssueDetailView.tsx`, `issues/IssueControls.tsx`
3. [ ] **NEW · New / edit issue form** (with templates): inside 1. `issues/IssueForm.tsx`, `issues/IssueCandidatePicker.tsx`
4. [ ] **NEW · Saved views menu**: inside 1. `issues/SavedIssueViews.tsx`
5. [ ] **NEW · Issue tracker settings (per project)**: inside 1, "Issue tracker settings". `issues/ProjectIssueTrackerSettings.tsx`
6. [x] **NEW · Workflows dialog** (durable workflows, runs, linked steps). `workflows/WorkflowsDialog.tsx`
    - **REDO** (done): Workflows: quiet master/detail (run list with state glyphs + relative time, serif detail pane, hairline step timeline), filter tabs with Needs-you count, real empty states (no workflows / no runs / nothing selected / disabled), native select/radio/checkbox/details replaced with ui components; new workflows.css.
7. [x] **NEW · Checkpoint rewind dialog** (restore prompt and files). `chat/CheckpointRewindDialog.tsx`
    - **REDO** (done): Checkpoint rewind: explicit "Prompt only" vs "Prompt and files" radio choice, summary rows (Conversation / Prompt / Workspace), one primary action that adapts (destructive when reverting); same props. New checkpoint-rewind.css.
8. [x] **NEW · Share thread with a linked environment**. `chat/PeerThreadShareDialog.tsx`
    - **REDO** (done): Peer share: hairline rows with name + access meta, honest loading/error/empty states with retry.
9. [x] **NEW · Linked conversation viewer** (read-only, reconnect state). `chat/LinkedThreadsHost.tsx`
    - **REDO** (done): Linked viewer: reconnect/denied strip with status dot + retry, last-verified-transcript copy kept, thread list as inset-hover rows, native details -> ui Details, empty/error states.
10. [x] **NEW · Publish repository dialog**: Git actions. `PublishRepositoryDialog.tsx`
    - **REDO** (done): Publish repository: hairline typography, mono only for path, honest checking/error/no-provider states with retry.
11. [x] **NEW · Add project to another environment**: Settings → Workspace. `AddProjectToEnvironmentDialog.tsx`
    - **REDO** (done): Add project to environment: quiet labels, state blocks for connecting/no-environment/error, hairline ignored-file list, native details -> DialogDetails.
12. [x] **NEW · GitHub repository sign-in dialog**: Settings → Source Control. `settings/GitHubRepositorySignInDialog.tsx`
    - **REDO** (done): GitHub sign-in: device code as large mono line between hairlines, copy action, error/requesting states.
13. [x] **CHANGED · Native child work dialog** (subagent work). `chat/NativeChildWorkDialog.tsx`
    - **REDO** (done): Native child work: state blocks, hairline-separated subagents, quiet step timeline and result block.
14. [x] **CHANGED · Add provider dialog** (extra accounts, ACP registry). `settings/AddProviderDialog.tsx`
    - **REDO** (done): Add provider: borderless search underline, provider and registry lists as unrounded rows with inset rounded-control hover (no card grid/pills), quiet section labels.
15. [x] **CHANGED · Provider environment dialog**. `settings/ProviderEnvironmentDialog.tsx`
    - **REDO** (done): Provider environment: column labels, hairline rows, honest empty state, ghost add action.
16. [x] **CHANGED · Welcome wizard**. `onboarding/WelcomeWizard.tsx`
    - **REDO** (done): Wizard steps rebuilt: quiet "Step N of 3 · Name" indicator (aria "Setup step N of 3" kept), shell-radius frame, hairline surfaces, dark inner cards (icon picker with descriptions, segmented appearance control), one white primary per step with ghost Back/secondary, no gradient wash/shadows/uppercase tracking; GSAP slide+fade between steps (~230 ms, no overshoot, gated on useSurfaceMotionSettings().active); honest per-step states (add-project adding/added/exists/error status line, code-host checking/unavailable notice).

## B. Settings, page by page

### General
17. [x] **CHANGED · General page** (archive/unpin confirmations, quit shortcut, working shelf). `settings/GeneralSettings.tsx`
    - **OK** (judged fine): General: all sections are SettingsRow groups (label + supporting line + right control); confirmations use the custom confirm hook.
18. [x] **CHANGED · Starting new work** (default access, add-project folder). `settings/NewWorkSettings.tsx`
    - **OK** (judged fine): Starting new work: SettingsRow rows, one control column, reset affordances; no violations.
19. [x] **CHANGED · Thread flow** (Enter while working, follow-ups). `settings/ThreadFlowSettings.tsx`
    - **OK** (judged fine): Thread flow: same row pattern; snooze presets row now carries a list (see 20).
20. [x] **NEW · Snooze presets**. `settings/SnoozePresetsSettings.tsx`
    - **REDO** (done): Snooze presets: row now shows the current presets as a quiet hairline list with an honest empty state; the editor dialog uses hairline rows, an empty state and quiet notes (new QuietList.tsx + quiet-list.css).
21. [x] **CHANGED · Message box / composer formatting**. `settings/ComposerFormattingSettings.tsx`
    - **OK** (judged fine): Composer formatting: consistent SettingsRow rows with SimpleSelect/Switch controls.
22. [x] **NEW · Environment triage button**. `settings/EnvironmentTriageButton.tsx`
    - **OK** (judged fine): Environment triage: single SettingsRow with one outline action; nothing to change.

### Themes
23. [x] **CHANGED · Themes page** (Device appearance strip already removed). `settings/ThemesSettings.tsx`
    - **OK** (judged fine): Themes: reference page, no radius/native/font violations found (mono only on hex/RGB values).

### Providers
24. [x] **CHANGED · Providers page** (account colours, model defaults). `settings/ProvidersSettings.tsx`
    - **REDO** (done): Providers: removed gradient wash divider (now a hairline), radial/linear gradient washes and primary-tinted selection in providers.css, hover-rotate icon gimmick and soft shadows; neutral banner instead of primary/10.
25. [x] **NEW · Text generators**. `settings/TextGeneratorsSettings.tsx`
    - **REDO** (done): Text generators: selected service tile is neutral (no primary ring/tint); check mark neutral. List/empty state were already honest.
26. [x] **NEW · Saved Codex sign-ins**. `settings/CodexSavedSignIns.tsx`
    - **REDO** (done): Saved Codex sign-ins: now a QuietList with heading, explanatory line, inset aligned to row padding, error note; remove still uses the custom confirm.
27. [x] **CHANGED · Custom agent providers**. `settings/CustomAgentProviders.tsx`
    - **REDO** (done): Custom agent providers: replaced amber badge pill with plain muted text.

### Usage & Limits
28. [x] **NEW · Usage history**. `settings/usage/UsageHistorySettings.tsx`
    - **REDO** (done): Usage history dialog: grouped Retention / Model filter with hairline, row-font headings, supporting line per switch, placeholders for empty textareas.
29. [x] **CHANGED · Usage tab and limits page**. `settings/usage/UsageTab.tsx`, `UsageLimitsPage.tsx`
    - **REDO** (done): Usage tab/limits: already editorial; removed primary-tinted badge (ProviderQuotaCard) and tinted tile (ModelDetailModal).

### Workspace
30. [x] **CHANGED · Workspace page order** (now: Project → Toolbar → Browser → Custom tools → Project overrides → Startup). `ProjectWorkspaceSettingsSection.tsx`
    - **REDO** (done): Workspace: Card* on the page now come from new settings/WorkspaceGroup.tsx (hairline groups, row/supporting font roles, no raised shadow surface); order verified Project, Toolbar, Browser, Custom tools, Project overrides, Startup.
31. [x] **CHANGED · Project overrides** (pull automatically, agent browser access). `settings/ProjectOverrideSettings.tsx`
    - **OK** (judged fine): Project overrides: SettingsRow rows; pre-existing typecheck error untouched, none added.
32. [x] **NEW · Repositories and folders** (already redesigned once). `settings/ProjectRepositoriesSettings.tsx`
    - **REDO** (done): Repositories: on hairline group, tinted icon tiles replaced by plain icons, insets realigned, row font on names.
33. [x] **NEW · Worktree layout commands**. `settings/ProjectWorktreeLayoutSettings.tsx`
    - **REDO** (done): Worktree layout: Card replaced with hairline group, quiet label/meta text, empty state for no declared commands.
34. [x] **NEW · "Starred on GitHub" badge**. `settings/ProjectRepositoryStar.tsx`
    - **OK** (judged fine): Star button: single outline button with live status and error text.

### Source Control
35. [x] **CHANGED · Source Control page layout**. `settings/SourceControlSettings.tsx`
    - **REDO** (done): Source Control page keeps layout; status/error lines use shared quiet .sc-status style (new source-control-settings.css).
36. [x] **NEW · Source control accounts** (GitHub CLI accounts: switch, sign out). `settings/SourceControlAccountSettings.tsx`
    - **REDO** (done): Accounts: avatar circle, login, quiet "Active" meta, host as group heading; "Make active" quiet ghost button, Sign out in overflow menu (kept inline Make active because SettingsPageTitle.browser.tsx, not owned, clicks it).
37. [x] **NEW · GitHub host settings** (hosts on/off, token, pinned account). `settings/GitHubHostSettings.tsx`
    - **REDO** (done): One row per host (switch); token + pinned account behind a "Token and account" disclosure (open by default when token/pin set); tests updated to open it.
38. [x] **NEW · TanStack Source settings**. `settings/TanStackSourceSettings.tsx`
    - **REDO** (done): TanStack status/error lines moved to quiet status style.
39. [x] **NEW · Clone hosts per environment**. `settings/RemoteCloneProviderSettings.tsx`
    - **OK** (judged fine): Already environment select + one switch row per provider, themed controls.
40. [x] **CHANGED · Bitbucket and GitCafe tokens**. `settings/BitbucketTokenSettings.tsx`, `GitCafeTokenSettings.tsx`
    - **REDO** (done): Token forms wrap on narrow widths; masked inputs, status in description kept; errors use quiet status style.
41. [x] **CHANGED · Commit and PR writing, commit drafts, flow**. `settings/SourceControlWritingSettings.tsx`, `CommitDraftSettings.tsx`, `SourceControlFlowSettings.tsx`
    - **OK** (judged fine): Already row/select/switch based with theme roles; textarea made responsive (w-full sm:w-80). CommitDraftSettings pre-existing type error untouched.

### Worktrees & Storage
42. [x] **NEW · Database storage** (inspect and reclaim space). `settings/DatabaseStorageSettings.tsx`
    - **REDO** (done): Calm size table (aligned tabular numerals, --font-ui-meta), one primary Reclaim button, in-app AlertDialog confirm; test updated for the confirm step.
43. [x] **NEW · Storage cleanup and retention**. `settings/StorageCleanupSettings.tsx`
    - **REDO** (done): Cleanup report restyled to quiet meta lines, mono only for paths; existing in-app confirm kept.
44. [x] **CHANGED · New worktrees card, archived threads, cleanup**. `settings/NewWorktreeSettings.tsx`, `ArchivedThreadsSettings.tsx`, `WorkspaceCleanupSection.tsx`, `WorkspaceMaintenance*.tsx`
    - **OK** (judged fine): Worktrees/archived/cleanup already use in-app confirms, tokens radii, rows; textarea/input widths made responsive.

### Connections
45. [x] **CHANGED · Connections page layout**. `settings/ConnectionsSettings.tsx`
    - **REDO** (done): Connections: gradient dividers -> hairline; Tailscale connected pill -> quiet glyph text; remote environments left-aligned rows (status dot, label, quiet meta, version/policy/release-tracks beneath), honest empty/loading states
46. [x] **NEW · Linked environments** (direct pairing, rename, peer controls). `settings/LinkedEnvironmentsSettings.tsx`
    - **REDO** (done): Linked environments: one row per env (status dot, quiet meta, Threads), Unlink moved into overflow menu; Link/Invite dialogs are numbered step flows; native checkboxes -> ui Checkbox
47. [x] **NEW · Issue tracker accounts** (Linear and others). `settings/IssueTrackerSettings.tsx`
    - **REDO** (done): Issue trackers: padding/typography consistency, form separated by hairline
48. [x] **NEW · Server release tracks** (Stable / Nightly install). `settings/StandaloneReleaseTracks.tsx`
    - **REDO** (done): Release tracks: SegmentedControl choice + version list with Installed marker, inline confirm; focus-steal effects removed
49. [x] **NEW · Server version status**. `settings/ServerVersionStatus.tsx`
    - **REDO** (done): Server version status: quiet supporting-font tabular text
50. [x] **NEW · Managed policy per environment**. `settings/EnvironmentManagedPolicy.tsx`
    - **OK** (judged fine): thin wrapper; styling inherited from ManagedPolicyNotice
51. [x] **CHANGED · Load balancing, managed cloud connections, remote access**. `settings/LoadBalancingSettings.tsx`, `ManagedCloudConnections.tsx`, `RemoteAccessSettings.tsx`
    - **REDO** (done): Managed cloud: status dot, quiet meta, hairlines; Load balancing: spinner-free number input; RemoteAccess: hairlines softened (already close to bar)

### Browser Profiles
52. [x] **CHANGED · Browsing defaults** (zoom, appearance, profile, recording, search engine). `settings/BrowserProfilesSettings.tsx`
    - **REDO** (done): Browser profiles: amber/primary tinted chips -> neutral hairline rounded-small chips, amber callout -> neutral

### Diagnostics
53. [x] **CHANGED · OpenTelemetry export page**. `settings/ObservabilityExportSettings.tsx`
    - **REDO** (done): Observability: endpoint input responsive width; empty description no longer renders blank paragraph

### Labs (includes Voice)
54. [x] **CHANGED · Labs page** (fast worktree checkout, automatic agent feedback). `settings/LabsSettings.tsx`
    - **REDO** (done): Labs: Enabled/Disabled and locked-theme pills -> plain text; shadow removed
55. [x] **CHANGED · Voice / dictation** (language, cleanup, Apple Speech). `settings/VoiceSettings.tsx`, `VoiceTranscriptionSettings.tsx`
    - **OK** (judged fine): Voice/Transcription: uses theme roles, no violations found in scan
56. [x] **NEW · Microphone order list**. `settings/MicrophoneOrderList.tsx`
    - **OK** (judged fine): Microphone order list: no violations found
57. [x] **NEW · Cloud speech on connected environments**. `settings/RemoteVoiceTranscriptionSettings.tsx`
    - **OK** (judged fine): Remote voice: no violations found (uses useConfirm dialog)

### About
58. [x] **CHANGED · About page**. `settings/AboutSettings.tsx`
    - **OK** (judged fine): About: progress ends are circles (allowed); no violations found

### Across all settings pages
59. [x] **NEW · "Managed by policy" notice and locked controls**. `settings/ManagedPolicyNotice.tsx`, `SettingsLayout.tsx`
    - **REDO** (done): ManagedPolicyNotice: neutral hairline notice with lock glyph; SettingsRow shows lock glyph beside locked title
60. [x] **CHANGED · Settings frame, navigation, save status, translations**. `settings/SettingsEditorialFrame.tsx`, `SettingsNavigation.tsx`, `SettingsPersistenceStatus.tsx`, `i18n/I18nProvider.tsx`
    - **REDO** (done): Frame: SettingsSection panel hairline (no shadows), page divider gradient -> hairline, save-status amber/destructive tints -> neutral; Navigation fits at 100% (row clamp), judged OK; I18nProvider untouched

## C. Conversation (thread view)

61. [x] **NEW · Goal status card**. `chat/ThreadGoalStatus.tsx`
    - **REDO** (done): Goal card is a quiet hairline surface card: state glyph + title + usage meta (ui-meta), objective as supporting text, ghost actions; panel enter motion.
62. [x] **NEW · Background work banner**. `chat/ThreadBackgroundWork.tsx`
    - **REDO** (done): Background-work banner is the same hairline card with glyph/status line/actions; inline error line; enter motion; details dialog command block uses surface radius.
63. [x] **NEW · Live command output panel**. `chat/CommandOutputPanel.tsx`
    - **REDO** (done): Command output: header (command in mono, status + elapsed in ui-meta, collapse chevron), output-only mono body, themed scroll, AnimatedHeight collapse/expand, retry on error.
64. [x] **NEW · Activity status line**. `chat/ThreadActivityStatus.tsx`
    - **OK** (judged fine): Screen-reader-only live region, no visual surface.
65. [x] **NEW · Agent feedback card** (Send / Later). `chat/AgentFeedbackCard.tsx`
    - **REDO** (done): Feedback card: hairline surface, ui-meta labels, native checkbox replaced with ui Checkbox, quiet Later/Don't send, single primary Send.
66. [x] **NEW · Inline HTML artifact preview**. `chat/HtmlRenderPreview.tsx`
    - **REDO** (done): Inline HTML frame: inline-frame surface+hairline, skeleton loading state, error state with Try again, footer in ui-meta.
67. [x] **NEW · Inline MCP App frame**. `chat/McpAppFrame.tsx`
    - **REDO** (done): MCP frame: inline-frame styling, clear loading skeleton and error+Reload states.
68. [x] **NEW · MCP sign-in notices**. `chat/McpSignInNotices.tsx`
    - **REDO** (done): Sign-in notice rows with glyph (key/check), xs outline action, consistent padding.
69. [x] **NEW · Worktree layout approval card**. `chat/WorktreeLayoutApproval.tsx`
    - **REDO** (done): Command block in approval dialog uses surface radius, hairline, roomier padding.
70. [x] **NEW · Conversation links and skill chips in messages**. `chat/MarkdownThreadLink.tsx`, `chat/SkillInlineText.tsx`
    - **REDO** (done): Skill chips are now icon + underlined inline text (no fill/pill); conversation links get a leading icon; focus ring small radius.
71. [x] **NEW · Usage report under the composer**. `chat/ComposerUsageReport.tsx`
    - **OK** (judged fine): Dialog with hairline-separated account sections already follows the standard (shared UsageLimits owns internals).
72. [x] **CHANGED · Find in chat bar**. `ChatFindBar.tsx`
    - **REDO** (done): Find bar and results popover use surface radius; prev/next/close icon buttons rounded-small (no circles); count in ui-meta.
73. [x] **CHANGED · Messages timeline, work log groups, proposed plan card, user message layout**. `chat/MessagesTimeline.tsx`, `WorkLogGroup.tsx`, `ProposedPlanCard.tsx`, `UserMessageLayout.tsx`
    - **REDO** (done): Work log group surface radius, small-radius tiles/chips, roomier padding/rail realigned, animated command/MCP expansion; timeline: completion divider pill removed, changed-files card surface + sentence-case ui-meta header, error fallback neutral, chips small, timestamps ui-meta; plan card label ui-meta (no mono/uppercase bold).
74. [x] **CHANGED · Message queue panel and layouts**. `chat/MessageQueuePanel.tsx`, `QueueLayouts.tsx`
    - **REDO** (done): Queue panel: removed amber/destructive tints and mono badges, neutral hairline error rows, ui-meta meta, tidier Send button. (ql-*/queue-message CSS lives in companion css, not touched.)
75. [x] **CHANGED · Pending question panel** (with dictation). `chat/ComposerPendingUserInputPanel.tsx`
    - **REDO** (done): Pending question: no accent-coloured selection/pills; neutral selected row (bg-accent), hairline kbd, ui-meta header/counter, aria-pressed.

## D. Composer

76. [x] **NEW · Dictation indicator** (off-screen recording). `chat/ComposerDictationIndicator.tsx`
    - **REDO** (done): Indicator now stays mounted through a GSAP exit tween (playSurfaceExit) after the enter via useGsapEnter.
77. [x] **CHANGED · Dictation button**. `chat/ComposerDictationButton.tsx`
    - **REDO** (done): Recording state neutral (no destructive red/glow), neutral level halo, small-radius progress bar, error text neutral.
78. [x] **NEW · Code-block language picker**. `chat/ComposerCodeLanguageSelect.tsx`
    - **REDO** (done): Popup uses the row font role (still ui/select, no native select).
79. [x] **NEW · Effort display in model pickers**. `chat/ComposerEffortDisplay.tsx`
    - **REDO** (done): Effort bars get small radius; still aria-hidden glyph.
80. [x] **NEW · Worktree repositories control** (task folders). `chat/composer/WorktreeRepositoriesControl.tsx`
    - **REDO** (done): Repo list uses shared menu anatomy (name + mono path support line, control-radius hover inset), section-role title, filter/empty states.
81. [x] **CHANGED · Model pickers** (fused, compact, instance, provider). `chat/FusedModelPicker.tsx`, `CompactModelPicker.tsx`, `InstanceModelPicker.tsx`, `ProviderModelPicker.tsx`
    - **REDO** (done): FusedModelPicker: unused imports/variables removed (lint clean); model rows use the shared cm-item anatomy (inset control-radius hover/active, check glyph on the current model, right-side meta kept). Rows have no supporting line (models carry no description). Nyan mode untouched.
82. [x] **CHANGED · Mode / access / runtime pickers**. `chat/ModeAccessPicker.tsx`, `RuntimeModePicker.tsx`
    - **REDO** (done): RuntimeModePicker rewritten from overshoot-easing rail to popover menu (Access heading, name+supporting line, check); ModeAccessPicker rows get same anatomy via compact-model-picker.css.
83. [x] **CHANGED · Command menu (slash and skills)**. `chat/ComposerCommandMenu.tsx`
    - **REDO** (done): Command menu: group headings (when >1 kind), name + supporting line, source as plain meta (no badge pills), active/hover control-radius inset, empty state in supporting role.
84. [x] **CHANGED · Composer layout, sheets, workspace mode switch, editor styling**. `chat/composer/*`, `ComposerPromptEditor.tsx`, `composerMarkdownPresentation.css`
    - **OK** (judged fine): composer-layout/sheets/WorkspaceModeSwitch/editor styling already tokenised (no hardcoded radii/fonts found by grep); not redesigned further.

## E. Thread header and workspace side areas

85. [x] **NEW · Running servers menu**: chat header. `chat/WorkspaceServers.tsx`
    - **REDO** (done): Servers as quiet rows (ws-list/ws-row), icon actions with control-radius hover, companion dialog rows; custom confirm kept.
86. [x] **CHANGED · Chat header and workspace details menu**. `chat/ChatHeader.tsx`, `WorkspaceDetailsMenu.tsx`
    - **REDO** (done): Header git ahead/behind: neutral foreground with arrow glyphs; text-warning only when diverged (ahead and behind); no amber/sky/emerald left.
87. [x] **CHANGED · Workspace agents, automations, side chats, context usage**. `chat/WorkspaceAgents.tsx`, `WorkspaceAutomations.tsx`, `WorkspaceSideChats.tsx`, `WorkspaceContextUsage.tsx`
    - **REDO** (done): Automations edit dialog fields now use ui/Input and ui/Textarea; labels and aria names unchanged, tests pass.
88. [x] **CHANGED · Overmind section and worker picker**. `chat/OvermindSection.tsx`, `OvermindWorkerPicker.tsx`
    - **REDO** (done): Overmind: quiet rows with status glyph circle, row-font name, ui-meta status/key, shared cm-heading/cm-list anatomy with control-radius hover, ghost Start/New plan with visible disabled reason, honest empty copy, GSAP result expand/collapse, themed Textarea in the plan dialog; team card/editor on surface radius + hairline rows with theme font roles (new chat/overmind.css).
89. [x] **CHANGED · Side chat pane**. `chat/SideChatPane.tsx`
    - **OK** (judged fine): no radius/font/native-control/colour violations found.
90. [x] **CHANGED · Agent CLI surface**. `chat/AgentCliSurface.tsx`
    - **REDO** (done): threadSurface.css: amber and green agent-CLI tints replaced with neutral foreground mixes; the notification dot is foreground.

## F. Git, diffs and pull requests

91. [x] **NEW · Hide test files toggle**. `HideTestFilesToggle.tsx`
    - **REDO** (done): toggle sized to sm (consistent control height), larger icon.
92. [x] **NEW · PR change breakdown** (line counts). `git/PullRequestChangeBreakdown.tsx`
    - **REDO** (done): +/- stat and breakdown table use ui-meta tabular numerals instead of mono; aligned columns kept.
93. [x] **NEW · PR filter search**. `git/PullRequestFilterSearch.tsx`
    - **OK** (judged fine): Autocomplete from ui/*, no violations found.
94. [x] **NEW · Linked pull request panel** (right panel). `git/LinkedPullRequestPanel.tsx`, `git/PullRequestLinkHost.tsx`
    - **REDO** (done): linked PR panel heading uses row font; external link quiet ui-meta text; detail hosted by Host panel.
95. [x] **NEW · Conversation file diff**. `diffs/ConversationFileDiff.tsx`
    - **OK** (judged fine): no radius/font/colour violations; pre-existing typecheck error untouched.
96. [x] **NEW · Review a line range form**. `diffs/ReviewLineRangeForm.tsx`
    - **REDO** (done): range form: hairline, ui-meta labels, 32px fields, Cancel/Continue right-aligned with primary last, destructive error text.
97. [x] **CHANGED · PRs panel, host PRs panel, overview**. `git/PRsPanel.tsx`, `HostPullRequestsPanel.tsx`, `OverviewPanel.tsx`
    - **REDO** (done): host PR list is hairline rows (no cards) with row/ui-meta fonts; legacy PRsPanel cards use plain-text state/checks/labels instead of Badges; Overview ahead/behind/pushed text uses ui-meta, no semantic colours, SHA chip unboxed; amber/blue tints removed.
98. [x] **CHANGED · PR review thread card, reactions, composer, link preview, thread integration**. `git/PullRequest*.tsx`
    - **REDO** (done): thread card: surface radius, hairline, no ring/shadow/blue/emerald/amber, 20px avatars, quiet reaction counts (small radius, no pills/borders); checks/stack/metadata colours neutralised.
99. [x] **CHANGED · Diff panel and diff comments**. `DiffPanel.tsx`, `diffs/DiffCommentAnnotation.tsx`
    - **REDO** (done): diff comment: removed accent side border + primary wash, hairline top/bottom, supporting/ui-meta fonts; test updated for that real change. DiffPanel error text + code frame use tokens.
100. [x] **CHANGED · Branch toolbar, branch selector, Git actions, Git tool**. `BranchToolbar*.tsx`, `GitActionsControl.tsx`, `GitToolV2.tsx`
    - **REDO** (done): GitActionsControl panels use surface radius + hairlines; toolbar controls already control radius, left as is.

## G. Files, Browser and right-side panels

101. [x] **NEW · Source file view and editor in Files**. `agents/companion/CompanionSourceFile.tsx`, `CompanionSourceEditor.tsx`
    - **REDO** (done): source file/editor header (mono path, quiet meta, hairline), comment action in header
102. [x] **CHANGED · Files, Diff, PR, Terminal panels**. `agents/companion/Companion*Panel.tsx`
    - **REDO** (done): companion panels: quiet heading (no tinted icon tile), neutral empty state with section-role title, new CompanionState (loading status / error alert with title + Retry button) used by Files/Diff/PR/Browser panels, file rows/segments/icon buttons control-radius with inset hover, designs.css cd-icon radius + section eyebrows, themed fonts
103. [x] **NEW · Browser annotation draft** (with dictation). `BrowserAnnotationDraft.tsx`
    - **REDO** (done): BrowserAnnotationDraft renders no DOM (guest editor lives in desktop; radii passed from tokens): nothing to restyle; PreviewAnnotationEditor: section-role labels, row-role textarea, surface-radius frames
104. [x] **CHANGED · Browser toolbar, start page, server readiness badge, annotation editor**. `browser/BrowserToolbar.tsx`, `agents/companion/BrowserStartPage.tsx`, `browser/ServerReadinessBadge.tsx`, `PreviewAnnotationEditor.tsx`
    - **REDO** (done): start page: section-role headings, saved servers/recents as quiet unoutlined rows with control-radius hover, no shadow; address field control radius; toolbar menu item/popover title use font roles
105. [x] **CHANGED · Right panel tabs, terminal drawer, testing dock, plan sidebar**. `RightPanelTabs.tsx`, `ThreadTerminalDrawer.tsx`, `testing/TestingTerminalDock.tsx`, `PlanSidebar.tsx`
    - **REDO** (done): TestingTerminalDock: no tinted icon tile, no drop shadow, hairline header, title row font + mono path meta, ghost control-radius collapse, section-role preset labels, surface-radius terminal frame

## H. Shell, sidebar, palette

106. [x] **CHANGED · Sidebar** (pins, tags, working shelf, hover card). `Sidebar.tsx`, `ThreadHoverCard.tsx`
    - **REDO** (done): thread rows: neutral foreground-mix hover/selected/active (no primary tint, test updated), row/ui-meta/section fonts, status label neutral with coloured circle dot only, snooze icon neutral, rename field neutral ring, Projects heading section role, stage label quiet; hover card fonts/tags quiet bordered rounded-small labels
107. [x] **CHANGED · Command palette** (themes, triage, prompt links). `CommandPalette.tsx`
    - **REDO** (done): palette: command-palette.css gives group heading section role, item name row font + supporting + ui-meta timestamp/kbd, inset control-radius highlight, quiet empty state; back button control radius; shell-radius dialog unchanged
108. [x] **CHANGED · Top bar**. `InterfaceStudyTopBar.tsx`
    - **REDO** (done): top bar: IDE chip, kbd chip and change-count pill now plain text; green pulses neutral
109. [x] **CHANGED · Quick Glance** (Quick Actions panels). `quick-actions/QuickGlance.tsx`
    - **REDO** (done): QuickGlance amber/emerald icons neutral
110. [x] **CHANGED · Shared dialog component** (affects every dialog). `ui/dialog.tsx`
    - **REDO** (done): ui/dialog + alert-dialog: theme-role title/description (new ui/dialog.css), px-6 header/body/footer rhythm, hairline footer instead of tinted band, border-border/60 shell, existing GSAP surface kept; API unchanged. Shared new building blocks in components/dialog-parts.css.
111. [x] **NEW · Prompt link and desktop link receivers** (what shows when a link opens Tabs). `promptLinks/PromptLinkReceiver.tsx`, `desktop/DesktopBrowserLinkReceiver.tsx`
    - **REDO** (done): PromptLinkReceiver detail card; Desktop receiver has no UI

---

Not UI (server and protocol only, nothing to look at): idle compaction, restart recovery, background waits, token-based GitHub reads, managed policy enforcement, standalone server packaging, OpenTelemetry traces and metrics, peer visibility rules.
