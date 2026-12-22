# Tabs UI history review

Baseline is `f56bb7a29` on `review/ssh-worker-handoff`, the same commit as the locally recorded `main` and `origin/main`. “Current checkout” includes the uncommitted fixes already present when this review began. This is a source and Git history audit. The review did not launch Tabs or change application behavior.

The original Access expansion was replaced in the T3 parity design pass. The sidebar slide has a separate history. Each entry gives the evidence and a way to check the behavior. Use the checkboxes to mark the items you have reviewed.

## Confirmed replacements and missing interactions

1. [ ] **Composer Access expanded inline toward the right.** With a wide Agents composer, clicking the Access icon expanded a horizontal rail with the available choices. `d2d511b5d` introduced it, `027c46bbe` carried it into the provider-aware picker, `24d5425e4` added permission-ceiling handling, and `7a61a71c6` localized it. The worktree snapshot `4ebbf0712` saved the parity redesign that replaced the rail with the vertical Access popover. Its own design checklist records the change in item 82. The snapshot entered the release lineage through `1dc8cfbbf`. The picker file is identical in v2.12.0, v2.12.1, v2.13.0 and the pre-parity parent. The Code-OSS 1.149 merge `adc0f5fbb` then retained the parity picker. The old rail also survives in the `tabs-step4-review` and `tabs-code-oss-149-sync` checkouts. In a wide conversation, click the shield or current access label next to “builds with.” The popover is the behavior in the screenshot. Compare `RuntimeModePicker.tsx` before and after `4ebbf0712`. The combined compact mode/access menu is a separate responsive control introduced in `67c935875`.
2. [ ] **The narrow Agents side panel has a much shallower, shorter slide.** `2f7f585d5` reduced the shared sheet travel from 10 to 8 px on open and from 5 to 4 px on close. The reference durations dropped from 300/200 ms to 260/120 ms. The default profile pace and GSAP timeline scaling make that about 59 ms in and 27 ms out in the current setup. At a narrow window width, open and close the right panel in Agents. Compare `motionProfiles.ts` at `2f7f585d5^` and `2f7f585d5`. The timings are calculated from source. Frame pacing on a native window remains unmeasured.
3. [ ] **The wide Agents panel still reflows the conversation during its slide.** The shared `Sidebar` transitions both its space reservation and its positioned edge for 200 ms. `AgentsSplitWorkspace` reacts to each measured width and can cross its split-to-single-pane breakpoint mid-slide. The previous local layout repair anchors the panel beneath the toolbar. The width and position transitions were present when the Agents panel landed in `0440ad8b5`. The wide panel uses hard-coded CSS timing without a reduced-motion override. The narrow sheet follows the motion preference. Open and close the right panel at a wide width, then repeat with two split conversations. Compare a Files panel with an existing Browser page. Browser geometry is published separately to the native view, and a position-only change does not trigger its ResizeObserver. This is a current motion issue inferred from source.
4. [ ] **Resizing Agents can remount the conversation and side panel.** Crossing 1180 CSS px switches between differently mounted inline and sheet layouts. The wide layout wraps the conversation for maximization, a pattern present since `7820bb402`. `189c9d228` also made the Browser detach as soon as the panel closes. This can leave a blank panel during the close animation. Resize or change zoom across the breakpoint with the composer focused and a Browser page open, then close the panel. Focus and native repaint need a live check.
5. [ ] **Composer `+` tray can jump if interrupted.** `a1109e7b9` added the expanding tools tray. `FoldedTools` still uses that inline animation, and its cleanup calls `timeline.progress(1).kill()` before the opposite animation can continue. `c29689d17` set the app-wide GSAP timeline to `2.2×`, which affects GSAP but leaves CSS durations as declared. Quickly open and close `+` twice. This is a surviving implementation with an interruption risk. See `chat/composer/ComposerLayout.tsx`.
6. [ ] **Question number keys became local to the question card.** Before `729da388e` the listener was on `document` and could pick a suggested answer while an empty response editor had focus. The redesigned card handles number keys within its own section and lets editable targets receive typed digits. Clicking a suggested answer still advances or sends it directly. The previous 200 ms delayed advance was removed. Free-text responses and per-question attachments are still supported. On a question with suggestions, compare pressing `1` with focus on a suggestion, in the text field, and outside the card. See `ComposerPendingUserInputPanel.tsx` before and after `729da388e`.
7. [ ] **The recording microphone lost its red active state.** The same `4ebbf0712` design pass moved the dictation button's active color to neutral foreground. The waveform and Stop action remain. The current local dictation-indicator changes adjust top clearance and wrapping. The screenshot alone does not establish the origin of its separate floating pill. Start and stop composer dictation. Compare the recording-state markup in `ComposerDictationButton.tsx` before and after `4ebbf0712`.
8. [ ] **Settings loses the animated return to the workspace.** `2f7f585d5` removed the outgoing Settings animation and the wait for it. `8e3f195c7` then removed `WORKSPACE_RETURN_ENTRANCE` and changed Settings from pre-rendering the hidden layer to warming its chunks and showing an opening fallback. It also hides the embedded Code view before opening Settings. Switch Code → Settings → Code twice, including immediately after launch. Compare `WorkspaceShell.tsx` in `8e3f195c7^` and `8e3f195c7`.
9. [ ] **Dock lost its dedicated per-process resource inspector.** `ada4ef94c` removed `DockResourceInspector.tsx`. The previous panel showed per-process CPU, memory and host share, uptime, process counts, a 60-second chart, and row sparklines. The current `DockShared.tsx` summary shows aggregate resource use. The telemetry hook remains. Start two saved commands and compare the current inspector to `ada4ef94c^`.
10. [ ] **Dock changed its combined Output stream.** The `ada4ef94c^` Dock showed captured output from multiple terminals in one view, grouped by terminal and last activity. Its global filter, Errors only, Copy context and Add to draft worked on the combined view. The current Output view is associated with a split pane. The Clips tray can still collect selected lines from multiple sources. Run two terminals with distinct output and inspect Output, filters and the Clips tray. Compare `DockWorkspace.tsx` in `ada4ef94c^` with current `dock/ClipsPane.tsx` and `dock/useDockModel.ts`.
11. [ ] **Dock resets old split layouts on upgrade.** Before `ada4ef94c`, `dockState.ts` saved layout and terminal slots under `tabs:dock-layout:v1`. The current migration carries forward the selected terminal and sidebar preference. The split tree in `dockLayoutStore.ts` reads a different key, `tabs:dock-clips-layout:v1`, and starts with one pane when that key has no layout. Save a split on the old version, then open the same project in an upgraded test profile. The code establishes the migration path. The installed upgrade still needs verification.

## Older versions found in saved work

12. [ ] **Worktree setup progress, log tail and cancel.** The snapshot `5341d75ef` contains a `WorktreeSetupStatus` panel used by that version of `ChatView`. It showed the branch and worktree path, setup stages, log tail, an Open setup terminal action, and Cancel setup. The current renderer has no equivalent panel. A worktree setup subscription contract remains in the current tree. Check current server capabilities and the setup lifecycle before treating the old UI as directly portable. Start a thread with a setup script in a new worktree. Compare `5341d75ef:tabs-app/apps/web/src/components/chat/WorktreeSetupStatus.tsx` and its `ChatView` call site.
13. [ ] **Top-bar Waiting for you counter and detailed attention summaries.** `5341d75ef` contains `WaitingForYouButton` and `threadInterventions`. The button opened the inbox and counted pending questions and approvals across threads. The snapshot also derived detail text from current request activity. The current tree still exposes Waiting for you through Quick Actions and Glance, without that top-bar component. Raise a question in one thread and an approval in a second, then compare the top bar and Quick Actions inbox.
14. [ ] **Conversation context-handoff status.** `5341d75ef` reads handoff and transfer projections through `chat/handoffStatus.ts` and wires them into `ChatView`. The snapshot distinguishes preparing, ready, delivered and failed states and retains source, message count and omissions. The helper is absent from the current renderer. The current SSH worker branch-transfer flow is a separate feature. Compare `ChatView`'s handoff state and rendering in the snapshot with the current thread handoff flow.
15. [ ] **Dock design switcher and prototypes.** `9ca16a711` contains Classic, Stack, Triage, Clips, Stream and Runs designs with a shared data model and per-device selection. The final Dock directory matches checkpoint `21e9832aa`, so the chosen terminal tabs/splits design is already included. The other designs are review prototypes, distinct from the missing resource inspector and combined Output listed above. Read `dock/dockDesign.ts` in the checkpoint to see what each layout offered.
16. [ ] **Remote Machines design review.** `c4fde9975` contains the local design selector and variants for six areas. They cover Overview, Host, Add machine, Status, Agents routing and Git handoff. The current release has the selected implementation in Remote Machines, Agents and the branch handoff UI. The checkpoint preserves the alternative layouts. Compare `remoteRedesign/designVersions.ts` and area `versions.tsx` files in `c4fde9975` against the current Remote Machines page.

## Earlier reports with fixes already in this checkout

17. [ ] **Agents panel position and native window controls.** The current local changes bound the wide panel and the narrow sheet to the workspace below the toolbar. That includes the expanded panel and its close button. Open, expand and close the panel at 75%, 90%, 100% and 150% zoom. Existing browser fixtures model macOS, Windows and Linux caption geometry. The slide itself is covered in items 2 and 3.
18. [ ] **Dark project-tab hover.** The prior rule painted both a tab and its descendant spans, creating the second fill behind the label. The local CSS now paints one hover background on the outer tab. Hover an inactive project tab with New Tab selected and check the project-path tooltip.
19. [ ] **Project Icons applies consistently.** The local fix connects the Agents breadcrumb, both tab layouts, project lists and search results to the stored global default and per-project override. Workspace Actions keeps its icon, and the icon editor keeps a preview. Toggle Project Icons in Settings → Workspace, then set and reset one project's override.
20. [ ] **Tabs Setup top inset, centering and wallpaper dialogs.** The local setup bar uses a 12 px or 16 px top inset, with additional clearance when the centered bar would meet the native caption buttons. Wallpaper and import dialogs open in the setup layer. Open setup in a narrow and wide window, open Wallpaper and its import dialog, then dismiss with Escape.
21. [ ] **Settings and overlay layout.** Local fixes remove duplicate Windows/macOS caption space in classic Settings, keep actions usable with long labels, and retain more height for the Settings scroller. Git Review drawers, linked PRs, command palette, project picker, media preview and the dictation banner also clear the affected edges. Native tour checklist and toast bounds account for zoom. Try each surface near minimum size. Native window behavior remains a manual check.
22. [ ] **Wallpaper message rails.** The fix in the `7af2be6a9` checkpoint was carried into `f78bfb3ed`: wallpaper mode uses the message outline and hides the extra decorative rails. Turn on Agents wallpaper and inspect both assistant and user messages. This is in HEAD already.
23. [ ] **Wallpaper print intensity is a joined toggle again.** v2.13.0 rendered three separate buttons in Workspace Look. The older setup picker had a joined segment. `4c8004d6a` added the shared `WallpaperPrintStrengthControl` and `8e3f195c7` reused it in Workspace Look. Toggle Subtle, Balanced and Bold in Workspace Look and the setup wallpaper picker.
24. [ ] **Browser-style top tabs returned.** `e88af9a45` added the connected shape to Interface Study. `8e3f195c7` applied it to the classic workspace. At a narrow width the Browser controls can wrap below the tab row and visually separate the selected tab from its workspace. Select Browser with Interface Study both on and off, then resize to the minimum and check the bottom edge as the controls wrap. The narrow case was found in a source review of `tabs-v214-review`.
25. [ ] **The earlier appearance recovery is in the commit history.** `6a876887b` restored the 36 px corner system after the parity rewrite. `a52dbb4c6`, `b3aa07d7e` and `83e366e82` restored saved Settings layouts, Code appearance, project chrome and companion typography. Use the screen-by-screen [appearance inventory](../_analysis/ui-intended-redesigns.md) and [recovery comparison](../_analysis/ui-recovery-report.md) to compare the surfaces you use. The recovery comparison records earlier fixture results against its own baseline.

## Release features to verify in the current checkout

26. [ ] **Pull-request evidence and review tools.** `523d15066`, `6bbea2bd2` and `402046cb8` contain the dedicated workspace, revision-scoped evidence and review workflow. Open a PR in Git, drop or paste a PNG or text log, preview it, then check evidence under the same reviewed revision.
27. [ ] **Capture names, folders and library.** `738b3b693` and `7423e2086` contain naming, the Remember this folder switch, and the capture library with search, preview and selected deletion. Save a screenshot and a recording into a custom folder, remember it, make another capture, then preview and delete an unwanted capture in Settings → Worktrees & Storage.
28. [ ] **Start from an issue and agent questions.** `872ee5a99`, `c59b40bf5` and `729da388e` contain command-palette issue intake and suggested/free-text answers. Search for the full title “Start from an issue,” enter a title and acceptance criteria, and check the plan draft. For agent questions, try a direct click and a custom response.
29. [ ] **Dock terminal flows.** `ada4ef94c` and `06265d661` contain terminal tabs, splits, Live and Read, presets and the Clips tray. Create a terminal and preset, run a command, click between split terminals and type, close a stopped tab with its ×, and send selected lines into a draft.
30. [ ] **Workspace Tour and startup restore.** `e2c05f414`, `15527b826`, and `4c8004d6a` contain the guided checklist and startup restoration. Run the tour at a narrow width and high zoom, close with a project open, reopen and check the same project.
31. [ ] **Windows and Linux app identity and platform window controls.** `0552c530a` adds the five icon finishes. `e88af9a45` updates caption spacing and responsive workspace controls. Check the icon options on Windows and Linux, then resize at several zoom levels around the native controls on each platform.
32. [ ] **Code-OSS setup and GitHub sign-in after updates.** The v2.13.0 lineage brought Code-OSS 1.149 into this checkout via `adc0f5fbb`. The update recovery shipped in `2afec020e` and is also in HEAD. `2655ea4a4` is the original development commit on a separate ref, with a copy in the login-review worktree. Sign in on the previous installed version, upgrade via the relevant channel and check the session after reopening. Also check Code's theme, Explorer and extension host from a fresh profile. A real upgrade test remains separate from reviewing the source.
33. [ ] **Remote Machines and branch handoff.** The current checkout includes the remote setup and branch handoff from `321cbc4e7`, `442b66658` and `86146b64e`. Open Settings → Remote Machines, then test branch handoff from an already configured worker. The older variants are in the saved-work section.
34. [ ] **Transcript paging from the composer.** The `codex/t3-desktop-parity` variant shows up as a different patch in Git. The current implementation is in `edeac68d0`, and its focused-editor paging is also newer than the copy in `tabs-v214-review`. In a long thread, focus the composer and use Page Up and Page Down.
35. [ ] **Linked conversations from the parity worktree.** `9e36479e0` includes the matching feature. Five key files from the uncommitted worktree are byte-identical in the current checkout, including `LinkedThreadsHost.tsx` and `openLinkedThreadInCompanion.ts`. The current route and sidebar include additional fixes. Open a linked thread from an existing conversation and check both desktop companion and sidebar navigation.

## Sources and review coverage

- [Original parity UI checklist](t3-parity-ui-review.md) lists 111 changes across composer, Settings, Git, overlays and the workspace. Its item 82 explicitly describes the Access replacement.
- [Release changelog](../CHANGELOG.md) lists seven published v2.14.0 areas. It also shows v2.12.1's separate update to protect GitHub Copilot sign-in and v2.13.0's Code-OSS upgrade. The seven release-note bullets are the seven-item list verified here. An independently maintained original seven-item checklist was not located in the repository.
- The review indexed 174 local branches, 169 remote-tracking refs, 755 T3 refs and 91 Tabs checkpoint refs. It also checked available reflogs, the stash, and staged, unstaged and untracked source across the checkouts below. Recent component history was screened for missing paths. Individual comparisons focused on user-visible candidates, so the inventory cannot establish the behavior of every historical edit or any discarded or unrecorded work.
- `tabs-v214-review` has a large staged integration copy and later unstaged fixes. Most files match the current checkout byte for byte. Differing versions include Dock's launch screen, window spacing, workspace and browser state, Remote Machines and PR handling. The current copy has the compact Dock start, tour mirror, project-icon fixes, composer paging and newer PR and Browser checks. No changed web or desktop implementation path in that checkout was missing entirely from this one.
- `tabs-step4-review` has uncommitted capture-library, issue-intake, agent-question, wallpaper and PR evidence changes. The current checkout has those features. Files with different contents include the capture dialog, question panel and PR workspace, where later changes landed. The earlier Worktree Setup, Waiting for you and handoff UI are the checked-in baseline of that checkout at `5341d75ef`.
- `review/code-login-recovery` has the local login recovery patch. The current checkout already has that patch, plus later changes for embedded Code focus and caret clipping. `codex/t3-desktop-parity` has uncommitted PR and linked-conversation work. The two are covered in the feature checks above. `tabs/c838d1be`, `tabs-verify` and `tabs-code-oss-149-sync` have clean worktrees. The sole stash is a historical package-version bump.

These commands show the earlier changes without checking out another branch.

```sh
cd "$HOME/Desktop/tabs"
git diff v2.13.0 HEAD -- tabs-app/apps/web/src/components/chat/RuntimeModePicker.tsx
git show 4ebbf0712 -- tabs-app/apps/web/src/components/chat/RuntimeModePicker.tsx
git show 2f7f585d5 -- tabs-app/apps/web/src/lib/motion.ts tabs-app/apps/web/src/lib/motionProfiles.ts
git show 8e3f195c7 -- tabs-app/apps/web/src/components/WorkspaceShell.tsx
git show 'ada4ef94c^:tabs-app/apps/web/src/components/dock/DockResourceInspector.tsx'
git show '5341d75ef:tabs-app/apps/web/src/components/chat/WorktreeSetupStatus.tsx'
git -C ../tabs-step4-review diff --stat
git -C ../tabs-v214-review diff --stat
git -C ../tabs-v214-review diff --cached --stat
git -C .worktrees/t3-desktop-parity diff --stat
git diff --stat v2.12.0 HEAD -- tabs-app/apps/web/src
git log --first-parent --oneline v2.12.0..HEAD
```

## First-parent history since v2.12.0

These are the 47 integration commits through `f56bb7a29`. The parity merge and the Code-OSS merge each bring in additional history.

```text
f56bb7a29 style: format the cumulative Tabs release
300d5bc5e chore(release): prepare Tabs v2.14.0
abc8b7daa fix(session): reconcile restored snapshots and update RPC states
c59b40bf5 feat(palette): connect issue intake and remote shortcuts
edeac68d0 fix(composer): page transcripts from the focused prompt
9e36479e0 feat(chat): open linked conversations in the desktop companion
86146b64e feat(remote): enroll scoped peers from Remote Machines
8e3f195c7 fix(workspace): connect browser-style tabs and responsive project actions
402046cb8 fix(git): expose revision-scoped review evidence and workflow in the workspace
7423e2086 fix(desktop): wire capture controls and keep notifications responsive
f7d8e2cdd fix(ui): improve overlay, focus and responsive workspace controls
8196bc987 fix(browser): connect capture files to the desktop and review verified attachments
07dded0c7 fix(server): migrate review workspace and keep scheduled tasks compatible
6bbea2bd2 fix(git): bind review actions to the reviewed commit and account
aa8742feb ci(desktop): share compiled Code-OSS and verify the packaged installers
2f7f585d5 fix(settings): speed up navigation and update workspace controls
729da388e feat(chat): streamline agent questions and localize prompt actions
4c8004d6a fix(onboarding): restore project sessions before showing the welcome flow
e88af9a45 fix(chrome): give platform window controls and workspace tools room
d73e10f46 fix(code): synchronize theme, zoom and startup layout
872ee5a99 feat(issues): start a conversation from an issue
523d15066 feat(git): add a dedicated pull request review workspace
738b3b693 feat(browser): name, preview and clean up saved captures
1d18eea31 feat(agents): render MCP apps in Claude sessions
adc0f5fbb Merge Tabs v2.13.0 and Code-OSS 1.149 into the cumulative release
64cc110d5 fix(browser): guard profile deletion during attachment actions
eb98b5aa4 fix(chat): expose worker actions in workspace controls
6f7c15e5c fix(settings): surface workspace guide and machine setup
06265d661 fix(workspace): connect Dock, tour, and computer use surfaces
ef05437dd fix(ui): keep input carets visible within rounded controls
9319891f9 fix(chat): group streamed reasoning and work logs
781568aa6 fix(browser): carry verified browser evidence through chat and replay
321cbc4e7 feat(settings): manage remote machines and pick them from chat
15527b826 fix(workspace): restore open projects after relaunch
e2c05f414 feat(tour): guide users through their live workspace
0552c530a feat(desktop): apply Tabs identity icons on Windows and Linux
442b66658 feat(ssh): connect worker environments and hand off branches
ada4ef94c feat(dock): organize terminals in tabs and split panes
246ae2a8b fix(db): reopen profiles from combined development builds
28b41ca72 fix(chat): group connector sign-in notices
f78bfb3ed fix(chat): hide message rails over agent wallpaper
1242f99fb test(web): account for fractional Welcome tab screenshot clips
83e366e82 fix(ui): reconcile workspace surfaces with release and owner designs
b3aa07d7e fix(settings): restore released styling around parity controls
a52dbb4c6 fix(ui): recover saved Settings layouts and Code appearance
6a876887b fix(web): restore the original 36px corner system after the parity merge
1dc8cfbbf Merge codex/t3-desktop-parity: T3 Code parity features (261 commits)
```
