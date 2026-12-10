export interface ChangelogCategory {
  title: string;
  items: string[];
}

export interface ChangelogRelease {
  tag: string;
  title: string;
  date: string;
  shortDate?: string;
  isLatest?: boolean;
  requiresPublishedRelease?: boolean;
  type: "major" | "feature" | "patch";
  summary: string;
  highlights: string[];
  categories: ChangelogCategory[];
  installers?: {
    platform: string;
    arch: string;
    filename: string;
    url: string;
  }[];
}

export const TOTAL_TAGS_COUNT = 206;

export const changelogData: ChangelogRelease[] = [
  {
    tag: "v2.15.0",
    title: "Bring your project tools into the conversation",
    date: "December 10, 2026",
    shortDate: "Dec 10",
    isLatest: true,
    requiresPublishedRelease: true,
    type: "feature",
    summary:
      "Tabs 2.15.0 brings Dock, Browser, and Devices into the composer. You can see the commands an agent ran and move between conversations more easily. The built-in editor moves to Code-OSS 1.150.",
    highlights: [
      "Use @dock to review and edit proposed presets, @browser to request responsive layout checks, and @devices to check attached simulators or emulators.",
      "See agent commands in Dock or Agents and drag terminals between panes to swap them.",
      "Switch threads faster, return to the same reading position, find older messages, and fork from a specific response.",
      "Choose access inline, attach and preview screenshots in custom answers, and see a compact recording animation during dictation.",
      "Close Agents tools individually and keep chat space when the side panel opens at narrow widths.",
      "Jump directly to a Settings control, find more commands in Quick Actions, and open large pull-request diffs with less upfront loading.",
      "Start and close with Tabs Mascot by default, recover from startup failures, and use Code-OSS 1.150.0 with GitHub Copilot 0.78.0.",
    ],
    categories: [],
  },
  {
    tag: "v2.14.0",
    title: "Split your terminals, review pull requests, and pick up where you left off",
    date: "December 8, 2026",
    shortDate: "Dec 8",
    type: "feature",
    summary:
      "Tabs 2.14.0 gives project terminals a workspace of their own in Dock. Pull requests open into a dedicated review workspace, and the new Workspace Tour walks you through the tools in your project.",
    highlights: [
      "Split Dock terminals, run saved commands, and clip output to a chat draft.",
      "Review pull requests in a dedicated workspace and attach screenshots or text logs.",
      "Name browser captures and search, preview, or delete them from Worktrees & Storage.",
      "Start from an issue, set up remote machines, and choose from five desktop icon finishes on Windows and Linux.",
    ],
    categories: [],
  },
  {
    tag: "v2.13.0",
    title: "Code now runs on VS Code 1.149",
    date: "December 6, 2026",
    shortDate: "Dec 6",
    type: "feature",
    summary: "Tabs 2.13.0 updates the built-in editor and its bundled GitHub Copilot extension.",
    highlights: ["Code uses VS Code 1.149.0.", "GitHub Copilot in Code moves to version 0.77.0."],
    categories: [],
  },
  {
    tag: "v2.12.1",
    title: "Protect your GitHub Copilot sign-in during Tabs updates",
    date: "December 6, 2026",
    shortDate: "Dec 6",
    type: "patch",
    summary:
      "Tabs keeps your encrypted Code login available for recovery if it can't read it after an update.",
    highlights: [
      "Tabs restores the saved login when it can read it again and keeps any newer sign-in.",
    ],
    categories: [],
  },
  {
    tag: "v2.12.0",
    title: "Hand the agent the exact tab, device or window, and correct it with My turn",
    date: "November 29, 2026",
    shortDate: "Nov 29",
    type: "feature",
    summary:
      "Tabs 2.12.0 lets you give an agent exactly what you mean: a browser tab, a terminal session, a toolbar app, a simulator, or a desktop window. When the agent gets one step wrong, take over for that step and hand control back without restarting the task.",
    highlights: [
      "Drag a terminal, toolbar button, page selection or simulator into the composer, or use Use this in thread in Quick Actions.",
      "My turn stops agent input so you can make one change and return control to the same conversation.",
      "Record a browser flow and save it as a project Quick Action that you or an agent can run.",
      "Replay a demonstration on a second device and stop at the first screen that differs.",
      "Attach a specific desktop window with Settings → Labs → Computer use.",
    ],
    categories: [],
  },
  {
    tag: "v2.11.0",
    title: "Tabs IDE is on the Microsoft Store, and Linux gets a .deb package",
    date: "November 27, 2026",
    shortDate: "Nov 27",
    type: "feature",
    summary:
      "Tabs 2.11.0 adds two new ways to install: Tabs IDE from the Microsoft Store on Windows, and a Debian/Ubuntu .deb package on Linux. The installer and AppImage are unchanged, and the Code tab moves up to VS Code 1.148.",
    highlights: [
      "Install Tabs IDE from the Microsoft Store; the Store keeps it up to date.",
      "Each release now includes a Debian/Ubuntu .deb package. Update it by installing the newer .deb.",
      "The downloads page links the Microsoft Store and the .deb.",
      "The Code tab now runs VS Code 1.148, with your Tabs layout and styling unchanged.",
      "Installer and AppImage users keep their automatic updates and do not need to switch.",
    ],
    categories: [],
  },
  {
    tag: "v2.10.0",
    title: "A redesigned Notch, a top-bar teammate, custom teammates and a slimmer model picker",
    date: "November 22, 2026",
    shortDate: "Nov 22",
    type: "feature",
    summary:
      "Tabs 2.10.0 redesigns the Teammates space and the New teammate flow, tucks your teammate into the top bar as a pair of eyes, lets you describe a custom teammate and have it written for you, and adds a compact model and mode picker for narrow chat panels.",
    highlights: [
      "Swipe through starting-point cards to create a teammate, or choose Custom and have the model write it from what it is for.",
      "Pick a finish on an orbit dial, or turn the hue ring to any colour.",
      "Minimise your teammate into the top bar as a pair of eyes that follow your cursor; hover for a quick card, click to open Teammates.",
      "Redesigned Now, Memory, Soul and Settings pages, with rename in Settings.",
      "A slim model picker with search and thinking level, and one mode and access button, in narrow chats.",
      "Windows installers are not code-signed yet; the README explains how to continue past the warning.",
    ],
    categories: [],
  },
  {
    tag: "v2.9.0",
    title: "Meet Notch, your AI teammate, plus session search, worktree cleanup and computer use",
    date: "November 22, 2026",
    shortDate: "Nov 22",
    type: "feature",
    summary:
      "Tabs 2.9.0 adds Notch, an optional AI teammate that hands code work to normal Tabs threads and tracks it for you. It also adds search across your past agent sessions, evidence-based worktree cleanup, terminal quick commands, optional computer use for agents, and a new set of themed menus, dropdowns and scrollbars.",
    highlights: [
      "Turn on Teammates in Labs to get Notch, an AI teammate you can rename, with workers in their own worktrees and Up next suggestions.",
      "Search past Claude Code, Codex, Gemini and OpenCode sessions from the Command Palette.",
      "Review and remove old agent worktrees in Workspace Maintenance, with the evidence shown for each.",
      "Save terminal quick commands and run them from the toolbar, Command Palette or Quick Actions.",
      "Let agents control desktop apps with optional computer use, off by default.",
      "Themed dropdowns, menus and scrollbars, a regrouped Settings sidebar, and a working Gemini 3.8 Flash thinking level.",
    ],
    categories: [],
  },
  {
    tag: "v2.8.1",
    title: "Tabs opens in seconds again, and you can arrange providers and favorite models",
    date: "November 20, 2026",
    shortDate: "Nov 20",
    type: "feature",
    summary:
      "Tabs 2.8.1 fixes the long launch that kept the Dock icon bouncing for a minute or more after updating, and on the first launch of each day. It also lets you drag providers into your own order, brings a cleaner Pinned models list, and adds optional per-provider favorites to the model picker.",
    highlights: [
      "Open Tabs without the long wait: the launch backup now copies only what changed.",
      "Drag providers in Settings → Providers into the order you want.",
      "Reorder, unpin and add pinned models from one list that matches the model picker.",
      "Turn on Favorites first for a provider to see your starred models at the top of the picker.",
      "Get everything from 2.8.0, which was not published on its own.",
    ],
    categories: [],
  },
  {
    tag: "v2.8.0",
    title: "New themes, curved Quick Actions, composer formatting and a redesigned Usage page",
    date: "November 20, 2026",
    shortDate: "Nov 20",
    type: "feature",
    summary:
      "Tabs 2.8.0 adds seven new themes, curved Quick Actions menus with a configurable blank browser, Markdown formatting shortcuts in the message box, a redesigned Usage and Limits page with Antigravity quota, and a faster, snappier interface.",
    highlights: [
      "Pick Graphite, Ultraviolet, Acid, Cyberdeck, Redline, Paper or Fog, and the embedded editor follows.",
      "Open Quick Actions sub-menus that follow the edge of the ring, or switch back to plain cards.",
      "Choose what a blank browser opens on and keep its controls open on a blank page.",
      "Press Cmd/Ctrl B, I or E in the message box to bold, italicize or code the selection.",
      "Track activity and limits on a redesigned Usage page that includes Antigravity quota.",
      "Enjoy faster animations and a quicker startup splash.",
    ],
    categories: [],
  },
  {
    tag: "v2.7.0",
    title: "Companion surface, Antigravity provider, and robust thread orchestration",
    date: "November 18, 2026",
    shortDate: "Nov 18",
    type: "feature",
    summary:
      "Tabs 2.7.0 introduces the companion surface with an embedded web browser and interactive omnibox, native integration for Google Antigravity with local ACP and quota telemetry, enhanced Cursor adapter v2 error reporting, thread context handoffs, local speech transcription models, and expanded workspace layout controls.",
    highlights: [
      "Work inside the integrated companion pane with an interactive omnibox browser, start page, multi-view diff layouts, terminal panels, and swift surface switching.",
      "Connect Google Antigravity with automatic CLI discovery, local ACP protocol bridging, OAuth credential handling, and realtime quota telemetry.",
      "Get clearer error diagnostics with modernized Cursor adapter v2 structured run failure reporting.",
      "Safely capture file system checkpoints with instant rollback mechanics, thread branching, and context handoffs across sessions.",
      "Keep prompts in persistent stash storage across restarts, queue follow-up messages while turns run, and open composer sheets.",
      "Split agent panes with drag-and-drop handles and open auxiliary side-chat panels for parallel sub-agent workflows.",
      "Dictate prompts with local speech transcription models, custom vocabulary dictionaries, and external speech app detection.",
      "Filter branches quickly in the redesigned branch toolbar and review pull requests with linked conversation threads.",
    ],
    categories: [],
  },
  {
    tag: "v2.3.0",
    title: "Guided workspace setup and a refreshed editor",
    date: "November 8, 2026",
    shortDate: "Nov 8",
    type: "feature",
    summary:
      "Start with a project and follow a hands-on tour of Tabs. The embedded editor now runs Code OSS 1.145.0 and restores Markdown editing and preview in the installed app.",
    highlights: [
      "Open or create a local project, or clone into the current tab using a Git URL or a supported host such as GitHub or GitLab.",
      "Explore Code, Dock, Git, and Browser at your own pace. Minimize the tour while you work and click the Tabs mascot to resume.",
      "Follow optional setup through saving a Browser tab, Terminal tab, or Dock preset. The tour also walks through Quick Actions and shows where to connect a coding agent.",
      "Turn off Quick Actions without losing your layout or shortcuts. Longer labels wrap inside the action wheel.",
      "Edit thread titles from the thread list or conversation header. Titles are trimmed and blank titles are rejected.",
      "Switch between Text Editor, Markdown editing, and Preview. The embedded browser stays with its owning project when you switch tools.",
    ],
    categories: [],
  },
  {
    tag: "v2.2.2",
    title: "Quick Actions refinements and smaller editor caches",
    date: "November 3, 2026",
    shortDate: "Nov 3",
    type: "feature",
    summary:
      "Quick Actions makes searching and temporary clipboard items easier to manage. This update also reduces accumulated editor caches and improves backup recovery.",
    highlights: [
      "Use the refreshed Quick Actions search panel, clearer action icons, and updated radial layouts.",
      "Work with the updated temporary clipboard and manage kept browser and terminal tools from Workspace settings.",
      "Get clearer backup and recovery controls, including separate feedback for refreshing snapshots and retrying startup.",
      "Create backups when runtime sockets or temporary pipes are present in application data.",
      "Reclaim legacy editor resource caches automatically and prevent the embedded editor from retaining separate resource and JavaScript disk caches for every project.",
      "Improve Windows update extraction when packaged files are checked through virtual directories.",
    ],
    categories: [],
  },
  {
    tag: "v2.2.1",
    title: "Quick actions and temporary workspace tools",
    date: "November 2, 2026",
    shortDate: "Nov 2",
    type: "feature",
    summary:
      "Open frequent actions beside your pointer, keep scratch browsers and terminals organized, and manage worktrees and storage from Settings. This release also improves Windows installation and fixes logo selection on Windows.",
    highlights: [
      "Choose three radial Quick Actions designs with configurable action shortcuts.",
      "Create temporary browser and terminal tabs and manage them from Workspace settings.",
      "Paste and search clipboard items, then pin snippets to keep on your device.",
      "Inspect worktrees and application storage with protection for local work.",
      "Apply the selected Windows logo to native icons and Tabs shortcuts.",
      "Install and upgrade Windows with a smaller bundled editor payload.",
    ],
    categories: [],
  },
  {
    tag: "v2.2.0",
    title: "A refreshed workspace for code and agents",
    date: "November 1, 2026",
    shortDate: "Nov 1",
    isLatest: false,
    type: "feature",
    summary:
      "Tabs brings a more cohesive Code workspace together with richer agent controls, project scripts, local commit drafting, and data recovery. This release also refreshes theme and typography collections and reduces work during desktop startup.",
    highlights: [
      "Switch between Run, Git, and Agents in Workspace Actions, with remembered sections and a layout that adapts to your chat pane.",
      "Follow agent relationships, fork work into another conversation, and bring results back into the parent thread.",
      "Discover project scripts and inspect linked pull requests from the workspace, with clearer readiness and checkout behavior.",
      "Work in the updated Code OSS 1.143 editor with a wider Go to file control, connected tabs, coordinated panel corners, and more restrained menus, tooltips, and notifications.",
      "Draft commit messages with a local Ollama model and choose the model in settings.",
      "Review saved Tabs data backups and restore compatible snapshots from the recovery settings.",
      "Browse refreshed theme and typography collections and preview combinations before applying them.",
      "Reach the workspace sooner as optional services and startup resources load when needed.",
      "Explore the website's new interactive footer and updated product presentation.",
      "See refreshed response rail animations, clearer branch menus, and updated Dock interaction styling.",
      "Use keyboard shortcuts more reliably during startup and switch focus between embedded editor and chat inputs more consistently.",
    ],
    categories: [],
  },
  {
    tag: "v2.1.0",
    title: "A new identity for Tabs",
    date: "October 25, 2026",
    shortDate: "Oct 25",
    isLatest: false,
    type: "feature",
    summary:
      "A new app identity, five icon treatments, balanced desktop icon sizing, and a playful website introduction.",
    highlights: [
      "Choose Blueprint, Daybreak, Carbon Copy, Moonstone, or Afterglow in Themes.",
      "Use desktop icons with spacing that fits comfortably beside other applications.",
      "Explore saved typography mixes and updated font controls.",
      "Follow a refreshed Mac installer guide and meet the new mascot on the website.",
    ],
    categories: [],
  },
  {
    tag: "v2.0.4",
    title: "A more cohesive Code workspace",
    date: "October 25, 2026",
    shortDate: "Oct 25",
    isLatest: false,
    type: "patch",
    summary:
      "Connected assistant tabs, consistent editor surfaces, expanded typography controls, and mutually exclusive Code toolbar chat providers.",
    highlights: [
      "Switch between Tabs Agent and GitHub Copilot without leaving both chat panels open.",
      "Use rounded built-in editor controls, full workspace dialog blur, and a status bar that follows your theme.",
      "Explore expanded local font choices, heading presets, and expressive workspace tool animations.",
      "Follow a clearer drag-to-Applications guide in the Mac installer.",
    ],
    categories: [],
  },
  {
    tag: "v2.0.3",
    title: "Curated workspace typography and upstream editor sync",
    date: "October 23, 2026",
    shortDate: "Oct 23",
    isLatest: false,
    type: "patch",
    summary:
      "Ten handcrafted typography presets across workspace themes and setup walkthrough, live optical sizing and licensing previews, and upstream Code-OSS editor engine sync.",
    highlights: [
      "Personalize workspace aesthetics with ten bespoke typography pairings featuring Halo Grotesk, Nauryz Redkeds, Exotica, Mantranaga 36dot, Angst, Equilla, Deserta, Arck, Darker Grotesque, Moche, Urbanist, Sato Sans, Rebel Type Dog, Neutral Face, Hashira Mt, Stigma, and Sun Seed.",
      "Preview typography selections live in the setup walkthrough with accurate weights, optical sizes, and integrated open font licensing.",
      "Upgrade the embedded Code-OSS editor engine with upstream improvements to editor rendering, platform services, and workbench contributions.",
      "Improve Agent Sessions layout responsiveness and titlebar appearance during multi-pane navigation.",
    ],
    categories: [
      {
        title: "Upgrade notes",
        items: [
          "macOS builds are ad-hoc signed and update via the built-in preview updater. When opening a fresh manual download on macOS for the first time, use System Settings → Privacy & Security → Open Anyway.",
        ],
      },
    ],
  },
  {
    tag: "v2.0.2",
    title: "Code-OSS 1.142.0 runtime and startup polish",
    date: "October 21, 2026",
    shortDate: "Oct 21",
    isLatest: false,
    type: "patch",
    summary:
      "Embedded Code-OSS runtime upgrade to VS Code 1.142.0 with native host coordination, completed startup tile sequence with upward reveal, backend listener authentication handshake, and automatic Exchange metadata renewal.",
    highlights: [
      "Upgrade the embedded Code-OSS runtime to VS Code 1.142.0 with complete native host coordination and cancellation-aware ZIP archiving.",
      "Preserve new-session composer drafts and reveal targets across Agents window handoffs while keeping focus-only window reuses undisturbed.",
      "Allow the airport flip-board animation to complete its full tile settle and highlight sequence before smoothly sliding upward to reveal the ready workspace.",
      "Synchronize startup loading concurrently behind the splash screen so elapsed animation time never fakes readiness, and respect reduced-motion preference changes.",
      "Wait for the local backend listener before initiating desktop authentication, eliminating cold-start connection-refused errors and reconnect delays.",
      "Keep approved extensions continuously available with automatic metadata renewal across sleeping and waking servers.",
      "Display verified publisher seals and expanded click targets on marketplace extension cards.",
    ],
    categories: [
      {
        title: "Upgrade notes",
        items: [
          "macOS builds are ad-hoc signed and update via the built-in preview updater. When opening a fresh manual download on macOS for the first time, use System Settings → Privacy & Security → Open Anyway.",
        ],
      },
    ],
  },
  {
    tag: "v2.0.1",
    title: "Extension tools and workspace reliability",
    date: "October 20, 2026",
    shortDate: "Oct 20",
    isLatest: false,
    type: "patch",
    summary:
      "Installed extension management with package logos and detail previews, per-project toolbar visibility, Git staging reliability, and Linux AppImage startup fixes.",
    highlights: [
      "Manage installed extensions with package logos, detail previews, and installation review.",
      "Configure extension toolbar tool visibility per project in Project Workspace Settings.",
      "Retain selected extension across project switches and retry extension tool panels safely on error.",
      "Stage and unstage files reliably with restored Git staging controls and acknowledged action progress.",
      "Ensure reliable workspace backend startup on Linux AppImage installations.",
    ],
    categories: [
      {
        title: "Upgrade notes",
        items: [
          "macOS builds are ad-hoc signed and update via the built-in preview updater. When opening a fresh manual download on macOS for the first time, use System Settings → Privacy & Security → Open Anyway.",
        ],
      },
    ],
  },
  {
    tag: "v2.0.0",
    title: "A connected workspace for agents and tools",
    date: "October 16, 2026",
    shortDate: "Oct 16",
    isLatest: false,
    type: "major",
    summary:
      "Conversations, queued work, project tools and source control come together, with the Exchange developer pilot and independent Settings appearance.",
    highlights: [
      "Resume interrupted macOS update downloads and restore connected Git and workspace actions.",
      "Schedule, reorder and manage queued messages from the conversation Queue panel.",
      "Keep files, browser pages and pull requests alongside agent conversations.",
      "Apply Interface Study only to Settings while keeping your workspace theme.",
      "Fix Intel Mac and Linux startup for the bundled workspace backend.",
      "Explore Exchange developer tools and documentation; public publishing remains disabled during the pilot.",
    ],
    categories: [
      {
        title: "Upgrade notes",
        items: [
          "Already on 2.0.0? Install the refreshed download manually because its version number is unchanged.",
          "Back up your Tabs data before upgrading. Older builds may not open databases upgraded by Tabs 2.0.",
        ],
      },
    ],
  },
  {
    tag: "v1.3.34",
    title: "Refined setup typography and interactive workspace previews",
    date: "October 5, 2026",
    shortDate: "Oct 5",
    isLatest: false,
    type: "patch",
    summary:
      "Tabs refines onboarding headings with balanced typography, and the site now showcases an interactive manifesto covering supported coding agents, web tools, and project tabs.",
    highlights: [
      "Onboarding wizard screens use semibold Syne headings for balanced contrast and clear reading hierarchy.",
      "The marketing website adds an interactive workspace manifesto highlighting 11 supported agent providers, integrated web tools, and custom CLI workflows with scroll-linked reveal animations.",
      "Project continuity previews demonstrate how Code OSS, agent conversations, development servers, and live browser previews coordinate across project tabs.",
      "Documentation clarifies pseudonymous installation metrics with a clear environment opt-out and outlines provider authentication options.",
    ],
    categories: [
      {
        title: "Typography and onboarding",
        items: [
          "Refined setup headings to semibold weight for crisp rendering.",
          "Updated marketing manifesto with agent rosters, CLI stack, and project continuity previews.",
        ],
      },
    ],
  },

  {
    tag: "v1.3.33",
    title: "A clearer welcome to Tabs",
    date: "October 5, 2026",
    shortDate: "Oct 5",
    isLatest: false,
    type: "patch",
    summary:
      "Simpler setup, an interactive workspace preview, larger icon choices, and Solari Grid animations for new installations.",
    highlights: [
      "Explore Code, Agents, Launchpad, Git, and Browser in a miniature workspace.",
      "Customize your app icon and appearance, then continue to Themes.",
      "New installations use Solari Grid animations in Monochrome.",
      "Windows installs and updates refresh Desktop and Start menu shortcuts.",
    ],
    categories: [
      {
        title: "Setup and defaults",
        items: [
          "Refreshed setup screens use Syne headings and keep native window controls clear.",
          "Saved animation preferences remain unchanged.",
        ],
      },
    ],
  },

  {
    tag: "v1.3.32",
    title: "Basic usage analytics and clearer Source Control",
    date: "October 5, 2026",
    shortDate: "Oct 5",
    isLatest: false,
    type: "patch",
    summary:
      "Tabs adds basic installation activity metrics alongside updated Git icons and Source Control typography.",
    highlights: [
      "Basic usage analytics counts daily active installations using a random installation ID, OS, architecture, and app version.",
      "Git tool icons in the workspace shell and onboarding wizard now display the GitHub mascot for immediate visual recognition.",
      "The Source Control sidebar header now includes the GitHub icon and renders repository names with your configured UI font and clean uppercase tracking.",
      "The download and release resolver dynamically surfaces the latest desktop builds across release channels.",
      "Source trees are reorganized into isolated application and Code-OSS runtime packages to streamline desktop builds.",
    ],
    categories: [
      {
        title: "Basic usage analytics",
        items: [
          "Basic usage analytics counts daily active installations using a random installation ID, OS, architecture, and app version.",
        ],
      },
      {
        title: "Workspace & Source Control",
        items: [
          "Git tool icons in the workspace shell and onboarding wizard now display the GitHub mascot for immediate visual recognition.",
          "The Source Control sidebar header now includes the GitHub icon and renders repository names with your configured UI font and clean uppercase tracking.",
        ],
      },
      {
        title: "Releases & Infrastructure",
        items: [
          "The download and release resolver dynamically surfaces the latest desktop builds across release channels.",
          "Source trees are reorganized into isolated application and Code-OSS runtime packages to streamline desktop builds.",
        ],
      },
    ],
    installers: [
      {
        platform: "macOS",
        arch: "Apple Silicon",
        filename: "Tabs-1.3.32-arm64.dmg",
        url: "https://github.com/PanicMako/Tabs-ide/releases/download/v1.3.32/Tabs-1.3.32-arm64.dmg",
      },
      {
        platform: "macOS",
        arch: "Intel",
        filename: "Tabs-1.3.32-x64.dmg",
        url: "https://github.com/PanicMako/Tabs-ide/releases/download/v1.3.32/Tabs-1.3.32-x64.dmg",
      },
      {
        platform: "Windows",
        arch: "x64",
        filename: "Tabs-1.3.32-x64.exe",
        url: "https://github.com/PanicMako/Tabs-ide/releases/download/v1.3.32/Tabs-1.3.32-x64.exe",
      },
      {
        platform: "Linux",
        arch: "x64 AppImage",
        filename: "Tabs-1.3.32-x86_64.AppImage",
        url: "https://github.com/PanicMako/Tabs-ide/releases/download/v1.3.32/Tabs-1.3.32-x86_64.AppImage",
      },
    ],
  },
  {
    tag: "v1.3.31",
    title: "Public Beta: clearer defaults and privacy",
    date: "October 3, 2026",
    shortDate: "Oct 3",
    isLatest: false,
    type: "patch",
    summary:
      "Tabs is a desktop workspace for coding with agents, an embedded Code-OSS editor, Launchpad terminals, Git, and a browser. This public beta is in active development; expect bugs and rough edges. Feedback and reproducible bug reports are welcome.",
    highlights: [
      "Folders with spaces or special characters open correctly in the embedded editor, including empty project folders.",
      "Connection-error logs no longer include authenticated WebSocket URLs.",
      "Tabs-owned analytics is off by default, with random installation IDs upon opt-in.",
      "Testing starts hidden in new workspaces while preserving explicit preferences.",
      "Neutral workspace actions and icons with contrast-aware primary controls.",
      "Downloads support complete public-beta prereleases and retain update-metadata validation.",
      "Desktop trust checks restrict privileged calls and remote popout navigation; diagnostic exports redact sensitive fields.",
      "About includes beta identity, a bug-report link, and basic diagnostic copying.",
    ],
    categories: [
      {
        title: "Workspace & Editor",
        items: [
          "Folders with spaces or special characters open correctly in the embedded editor, including empty project folders.",
          "Testing starts hidden in new workspaces; Workspace settings still offers it as Early access.",
          "Ordinary workspace actions and icons use neutral foregrounds. Filled primary controls retain their accent with contrast-aware text.",
        ],
      },
      {
        title: "Privacy & Diagnostics",
        items: [
          "Tabs-owned analytics is off by default. Explicit opt-in uses a random Tabs installation identifier instead of a provider account identifier.",
          "Connection-error logs no longer include authenticated WebSocket URLs.",
          "Desktop trust checks restrict privileged calls and remote popout navigation.",
          "Diagnostic exports redact sensitive fields before serialization.",
          "About includes beta identity, a bug-report link, and basic diagnostic copying.",
        ],
      },
      {
        title: "Releases & Updates",
        items: [
          "Downloads support complete public-beta prereleases and retain update-metadata validation. Beta installs can discover later beta updates.",
          "macOS builds are not Apple Developer ID signed or notarized; use System Settings → Privacy & Security → Open Anyway after downloading.",
        ],
      },
    ],
    installers: [
      {
        platform: "macOS",
        arch: "Apple Silicon",
        filename: "Tabs-1.3.31-arm64.dmg",
        url: "https://github.com/PanicMako/Tabs-ide/releases/download/v1.3.31/Tabs-1.3.31-arm64.dmg",
      },
      {
        platform: "macOS",
        arch: "Intel",
        filename: "Tabs-1.3.31-x64.dmg",
        url: "https://github.com/PanicMako/Tabs-ide/releases/download/v1.3.31/Tabs-1.3.31-x64.dmg",
      },
      {
        platform: "Windows",
        arch: "x64",
        filename: "Tabs-1.3.31-x64.exe",
        url: "https://github.com/PanicMako/Tabs-ide/releases/download/v1.3.31/Tabs-1.3.31-x64.exe",
      },
      {
        platform: "Linux",
        arch: "x64 AppImage",
        filename: "Tabs-1.3.31-x86_64.AppImage",
        url: "https://github.com/PanicMako/Tabs-ide/releases/download/v1.3.31/Tabs-1.3.31-x86_64.AppImage",
      },
    ],
  },
  {
    tag: "v1.3.30",
    title: "GSAP surface animations, redesigned browser profiles, and workspace settings polish",
    date: "October 2, 2026",
    shortDate: "Oct 2",
    isLatest: true,
    type: "patch",
    summary:
      "Tabs introduces smooth entrance motion for dialogs, popovers, menus, and settings views, refines the browser profiles settings layout with streamlined session management, and enhances workspace settings and window control alignment.",
    highlights: [
      "Smooth surface entrance animations across dialogs, popovers, dropdown menus, sheets, and settings surfaces.",
      "Redesigned browser profiles settings with clean headers, direct portal access, and session management.",
      "Polished workspace settings and smooth window control inset transitions in the project tab bar.",
    ],
    categories: [
      {
        title: "Animations & Motion",
        items: [
          "Smooth surface entrance animations for popups, dialogs, dropdown menus, sheets, and settings panels with GSAP.",
          "Strict respect for user reduced-motion preferences.",
        ],
      },
      {
        title: "Browser Profiles",
        items: [
          "Streamlined browser profiles settings layout with direct website login actions and clean profile cards.",
        ],
      },
      {
        title: "Workspace & Window Controls",
        items: [
          "Modernized workspace settings section headers.",
          "Smooth transitions for native window control insets in project tab bar.",
        ],
      },
    ],
  },
  {
    tag: "v1.3.29",
    title: "Code-OSS 1.140 and clearer runtime information",
    date: "October 1, 2026",
    shortDate: "Oct 1",
    isLatest: false,
    type: "patch",
    summary:
      "Tabs updates its embedded editor to Code-OSS 1.140.0 and shows the selected editor runtime version in Settings → About. Project tabs now use the space reported by native window controls on macOS and Windows; Linux keeps its system title bar outside the tabs.",
    highlights: [
      "Code-OSS 1.140.0 is included with Tabs.",
      "Troubleshooting can distinguish the Tabs application version from the embedded Code-OSS runtime version in Settings → About.",
      "Tabs follow native control geometry, and Windows caption symbols follow light and dark themes.",
      "Website, downloads, update helpers and model catalog references use the PanicMako account.",
    ],
    categories: [
      {
        title: "Editor & Runtime",
        items: [
          "Code-OSS 1.140.0 is included with Tabs.",
          "Settings → About displays the selected editor runtime version alongside the Tabs application version.",
        ],
      },
      {
        title: "Appearance & Window Controls",
        items: [
          "Project tabs use native control geometry on macOS and Windows; Linux keeps system title bar outside tabs.",
          "Windows caption symbols dynamically follow light and dark desktop themes.",
        ],
      },
      {
        title: "Ecosystem",
        items: [
          "Updated repository, download, and update endpoints to the PanicMako GitHub account.",
        ],
      },
    ],
  },
  {
    tag: "v1.3.28",
    title: "Development state isolation, preserved workspace configs, and reactive typography",
    date: "September 29, 2026",
    shortDate: "Sep 29",
    isLatest: false,
    type: "patch",
    summary:
      "Tabs isolates development state from production profiles, preserves workspace configuration files during data resets, and applies font preference changes immediately across the interface.",
    highlights: [
      "Development launches now use a dedicated state directory, keeping local development sessions separated from your production profiles and caches.",
      "Local data reset flows now preserve active workspace configuration files alongside editor runtime data and settings.",
      "Font family, heading font, and custom theme adjustments apply instantly across all open views without requiring a page reload.",
    ],
    categories: [
      {
        title: "Reliability",
        items: [
          "Development launches now use an isolated state directory to avoid mutating production profiles.",
          "Local data reset flows preserve workspace configuration files alongside editor runtime data.",
        ],
      },
      {
        title: "Appearance",
        items: [
          "Font preference and custom theme changes apply reactively across all open views without page reloads.",
        ],
      },
    ],
  },
  {
    tag: "v1.3.27",
    title: "Orphaned provider process cleanup and theme typography combination persistence",
    date: "September 28, 2026",
    shortDate: "Sep 28",
    isLatest: false,
    type: "patch",
    summary:
      "Tabs automatically detects and shuts down orphaned local provider process groups when the parent process exits unexpectedly, and preserves selected font preset combinations when client settings update.",
    highlights: [
      "Adds a process watchdog to monitor local provider servers, terminating detached provider process groups cleanly if the Tabs backend process exits unexpectedly.",
      "Selected typography presets in Themes settings now take precedence when restoring saved configurations, preventing older client font settings from reverting your active font combo.",
      "Stale development instance termination now tracks complete process groups and cleans up orphaned OpenCode and Kilo server instances across worktrees.",
    ],
    categories: [
      {
        title: "Reliability",
        items: [
          "Detached provider process watchdog to stop orphaned provider process groups when backend exits.",
          "Development cleanup now terminates full process groups for local provider servers across worktrees.",
        ],
      },
      {
        title: "Appearance",
        items: [
          "Preserve selected font combination presets when restoring saved client configurations.",
        ],
      },
    ],
  },
  {
    tag: "v1.3.26",
    title: "Font picker selection highlight and persistent typography synchronization",
    date: "September 28, 2026",
    shortDate: "Sep 28",
    isLatest: false,
    type: "patch",
    summary:
      "Tabs restores the active selection highlight for typography presets in Themes settings and synchronizes font family preferences to persistent storage.",
    highlights: [
      "Selecting a preset font combination or choosing individual interface and editor fonts in Themes settings now immediately displays the active selection highlight.",
      "Font family choices now synchronize directly to the persistent settings store alongside font size preferences, ensuring your active typography state remains consistent across restarts.",
    ],
    categories: [
      {
        title: "Appearance",
        items: [
          "Restored active selection highlight on font presets and individual font pickers in Themes settings.",
          "Synchronized font family selections with client settings store for consistent state comparison.",
        ],
      },
    ],
  },
  {
    tag: "v1.3.25",
    title:
      "Packaged desktop font rendering, editor font synchronization, and dynamic provider models",
    date: "September 28, 2026",
    shortDate: "Sep 28",
    type: "patch",
    summary:
      "Tabs improves desktop font rendering with proper cross-origin headers, adds instant font preference synchronization for the embedded editor, and switches provider models to dynamic capability snapshots.",
    highlights: [
      "Resolved cross-origin asset restrictions when loading local application fonts in packaged desktop builds, ensuring custom UI fonts render cleanly.",
      "Updated editor typography settings so font family and code font size preferences apply immediately to the embedded Code-OSS editor and persist across restarts.",
      "Provider model menus now rely strictly on live provider capability snapshots, keeping available models accurate and up to date.",
      "Curated the font picker to bundled local typefaces so your selected typography renders consistently with or without network access.",
    ],
    categories: [
      {
        title: "Desktop",
        items: [
          "Proper cross-origin headers for custom font assets in packaged builds.",
          "Real-time font family and size synchronization with the embedded Code-OSS editor.",
        ],
      },
      {
        title: "Models",
        items: ["Dynamic provider model discovery from live server capability snapshots."],
      },
      {
        title: "Appearance",
        items: ["Offline font reliability with bundled local typefaces."],
      },
    ],
  },
  {
    tag: "v1.3.24",
    title: "Local data reset, batch keybindings restore, and renderer responsiveness diagnostics",
    date: "September 27, 2026",
    shortDate: "Sep 27",
    isLatest: false,
    type: "patch",
    summary:
      "Tabs introduces a safe local data reset option in About settings, atomic restoration of default keyboard shortcuts, and real-time renderer responsiveness metrics in Diagnostics.",
    highlights: [
      "Easily reset Tabs cached data, conversation history, and local profile state directly from Settings while safely preserving your Git worktrees and editor runtime.",
      "Restoring default shortcuts now removes all custom keybindings in a single atomic operation, preventing partial resets or delays.",
      "Added real-time tracking of input delay, main-thread long tasks, and presentation latency to the Diagnostics panel to help identify UI slowdowns.",
      "Settings sections now synchronize with URL search parameters for direct navigation, and notification toggles display clear pending states during system authorization.",
    ],
    categories: [
      {
        title: "Settings",
        items: [
          "Safe local data reset in About settings preserving Git worktrees.",
          "Atomic batch restoration for default keybindings.",
          "URL search parameter synchronization for settings navigation.",
        ],
      },
      {
        title: "Diagnostics",
        items: ["Real-time tracking of UI input delay, long tasks, and presentation latency."],
      },
    ],
  },
  {
    tag: "v1.3.23",
    title: "Vibrant setup wizard wallpapers, filmstrip dock, and modal portaling",
    date: "September 25, 2026",
    shortDate: "Sep 25",
    isLatest: false,
    type: "patch",
    summary:
      "Tabs enhances the first-run onboarding experience with curated bright anime wallpapers, a horizontal filmstrip dock for quick scene switching, and portaled modal rendering.",
    highlights: [
      "The first-run welcome wizard now filters wallpaper options to bright daytime and sunset anime scenes, ensuring striking visual contrast against the dark-glass interface.",
      "Enabled the quick-access horizontal wallpaper shelf in the welcome wizard header, letting you preview and switch scenes without opening the full-screen modal.",
      "Updated the full-screen wallpaper gallery modal to mount directly to the document root, eliminating overlay clipping and dialog stacking conflicts.",
    ],
    categories: [
      {
        title: "Onboarding",
        items: [
          "Curated bright daytime and sunset anime wallpapers in the welcome wizard.",
          "Interactive horizontal wallpaper filmstrip dock for fast browsing.",
          "Document-level modal portaling for overlay stability.",
        ],
      },
    ],
  },
  {
    tag: "v1.3.22",
    title: "Interactive onboarding sandbox, wallpaper gallery, and system icon theme",
    date: "September 25, 2026",
    shortDate: "Sep 25",
    isLatest: false,
    type: "patch",
    summary:
      "Tabs introduces an interactive project prototype sandbox in the welcome wizard, a curated gallery of 30 aesthetic desktop wallpapers, and automatic system-matching application icons.",
    highlights: [
      "The welcome wizard now includes a hands-on prototype sandbox where you can explore project presets, inspect agent tools, and preview workspace capabilities before opening your first repository.",
      "Added a gallery of 30 curated high-resolution wallpapers across scenic, pastel, and anime aesthetics with an interactive preview modal and custom wallpaper controls.",
      "The application icon theme setting now includes a System option that automatically matches your operating system appearance alongside fixed light and dark icons.",
      "Refined bundled runtime asset verification to ensure consistent Code-OSS runtime packaging across desktop platforms.",
    ],
    categories: [
      {
        title: "Onboarding",
        items: [
          "Interactive prototype sandbox in the welcome wizard.",
          "Hands-on project preset selection and tool capability exploration.",
        ],
      },
      {
        title: "Customization",
        items: [
          "Curated gallery of 30 atmospheric high-resolution wallpapers.",
          "System desktop icon theme automatically syncing with OS dark/light mode.",
        ],
      },
      {
        title: "Packaging",
        items: ["Refined bundled Code-OSS runtime staging and dependency asset verification."],
      },
    ],
  },
  {
    tag: "v1.3.21",
    title: "Launchpad command dashboard and preset icon customization",
    date: "September 24, 2026",
    shortDate: "Sep 24",
    type: "patch",
    summary:
      "Tabs replaces the Server tab with Launchpad, introducing visual icon customization for development presets and automatic category detection for project workflows.",
    highlights: [
      "Rebranded the Server tool to Launchpad to better reflect running development servers, background tasks, worker processes, and database consoles in one place.",
      "Added 12 curated icon choices for Launchpad presets, including frontend, backend, database, worker, terminal, and build workflows.",
      "Presets intelligently suggest matching icons as you type their label, such as frontend web, backend API, database, worker queue, or build tasks.",
      "Project configurations automatically map existing server presets and tool labels to Launchpad while preserving commands, working folders, and preview URLs.",
    ],
    categories: [
      {
        title: "Launchpad",
        items: [
          "Replaced Server tool with Launchpad command hub across the workspace and product experience.",
          "Visual icon picker with 12 preset iconography options.",
          "Real-time icon suggestion auto-detecting preset roles from labels.",
          "Automatic migration for existing project workspace settings and tool configurations.",
        ],
      },
    ],
  },
  {
    tag: "v1.3.20",
    title: "Expanded external editor integration and refined workspace controls",
    date: "September 24, 2026",
    shortDate: "Sep 24",
    type: "patch",
    summary:
      "Tabs expands external editor discovery with automatic path detection and branded icons for JetBrains, Trae, Kiro, and VSCodium, alongside streamlined split-button headers and sidebar thread actions.",
    highlights: [
      "Added automatic executable detection for JetBrains IDEs, Trae, Kiro, VS Code Insiders, and VSCodium across macOS, Windows, and Linux.",
      "Integrated official brand iconography for all supported external editors and system file managers in the Open In menu.",
      "Replaced standard button groupings in the chat header and Git actions toolbar with cohesive split-button controls featuring descriptive tooltips and smooth dropdown menus.",
      "Added quick-access floating actions to sidebar thread items for pinning, settling, and snoozing threads without opening full context menus.",
      "Updated sidebar filter tabs to display dynamic match counts for active, settled, snoozed, and archived threads when searching.",
    ],
    categories: [
      {
        title: "External Editors",
        items: [
          "Automatic application detection for JetBrains suite (IntelliJ IDEA, WebStorm, PyCharm, GoLand, CLion, Rider, RustRover, PhpStorm, DataGrip, DataSpell, Aqua, RubyMine).",
          "Detection for Trae, Kiro, VS Code Insiders, and VSCodium across macOS, Windows, and Linux.",
          "Branded icons for all editors and platform file managers.",
        ],
      },
      {
        title: "Workspace UI",
        items: [
          "Split-button controls with tooltips for Git quick actions and Open In editor selection.",
          "Thread hover action bar for quick pin, settle, and snooze.",
          "Dynamic search counters across sidebar thread status tabs.",
        ],
      },
    ],
  },
  {
    tag: "v1.3.19",
    title: "Improved user message readability and layout in chat",
    date: "September 24, 2026",
    shortDate: "Sep 24",
    isLatest: false,
    type: "patch",
    summary:
      "Tabs refines user message formatting in the conversation timeline so multi-line text, bulleted lists, and structured notes read naturally.",
    highlights: [
      "User message text is now aligned to the left within its right-docked message block, ensuring list items, headers, and wrapped lines start cleanly from the margin.",
      "Upgraded prompt line height to relaxed spacing, matching the composer and providing visual breathing room for multi-line prompts and code snippets.",
      "Maintained the signature right-side vertical accent border and docked placement while eliminating awkward jagged right-aligned line wrapping.",
    ],
    categories: [
      {
        title: "Chat & Workspace UI",
        items: [
          "Left-aligned prompt text inside right-docked user message container.",
          "Relaxed typography line height for multi-line prompts, code snippets, and lists.",
          "Preserved right-side vertical accent border.",
        ],
      },
    ],
  },
  {
    tag: "v1.3.18",
    title: "Faster and more reliable desktop update installation",
    date: "September 24, 2026",
    shortDate: "Sep 24",
    isLatest: false,
    type: "patch",
    summary:
      "Tabs speeds up desktop updates across macOS and Linux by pre-staging downloaded releases in the background and eliminating lengthy installation stalls.",
    highlights: [
      "Downloaded updates are now pre-staged in the background while you continue working, making the restart-to-install action nearly instantaneous.",
      "Removed redundant multi-gigabyte re-verification steps during installation that previously caused desktop updates on macOS and Linux to freeze or take tens of minutes.",
      "Staging and preparation failures now surface as clear, retryable error messages before restarting, preventing the app from getting stuck in an indefinite restart loop.",
      "Automatically clears macOS download quarantine attributes during update staging to prevent launch interruptions after installing.",
    ],
    categories: [
      {
        title: "Desktop Experience",
        items: [
          "Pre-staged background update extraction for macOS and Linux.",
          "Eliminated deep codesign and SHA-512 verification bottlenecks during update restart.",
          "Surface actionable error reporting prior to quitting on update failure.",
        ],
      },
    ],
  },
  {
    tag: "v1.3.17",
    title: "Polished update release notes dialog",
    date: "September 24, 2026",
    shortDate: "Sep 24",
    isLatest: false,
    type: "patch",
    summary:
      "Tabs brings a redesigned software update notes dialog with cleaner formatting and dedicated dismiss controls.",
    highlights: [
      "Added a clear close button to the update notes window alongside escape and backdrop dismiss options.",
      "Centered the update dialog with larger readable typography, a version badge, and a blurred backdrop.",
      "Switched download manifests and release notes caching to prevent rate limits and ensure update details are immediately visible.",
    ],
    categories: [
      {
        title: "Desktop Experience",
        items: [
          "Redesigned release notes modal with dedicated dismiss action.",
          "Clearer typography and layout for update details.",
        ],
      },
    ],
  },
  {
    tag: "v1.3.16",
    title: "More recoverable desktop updates",
    date: "September 23, 2026",
    shortDate: "Sep 23",
    isLatest: false,
    type: "patch",
    summary:
      "Tabs protects your existing installation during desktop updates and retries a full download when a smaller differential download fails.",
    highlights: [
      "macOS restores the previous app if replacing it fails.",
      "Linux keeps the previous AppImage until the replacement starts successfully.",
      "Windows closes processes running from the existing Tabs installation before replacing its files, while leaving unrelated processes open.",
    ],
    categories: [
      {
        title: "Desktop Updates",
        items: [
          "Recovery for interrupted macOS and Linux updates.",
          "Safer Windows upgrades when the existing installation has files in use.",
        ],
      },
    ],
  },
  {
    tag: "v1.3.15",
    title: "Centered release notes dialog with dedicated close control",
    date: "September 22, 2026",
    shortDate: "Sep 22",
    isLatest: false,
    type: "feature",
    summary:
      "Tabs now opens software update release notes in a centered modal dialog with an accessible top-right close button, blurred backdrop scrim, and smooth scrolling.",
    highlights: [
      "Replaced the edge-anchored popover with a spacious, centered modal dialog that gives release notes plenty of reading room across all display sizes.",
      "Added an accessible top-right close button with an X icon, complementing keyboard escape and backdrop click to dismiss.",
      "Added a smooth, scroll-faded reading panel so you can easily browse long update notes while keeping titles and close actions anchored.",
    ],
    categories: [
      {
        title: "Desktop Experience",
        items: [
          "Centered release notes modal dialog with blurred backdrop scrim.",
          "Dedicated top-right close button with X icon.",
          "Scroll-faded reading area for clean changelog browsing.",
        ],
      },
    ],
  },
  {
    tag: "v1.3.14",
    title: "Reliable settings drafts and input saving",
    date: "September 22, 2026",
    shortDate: "Sep 22",
    isLatest: false,
    type: "feature",
    summary:
      "Tabs now isolates unsaved drafts in workspace settings, debounces continuous settings inputs with instant flush on blur or close, and ensures theme previews revert cleanly when cancelled.",
    highlights: [
      "Editing custom browser tabs, terminal tabs, or server presets keeps your in-progress changes isolated until you choose to save or cancel.",
      "Settings text fields automatically debounce updates during typing and flush immediately on blur, Enter, or when closing the application.",
      "Exploring and customizing colors in the Theme Studio safely reverts back to your previous theme if you exit or cancel without applying changes.",
      "Refreshed brand typography and visual aurora liquid effects across buildwithtabs.com.",
      "Improved stability and validation when importing custom keybinding configurations.",
    ],
    categories: [
      {
        title: "Settings & Workspaces",
        items: [
          "Isolated entity-level drafts for custom Browser Tabs, Terminal Tabs, and Server Presets.",
          "Debounced input persistence with instant flush on blur, Enter, and application shutdown.",
          "Theme Studio preview rollback on cancel or close.",
          "Server keybindings batch upsert validation and error handling.",
        ],
      },
      {
        title: "Design & Brand",
        items: ["Refreshed brand typography and visual aurora liquid wave effects."],
      },
    ],
  },
  {
    tag: "v1.3.13",
    title: "In-app desktop updates and release notes preview",
    date: "September 21, 2026",
    shortDate: "Sep 21",
    isLatest: false,
    type: "feature",
    summary:
      "Tabs now checks for desktop updates directly within the application, previews release notes before downloading or installing, and provides in-app updates for preview builds on macOS.",
    highlights: [
      "macOS preview builds now verify and install updates in place, with automatic cryptographic signature and checksum verification.",
      "Hover over the update button or check About settings to review what changed before downloading or restarting.",
      "See real-time download percentage directly in the update button tooltip and About settings.",
      "Fresh product screenshots, social cards, and updated release documentation on buildwithtabs.com.",
    ],
    categories: [
      {
        title: "Desktop updates",
        items: [
          "In-app preview updates on macOS verified with Ed25519 signatures and SHA-512 digests.",
          "Release notes preview in the sidebar update button and full notes in About settings.",
          "Real-time download progress tracking in update tooltips and settings.",
        ],
      },
      {
        title: "Documentation & marketing",
        items: [
          "Updated marketing screenshots and social previews.",
          "Documented macOS preview updater architecture and verification guarantees.",
        ],
      },
    ],
  },
  {
    tag: "v1.3.12",
    title: "Work with two agent threads side by side",
    date: "September 20, 2026",
    shortDate: "Sep 20",
    isLatest: false,
    type: "feature",
    summary:
      "Open two agent conversations in the same Tabs window, keep a separate draft in each pane, and resize the view to suit your screen.",
    highlights: [
      "Open a second conversation by dragging a thread, choosing 'Open to the side', or Alt-clicking it.",
      "Keep a separate draft, attachments, and message position in each pane.",
      "Follow agent replies in both panes while you work.",
      "Resize the divider with a mouse or keyboard, or double-click to split the space evenly.",
      "On narrow windows, Tabs shows one thread at a time with a quick way to switch.",
    ],
    categories: [
      {
        title: "Working side by side",
        items: [
          "Drag a thread into either side of the conversation area.",
          "Choose 'Open to the side' from a thread's menu or Alt-click it.",
          "Start a new thread in the active pane without closing the other conversation.",
        ],
      },
      {
        title: "Layout and controls",
        items: [
          "Resize the divider by dragging or with the arrow keys.",
          "Maximize or close a pane from its header controls.",
          "Switch quickly between threads when the window is too narrow for two panes.",
        ],
      },
    ],
  },
  {
    tag: "v1.3.11",
    title: "Smoother startup and more reliable saved sessions",
    date: "September 20, 2026",
    shortDate: "Sep 20",
    type: "patch",
    summary:
      "Startup feels smoother, and Tabs better preserves browser sessions and workspace settings when closing or updating the app.",
    highlights: [
      "Paced the Solari tile cascade with a relaxed 160ms letter stagger, 250ms scramble lead-in, and 1.8s hold time for a smooth 8-tile highlight wave.",
      "Proactively flushes in-memory session cookies and cache partitions before application shutdown, preventing session state loss on exit.",
      "Improved how existing workspace settings are carried forward during updates.",
      "Preserved Linux user data across verified historical configuration paths.",
      "Honored user accessibility preferences across all core dialog primitives (Alert Dialog, Command Palette, Dialog, and Sheet).",
      "Maintained self-contained desktop installers (.dmg, .exe, .AppImage) bundling the complete Code-OSS runtime directly.",
    ],
    categories: [
      {
        title: "User Experience & Startup Polish",
        items: [
          "Relaxed startup Solari tile cascade timing with 160ms stagger and 250ms scramble lead-in.",
          "Smoothed tile highlight transition with a 380ms ease-out outline glow wave.",
          "Extended minimum startup animation hold time to 1.8 seconds to gracefully resolve the full wordmark.",
          "Honored prefers-reduced-motion across Alert Dialog, Dialog, Sheet, and Command Palette.",
        ],
      },
      {
        title: "Desktop & Storage Stability",
        items: [
          "Proactively flushed browser session partitions prior to application shutdown.",
          "Hardened workspace shell storage migration against invalid schemas and state corruption.",
          "Preserved Linux user data across verified legacy paths.",
          "Improved preservation of older Linux user data during updates.",
        ],
      },
    ],
  },
  {
    tag: "v1.3.10",
    title: "Easier keyboard entry in the time picker",
    date: "September 18, 2026",
    shortDate: "Sep 18",
    type: "patch",
    summary:
      "Typing a two-digit time is more reliable, and the selected value stays in sync when you scroll.",
    highlights: [
      "Added 800ms numeric accumulation buffer allowing smooth typing of two-digit hours without premature auto-advance sticking at '1'.",
      "The displayed time now stays in step with the picker wheel while scrolling.",
      "Maintained self-contained desktop installers (.dmg, .exe, .AppImage) bundling the complete Code-OSS runtime.",
      "Fixed a time picker issue that could leave the selected hour stuck on its first digit.",
    ],
    categories: [
      {
        title: "User Interface & Input Polish",
        items: [
          "Added two-digit digit accumulation buffer and 800ms timer to AppleTimePicker hour and minute inputs.",
          "Prevented keyboard focus jumps and digit sticking when typing two-digit hours.",
          "Synchronized WheelColumn drum wheel scroll position with live selected values via mutable ref caching.",
        ],
      },
      {
        title: "Desktop Distribution & Stability",
        items: [
          "Bundled Code-OSS runtime directly within production application resources on all supported platforms.",
          "Prevented remote runtime download dependencies on application startup.",
          "Aligned relay discovery error propagation with Effect yieldable error contracts.",
        ],
      },
    ],
  },
  {
    tag: "v1.3.9",
    title: "Desktop installers include the editor",
    date: "September 17, 2026",
    shortDate: "Sep 17",
    type: "patch",
    summary:
      "The desktop installer includes the editor it needs to start, so a separate runtime download is no longer required after installation.",
    highlights: [
      "Packaged desktop releases (.dmg, .exe, .AppImage) now bundle the complete Code-OSS runtime directly inside the application package.",
      "Fixed a dependency issue that could stop the packaged app from opening.",
    ],
    categories: [
      {
        title: "Desktop Packaging & Distribution",
        items: [
          "Bundled Code-OSS runtime directly into Resources/tabs-code-oss for macOS and resources/tabs-code-oss for Linux and Windows.",
          "Eliminated post-installation download latency and remote 404 runtime zip dependencies.",
          "Added strict build assertions verifying runtime integrity before producing release artifacts.",
        ],
      },
      {
        title: "Development Runtime & Isolation",
        items: [
          "Short-circuited remote runtime download checks during local development execution.",
          "Ensured bun run dev:desktop consistently resolves editor assets from the local checkout.",
        ],
      },
      {
        title: "Platform Runtime Stability",
        items: [
          "Pinned @effect/platform-node-shared to 4.0.0-beta.78 to align with @effect/platform-node.",
          "Prevented runtime ByteSize module import failures on packaged desktop launches.",
        ],
      },
    ],
  },
  {
    tag: "v1.3.8",
    title: "Updated editor and workspace controls",
    date: "September 16, 2026",
    shortDate: "Sep 16",
    type: "feature",
    summary:
      "Tabs updates the embedded editor to the VS Code 1.138 codebase and refines workspace controls, time entry, and settings.",
    highlights: [
      "Synchronized vendored Code-OSS runtime with upstream VS Code 1.138.0, updating workbench parts, chat widgets, and extensions.",
      "Refined the layout, prompt stash, and message queue panels.",
      "Refined workspace shell layout, prompt stash and message queue panels, time picker input mechanics, and notification settings.",
    ],
    categories: [
      {
        title: "Code-OSS & Upstream Sync",
        items: [
          "Synchronized vendored Code-OSS runtime and dependencies with VS Code 1.138.0.",
          "Updated workbench chat contributions, terminal contributions, and built-in extensions.",
          "Refreshed Code-OSS bootstrap configuration, product settings, and build pipelines.",
        ],
      },
      {
        title: "AgentHost & Protocol Schemas",
        items: [
          "Upstream-aligned AgentHost session coordination, changeset handlers, and turn starter lifecycle.",
          "Regenerated and synced Codex JSON-RPC protocol schemas across all domain types.",
          "Updated Copilot and Claude provider adapters for the synchronized runtime.",
        ],
      },
      {
        title: "Native Code Host & Testing",
        items: [
          "Implemented strongly-typed native code host IPC contracts for desktop integration.",
          "Added automated contract testing suite for native code host bridge stability.",
          "Polished desktop smoke tests and resource initialization.",
        ],
      },
      {
        title: "UI & Settings Polish",
        items: [
          "Refined workspace shell layout, right panel tabs, and sidebar logic.",
          "Improved prompt stash and message queue panel user experience.",
          "Enhanced keyboard numeric entry and styling for time picker and settings controls.",
        ],
      },
    ],
  },
  {
    tag: "v1.3.7",
    title: "Notification history and scheduling improvements",
    date: "September 16, 2026",
    shortDate: "Sep 16",
    type: "feature",
    summary:
      "Review past notifications, adjust desktop alerts, enter scheduled times more easily, and choose available Codex reasoning levels.",
    highlights: [
      "Persistent notification history drawer with category filtering, sound/badge controls, and desktop overlay synchronization.",
      "Overhauled schedule popover with backdrop blur and direct keyboard numeric entry for time and date pickers.",
      "Prompt stash and message queue panels for organizing and sequencing agent commands without interrupting execution.",
      "Ending an agent conversation now stops its background updates more reliably.",
    ],
    categories: [
      {
        title: "Notifications & Desktop Alerts",
        items: [
          "Notifications History drawer with category filters, sound toggles, and auto-dismiss duration controls.",
          "Desktop native overlay synchronization for real-time alert updates and dismissals.",
          "Integrated notification settings panel with granular toast and sound preferences.",
        ],
      },
      {
        title: "Prompt Stash & Scheduling",
        items: [
          "Overhauled time picker mechanics: eliminated drum wheel scroll fighting and hour input sticking.",
          "Added modern backdrop blur styling to schedule dialog popovers.",
          "Prompt stash and message queue panels for composing and batching agent actions.",
        ],
      },
      {
        title: "Providers & Session Runtime",
        items: [
          "Bound Antigravity, Codex, Copilot, Cursor, Droid, and Grok adapter loops to session scopes.",
          "Prevented orphan notification fibers and leaked event loops upon session changes.",
          "Dynamic Codex reasoning effort configuration and resilient Grok model fallback routing.",
        ],
      },
      {
        title: "Theme Studio & Typography",
        items: [
          "Added headingFont customization in Theme Studio with complete export/import sync.",
          "Polished input decorations, popover backdrops, and active tab indicators.",
        ],
      },
    ],
  },
  {
    tag: "v1.3.6",
    title:
      "Native view notification overlay, persistent editor views, and accessible modal dialogs",
    date: "September 15, 2026",
    shortDate: "Sep 15",
    type: "feature",
    summary:
      "Topmost native notification overlay above Code-OSS and browser views without detaching or flashing, typed notification IPC with focus restoration, and accessible custom dialogs throughout the UI.",
    highlights: [
      "Topmost native notification overlay rendering toasts above embedded Code-OSS and browser surfaces.",
      "Typed notification IPC and focus restoration returning keyboard focus to the active native editor or web view.",
      "Accessible modal dialogs replacing raw browser popups across Git, Testing, Settings, and Theme Studio.",
      "Input styling refinements ensuring decoration icons layer properly above background controls across all themes.",
    ],
    categories: [
      {
        title: "Desktop & Notification Overlay",
        items: [
          "Native WebContentsView notification overlay managed by NativeViewStackCoordinator.",
          "Persistent editor views: eliminated canvas detaching and blank states when notifications appear.",
          "Typed notification IPC channels with robust focus tracking and restoration.",
        ],
      },
      {
        title: "Accessibility & Modal Dialogs",
        items: [
          "Replaced native browser confirm/alert dialogs with custom accessible Dialog components.",
          "Standardized useConfirm hook for billing, unstaged changes, and destructive actions.",
          "Modernized custom select dropdowns across Testing Journey Recorder and PR review cards.",
        ],
      },
      {
        title: "UI & Theme Styling",
        items: [
          "Fixed absolute input icon z-indexes across light and dark themes.",
          "Streamlined review thread action buttons and locator pickers.",
        ],
      },
    ],
  },
  {
    tag: "v1.3.5",
    title:
      "Antigravity protocol, collaborative browser engine, PR stacks, and streaming performance",
    date: "September 14, 2026",
    shortDate: "Sep 14",
    type: "feature",
    summary:
      "Native Antigravity protocol support, real-browser cookie and session import with isolated profiles, GitHub pull request stacks, and major streaming timeline optimizations.",
    highlights: [
      "Native Antigravity protocol integration with interactive approval options and resilient provider streams.",
      "Collaborative browser engine with real session import, passkey capabilities, CDP operation serialization, and side-by-side comparison replay.",
      "Manage GitHub PR stacks directly from Tabs with linked threads, status checks, and inline review annotations.",
      "Incremental markdown parsing, resumable syntax highlighting, and DOM stabilization for streaming code lines.",
    ],
    categories: [
      {
        title: "Antigravity Protocol & Server",
        items: [
          "Native Antigravity protocol support with interactive approval options.",
          "Optimized server logging, turn queueing during compaction, and resilient provider streams.",
        ],
      },
      {
        title: "Collaborative Browser Engine",
        items: [
          "Real-browser session and cookie import engine with profile-scoped permissions.",
          "CDP operation serialization, human takeover preemption, and external OAuth fallback.",
          "Side-by-side comparison replay and restored custom tab controls.",
        ],
      },
      {
        title: "Pull Request Stacks & Reviews",
        items: [
          "Navigate and manage GitHub PR stacks directly within the IDE.",
          "Bi-directional linking between agent threads and PRs with multi-PR support.",
          "Status checks, review metadata, and inline review annotations.",
        ],
      },
      {
        title: "Streaming & Timeline Performance",
        items: [
          "Incremental markdown parsing and resumable syntax highlighting during token streaming.",
          "DOM stabilization for completed code lines to reduce layout shifts.",
          "Bounded live timeline rendering and state preservation across large threads.",
        ],
      },
      {
        title: "Settings & Workspace Resilience",
        items: [
          "Split heavyweight settings sections into lazy-loaded panels.",
          "Recoverable configuration persistence failures and complete keybinding configuration.",
          "Preserved per-project active tools across workspace navigation.",
        ],
      },
    ],
    installers: [
      {
        platform: "macOS",
        arch: "Apple Silicon",
        filename: "Tabs-1.3.5-arm64.dmg",
        url: "https://github.com/PanicMako/Tabs-ide/releases/download/v1.3.5/Tabs-1.3.5-arm64.dmg",
      },
      {
        platform: "macOS",
        arch: "Intel",
        filename: "Tabs-1.3.5-x64.dmg",
        url: "https://github.com/PanicMako/Tabs-ide/releases/download/v1.3.5/Tabs-1.3.5-x64.dmg",
      },
      {
        platform: "Windows",
        arch: "x64",
        filename: "Tabs-Setup-1.3.5.exe",
        url: "https://github.com/PanicMako/Tabs-ide/releases/download/v1.3.5/Tabs-Setup-1.3.5.exe",
      },
      {
        platform: "Linux",
        arch: "x64 AppImage",
        filename: "Tabs-1.3.5-x86_64.AppImage",
        url: "https://github.com/PanicMako/Tabs-ide/releases/download/v1.3.5/Tabs-1.3.5-x86_64.AppImage",
      },
    ],
  },
  {
    tag: "v1.3.4",
    title: "Toast notifications over native views, clean activity rail, and heartbeat optimization",
    date: "September 11, 2026",
    shortDate: "Sep 11",
    type: "patch",
    summary:
      "Toast notifications remain visible over embedded views, auxiliary items are cleaned from Code activity rail, and background heartbeat latency warnings are eliminated.",
    highlights: [
      "Embedded Code-OSS, browser preview, and testing views suspend during active toasts and notifications so alerts remain visible.",
      "Auxiliary bar items filtered out from the primary activity bar to prevent cluttering main rail navigation.",
      "Excluded routine lease heartbeats from slow RPC latency tracking and added concurrency guards to activity reporting.",
    ],
    categories: [
      {
        title: "Native Overlays & Notifications",
        items: [
          "Suspends native WebContentsViews when toasts are mounted so notifications are never occluded.",
          "Updated overlay selectors across Code host and testing previews.",
        ],
      },
      {
        title: "Workbench & Activity Rail",
        items: [
          "Secondary auxiliary bar items excluded from main activity rail.",
          "Deterministic ordering for custom activity bar extensions.",
        ],
      },
      {
        title: "RPC & Performance",
        items: [
          "Heartbeat RPC methods excluded from latency monitoring to avoid spurious slow request toasts.",
          "In-flight concurrency guard for client activity reporting.",
        ],
      },
    ],
    installers: [
      {
        platform: "macOS",
        arch: "Apple Silicon (M1/M2/M3/M4)",
        filename: "Tabs-1.3.4-arm64.dmg",
        url: "https://github.com/PanicMako/Tabs-ide/releases/download/v1.3.4/Tabs-1.3.4-arm64.dmg",
      },
      {
        platform: "macOS",
        arch: "Intel x64",
        filename: "Tabs-1.3.4-x64.dmg",
        url: "https://github.com/PanicMako/Tabs-ide/releases/download/v1.3.4/Tabs-1.3.4-x64.dmg",
      },
      {
        platform: "Windows",
        arch: "x64 installer",
        filename: "Tabs-1.3.4-x64.exe",
        url: "https://github.com/PanicMako/Tabs-ide/releases/download/v1.3.4/Tabs-1.3.4-x64.exe",
      },
      {
        platform: "Linux",
        arch: "x64 AppImage",
        filename: "Tabs-1.3.4-x86_64.AppImage",
        url: "https://github.com/PanicMako/Tabs-ide/releases/download/v1.3.4/Tabs-1.3.4-x86_64.AppImage",
      },
    ],
  },
  {
    tag: "v1.3.3",
    title: "Workspace skills, preview controls, and attachments",
    date: "September 10, 2026",
    shortDate: "Sep 10",
    type: "patch",
    summary:
      "Workspace-specific skill discovery and dispatch, direct browser preview controls, file attachments, and progressive desktop startup stability.",
    highlights: [
      "Discover and dispatch directory-aware skills for Claude, Cursor, Codex, OpenCode, Antigravity, and Grok with ranked fuzzy search.",
      "Added direct viewport resize handles, picture-in-picture, appearance emulation, and active session controls to the browser preview.",
      "General file attachments in composer, persistent prompt stashing, and paste mention preservation.",
      "Progressive Code-OSS workbench startup, secondary sidebar support, and multi-environment state isolation.",
    ],
    categories: [
      {
        title: "Skills & Slash Commands",
        items: [
          "Ranked skill search with source badges for app, repo, project, personal, and system skills.",
          "Directory-aware skill snapshots and native provider dispatch planning.",
        ],
      },
      {
        title: "Browser & Preview",
        items: [
          "Direct viewport resize frame with responsive presets.",
          "Theme appearance emulation, native picture-in-picture, and per-session audio controls.",
        ],
      },
      {
        title: "Composer & Desktop Stability",
        items: [
          "File attachments with provider upload support and persistent prompt stash.",
          "Progressive Code-OSS startup, secondary sidebar support, and effect remount preservation.",
        ],
      },
    ],
    installers: [
      {
        platform: "macOS",
        arch: "Apple Silicon (M1/M2/M3/M4)",
        filename: "Tabs-1.3.3-arm64.dmg",
        url: "https://github.com/PanicMako/Tabs-ide/releases/download/v1.3.3/Tabs-1.3.3-arm64.dmg",
      },
      {
        platform: "macOS",
        arch: "Intel x64",
        filename: "Tabs-1.3.3-x64.dmg",
        url: "https://github.com/PanicMako/Tabs-ide/releases/download/v1.3.3/Tabs-1.3.3-x64.dmg",
      },
      {
        platform: "Windows",
        arch: "x64 installer",
        filename: "Tabs-1.3.3-x64.exe",
        url: "https://github.com/PanicMako/Tabs-ide/releases/download/v1.3.3/Tabs-1.3.3-x64.exe",
      },
      {
        platform: "Linux",
        arch: "x64 AppImage",
        filename: "Tabs-1.3.3-x86_64.AppImage",
        url: "https://github.com/PanicMako/Tabs-ide/releases/download/v1.3.3/Tabs-1.3.3-x86_64.AppImage",
      },
    ],
  },
  {
    tag: "v1.3.2",
    title: "A steadier embedded editor",
    date: "September 9, 2026",
    shortDate: "Sep 9",
    type: "patch",
    summary:
      "A stability release that makes the shipped desktop workspace and its release validation path more dependable.",
    highlights: [
      "Stabilized the embedded Code OSS host and its startup path in the desktop app.",
      "Fixed a TypeScript declaration issue in the web application's atom registry so release validation can complete reliably.",
    ],
    categories: [
      {
        title: "Release scope",
        items: ["This release does not add a new end-user workflow."],
      },
    ],
    installers: [
      {
        platform: "macOS",
        arch: "Apple Silicon (M1/M2/M3/M4)",
        filename: "Tabs-1.3.2-arm64.dmg",
        url: "https://github.com/PanicMako/Tabs-ide/releases/download/v1.3.2/Tabs-1.3.2-arm64.dmg",
      },
      {
        platform: "macOS",
        arch: "Intel x64",
        filename: "Tabs-1.3.2-x64.dmg",
        url: "https://github.com/PanicMako/Tabs-ide/releases/download/v1.3.2/Tabs-1.3.2-x64.dmg",
      },
      {
        platform: "Windows",
        arch: "x64 installer",
        filename: "Tabs-1.3.2-x64.exe",
        url: "https://github.com/PanicMako/Tabs-ide/releases/download/v1.3.2/Tabs-1.3.2-x64.exe",
      },
      {
        platform: "Linux",
        arch: "x64 AppImage",
        filename: "Tabs-1.3.2-x86_64.AppImage",
        url: "https://github.com/PanicMako/Tabs-ide/releases/download/v1.3.2/Tabs-1.3.2-x86_64.AppImage",
      },
    ],
  },
  {
    tag: "v1.3.1",
    title: "Standalone installers and reliable updates",
    date: "September 5, 2026",
    shortDate: "Sep 5",
    type: "patch",
    summary:
      "Tabs now ships as a complete desktop installer for macOS, Windows, and Linux, with update manifests checked as part of every release.",
    highlights: [
      "Each installer includes the runtime it needs, so there are no separate dependencies to install.",
      "Release checks now validate the Windows and Linux update manifests before publishing.",
      "Code OSS packaging and window startup are more reliable in production builds.",
    ],
    categories: [
      {
        title: "Desktop & Distribution",
        items: [
          "Bundled native runtimes into standalone .dmg packages for macOS (separate Apple Silicon arm64 and Intel x64 builds).",
          "Generated verified NSIS installer (.exe) with differential blockmap for Windows x64.",
          "Produced universal Linux .AppImage with glibc 2.31+ binary compatibility.",
        ],
      },
      {
        title: "Updater & Lifecycle",
        items: [
          "Integrated in-app update checks for Windows and Linux with automated restart flow.",
          "Hardened native IPC bootstrap channel between Electron main process and background server daemon.",
        ],
      },
    ],
    installers: [
      {
        platform: "macOS",
        arch: "Apple Silicon (M1/M2/M3/M4)",
        filename: "Tabs-1.3.1-arm64.dmg",
        url: "https://github.com/PanicMako/Tabs-ide/releases/download/v1.3.1/Tabs-1.3.1-arm64.dmg",
      },
      {
        platform: "macOS",
        arch: "Intel x64",
        filename: "Tabs-1.3.1-x64.dmg",
        url: "https://github.com/PanicMako/Tabs-ide/releases/download/v1.3.1/Tabs-1.3.1-x64.dmg",
      },
      {
        platform: "Windows",
        arch: "x64 (Win 10/11)",
        filename: "Tabs-1.3.1-x64.exe",
        url: "https://github.com/PanicMako/Tabs-ide/releases/download/v1.3.1/Tabs-1.3.1-x64.exe",
      },
      {
        platform: "Linux",
        arch: "x64 AppImage",
        filename: "Tabs-1.3.1-x86_64.AppImage",
        url: "https://github.com/PanicMako/Tabs-ide/releases/download/v1.3.1/Tabs-1.3.1-x86_64.AppImage",
      },
    ],
  },
  {
    tag: "v1.3.0",
    title: "Code OSS, project tabs, browser tools, and remote workspaces",
    date: "September 5, 2026",
    shortDate: "Sep 5",
    type: "major",
    summary:
      "This release brings the editor, browser automation, remote environments, pull requests, and testing into the same project-based desktop workspace.",
    highlights: [
      "Use the embedded Code OSS editor with extensions, syntax support, and familiar keyboard shortcuts.",
      "Open URLs in browser tabs, inspect elements, record journeys, and turn them into Playwright tests.",
      "Connect through SSH or Tailscale while keeping terminals and Git commands scoped to the selected project.",
      "Review GitHub and GitLab pull requests with inline comments and merge controls.",
      "Generate, run, and review Playwright tests without leaving the project tab.",
    ],
    categories: [
      {
        title: "Code OSS Chrome & Editor",
        items: [
          "Replaced separate editor windows with a native Code OSS workbench embedded directly into the workspace rail.",
          "Surface extension views, webviews, and file trees in compact Tabs chrome.",
          "Synchronized active editor state, cursor locations, and themes with agent sessions.",
        ],
      },
      {
        title: "Agent Browser Automation Broker",
        items: [
          "Connected Chromium-based browser preview with bidirectional CDP automation broker.",
          "Visual DOM element inspection and locator discovery with automatic selector generation.",
          "Journey recording: automatically records user interactions into executable Playwright test scripts.",
          "Session recording with live automation diagnostics and video artifacts.",
        ],
      },
      {
        title: "Remote Environments & Connections",
        items: [
          "Desktop SSH gateway supporting password and key-based authentication with reconnect resilience.",
          "Tailscale transport support for zero-config mesh networking.",
          "Isolate workspace state, file watchers, and terminals by target project environment.",
        ],
      },
      {
        title: "AI Collaborators & Providers",
        items: [
          "Added GitHub Copilot provider driver with ACP and custom authentication configurations.",
          "Integrated Kilo, Droid, Antigravity, and OpenRouter model drivers.",
          "Real-time provider usage telemetry with token tracking and quota alerts.",
        ],
      },
      {
        title: "Git Workflows & PR Management",
        items: [
          "Full PR review workspace for both GitHub and GitLab repositories.",
          "Manage reviewers, labels, draft statuses, and branches directly in-app.",
          "Suspend inactive Git panel queries for optimal multi-tab CPU efficiency.",
        ],
      },
    ],
    installers: [
      {
        platform: "macOS",
        arch: "Apple Silicon (M1/M2/M3/M4)",
        filename: "Tabs-1.3.0-arm64.dmg",
        url: "https://github.com/PanicMako/Tabs-ide/releases/download/v1.3.0/Tabs-1.3.0-arm64.dmg",
      },
      {
        platform: "macOS",
        arch: "Intel x64",
        filename: "Tabs-1.3.0-x64.dmg",
        url: "https://github.com/PanicMako/Tabs-ide/releases/download/v1.3.0/Tabs-1.3.0-x64.dmg",
      },
      {
        platform: "Windows",
        arch: "x64",
        filename: "Tabs-1.3.0-x64.exe",
        url: "https://github.com/PanicMako/Tabs-ide/releases/download/v1.3.0/Tabs-1.3.0-x64.exe",
      },
      {
        platform: "Linux",
        arch: "x64 AppImage",
        filename: "Tabs-1.3.0-x86_64.AppImage",
        url: "https://github.com/PanicMako/Tabs-ide/releases/download/v1.3.0/Tabs-1.3.0-x86_64.AppImage",
      },
    ],
  },
  {
    tag: "v1.2.122",
    title: "Safer quit flow and steadier extension sessions",
    date: "August 12, 2026",
    shortDate: "Aug 12",
    type: "feature",
    summary:
      "Tabs now protects active work before quitting, restores project state more consistently, and starts Code OSS extensions more reliably.",
    highlights: [
      "Quit Confirmation Dialog: Custom non-native modal dialog safeguards active agent sessions and uncommitted file edits from accidental exit.",
      "Extension Host Stabilization: Resolved race condition during multiple extension host activations on cold launch.",
      "Tab Switching Responsiveness: Smoother tab transitions and reduced memory footprint during background tab hibernation.",
    ],
    categories: [
      {
        title: "Session & Tab Management",
        items: [
          "Implemented quit confirmation flow with modal to prevent data loss on exit.",
          "Refined tabs layout and session UI with smooth tab dragging and pinning.",
          "Lifecycle state preservation across workspace restarts.",
        ],
      },
      {
        title: "Extension Runtime",
        items: [
          "Fixed native Code OSS extension integration and webview assistant communication.",
          "Preserved structured output findings during agent tool invocation.",
        ],
      },
    ],
  },
  {
    tag: "v1.2.121",
    title: "Synara Claude adapter and modular code audit engine",
    date: "August 5, 2026",
    shortDate: "Aug 5",
    type: "feature",
    summary:
      "Added native Claude provider support ported from Synara, paired with an automated code analysis engine for proactive workspace audits.",
    highlights: [
      "Integrated Synara Claude provider adapter with streaming tool calls and token metrics.",
      "Introduced modular audit engine running background code analysis passes.",
      "Added dashboard view for findings triage and one-click agent remediation.",
    ],
    categories: [
      {
        title: "Model Providers",
        items: [
          "Synced Claude protocol adapter with prompt caching and sub-agent handoffs.",
          "Added token metering and cost telemetry per workspace project.",
        ],
      },
      {
        title: "Audit & Analysis",
        items: [
          "Built multi-phase static inspection runner for TypeScript and Rust codebases.",
          "Surfaced diagnostic findings in the project rail alongside Git changes.",
        ],
      },
    ],
  },
  {
    tag: "v1.2.120",
    title: "WebSocket review progress and reasoning controls",
    date: "August 4, 2026",
    shortDate: "Aug 4",
    type: "feature",
    summary:
      "Live WebSocket streaming for review progress, granular model reasoning budgets, and unified system dialog aesthetics.",
    highlights: [
      "Real-time WebSocket event streaming for background PR review jobs.",
      "Configurable reasoning effort levels (Low, Medium, High, Ultrathink).",
      "Unified modal design system replacing browser-native dialogs.",
    ],
    categories: [
      {
        title: "Review Streaming",
        items: [
          "Connected live server logs directly into PR review status views.",
          "Resilient auto-reconnect logic for interrupted WebSocket review feeds.",
        ],
      },
      {
        title: "Reasoning Controls",
        items: [
          "Exposed per-turn thinking budget sliders in composer settings.",
          "Persisted reasoning preferences by selected model tier.",
        ],
      },
    ],
  },
  {
    tag: "v1.2.119",
    title: "More reliable structured agent responses",
    date: "August 4, 2026",
    shortDate: "Aug 4",
    type: "patch",
    summary:
      "Agent tools now receive validated structured responses more consistently, reducing failures caused by malformed data.",
    highlights: [
      "Reduced failures when an agent tool returns incomplete or malformed structured data.",
      "Improved consistency across agent providers when handling structured responses.",
    ],
    categories: [
      {
        title: "Response reliability",
        items: [
          "Validate structured tool responses before they reach the workspace.",
          "Report invalid responses consistently instead of failing later in the interaction.",
        ],
      },
    ],
  },
  {
    tag: "v1.2.118",
    title: "Desktop IndexedDB storage migration and session cleanup",
    date: "August 3, 2026",
    shortDate: "Aug 3",
    type: "patch",
    summary:
      "Automated migration for Electron IndexedDB session storage, selecting latest mtime database ports without workspace disruption.",
    highlights: [
      "Resolved multi-instance storage collision during desktop database migrations.",
      "Cleaned up orphaned session records on background daemon startup.",
    ],
    categories: [
      {
        title: "Storage & Persistence",
        items: [
          "Migrated Electron IndexedDB session storage to newest mtime port.",
          "Pruned orphaned session data on background daemon startup.",
        ],
      },
    ],
  },
  {
    tag: "v1.2.117",
    title: "Single tool toolbar optimization and zero-tool safeguard",
    date: "July 28, 2026",
    shortDate: "Jul 28",
    type: "patch",
    summary:
      "Streamlined toolbar layout when only one tool is active and added safety guards when no tools are configured.",
    highlights: [
      "Optimized compact toolbar layout for single active agent tools.",
      "Added zero-tool fallback indicator and empty-state guidance in toolbar UI.",
    ],
    categories: [
      {
        title: "Toolbar & Actions",
        items: [
          "Compact layout optimization when exactly one tool is active.",
          "Zero-tool fallback indicator and empty-state guidance in session toolbar.",
        ],
      },
    ],
  },
  {
    tag: "v1.2.116",
    title: "Independent font preferences and Reset to Defaults UX",
    date: "July 27, 2026",
    shortDate: "Jul 27",
    type: "feature",
    summary:
      "Independent typography preferences with --font-display support, dynamic web font loader, and quick Reset to Defaults controls.",
    highlights: [
      "Configurable editor, UI, and display fonts with live preview.",
      "One-click Reset to Defaults for typography and theme customizations.",
      "Scoped CSS custom property injection for frictionless theme overrides.",
    ],
    categories: [
      {
        title: "Typography & Theming",
        items: [
          "Standalone Typography settings panel with --font-display support.",
          "Dynamic Google Fonts loader for selected display typefaces.",
          "One-click Reset to Defaults for themes and typography.",
        ],
      },
    ],
  },
  {
    tag: "v1.2.114",
    title: "Embedded editor theme refinements and desktop integration",
    date: "July 27, 2026",
    shortDate: "Jul 27",
    type: "patch",
    summary:
      "Refined Code OSS dark theme contrast, fixed window title bar drag regions, and improved desktop bridge handshake.",
    highlights: [
      "Harmonized editor token colors with Tabs dark theme palette.",
      "Patched macOS titlebar drag region collision with custom tab rail.",
    ],
    categories: [
      {
        title: "Desktop & Editor Theme",
        items: [
          "Harmonized Code OSS dark theme tokens with workspace rail.",
          "Patched macOS titlebar drag region collision with custom tab rail.",
        ],
      },
    ],
  },
  {
    tag: "v1.2.113",
    title: "Toolbar tools stale cache fix and provider stability",
    date: "July 27, 2026",
    shortDate: "Jul 27",
    type: "patch",
    summary:
      "Purged stale entries in the toolbar tools registry and improved MCP tool hot-reloading.",
    highlights: [
      "Fixed tool cache invalidation when MCP servers disconnect or reload.",
      "Prevented phantom tools from rendering in the active session action bar.",
    ],
    categories: [
      {
        title: "Tool Registry",
        items: [
          "Purged stale tool entries on MCP disconnect or reload.",
          "Prevented phantom tools from rendering in the active session action bar.",
        ],
      },
    ],
  },
  {
    tag: "v1.2.112",
    title: "Language service build cleanup and CI preflight fixes",
    date: "July 26, 2026",
    shortDate: "Jul 26",
    type: "patch",
    summary:
      "Cleaned up build lifecycle scripts to eliminate TypeScript compiler preflight errors in continuous integration.",
    highlights: [
      "Streamlined monorepo typecheck pipeline across web and server workspaces.",
      "Accelerated CI preflight verification time by 30%.",
    ],
    categories: [
      {
        title: "Build & CI",
        items: [
          "Streamlined monorepo typecheck pipeline across web and server workspaces.",
          "Removed effect-language-service patch script causing preflight build errors.",
        ],
      },
    ],
  },
  {
    tag: "v1.2.111",
    title: "Browser collapsed state persistence and header tooltips",
    date: "July 26, 2026",
    shortDate: "Jul 26",
    type: "patch",
    summary:
      "Persisted browser panel collapsed states across sessions and prevented header tooltips from clipping window borders.",
    highlights: [
      "Saved browser drawer visibility to local workspace preferences.",
      "Repositioned floating header tooltips to ensure they never overflow screen boundaries.",
    ],
    categories: [
      {
        title: "Browser & Header UI",
        items: [
          "Saved browser drawer visibility to local workspace preferences.",
          "Repositioned floating header tooltips to ensure they never overflow screen boundaries.",
        ],
      },
    ],
  },
  {
    tag: "v1.2.110",
    title: "Animation frame stubs and test suite reliability",
    date: "July 26, 2026",
    shortDate: "Jul 26",
    type: "patch",
    summary:
      "Polyfilled requestAnimationFrame and cancelAnimationFrame in headless test environments to ensure zero test flakiness.",
    highlights: [
      "Deterministic test runs under bun:test runner.",
      "Eliminated headless DOM timing discrepancies in UI unit tests.",
    ],
    categories: [
      {
        title: "Test Infrastructure",
        items: [
          "Deterministic test runs under bun:test runner.",
          "Eliminated headless DOM timing discrepancies in UI unit tests.",
        ],
      },
    ],
  },
  {
    tag: "v1.2.109",
    title: "Browser navigation loop guard and URL normalization",
    date: "July 26, 2026",
    shortDate: "Jul 26",
    type: "patch",
    summary:
      "Guard against infinite browser reloads with automatic URL normalization and isSameWebUrl comparison check.",
    highlights: [
      "Prevented rapid reload cycles when navigating client-side hashed routes.",
      "Normalized trailing slashes and default protocols for browser tabs.",
    ],
    categories: [
      {
        title: "Browser Engine",
        items: [
          "Prevented rapid reload cycles when navigating client-side hashed routes.",
          "Normalized trailing slashes and default protocols for browser tabs.",
        ],
      },
    ],
  },
  {
    tag: "v1.2.108",
    title: "Browser toolbar expansion and default workspace URL resolution",
    date: "July 26, 2026",
    shortDate: "Jul 26",
    type: "patch",
    summary:
      "Added toolbar expansion controls for the embedded browser and automatic dev server URL detection on project boot.",
    highlights: [
      "Expanded browser chrome view with zoom controls and console toggle.",
      "Auto-detected running Vite and Next.js dev server ports.",
    ],
    categories: [
      {
        title: "Browser Chrome & Discovery",
        items: [
          "Expanded browser chrome view with zoom controls and console toggle.",
          "Auto-detected running Vite and Next.js dev server ports.",
        ],
      },
    ],
  },
  {
    tag: "v1.2.105",
    title: "Persisted startup animation settings and UI efficiency",
    date: "July 26, 2026",
    shortDate: "Jul 26",
    type: "patch",
    summary:
      "Respected user preferences for startup animations and reduced initial rendering cost during cold launch.",
    highlights: [
      "Added toggle to disable startup splash animations for immediate editor focus.",
      "Optimized DOM reconciliation during session restoration.",
    ],
    categories: [
      {
        title: "Preferences & Performance",
        items: [
          "Added toggle to disable startup splash animations for immediate editor focus.",
          "Optimized DOM reconciliation during session restoration.",
        ],
      },
    ],
  },
  {
    tag: "v1.2.104",
    title: "High contrast theme-based project tabs styling",
    date: "July 25, 2026",
    shortDate: "Jul 25",
    type: "feature",
    summary:
      "Introduced high-contrast project tab indicators with custom status markers and active border highlights.",
    highlights: [
      "Crisp visual separation for multiple concurrently active project tabs.",
      "Added high-contrast theme support for improved outdoor visibility.",
    ],
    categories: [
      {
        title: "Tabs Rail Design",
        items: [
          "Crisp visual separation for multiple concurrently active project tabs.",
          "Added high-contrast theme support for improved outdoor visibility.",
        ],
      },
    ],
  },
  {
    tag: "v1.2.103",
    title: "Universal dynamic model discovery and remote catalog registry",
    date: "July 25, 2026",
    shortDate: "Jul 25",
    type: "feature",
    summary:
      "Dynamic model catalog discovery pulling latest provider models on demand with auto-refresh guards.",
    highlights: [
      "Auto-populated model pickers with newly released LLM models without requiring app updates.",
      "Rate-limiting protection on startup catalog synchronization.",
    ],
    categories: [
      {
        title: "Model Catalog Registry",
        items: [
          "Auto-populated model pickers with newly released LLM models without requiring app updates.",
          "Rate-limiting protection on startup catalog synchronization.",
        ],
      },
    ],
  },
  {
    tag: "v1.2.102",
    title: "Chat UI and composer redesign",
    date: "July 25, 2026",
    shortDate: "Jul 25",
    type: "feature",
    summary:
      "Rebuilt chat interface with expandable multi-line composer, file tag autocompletion, and visual model badge chips.",
    highlights: [
      "Redesigned conversational stream with markdown formatting and collapsible code blocks.",
      "Fuzzy file search `@mention` autocompletion directly in the prompt input.",
      "Added model token count estimators and cost previews.",
    ],
    categories: [
      {
        title: "Chat & Composer",
        items: [
          "Redesigned conversational stream with markdown formatting and collapsible code blocks.",
          "Fuzzy file search `@mention` autocompletion directly in the prompt input.",
          "Added model token count estimators and cost previews.",
        ],
      },
    ],
  },
];
