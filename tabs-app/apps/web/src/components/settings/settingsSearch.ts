import type { SettingsNavIconKind } from "./SettingsNavIcon";

export interface SettingSearchEntry {
  readonly id: string;
  readonly section: SettingsNavIconKind;
  readonly title: string;
  readonly keywords?: string;
  readonly desktop?: boolean;
  readonly pane?: "voice" | "wallpapers" | "agent-theme" | "extensions";
}

export const COMPUTER_USE_SETTING = {
  id: "computer-use",
  section: "labs",
  title: "Computer use",
  keywords:
    "desktop window mouse keyboard accessibility screen recording permissions controller codex native tabs @computer",
} satisfies SettingSearchEntry;

export const SETTINGS_SEARCH_ENTRIES: readonly SettingSearchEntry[] = [
  {
    id: "customer-profiles",
    section: "connections",
    title: "Customer profiles",
    keywords: "organization organisation company customer switch machines exclude local projects",
  },
  {
    id: "zoom",
    section: "general",
    title: "Zoom & Scale",
    keywords: "font size display accessibility",
  },
  {
    id: "desktop-icon",
    section: "general",
    title: "Desktop icon",
    desktop: true,
    keywords: "app icon tabs identity",
  },
  {
    id: "time-format",
    section: "general",
    title: "Time format",
    keywords: "timestamp hours clock",
  },
  {
    id: "diff-colors",
    section: "general",
    title: "Diff colors",
    keywords: "git additions deletions",
  },
  { id: "reasoning-effort-display", section: "general", title: "Reasoning effort display" },
  { id: "thread-details", section: "general", title: "Thread details" },
  {
    id: "subagent-placement",
    section: "general",
    title: "Open subagents and side chats in",
    keywords: "companion right panel split",
  },
  { id: "project-icons", section: "general", title: "Project icons", keywords: "favicon folders" },
  { id: "agents-sidebar", section: "general", title: "Agents sidebar", keywords: "thread list" },
  { id: "working-shelf", section: "general", title: "Working shelf" },
  {
    id: "agent-command-output",
    section: "general",
    title: "Agent command output",
    keywords: "terminal dock",
  },
  { id: "language", section: "general", title: "Language", keywords: "locale translation" },
  { id: "html-preview-width", section: "general", title: "HTML preview width" },
  { id: "render-math", section: "general", title: "Render math", keywords: "latex katex" },
  { id: "code-ai-provider", section: "general", title: "Code tool AI provider" },
  { id: "assistant-output", section: "general", title: "Assistant output" },
  { id: "always-create-tasks", section: "general", title: "Always create tasks" },
  { id: "text-generation-model", section: "general", title: "Text generation model" },
  { id: "fallback-model", section: "general", title: "Fallback model" },
  { id: "thread-title-instructions", section: "general", title: "Thread title instructions" },
  {
    id: "diff-line-wrapping",
    section: "general",
    title: "Diff line wrapping",
    keywords: "changes code wrap",
  },
  { id: "colorize-permissions", section: "general", title: "Colorize permissions" },
  { id: "hide-tagged-threads", section: "general", title: "Hide tagged threads" },
  { id: "hidden-tags", section: "general", title: "Hidden tags" },
  {
    id: "new-threads",
    section: "general",
    title: "New threads",
    keywords: "default worktree checkout",
  },
  { id: "agent-cli", section: "general", title: "Agent CLI" },
  {
    id: "provider-accounts",
    section: "providers",
    title: "Accounts and agents",
    keywords:
      "ChatGPT account OpenAI Codex Claude subscription reconnect login sign in add provider ACP authentication edit account environment variables vault credential Antigravity Gemini Enterprise Vertex AI",
  },
  {
    id: "usage-providers",
    section: "providers",
    title: "CLIProxyAPI and HTTP quotas",
    keywords:
      "cli proxy api easycliproxyapi add hub connect usage limits pool subscription management key bearer token quota source",
  },
  { id: "archive-confirmation", section: "general", title: "Archive confirmation" },
  { id: "terminal-close-confirmation", section: "general", title: "Terminal close confirmation" },
  { id: "unpin-confirmation", section: "general", title: "Unpin confirmation" },
  { id: "delete-confirmation", section: "general", title: "Delete confirmation" },
  { id: "confirm-tab-close", section: "general", title: "Confirm tab close" },
  { id: "confirm-quit", section: "general", title: "Confirm before quitting" },
  { id: "resume-usage-limit", section: "general", title: "Resume after a usage limit" },
  {
    id: "snooze-presets",
    section: "general",
    title: "Snooze presets",
    keywords: "remind later task time duration",
  },
  { id: "snooze-limit-reset", section: "general", title: "Snooze until the limit resets" },
  { id: "continue-after-update", section: "general", title: "Carry on after Tabs updates" },
  { id: "keep-awake", section: "general", title: "Keep awake while agents work" },
  { id: "settle-on-merge", section: "general", title: "Mark done when merged" },
  { id: "keep-pr-active", section: "general", title: "Keep pull request threads active" },
  { id: "settle-when-quiet", section: "general", title: "Mark done when quiet" },
  {
    id: "enter-while-working",
    section: "general",
    title: "Enter while the agent is working",
    keywords: "steer queue send",
  },
  {
    id: "usage-analytics",
    section: "general",
    title: "Share basic usage analytics",
    keywords: "privacy telemetry posthog opt out tracking installation data collection",
  },
  { id: "durable-workflows", section: "general", title: "Durable workflows" },
  {
    id: "reload-code-oss",
    section: "general",
    title: "Reload Embedded Code OSS",
    keywords: "reset VS Code editor",
  },
  { id: "reload-browser-previews", section: "general", title: "Reload Embedded Browser Previews" },
  {
    id: "workspace-tour",
    section: "general",
    title: "Workspace Tour",
    keywords: "guide checklist onboarding",
  },
  { id: "first-run-wizard", section: "general", title: "First-Run Setup Wizard" },
  {
    id: "system-notifications",
    section: "notifications",
    title: "System notifications",
    keywords: "desktop alerts banners",
  },
  {
    id: "auto-dismiss",
    section: "notifications",
    title: "Auto-dismiss",
    keywords: "notification toast duration",
  },
  {
    id: "theme-collection",
    section: "themes",
    title: "Theme collection",
    keywords: "color light dark appearance",
  },
  {
    id: "typography",
    section: "themes",
    title: "Typography & Fonts",
    keywords: "font typeface text size",
  },
  {
    id: "toolbar-style",
    section: "themes",
    title: "Toolbar Style",
    keywords: "tool row project tabs layout",
  },
  {
    id: "panel-animations",
    section: "startup-animation",
    title: "Panel animations",
    keywords: "animation speed slide duration",
  },
  {
    id: "reduced-motion",
    section: "startup-animation",
    title: "Reduced motion",
    keywords: "disable animation accessibility faster",
  },
  { id: "slider-animations", section: "startup-animation", title: "Slider animations" },
  { id: "animated-slider-fill", section: "startup-animation", title: "Animated slider fill" },
  { id: "boring-sidebar", section: "labs", title: "Boring sidebar", keywords: "thread folders" },
  {
    id: "interface-study",
    section: "labs",
    title: "Interface study",
    keywords: "tabs chrome appearance",
  },
  {
    id: "agent-wallpapers",
    section: "labs",
    title: "Agent wallpapers",
    keywords: "chat background",
  },
  {
    id: "idle-project-browsers",
    section: "labs",
    title: "Rest idle project browsers",
    keywords: "sleep power memory",
  },
  {
    id: "voice-input",
    section: "labs",
    title: "Voice input",
    keywords: "speech dictation audio microphone",
  },
  {
    id: "dictation-language",
    section: "labs",
    title: "Dictation language",
    keywords: "speech voice",
    pane: "voice",
  },
  {
    id: "composer-microphone",
    section: "labs",
    title: "Microphone in the composer",
    pane: "voice",
  },
  { id: "microphone-test", section: "labs", title: "Test your microphone", pane: "voice" },
  {
    id: "custom-voice-words",
    section: "labs",
    title: "Custom words",
    keywords: "dictation vocabulary voice",
    pane: "voice",
  },
  { id: "suggest-next-prompt", section: "labs", title: "Suggest next prompt" },
  { id: "session-search", section: "labs", title: "Session search" },
  COMPUTER_USE_SETTING,
];

export function searchSettings(
  input: string,
  translate: (value: string) => string,
  desktop: boolean,
) {
  const query = input.trim().toLocaleLowerCase();
  if (!query) return [];
  const tokens = query.split(/\s+/);
  return SETTINGS_SEARCH_ENTRIES.flatMap((entry) => {
    if (entry.desktop && !desktop) return [];
    const title = translate(entry.title);
    const normalizedTitle = title.toLocaleLowerCase();
    const searchable =
      `${normalizedTitle} ${entry.title} ${entry.keywords ?? ""}`.toLocaleLowerCase();
    if (!tokens.every((token) => searchable.includes(token))) return [];
    const score =
      normalizedTitle === query
        ? 3
        : normalizedTitle.startsWith(query)
          ? 2
          : normalizedTitle.includes(query)
            ? 1
            : 0;
    return [{ entry, title, score }];
  }).sort((left, right) => right.score - left.score || left.title.localeCompare(right.title));
}

export function findSettingElement(root: HTMLElement, id: string) {
  return root.querySelector<HTMLElement>(`[data-setting-id="${CSS.escape(id)}"]`);
}
