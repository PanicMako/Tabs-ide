import { lazy, Suspense, useEffect, useState } from "react";
import { ImageIcon, MicIcon, PaletteIcon } from "lucide-react";
import { TabsExtensionIcon } from "../Icons";
import { useServerConfig } from "../../state/settings";
import { useSettingsLabsStore } from "../../stores/settingsLabsStore";
import { useTheme } from "../../hooks/useTheme";
import { useT } from "../../i18n/I18nProvider";
import { Button } from "../ui/button";
import { Switch } from "../ui/switch";
import { SimpleSelect } from "../ui/simple-select";
import { SegmentedControl } from "../ui/segmented-control";
import { SettingsSection, SettingsRow, SettingsSectionHeader } from "./SettingsLayout";
import { ComputerUseSettingsRow } from "./ComputerUseSettingsRow";
import { SettingsLoadingState } from "./SettingsLoadingState";
import { useSettings, useUpdateSettings } from "../../hooks/useSettings";
import { Select, SelectItem, SelectPopup, SelectTrigger } from "../ui/select";

const REST_OPTIONS = [
  { value: "0", label: "Off" },
  { value: "30", label: "30 min" },
  { value: "120", label: "2 hr" },
  { value: "480", label: "8 hr" },
  { value: "1440", label: "1 day" },
  { value: "10080", label: "1 week" },
] as const;
import {
  getInitialAgentWallpaper,
  getIsAgentWallpaperEnabled,
  AGENT_WALLPAPER_CHANGE_EVENT,
} from "../onboarding/wallpapers";
const ExtensionsSettings = lazy(() => import("./ExtensionsSettings"));
const WallpaperSettings = lazy(() => import("./WallpaperSettings"));
const VoiceSettings = lazy(() => import("./VoiceSettings"));
const AgentThemeSettings = lazy(() => import("./AgentThemeSettings"));

function FastWorktreeCheckoutRow() {
  const t = useT();
  const supported = useServerConfig()?.environment.capabilities.fastWorktreeCheckout === true;
  const enabled = useSettings((settings) => settings.fastWorktreeCheckout);
  const { updateSettings } = useUpdateSettings();
  if (!supported) return null;

  const title = t("Fast worktree checkout");
  return (
    <SettingsRow
      title={title}
      description={t(
        "Create worktrees from a cached checkout on supported Mac volumes. Tabs uses Git’s regular checkout when cloning is unavailable. Turning this off clears the cache.",
      )}
      control={
        <Switch
          aria-label={title}
          checked={enabled}
          onCheckedChange={(fastWorktreeCheckout) => void updateSettings({ fastWorktreeCheckout })}
        />
      }
    />
  );
}

function SidebarDensitySettings() {
  const t = useT();
  const enabled = useSettings((settings) => settings.boringSidebarEnabled);
  const multiline = useSettings((settings) => settings.boringSidebarMultilineRows);
  const { updateSettings } = useUpdateSettings();

  return (
    <>
      <SettingsRow
        searchId="boring-sidebar"
        title={t("Boring sidebar")}
        description={t(
          "Use compact rows in the project folder, with pinned threads above it and Snoozed and Wrapped below.",
        )}
        control={
          <Switch
            aria-label={t("Boring sidebar")}
            checked={enabled}
            onCheckedChange={(checked) => void updateSettings({ boringSidebarEnabled: checked })}
          />
        }
      />
      {enabled && (
        <SettingsRow
          title={t("Two-line folder rows")}
          description={t(
            "Show the branch, pull request, and agent below each thread title in the project folder.",
          )}
          control={
            <Switch
              aria-label={t("Two-line folder rows")}
              checked={multiline}
              onCheckedChange={(checked) =>
                void updateSettings({ boringSidebarMultilineRows: checked })
              }
            />
          }
        />
      )}
    </>
  );
}

export default function LabsSettings({
  revealPane,
}: {
  revealPane?: "wallpapers" | "extensions" | "voice" | "agent-theme" | undefined;
} = {}) {
  const t = useT();
  const capabilities = useServerConfig()?.environment.capabilities;
  const supportsAgentFeedback = capabilities?.agentFeedback === true;
  const supportsAutomaticFeedback = capabilities?.automaticAgentFeedback === true;
  const editorial = useSettingsLabsStore((state) => state.editorialSettings);
  const settingsOnly = useSettingsLabsStore((state) => state.editorialSettingsOnly);
  const setSettingsOnly = useSettingsLabsStore((state) => state.setEditorialSettingsOnly);
  const setEditorial = useSettingsLabsStore((state) => state.setEditorialSettings);
  const appearance = useSettingsLabsStore((state) => state.editorialAppearance);
  const setAppearance = useSettingsLabsStore((state) => state.setEditorialAppearance);
  const { resolvedTheme } = useTheme();
  const restAfterMinutes = useSettings((settings) => settings.browserRestAfterMinutes);
  // Show the closest choice if a value was saved by an earlier build.
  const restValue =
    restAfterMinutes > 0
      ? REST_OPTIONS.filter((option) => option.value !== "0").reduce((best, option) =>
          Math.abs(Number(option.value) - restAfterMinutes) <
          Math.abs(Number(best.value) - restAfterMinutes)
            ? option
            : best,
        ).value
      : "0";
  const { updateSettings } = useUpdateSettings();
  const [experiment, setExperiment] = useState<
    "wallpapers" | "extensions" | "voice" | "agent-theme" | null
  >(revealPane ?? null);
  const voiceInputEnabled = useSettings((settings) => settings.voiceInputEnabled);
  const sessionSearchEnabled = useSettings((settings) => settings.sessionSearchEnabled);
  const promptSuggestionsEnabled = useSettings((settings) => settings.promptSuggestionsEnabled);
  const agentFeedback = useSettings((settings) => settings.agentFeedback);
  const teammatesEnabled = useSettings((settings) => settings.teammatesEnabled);

  useEffect(() => {
    if (editorial && settingsOnly && appearance !== resolvedTheme) {
      setAppearance(resolvedTheme);
    }
  }, [editorial, settingsOnly, appearance, resolvedTheme, setAppearance]);

  const [isWallpaperEnabled, setIsWallpaperEnabled] = useState(() => getIsAgentWallpaperEnabled());
  const [activeWallpaper, setActiveWallpaper] = useState(() => getInitialAgentWallpaper());

  useEffect(() => {
    const handleUpdate = () => {
      setIsWallpaperEnabled(getIsAgentWallpaperEnabled());
      setActiveWallpaper(getInitialAgentWallpaper());
    };
    window.addEventListener(AGENT_WALLPAPER_CHANGE_EVENT, handleUpdate);
    window.addEventListener("storage", handleUpdate);
    return () => {
      window.removeEventListener(AGENT_WALLPAPER_CHANGE_EVENT, handleUpdate);
      window.removeEventListener("storage", handleUpdate);
    };
  }, []);

  if (experiment)
    return (
      <Suspense fallback={<SettingsLoadingState label={`Loading ${experiment}`} />}>
        {experiment === "wallpapers" ? (
          <WallpaperSettings onBack={() => setExperiment(null)} />
        ) : experiment === "voice" ? (
          <VoiceSettings onBack={() => setExperiment(null)} />
        ) : experiment === "agent-theme" ? (
          <AgentThemeSettings onBack={() => setExperiment(null)} />
        ) : (
          <ExtensionsSettings onBack={() => setExperiment(null)} />
        )}
      </Suspense>
    );
  return (
    <div className="space-y-8">
      <SettingsSectionHeader title="Labs" description="Try what comes next." />
      <SettingsSection title="Experiments">
        {supportsAgentFeedback && typeof window !== "undefined" && window.desktopBridge && (
          <SettingsRow
            title={t("Agent feedback")}
            description={t(
              supportsAutomaticFeedback
                ? "When I ask shows a report for approval. Automatic also sends the category and Tabs tool name when agents hit a problem. Conversation previews always need your approval."
                : "Let agents prepare reports about Tabs for your approval. You choose whether to send each report and include its conversation preview.",
            )}
            control={
              supportsAutomaticFeedback ? (
                <SimpleSelect
                  aria-label={t("Agent feedback")}
                  value={agentFeedback}
                  options={[
                    { value: "off", label: t("Off") },
                    { value: "on-request", label: t("When I ask") },
                    { value: "auto", label: t("Automatic") },
                  ]}
                  onValueChange={(mode) => {
                    if (mode === "off" || mode === "on-request" || mode === "auto") {
                      void updateSettings({ agentFeedback: mode });
                    }
                  }}
                />
              ) : (
                <Switch
                  aria-label={t("Agent feedback")}
                  checked={agentFeedback === "on-request"}
                  onCheckedChange={(enabled) =>
                    void updateSettings({ agentFeedback: enabled ? "on-request" : "off" })
                  }
                />
              )
            }
          />
        )}
        <SettingsRow
          searchId="interface-study"
          title="Interface study"
          description={
            settingsOnly
              ? "A separate appearance for Settings. Matches your workspace theme automatically."
              : "Try a new look across Tabs. Switch off to return to your theme."
          }
          control={
            <div className="flex items-center gap-3">
              {editorial &&
                (settingsOnly ? (
                  <span
                    data-slot="settings-study-theme-locked"
                    className="inline-flex items-center text-xs font-medium text-muted-foreground bg-muted/60 border border-border/60 rounded-small px-3 py-1 capitalize"
                  >
                    Matches theme ({resolvedTheme})
                  </span>
                ) : (
                  <SegmentedControl
                    size="sm"
                    itemRole="button"
                    value={appearance}
                    onValueChange={(val) => setAppearance(val as "dark" | "light")}
                    options={[
                      { value: "dark", label: "Dark" },
                      { value: "light", label: "Light" },
                    ]}
                    aria-label="Study appearance"
                  />
                ))}
              <Switch
                aria-label="Interface study"
                checked={editorial}
                onCheckedChange={setEditorial}
              />
            </div>
          }
        />
        {editorial && (
          <div
            data-slot="settings-study-scope"
            className="mx-3 mb-3 overflow-hidden rounded-surface border border-border/60 bg-muted/25"
          >
            <SettingsRow
              title="Settings page only"
              description="Keep this look in Settings. Your workspace keeps its saved theme and layout."
              control={
                <Switch
                  aria-label="Settings page only"
                  checked={settingsOnly}
                  onCheckedChange={(checked) => {
                    setSettingsOnly(checked);
                    if (checked && appearance !== resolvedTheme) {
                      setAppearance(resolvedTheme);
                    }
                  }}
                />
              }
            />
          </div>
        )}
      </SettingsSection>
      <SettingsSection title="Workspace experiments">
        <FastWorktreeCheckoutRow />
        <SidebarDensitySettings />
        <SettingsRow
          searchId="agent-wallpapers"
          title="Agent wallpapers"
          description="Anime backgrounds behind your agent chats, with print styles (ASCII, dither, braille and more), light and dark readability, and per-thread overrides."
          status={
            isWallpaperEnabled ? (
              <span className="inline-flex items-center gap-1 rounded-small border border-border bg-muted px-2 py-0.5 text-[10px] font-medium text-foreground">
                Enabled
              </span>
            ) : (
              <span className="inline-flex items-center gap-1 rounded-small bg-muted px-2 py-0.5 text-[10px] font-medium text-muted-foreground border border-border/50">
                Disabled
              </span>
            )
          }
          control={
            <div className="flex items-center gap-3">
              {isWallpaperEnabled && activeWallpaper && (
                <div
                  className="relative h-7 w-12 overflow-hidden rounded-control border border-border shadow-xs shrink-0 hidden sm:block"
                  title={`Active: ${activeWallpaper.label}`}
                >
                  <img
                    src={activeWallpaper.url}
                    alt={activeWallpaper.label}
                    className="size-full object-cover"
                  />
                </div>
              )}
              <Button
                variant="outline"
                size="sm"
                onClick={() => setExperiment("wallpapers")}
                className="gap-2 cursor-pointer"
              >
                <ImageIcon className="size-3.5" />
                <span>Explore wallpapers</span>
              </Button>
            </div>
          }
        />
        <SettingsRow
          searchId="idle-project-browsers"
          title="Rest idle project browsers"
          description="Projects you have not looked at for a while give back their browser's memory, from half an hour up to a week. The page returns to where it was when you switch back. Popped-out, recording and agent-controlled pages are never rested."
          control={
            <Select
              value={restValue}
              onValueChange={(value) => {
                if (value !== null) void updateSettings({ browserRestAfterMinutes: Number(value) });
              }}
            >
              <SelectTrigger
                size="sm"
                aria-label="Rest idle project browsers after"
                className="min-w-28"
              >
                {REST_OPTIONS.find((option) => option.value === restValue)?.label ?? "Off"}
              </SelectTrigger>
              <SelectPopup align="end">
                {REST_OPTIONS.map((option) => (
                  <SelectItem key={option.value} value={option.value}>
                    {option.value === "0" ? "Off" : `After ${option.label}`}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          }
        />
        <SettingsRow
          searchId="voice-input"
          title="Voice input"
          description="Dictate into the composer. Choose a local model, a connected machine, or a cloud provider in Voice settings."
          control={
            <div className="flex items-center gap-3">
              <Button variant="outline" size="sm" onClick={() => setExperiment("voice")}>
                <MicIcon className="size-3.5 mr-2" />
                Voice settings
              </Button>
              <Switch
                aria-label="Voice input"
                checked={voiceInputEnabled}
                onCheckedChange={(checked) => void updateSettings({ voiceInputEnabled: checked })}
              />
            </div>
          }
        />
        <SettingsRow
          searchId="suggest-next-prompt"
          title="Suggest next prompt"
          description="Show a predicted follow-up in the empty composer after a Claude or Codex turn. Press Tab to use it or Escape to dismiss it. Each suggestion uses an extra cached request. Requires Codex 0.165 or later. Claude applies changes when its session restarts."
          control={
            <Switch
              aria-label="Suggest next prompt"
              checked={promptSuggestionsEnabled}
              onCheckedChange={(checked) =>
                void updateSettings({ promptSuggestionsEnabled: checked })
              }
            />
          }
        />
        <SettingsRow
          searchId="session-search"
          title="Session search"
          description="Search past Claude Code, Codex, Gemini and OpenCode sessions on this machine from the command palette or Quick Actions. The index is built in the background the first time you open it."
          control={
            <Switch
              aria-label="Session search"
              checked={sessionSearchEnabled}
              onCheckedChange={(checked) => void updateSettings({ sessionSearchEnabled: checked })}
            />
          }
        />
        <SettingsRow
          title="Teammates: Notch, your AI teammate"
          description="Long-lived AI teammates you can name and talk to. They hand code work to normal threads, track it, and suggest what to do next. Manage them in Settings, Teammates."
          control={
            <Switch
              aria-label="Teammates"
              checked={teammatesEnabled}
              onCheckedChange={(checked) => void updateSettings({ teammatesEnabled: checked })}
            />
          }
        />
        <ComputerUseSettingsRow />
        <SettingsRow
          title="Agent theme"
          description="Let an agent restyle Tabs with its theme tool, or set colors and CSS yourself. It applies live on top of your theme."
          control={
            <Button variant="outline" size="sm" onClick={() => setExperiment("agent-theme")}>
              <PaletteIcon className="size-3.5 mr-2" />
              Open agent theme
            </Button>
          }
        />
        <SettingsRow
          title="Extensions & Exchange"
          description="Explore extensions, tool views, and profiles."
          control={
            <Button variant="outline" size="sm" onClick={() => setExperiment("extensions")}>
              <TabsExtensionIcon className="size-3.5 mr-2" />
              Explore extensions
            </Button>
          }
        />
      </SettingsSection>
    </div>
  );
}
