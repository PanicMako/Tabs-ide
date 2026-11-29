# Tabs UI redesign audit

The trusted UI release is `v2.11.0` (`20c7f0e98`). The combined snapshot `e7e3bbf2b` and parity snapshot `4ebbf0712` were saved on November 29 at 16:11 IST. They contain multiple sets of edits. Their timestamps record when the copies were saved. The owner identified the starting pages and the Settings redesigns below as the work to preserve.

## Redesigns to preserve

| Screen | Evidence | Appearance to retain |
| --- | --- | --- |
| First-run setup shell | Both snapshots, `WelcomeWizard.tsx`, `SetupCard.tsx` | Textual step indicator, quiet shared controls, GSAP step movement, compact footer and build help. The combined snapshot finishes the subdued treatment. |
| Welcome overview | Both, `WelcomeOverview.tsx` | Shared section eyebrow, one concise setup-time note and primary action, with the combined snapshot’s softer copy and divider. |
| Choose an app icon | Both, `PersonalizeSteps.tsx` | Descriptions under each icon, compact tiles and footer actions. The combined snapshot uses the translucent dark tray and a visible selected marker. |
| Choose appearance and first project | Both, `PersonalizeSteps.tsx` and `WelcomeWizard.tsx` | Compact theme selector, live workspace preview and quiet project selection, including inline progress and error status. |
| Companion Browser Start | Both, `agents/companion/designs/designs.css` | Compact address field, link rows and action tiles with theme section, row, supporting and metadata typography. The combined snapshot keeps the raised address field and neutral hover. |
| Companion start and empty views | Both, `agents/companion/companion.css` and `designs/designs.css` | Slimmer headers with hairlines, readable empty-state typography and restrained action feedback. Drag attachments remain a feature from `babe4435b`. |
| Compact model and access pickers | Combined snapshot, `chat/compact-model-picker.css` | Keep the 14px row insets, theme typography roles, and restrained row focus and hover. The parity snapshot uses a tighter 10px inset. |
| Settings → Terminal Commands | Combined snapshot, `TerminalCommandsSettings.tsx` | Separate command entry and saved-command sections, compact rows with inline actions, and discoverable examples, search and reorder. The parity snapshot has the old layout. |
| Settings → Teammates | Combined snapshot, `TeammatesSettings.tsx` | Separate Notch settings and teammate list, with inline rename, status and empty-state actions. The parity snapshot has the old layout. |
| Settings → Usage | Combined snapshot, `usage/UsageLimitsPage.tsx`, `UsageTab.tsx`, `UsageActivityChart.tsx` and `usage.css` | Overview, activity, provider and model sections with the chart and token details. The local shared metric control and theme UI font finish this design. |
| Settings → Limits | Combined snapshot, `usage/LimitsTab.tsx` and `usage.css` | Quota overview, account cards, pooled view and reset timeline that links to account details. Retention and filters are separately supported parity features from `3e8b2c7ae`. |
| Settings → Animations | Combined snapshot and authorized local recovery, `AnimationsSettings.tsx` | Keep preview and typeface layout. The snapshot adjusts the typeface trays. The local recovery exposes interface motion settings and replay. |
| Settings → General | Combined snapshot, `GeneralSettings.tsx` | Keep Language, HTML preview width and Render math grouped near the end of Appearance & Interface. Their placement differs in the parity snapshot. |
| Settings → Workspace | Combined snapshot, `ProjectWorkspaceSettingsSection.tsx` | Compact project identity and action row with a plain path. Keep the merged repository-star and environment-transfer actions. |
| Settings → About | Combined snapshot, `AboutSettings.tsx` | Keep the added GitHub project link and existing release controls. The link is a feature carried by the recovery. |

## Other visible differences checked against the release

These rows identify visible results of snapshot differences. A feature can add a panel, a control or a state to an established screen while the established surface follows the released appearance. “Both” refers to `e7e3bbf2b` and `4ebbf0712`.

| Screen or surface | Snapshot | Difference and reference |
| --- | --- | --- |
| Window chrome, menu and platform appearance | Both | Desktop appearance mode and light/dark palette persistence (`2a80923d2`), translations and new deep links. Title-bar geometry has no owner redesign evidence. |
| Workspace top bar and project tabs | Both | Project metadata and environment actions enter the shell. Preserve released dimensions, project tab fillets and theme accents. |
| New tab workspace welcome | Both | Recent-project and shortcut rows gained class and spacing edits. `WorkspaceWelcomeScreen.tsx` has no independent layout redesign comparable to the first-run setup. |
| Setup wallpaper gallery and workbench demo | Both | Auxiliary setup previews primarily changed radius classes and control spacing. Keep the packaged setup palette and established preview geometry. |
| Startup and close splash | Both | Mostly radius substitutions in the loader elements. Preserve the released Solari shape and timings. |
| Agents sidebar and thread rows | Both | Working shelf (`6c0eb8e5b`, `7c8b0c4f5`), tag filters (`8afd29077`, `63aec9d38`), paired threads and Scratch promotion (`0df43c09b`). Restore the released row and active-state styling alongside these features. |
| Agents workspace and project tools | Both | Workbench context, task repositories, environment-aware tool launches and side panes. Localized labels and capabilities are feature changes. |
| Chat header and thread details | Both | Tags, issue links, linked-thread actions, detail visibility and branch/status controls. Radii, spacing and accent losses in established rows track parity. |
| Thread Find | Both | Rendered labels, math and code matching, counts and navigation. Keep search behavior and the released search-control treatment. |
| Chat timeline and Markdown | Both | Math, conversation links, review/comment attachments, rendered HTML and Zen continuation handling. Combined additionally has computer-use evidence and navigation on timeline cards. |
| HTML artifacts, MCP apps and agent feedback | Both | New artifact previews, MCP sign-in and hosted-app UI, and feedback review surfaces. Preserve the new controls and route through existing dialog and text roles. |
| Work log | Both | Background workflow actions and agent activity. Combined adds computer-use evidence decoding (`20dec0b54`, `c40d63437`). |
| Composer and pending input | Both | Markdown editing, model mentions, prompt links, question attachments, dictation and shortcuts. Combined adds Browser, Terminal, Device and native-window targets. |
| Model picker and Fast Mode | Both | Provider and environment routing, fallbacks and model metadata. Restore released highlights and preserve motion constraints for the existing control. |
| Side chat and split Agents panes | Both | Conversation scoping and new actions. Keep released surface styling and layout affordances. |
| Command Palette and search overlays | Both | Additional environment, terminal, feedback and triage commands. Preserve released typography and list density. |
| Quick Actions and radial menu | Both | New destinations and theme state wiring. Combined adds recording, tab-scoped browser actions and scrollable overflow (`e0eceb9a8`, `205b7a4f0`, `c065524e7`). |
| Temporary Clipboard and Quick Glance | Both | Theme wiring and component radius/color changes. No independent owner layout redesign was found. |
| Companion Browser and native browser chrome | Both | Paired environments, remote preview links and annotation dictation. Combined also has takeover, grants, profile transfer and repair UI. The Browser Start design is listed separately. |
| Companion Terminal and drawer | Both | Environment routing and native lifecycle updates. Combined adds handoff, input approval and excerpt review. Keep terminal controls and the companion shell’s intended styling. |
| Companion Files and changes | Both | Task repositories, folder navigation and line review. Preserve the feature controls and inherited companion typography. |
| Companion pull requests | Both | Environment-aware PR routing and detail states. Keep the new actions and inherited companion typography. |
| Device panel and picker | Both | Device setup controls and styling differences. Combined adds scoped control, saved comparisons and restore panels with new feature styling. |
| Native-window selection and takeover | Combined | New desktop window control and approval surfaces from `4d52e4d01` and `8fc12b903`. |
| Testing workspace | Both | Recorder and completion controls shift. Combined adds saving testing journeys as browser Quick Actions. |
| Git tool views and dialogs | Both | Source hosts, repository publishing, pull-request metadata, filters and status. Preserve semantic status colors and the released appearance of established components. |
| Issues workspace and layouts | Both | New providers, named views, project bindings, Issue side panel and three layout modes. These are parity features rather than evidence for a shell redesign. |
| Server workspace | Both | Discovery and stop controls route to the owning environment (`cd8641f40`). Existing cards and status controls follow released styling. |
| Workflows and linked-environment views | Both | New workflow controls, recovery and peer conversations. Use existing theme roles and surface geometry. |
| Audit, Diff and Patch viewers | Both | Class and size changes affect established controls. Diff review/comment actions are features. |
| Dialogs, menus and toasts | Both | Shared primitives have widespread radius, shadow, padding and state-color edits. Existing behavior and new feature content are independent of this appearance. |
| Prompt link and conversation sharing | Both | New receiver dialogs and private drafts support link routing (`f09f4ded6`, `58724096d`). Keep their capabilities with established dialog appearance. |
| Settings navigation and shared section panels | Both | Translation is a feature. Compact navigation, visible dividers and the existing card language belong to the release. |
| Settings → Notifications | Both | State/label or class changes within the existing page. No independent owner layout change found. |
| Settings → Themes and previews | Both | Per-device appearance and palette support. Preserve role-based typography, compact preview corners and existing selections. |
| Settings → Quick Actions | Both | Existing arrangement and custom entries gain additional controls. Combined includes the recorder and permission affordances. |
| Settings → Providers | Both | Managed instances, per-environment settings, text generation and additional provider actions. Existing provider surface styles follow the release. |
| Settings → Agent plugins and Extensions | Both | New install/developer flows or permissions, including combined notebook access. Maintain compact marketplace, detail and dialog corners. |
| Settings → Worktrees & Storage | Both | Additional cleanup, database and workspace storage controls. Existing panels keep the released language. |
| Settings → Recovery, archived threads and snooze | Both | New database and scheduling controls appear beside established entries. Preserve existing density and grouping. |
| Settings → Connections | Both | Linked environments, managed-cloud services, consent and release tracks. Keep new controls and original established styling. |
| Settings → Browser Profiles | Both | Search engine, custom search URL and open-PR-in-Tabs options. Combined adds Partner Center and computer-use controls. Keep the original profile rows’ appearance. |
| Settings → Devices | Both | Local device settings and scoped computer-use options. Preserve the settings-page appearance around new controls. |
| Settings → Source Control | Both | Provider accounts, remote clone policy, GitHub and TanStack settings. These are added capabilities. |
| Settings → Keybindings | Both | New aliases, contextual bindings and localization. Preserve existing list density, typography and buttons. |
| Settings → Diagnostics | Both | Resource/renderer diagnostics and settings persistence details. Existing controls use released color and type roles. |
| Settings → Documentation | Both | Style and class changes to links and controls. No independent owner layout change found. |
| Settings → Labs | Both | Localized appearance experiments, related toggles and linked-environment options. Keep available features and original presentation. |
| Settings → Voice and transcription | Both | Platform speech, remote credentials, microphone choice and corrections. New controls use the released system. |
| Global styles | Both | The four-size parity role rewrite is visible in `radii.css` and `index.css`, particularly `4ebbf0712`. Keep the released 36px system and compatible aliases. Math overflow is a feature style. |
| Code tab | Both | Embedded editor styling uses the owner’s separate `v2.10.0` reference (`78083f6c4`). Keep the current Code OSS recovery and new features. |

## History notes

- `git diff --numstat v2.11.0 c2b98ebe0 -- 'tabs-app/apps/web/src/*.css'` shows changes in `device/device.css`, `quick-actions/radial-actions.css` and `chat/workspace-actions.css`. The release also added the feature components referenced above.
- `3b844a698` is dated November 26 and introduces parity features alongside extensive existing-screen style changes. The November 28 parity log mostly records discrete features and behavior. `4ebbf0712` introduces the broad radius rewrite and associated visual adjustments together with setup changes.
- In `e7e3bbf2b`, the Terminal Commands, Teammates and Usage and Limits hunks are cohesive changes relative to both the trusted release and the parity snapshot. Startup and Browser Start typography and layout changes appear in both November 29 saves. Color, geometry or padding substitutions alone provide weaker evidence of a new intended design.
