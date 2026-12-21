import { useNavigate } from "@tanstack/react-router";
import { useEffect, useMemo, useState, useCallback } from "react";
import { nativeLanguageName, SYSTEM_LANGUAGE } from "@tabs/client-runtime/locales";
import { LoaderCircleIcon, RotateCcwIcon } from "lucide-react";
import {
  DEFAULT_DESKTOP_ICON_THEME,
  DEFAULT_UNIFIED_SETTINGS,
  type HtmlPreviewWidth,
} from "@tabs/contracts/settings";
import type { AiProvider, ServerProvider } from "@tabs/contracts";
import { createModelSelection } from "@tabs/shared/model";
import { useDebouncedSettingField, useSettings, useUpdateSettings } from "../../hooks/useSettings";
import { useConfirm } from "../../hooks/useConfirm";
import { useTheme } from "../../hooks/useTheme";
import { useT } from "../../i18n/I18nProvider";
import { SUPPORTED_LOCALES } from "../../i18n/locales";
import { useGuidedTourStore } from "../../stores/guidedTourStore";
import { useResetOnboarding } from "../../onboarding/firstRun";
import { useZoomFactor } from "../../state/zoom";
import { useWorkspaceActiveProjectId } from "../../state/workspaceShell";
import { useWorkspaceAppearanceStore } from "../../stores/workspaceAppearanceStore";
import { useServerConfig } from "../../state/settings";
import { policyForLockedSetting } from "~/state/managedPolicy";
import { isElectron } from "../../env";
import { Textarea } from "../ui/textarea";
import { Button } from "../ui/button";
import DataRecoverySettings from "./DataRecoverySettings";
import { EnvironmentTriageButton } from "./EnvironmentTriageButton";
import { ZoomRuler } from "./ZoomRuler";
import { InterfaceMotionSettings } from "./InterfaceMotionSettings";
import { Switch } from "../ui/switch";
import { SegmentedControl } from "../ui/segmented-control";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { ThreadFlowSettings } from "./ThreadFlowSettings";
import { UsageAnalyticsSettings } from "./UsageAnalyticsSettings";
import { NewWorkSettings } from "./NewWorkSettings";
import { SnapShotSettings } from "./SnapShotSettings";
import { ComposerFormattingSettings } from "./ComposerFormattingSettings";
import { openWorkflows } from "../workflows/workflowsStore";
import { toastManager } from "../ui/toast";
import { SettingsProviderModelPicker } from "../chat/SettingsProviderModelPicker";
import { WorkspaceDetailsMenu } from "../chat/WorkspaceDetailsMenu";
import { TraitsPicker } from "../chat/TraitsPicker";
import {
  getCustomModelOptionsByInstance,
  resolveAppModelSelectionState,
} from "../../modelSelection";
import { useTextGenerationTargets } from "../../textGenerators";
import {
  applyProviderInstanceSettings,
  deriveProviderInstanceEntries,
  sortProviderInstanceEntries,
} from "../../providerInstances";
import {
  SettingResetButton,
  SettingsHeaderPortal,
  SettingsRow,
  SettingsSection,
  SettingsSectionHeader,
} from "./SettingsLayout";
import {
  getOsNotificationsEnabled,
  requestOsNotificationPermission,
  setOsNotificationsEnabled,
} from "../../stores/notificationStore";

const HTML_PREVIEW_WIDTH_LABELS: Record<HtmlPreviewWidth, string> = {
  chat: "Match chat",
  wide: "Wide",
  full: "Full width",
};

const DESKTOP_ICON_OPTIONS = [
  {
    value: "system",
    label: "System",
    description: "Follows your OS appearance.",
  },
  {
    value: "dark",
    label: "Dark",
    description: "Uses the dark background icon.",
  },
  {
    value: "light",
    label: "Light",
    description: "Uses the white icon variant.",
  },
  {
    value: "signature",
    label: "Custom",
    description: "Choose from all logo treatments in Themes.",
  },
] as const;

const TIMESTAMP_FORMAT_LABELS = {
  locale: "System",
  "12-hour": "12h",
  "24-hour": "24h",
} as const;

const AI_PROVIDER_LABELS: Record<AiProvider, string> = {
  tabs: "Tabs Agent",
  copilot: "GitHub Copilot",
};

const EMPTY_SERVER_PROVIDERS: ReadonlyArray<ServerProvider> = [];

function OsNotificationsToggle() {
  const [enabled, setEnabled] = useState(() => getOsNotificationsEnabled());
  const [isRequestingPermission, setIsRequestingPermission] = useState(false);
  const [permissionState, setPermissionState] = useState<NotificationPermission | "unsupported">(
    () => (typeof Notification === "undefined" ? "unsupported" : Notification.permission),
  );

  const handleToggle = useCallback(
    async (checked: boolean) => {
      if (!checked) {
        setOsNotificationsEnabled(false);
        setEnabled(false);
        return;
      }
      if (permissionState === "unsupported") return;
      if (permissionState === "denied") {
        toastManager.add({
          type: "warning",
          title: "Notifications blocked",
          description:
            "System notifications are blocked in your OS settings. Enable them for Tabs in your browser/system notification preferences.",
        });
        return;
      }
      setIsRequestingPermission(true);
      try {
        const granted = await requestOsNotificationPermission();
        const next = Notification.permission as NotificationPermission;
        setPermissionState(next);
        setEnabled(granted);
      } catch (error) {
        toastManager.add({
          type: "error",
          title: "Could not request notification permission",
          description: error instanceof Error ? error.message : "Try again in system settings.",
        });
      } finally {
        setIsRequestingPermission(false);
      }
    },
    [permissionState],
  );

  if (permissionState === "unsupported") {
    return <span className="text-xs text-muted-foreground">Not supported in this environment</span>;
  }

  return (
    <div className="flex items-center gap-2">
      {permissionState === "denied" && (
        <span className="text-[11px] text-warning">Blocked by OS</span>
      )}
      <Switch
        checked={enabled && permissionState === "granted"}
        onCheckedChange={handleToggle}
        aria-label="Enable system notifications"
        disabled={permissionState === "denied" || isRequestingPermission}
        aria-busy={isRequestingPermission}
      />
      {isRequestingPermission ? (
        <span className="flex items-center gap-1 text-[11px] text-muted-foreground" role="status">
          <LoaderCircleIcon className="size-3 animate-spin" aria-hidden="true" />
          Waiting for permission…
        </span>
      ) : null}
    </div>
  );
}

export function GeneralSettings() {
  const t = useT();
  const resetOnboarding = useResetOnboarding();
  const navigate = useNavigate();
  const { confirm, confirmDialog } = useConfirm();
  const { setTheme } = useTheme();
  const settings = useSettings();
  const { updateSettings } = useUpdateSettings();
  const languageValue =
    settings.language === SYSTEM_LANGUAGE ||
    (SUPPORTED_LOCALES as ReadonlyArray<string>).includes(settings.language)
      ? settings.language
      : SYSTEM_LANGUAGE;
  const [zoomFactor, updateZoom] = useZoomFactor();
  const activeProjectId = useWorkspaceActiveProjectId();
  const [isReloadingCode, setIsReloadingCode] = useState(false);
  const [isReloadingBrowser, setIsReloadingBrowser] = useState(false);
  const [hiddenTagsInput, setHiddenTagsInput] = useState("");
  useEffect(() => {
    setHiddenTagsInput(settings.hiddenThreadTags.join("\n"));
  }, [settings.hiddenThreadTags]);
  const serverConfig = useServerConfig();
  const streamingPolicy = policyForLockedSetting(
    serverConfig?.managedPolicy,
    "responseStreamingMode",
  );
  const workspaceModePolicy = policyForLockedSetting(
    serverConfig?.managedPolicy,
    "defaultThreadEnvMode",
  );
  const showProjectTabIcons = useWorkspaceAppearanceStore((s) => s.showProjectTabIcons);
  const agentsSidebarMode = useWorkspaceAppearanceStore((s) => s.agentsSidebarMode);
  const setAgentsSidebarMode = useWorkspaceAppearanceStore((s) => s.setAgentsSidebarMode);
  const setShowProjectTabIcons = useWorkspaceAppearanceStore((s) => s.setShowProjectTabIcons);
  const agentCommandLocation = useWorkspaceAppearanceStore((s) => s.agentCommandLocation);
  const setAgentCommandLocation = useWorkspaceAppearanceStore((s) => s.setAgentCommandLocation);

  const [confirmBeforeQuit, setConfirmBeforeQuit] = useState(true);
  const [quitKeyMode, setQuitKeyMode] = useState<"dialog" | "hold" | "double-click">("dialog");
  useEffect(() => {
    let cancelled = false;
    void window.desktopBridge?.getConfirmBeforeQuit?.().then((value) => {
      if (!cancelled && typeof value === "boolean") setConfirmBeforeQuit(value);
    });
    void window.desktopBridge?.getQuitKeyMode?.().then((value) => {
      if (!cancelled && value) setQuitKeyMode(value);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const serverProviders = serverConfig?.providers ?? EMPTY_SERVER_PROVIDERS;

  const titleInstructions = useDebouncedSettingField({
    value: settings.threadTitleInstructions,
    onPersist: (value) => updateSettings({ threadTitleInstructions: value.trim() }),
  });
  const textGenerationModelSelection = useMemo(
    () => resolveAppModelSelectionState(settings, serverProviders),
    [settings, serverProviders],
  );
  const textGenInstanceId = textGenerationModelSelection.instanceId;
  const textGenModel = textGenerationModelSelection.model;
  const textGenModelOptions = textGenerationModelSelection.options;

  const textGenerationTargets = useTextGenerationTargets({
    settings,
    providers: serverProviders,
    selections: [textGenerationModelSelection],
  });
  const gitModelInstanceEntries = textGenerationTargets.entries;
  const textGenInstanceEntry = useMemo(
    () => gitModelInstanceEntries.find((entry) => entry.instanceId === textGenInstanceId),
    [gitModelInstanceEntries, textGenInstanceId],
  );
  const textGenProvider = textGenInstanceEntry?.driverKind ?? "codex";
  const fallbackSelection = settings.fallbackModelSelection;
  const fallbackEntry = gitModelInstanceEntries.find(
    (entry) => entry.instanceId === fallbackSelection?.instanceId,
  );
  const gitModelOptionsByInstance = useMemo(
    () =>
      getCustomModelOptionsByInstance(
        settings,
        textGenerationTargets.providers,
        textGenInstanceId,
        textGenModel,
      ),
    [settings, textGenerationTargets.providers, textGenInstanceId, textGenModel],
  );

  return (
    <div className="settings-general space-y-6">
      <SettingsSectionHeader
        title={t("General")}
        description={t(
          "Customize appearance, assistant behavior, display settings, and workspace preferences.",
        )}
        actions={
          <SettingsHeaderPortal>
            <Button
              size="xs"
              variant="outline"
              className="no-drag cursor-pointer"
              onClick={async () => {
                const confirmed = await confirm(
                  streamingPolicy || workspaceModePolicy
                    ? t(
                        "Restore default settings?\n\nManaged settings will keep their current values.",
                      )
                    : t(
                        "Restore default settings?\n\nThis will reset: Theme, Time format, Diff wrapping, Reasoning effort display, Assistant output, New threads, and Confirmations.",
                      ),
                );
                if (confirmed) {
                  setTheme("system");
                  updateSettings({
                    aiProvider: DEFAULT_UNIFIED_SETTINGS.aiProvider,
                    timestampFormat: DEFAULT_UNIFIED_SETTINGS.timestampFormat,
                    mathRenderingEnabled: DEFAULT_UNIFIED_SETTINGS.mathRenderingEnabled,
                    diffWordWrap: DEFAULT_UNIFIED_SETTINGS.diffWordWrap,
                    effortDisplay: DEFAULT_UNIFIED_SETTINGS.effortDisplay,
                    ...(streamingPolicy
                      ? {}
                      : {
                          enableAssistantStreaming:
                            DEFAULT_UNIFIED_SETTINGS.enableAssistantStreaming,
                          responseStreamingMode: DEFAULT_UNIFIED_SETTINGS.responseStreamingMode,
                        }),
                    ...(workspaceModePolicy
                      ? {}
                      : { defaultThreadEnvMode: DEFAULT_UNIFIED_SETTINGS.defaultThreadEnvMode }),
                    fallbackModelSelection: null,
                    confirmThreadArchive: DEFAULT_UNIFIED_SETTINGS.confirmThreadArchive,
                    confirmTerminalClose: DEFAULT_UNIFIED_SETTINGS.confirmTerminalClose,
                    confirmThreadUnpin: DEFAULT_UNIFIED_SETTINGS.confirmThreadUnpin,
                    confirmThreadDelete: DEFAULT_UNIFIED_SETTINGS.confirmThreadDelete,
                    confirmTabClose: DEFAULT_UNIFIED_SETTINGS.confirmTabClose,
                  });
                }
              }}
            >
              <RotateCcwIcon className="size-3.5 mr-1" />
              {t("Restore defaults")}
            </Button>
          </SettingsHeaderPortal>
        }
      />

      {/* Group 1: Appearance & Interface */}
      <SettingsSection title={t("Appearance & Interface")}>
        <SettingsRow
          searchId="zoom"
          title="Zoom & Scale"
          description="Drag the ruler or choose a percentage. Click the value to reset."
          resetAction={
            zoomFactor !== 1.0 ? (
              <SettingResetButton label="zoom" onClick={() => updateZoom(1.0)} />
            ) : null
          }
          control={<ZoomRuler value={zoomFactor} onValueChange={updateZoom} />}
        />

        {isElectron ? (
          <SettingsRow
            searchId="desktop-icon"
            title="Desktop icon"
            description="Choose a quick appearance. Find all five custom treatments in Themes."
            resetAction={
              settings.desktopIconTheme !== DEFAULT_DESKTOP_ICON_THEME ? (
                <SettingResetButton
                  label="desktop icon"
                  onClick={() =>
                    updateSettings({
                      desktopIconTheme: DEFAULT_DESKTOP_ICON_THEME,
                    })
                  }
                />
              ) : null
            }
            control={
              <SegmentedControl
                orbitKind="spotlight"
                value={
                  ["system", "dark", "light"].includes(settings.desktopIconTheme)
                    ? settings.desktopIconTheme
                    : "signature"
                }
                onValueChange={(val) => {
                  if (val !== "dark" && val !== "light" && val !== "system" && val !== "signature")
                    return;
                  updateSettings({
                    desktopIconTheme: val,
                  });
                }}
                options={DESKTOP_ICON_OPTIONS}
                aria-label="Desktop icon theme"
              />
            }
          />
        ) : null}

        <SettingsRow
          searchId="time-format"
          title={t("Time format")}
          description={t("System default follows your browser or OS clock preference.")}
          resetAction={
            settings.timestampFormat !== DEFAULT_UNIFIED_SETTINGS.timestampFormat ? (
              <SettingResetButton
                label={t("time format")}
                onClick={() =>
                  updateSettings({
                    timestampFormat: DEFAULT_UNIFIED_SETTINGS.timestampFormat,
                  })
                }
              />
            ) : null
          }
          control={
            <SegmentedControl
              orbitKind="spotlight"
              value={settings.timestampFormat}
              onValueChange={(fmt) => updateSettings({ timestampFormat: fmt })}
              options={(["locale", "12-hour", "24-hour"] as const).map((fmt) => ({
                value: fmt,
                label: t(TIMESTAMP_FORMAT_LABELS[fmt]),
                ariaLabel: t("Time format: {format}", {
                  format: t(TIMESTAMP_FORMAT_LABELS[fmt]),
                }),
              }))}
              aria-label={t("Time format")}
            />
          }
        />

        <SettingsRow
          searchId="diff-colors"
          title="Diff colors"
          description="Choose colors for additions and deletions across Git, pull requests, and file comparisons."
          resetAction={
            settings.diffColorScheme !== DEFAULT_UNIFIED_SETTINGS.diffColorScheme ? (
              <SettingResetButton
                label="diff colors"
                onClick={() =>
                  updateSettings({
                    diffColorScheme: DEFAULT_UNIFIED_SETTINGS.diffColorScheme,
                  })
                }
              />
            ) : null
          }
          control={
            <SegmentedControl
              value={settings.diffColorScheme}
              onValueChange={(val) => {
                if (val === "red-green" || val === "blue-orange") {
                  updateSettings({ diffColorScheme: val });
                }
              }}
              options={[
                {
                  value: "red-green",
                  label: (
                    <span className="flex items-center gap-1.5">
                      <span className="flex shrink-0 gap-1" aria-hidden="true">
                        <span className="size-2 rounded-full bg-emerald-500" />
                        <span className="size-2 rounded-full bg-red-500" />
                      </span>
                      <span>Red & green</span>
                    </span>
                  ),
                  ariaLabel: "Diff colors: Red and green (default)",
                },
                {
                  value: "blue-orange",
                  label: (
                    <span className="flex items-center gap-1.5">
                      <span className="flex shrink-0 gap-1" aria-hidden="true">
                        <span className="size-2 rounded-full bg-blue-500" />
                        <span className="size-2 rounded-full bg-orange-500" />
                      </span>
                      <span>Blue & orange</span>
                    </span>
                  ),
                  ariaLabel: "Diff colors: Blue and orange",
                },
              ]}
              aria-label="Diff colors"
            />
          }
        />

        <InterfaceMotionSettings />
        <SettingsRow
          searchId="reasoning-effort-display"
          title="Reasoning effort display"
          description="Show the selected reasoning level next to the model as a name or as bars."
          resetAction={
            settings.effortDisplay !== DEFAULT_UNIFIED_SETTINGS.effortDisplay ? (
              <SettingResetButton
                label="reasoning effort display"
                onClick={() =>
                  updateSettings({ effortDisplay: DEFAULT_UNIFIED_SETTINGS.effortDisplay })
                }
              />
            ) : null
          }
          control={
            <Select
              value={settings.effortDisplay}
              onValueChange={(value) => {
                if (value === "label" || value === "bars") updateSettings({ effortDisplay: value });
              }}
            >
              <SelectTrigger className="w-full sm:w-44" aria-label="Reasoning effort display">
                <SelectValue>{settings.effortDisplay === "bars" ? "Bars" : "Word"}</SelectValue>
              </SelectTrigger>
              <SelectPopup align="end" alignItemWithTrigger={false}>
                <SelectItem value="label">Word</SelectItem>
                <SelectItem value="bars">Bars</SelectItem>
              </SelectPopup>
            </Select>
          }
        />
        <SettingsRow
          searchId="thread-details"
          title={t("Thread details")}
          description={t("Choose what appears in the thread's workspace card.")}
          control={<WorkspaceDetailsMenu inSettings />}
        />
        <SettingsRow
          searchId="subagent-placement"
          title="Open subagents and side chats in"
          description="Hold Command or Control, or middle-click a conversation, to use the other location."
          resetAction={
            settings.sideThreadOpenTarget !== DEFAULT_UNIFIED_SETTINGS.sideThreadOpenTarget ? (
              <SettingResetButton
                label="where subagents and side chats open"
                onClick={() =>
                  updateSettings({
                    sideThreadOpenTarget: DEFAULT_UNIFIED_SETTINGS.sideThreadOpenTarget,
                  })
                }
              />
            ) : null
          }
          control={
            <Select
              value={settings.sideThreadOpenTarget}
              onValueChange={(value) => {
                if (value === "panel" || value === "main")
                  updateSettings({ sideThreadOpenTarget: value });
              }}
            >
              <SelectTrigger
                className="w-full sm:w-44"
                aria-label="Open subagents and side chats in"
              >
                <SelectValue>
                  {settings.sideThreadOpenTarget === "panel" ? "Side panel" : "Main view"}
                </SelectValue>
              </SelectTrigger>
              <SelectPopup align="end" alignItemWithTrigger={false}>
                <SelectItem value="panel">Side panel</SelectItem>
                <SelectItem value="main">Main view</SelectItem>
              </SelectPopup>
            </Select>
          }
        />
        <SettingsRow
          searchId="project-icons"
          title="Project icons"
          description="Show project icons beside project names in tabs, Agents, and project lists. Set individual project preferences in Workspace settings."
          control={
            <Switch
              checked={showProjectTabIcons}
              onCheckedChange={setShowProjectTabIcons}
              aria-label="Toggle project icons for all projects by default"
            />
          }
        />
        <SettingsRow
          searchId="agents-sidebar"
          title="Agents sidebar"
          description="Docked sits beside the chat and collapses to a slim rail. Overlay hides it completely and slides it over the chat when you move the pointer to the left edge."
          control={
            <SegmentedControl
              value={agentsSidebarMode}
              onValueChange={(val) => {
                if (val === "docked" || val === "overlay") setAgentsSidebarMode(val);
              }}
              options={[
                { value: "docked", label: "Docked" },
                { value: "overlay", label: "Overlay" },
              ]}
              aria-label="Agents sidebar"
            />
          }
        />
        <SettingsRow
          searchId="working-shelf"
          title={t("Working shelf")}
          description={t("Group running and monitoring conversations in the Agents sidebar.")}
          resetAction={
            settings.sidebarWorkingShelfEnabled !==
            DEFAULT_UNIFIED_SETTINGS.sidebarWorkingShelfEnabled ? (
              <SettingResetButton
                label={t("Working shelf")}
                onClick={() =>
                  updateSettings({
                    sidebarWorkingShelfEnabled: DEFAULT_UNIFIED_SETTINGS.sidebarWorkingShelfEnabled,
                  })
                }
              />
            ) : null
          }
          control={
            <Switch
              checked={settings.sidebarWorkingShelfEnabled}
              onCheckedChange={(checked) => updateSettings({ sidebarWorkingShelfEnabled: checked })}
              aria-label={t("Working shelf")}
            />
          }
        />
        <SettingsRow
          searchId="agent-command-output"
          title={t("Agent command output")}
          description={t("Choose where to view commands and output from agent conversations.")}
          control={
            <Select
              value={agentCommandLocation}
              onValueChange={(value) => {
                if (value === "both" || value === "dock" || value === "agents")
                  setAgentCommandLocation(value);
              }}
            >
              <SelectTrigger className="w-full sm:w-44" aria-label={t("Agent command output")}>
                <SelectValue>
                  {agentCommandLocation === "dock"
                    ? t("Dock")
                    : agentCommandLocation === "agents"
                      ? t("Agents side panel")
                      : t("Both")}
                </SelectValue>
              </SelectTrigger>
              <SelectPopup align="end">
                <SelectItem value="both">{t("Both")}</SelectItem>
                <SelectItem value="dock">{t("Dock")}</SelectItem>
                <SelectItem value="agents">{t("Agents side panel")}</SelectItem>
              </SelectPopup>
            </Select>
          }
        />
        <SettingsRow
          searchId="language"
          title={t("Language")}
          description={t("System default follows your browser or OS language.")}
          resetAction={
            settings.language !== DEFAULT_UNIFIED_SETTINGS.language ? (
              <SettingResetButton
                label={t("language")}
                onClick={() =>
                  updateSettings({
                    language: DEFAULT_UNIFIED_SETTINGS.language,
                  })
                }
              />
            ) : null
          }
          control={
            <Select
              value={languageValue}
              onValueChange={(value) => {
                if (value) {
                  updateSettings({ language: value });
                }
              }}
            >
              <SelectTrigger className="w-full sm:w-44" aria-label={t("Language")}>
                <SelectValue>
                  {languageValue === SYSTEM_LANGUAGE
                    ? t(TIMESTAMP_FORMAT_LABELS.locale)
                    : nativeLanguageName(languageValue)}
                </SelectValue>
              </SelectTrigger>
              <SelectPopup align="end" alignItemWithTrigger={false}>
                <SelectItem hideIndicator value={SYSTEM_LANGUAGE}>
                  {t(TIMESTAMP_FORMAT_LABELS.locale)}
                </SelectItem>
                {SUPPORTED_LOCALES.map((locale) => (
                  <SelectItem hideIndicator key={locale} value={locale}>
                    {nativeLanguageName(locale)}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          }
        />
        <SettingsRow
          searchId="html-preview-width"
          title={t("HTML preview width")}
          description={t("Choose how much of the conversation pane inline HTML previews can use.")}
          resetAction={
            settings.htmlPreviewWidth !== DEFAULT_UNIFIED_SETTINGS.htmlPreviewWidth ? (
              <SettingResetButton
                label={t("HTML preview width")}
                onClick={() =>
                  updateSettings({ htmlPreviewWidth: DEFAULT_UNIFIED_SETTINGS.htmlPreviewWidth })
                }
              />
            ) : null
          }
          control={
            <Select<HtmlPreviewWidth>
              value={settings.htmlPreviewWidth}
              onValueChange={(value) => value && updateSettings({ htmlPreviewWidth: value })}
            >
              <SelectTrigger className="w-full sm:w-44" aria-label={t("HTML preview width")}>
                <SelectValue>{t(HTML_PREVIEW_WIDTH_LABELS[settings.htmlPreviewWidth])}</SelectValue>
              </SelectTrigger>
              <SelectPopup align="end" alignItemWithTrigger={false}>
                {Object.entries(HTML_PREVIEW_WIDTH_LABELS).map(([value, label]) => (
                  <SelectItem key={value} value={value}>
                    {t(label)}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          }
        />
        <SettingsRow
          searchId="render-math"
          title="Render math"
          description="Typeset inline formulas, display equations, and fenced math blocks in chat messages."
          control={
            <Switch
              aria-label="Render math"
              checked={settings.mathRenderingEnabled}
              onCheckedChange={(checked) => updateSettings({ mathRenderingEnabled: checked })}
            />
          }
        />
      </SettingsSection>

      {/* Group 2: Assistant & Code Generation */}
      <SettingsSection title="Assistant & Code Generation">
        <SettingsRow
          searchId="code-ai-provider"
          title="Code tool AI provider"
          description="Choose the AI assistant used within the embedded Code editor (Tabs Agent built-in side chat vs GitHub Copilot native chat). The standalone Agents tab always runs the Tabs agent."
          resetAction={
            settings.aiProvider !== DEFAULT_UNIFIED_SETTINGS.aiProvider ? (
              <SettingResetButton
                label="code tool AI provider"
                onClick={() =>
                  updateSettings({
                    aiProvider: DEFAULT_UNIFIED_SETTINGS.aiProvider,
                  })
                }
              />
            ) : null
          }
          control={
            <SegmentedControl
              value={settings.aiProvider}
              onValueChange={(provider) => updateSettings({ aiProvider: provider })}
              options={(["tabs", "copilot"] as const).map((provider) => ({
                value: provider,
                label: AI_PROVIDER_LABELS[provider],
                ariaLabel: `AI Provider: ${AI_PROVIDER_LABELS[provider]}`,
              }))}
              aria-label="Code tool AI provider"
            />
          }
        />

        <SettingsRow
          searchId="assistant-output"
          title="Assistant output"
          managedPolicy={streamingPolicy}
          description="Show the first response text immediately. Turn off to wait for the complete response."
          resetAction={
            settings.responseStreamingMode !== DEFAULT_UNIFIED_SETTINGS.responseStreamingMode ? (
              <SettingResetButton
                label="assistant output"
                onClick={() =>
                  updateSettings({
                    enableAssistantStreaming: DEFAULT_UNIFIED_SETTINGS.enableAssistantStreaming,
                    responseStreamingMode: DEFAULT_UNIFIED_SETTINGS.responseStreamingMode,
                  })
                }
              />
            ) : null
          }
          control={
            <Switch
              disabled={Boolean(streamingPolicy)}
              checked={settings.responseStreamingMode === "token"}
              onCheckedChange={(checked) =>
                updateSettings({
                  enableAssistantStreaming: Boolean(checked),
                  responseStreamingMode: checked ? "token" : "turn",
                })
              }
              aria-label="Stream assistant messages"
            />
          }
        />

        <SettingsRow
          searchId="always-create-tasks"
          title="Always create tasks"
          description="Synthesize task progress for providers that do not emit native task events."
          resetAction={
            settings.alwaysCreateTasks !== DEFAULT_UNIFIED_SETTINGS.alwaysCreateTasks ? (
              <SettingResetButton
                label="always create tasks"
                onClick={() =>
                  updateSettings({
                    alwaysCreateTasks: DEFAULT_UNIFIED_SETTINGS.alwaysCreateTasks,
                  })
                }
              />
            ) : null
          }
          control={
            <Switch
              checked={settings.alwaysCreateTasks}
              onCheckedChange={(checked) =>
                updateSettings({
                  alwaysCreateTasks: Boolean(checked),
                })
              }
              aria-label="Always create tasks"
            />
          }
        />

        <SettingsRow
          searchId="text-generation-model"
          title="Text generation model"
          description="Configure the model used for text generation (commit messages, PR content etc.)"
          resetAction={
            JSON.stringify(settings.textGenerationModelSelection ?? null) !==
            JSON.stringify(DEFAULT_UNIFIED_SETTINGS.textGenerationModelSelection ?? null) ? (
              <SettingResetButton
                label="text generation model"
                onClick={() => {
                  updateSettings({
                    textGenerationModelSelection:
                      DEFAULT_UNIFIED_SETTINGS.textGenerationModelSelection,
                  });
                }}
              />
            ) : null
          }
          control={
            <div className="flex w-full flex-wrap items-center justify-end gap-2">
              <SettingsProviderModelPicker
                activeInstanceId={textGenInstanceId}
                model={textGenModel}
                instanceEntries={gitModelInstanceEntries}
                modelOptionsByInstance={gitModelOptionsByInstance}
                triggerVariant="outline"
                triggerClassName="min-w-0 max-w-none shrink-0"
                onInstanceModelChange={(instanceId, model) => {
                  updateSettings({
                    textGenerationModelSelection: resolveAppModelSelectionState(
                      {
                        ...settings,
                        textGenerationModelSelection: createModelSelection(instanceId, model),
                      },
                      textGenerationTargets.providers,
                    ),
                  });
                }}
              />
              <TraitsPicker
                provider={textGenProvider as any}
                models={textGenInstanceEntry?.models ?? []}
                model={textGenModel}
                prompt=""
                onPromptChange={() => {}}
                modelOptions={textGenModelOptions}
                allowPromptInjectedEffort={false}
                triggerVariant="outline"
                triggerClassName="min-w-0 max-w-none shrink-0"
                onModelOptionsChange={(nextOptions) => {
                  updateSettings({
                    textGenerationModelSelection: resolveAppModelSelectionState(
                      {
                        ...settings,
                        textGenerationModelSelection: createModelSelection(
                          textGenInstanceId,
                          textGenModel,
                          nextOptions,
                        ),
                      },
                      serverProviders,
                    ),
                  });
                }}
              />
            </div>
          }
        />
        <SettingsRow
          searchId="fallback-model"
          title="Fallback model"
          description="Use this model for new conversations when the default model reaches its usage limit."
          resetAction={
            fallbackSelection ? (
              <SettingResetButton
                label="fallback model"
                onClick={() => updateSettings({ fallbackModelSelection: null })}
              />
            ) : null
          }
          control={
            <div className="flex w-full flex-wrap items-center justify-end gap-2">
              <SettingsProviderModelPicker
                activeInstanceId={fallbackSelection?.instanceId ?? textGenInstanceId}
                model={fallbackSelection?.model ?? textGenModel}
                instanceEntries={gitModelInstanceEntries}
                modelOptionsByInstance={gitModelOptionsByInstance}
                triggerVariant="outline"
                triggerClassName="min-w-0 max-w-none shrink-0"
                triggerAriaLabel="Fallback model"
                {...(fallbackSelection === null ? { triggerLabel: "None" } : {})}
                onInstanceModelChange={(instanceId, model) => {
                  updateSettings({
                    fallbackModelSelection: createModelSelection(instanceId, model),
                  });
                }}
              />
              {fallbackSelection &&
                fallbackEntry &&
                (fallbackEntry.driverKind === "codex" ||
                  fallbackEntry.driverKind === "claudeAgent") && (
                  <TraitsPicker
                    provider={fallbackEntry.driverKind === "codex" ? "codex" : "claudeAgent"}
                    models={fallbackEntry.models}
                    model={fallbackSelection.model}
                    prompt=""
                    onPromptChange={() => {}}
                    modelOptions={fallbackSelection.options ?? []}
                    allowPromptInjectedEffort={false}
                    triggerVariant="outline"
                    onModelOptionsChange={(options) =>
                      updateSettings({
                        fallbackModelSelection: createModelSelection(
                          fallbackSelection.instanceId,
                          fallbackSelection.model,
                          options,
                        ),
                      })
                    }
                  />
                )}
            </div>
          }
        />
        <SettingsRow
          searchId="thread-title-instructions"
          title="Thread title instructions"
          description="Guide generated titles for new threads and when you regenerate a title."
          control={
            <Textarea
              rows={3}
              className="w-80 max-w-full"
              aria-label="Thread title instructions"
              value={titleInstructions.value}
              onChange={(event) => titleInstructions.onChange(event.currentTarget.value)}
              onBlur={titleInstructions.onBlur}
            />
          }
        />
      </SettingsSection>

      {/* Group 3: Diff & Display */}
      <SettingsSection title="Diff & Display">
        <SettingsRow
          searchId="diff-line-wrapping"
          title="Diff line wrapping"
          description="Set the default wrap state when the diff panel opens. The in-panel wrap toggle only affects the current diff session."
          resetAction={
            settings.diffWordWrap !== DEFAULT_UNIFIED_SETTINGS.diffWordWrap ? (
              <SettingResetButton
                label="diff line wrapping"
                onClick={() =>
                  updateSettings({
                    diffWordWrap: DEFAULT_UNIFIED_SETTINGS.diffWordWrap,
                  })
                }
              />
            ) : null
          }
          control={
            <Switch
              checked={settings.diffWordWrap}
              onCheckedChange={(checked) =>
                updateSettings({
                  diffWordWrap: Boolean(checked),
                })
              }
              aria-label="Wrap diff lines by default"
            />
          }
        />

        <SettingsRow
          searchId="colorize-permissions"
          title="Colorize permissions"
          description="Apply distinct semantic colors to the different permission levels in the composer."
          resetAction={
            !settings.colorizePermissions ? (
              <SettingResetButton
                label="colorize permissions"
                onClick={() =>
                  updateSettings({
                    colorizePermissions: true,
                  })
                }
              />
            ) : null
          }
          control={
            <Switch
              checked={settings.colorizePermissions}
              onCheckedChange={(checked) => {
                updateSettings({ colorizePermissions: checked });
              }}
              aria-label="Colorize permissions"
            />
          }
        />
      </SettingsSection>

      {/* Group 4: Workspace & Confirmations */}
      <SettingsSection title={t("Thread tags")}>
        <SettingsRow
          searchId="hide-tagged-threads"
          title={t("Hide tagged threads")}
          description={t(
            "Hide matching threads from active lists, archived threads, and thread pickers.",
          )}
          control={
            <Switch
              checked={settings.hideTaggedThreads}
              onCheckedChange={(checked) => updateSettings({ hideTaggedThreads: checked })}
              aria-label={t("Hide tagged threads")}
            />
          }
        />
        <SettingsRow
          searchId="hidden-tags"
          title={t("Hidden tags")}
          description={t("Enter one tag per line.")}
          control={
            <Textarea
              aria-label={t("Hidden thread tags")}
              rows={3}
              value={hiddenTagsInput}
              onChange={(event) => setHiddenTagsInput(event.target.value)}
              onBlur={() =>
                updateSettings({
                  hiddenThreadTags: [
                    ...new Set(
                      hiddenTagsInput
                        .split(/\r?\n/)
                        .map((tag) => tag.trim())
                        .filter(Boolean),
                    ),
                  ],
                })
              }
              className="w-full sm:w-64"
            />
          }
        />
      </SettingsSection>

      <SettingsSection title={t("Workspace & Confirmations")}>
        <SettingsRow
          searchId="new-threads"
          title={t("New threads")}
          managedPolicy={workspaceModePolicy}
          description={t("Pick the default workspace mode for newly created draft threads.")}
          resetAction={
            settings.defaultThreadEnvMode !== DEFAULT_UNIFIED_SETTINGS.defaultThreadEnvMode ? (
              <SettingResetButton
                label={t("new threads")}
                onClick={() =>
                  updateSettings({
                    defaultThreadEnvMode: DEFAULT_UNIFIED_SETTINGS.defaultThreadEnvMode,
                  })
                }
              />
            ) : null
          }
          control={
            <Select
              disabled={Boolean(workspaceModePolicy)}
              value={settings.defaultThreadEnvMode}
              onValueChange={(value) => {
                if (value !== "local" && value !== "worktree") return;
                updateSettings({
                  defaultThreadEnvMode: value,
                });
              }}
            >
              <SelectTrigger className="w-full sm:w-44" aria-label={t("Default thread mode")}>
                <SelectValue>
                  {settings.defaultThreadEnvMode === "worktree" ? t("New worktree") : t("Local")}
                </SelectValue>
              </SelectTrigger>
              <SelectPopup align="end" alignItemWithTrigger={false}>
                <SelectItem hideIndicator value="local">
                  {t("Local")}
                </SelectItem>
                <SelectItem hideIndicator value="worktree">
                  {t("New worktree")}
                </SelectItem>
              </SelectPopup>
            </Select>
          }
        />

        <SettingsRow
          searchId="agent-cli"
          title={t("Agent CLI")}
          description={t(
            "Add a Chat / CLI switch to each thread so you can run the agent's own command-line tool (Claude Code, Codex and others) in place of the chat. Toggle a thread with ⌘⇧J.",
          )}
          resetAction={
            settings.agentCliEnabled !== DEFAULT_UNIFIED_SETTINGS.agentCliEnabled ? (
              <SettingResetButton
                label={t("agent CLI")}
                onClick={() =>
                  updateSettings({
                    agentCliEnabled: DEFAULT_UNIFIED_SETTINGS.agentCliEnabled,
                  })
                }
              />
            ) : null
          }
          control={
            <Switch
              checked={settings.agentCliEnabled}
              onCheckedChange={(checked) =>
                updateSettings({
                  agentCliEnabled: Boolean(checked),
                })
              }
              aria-label={t("Enable agent CLI in threads")}
            />
          }
        />

        <SettingsRow
          searchId="archive-confirmation"
          title={t("Archive confirmation")}
          description={t(
            "Ask before archiving a thread. Archiving can always be undone from the toast that follows.",
          )}
          resetAction={
            settings.confirmThreadArchive !== DEFAULT_UNIFIED_SETTINGS.confirmThreadArchive ? (
              <SettingResetButton
                label={t("archive confirmation")}
                onClick={() =>
                  updateSettings({
                    confirmThreadArchive: DEFAULT_UNIFIED_SETTINGS.confirmThreadArchive,
                  })
                }
              />
            ) : null
          }
          control={
            <Switch
              checked={settings.confirmThreadArchive}
              onCheckedChange={(checked) =>
                updateSettings({
                  confirmThreadArchive: Boolean(checked),
                })
              }
              aria-label={t("Confirm thread archiving")}
            />
          }
        />

        <SettingsRow
          searchId="terminal-close-confirmation"
          title={t("Terminal close confirmation")}
          description={t("Ask before closing a terminal and ending its session.")}
          resetAction={
            settings.confirmTerminalClose !== DEFAULT_UNIFIED_SETTINGS.confirmTerminalClose ? (
              <SettingResetButton
                label={t("terminal close confirmation")}
                onClick={() =>
                  updateSettings({
                    confirmTerminalClose: DEFAULT_UNIFIED_SETTINGS.confirmTerminalClose,
                  })
                }
              />
            ) : null
          }
          control={
            <Switch
              checked={settings.confirmTerminalClose}
              onCheckedChange={(checked) =>
                updateSettings({
                  confirmTerminalClose: Boolean(checked),
                })
              }
              aria-label={t("Confirm terminal close")}
            />
          }
        />

        <SettingsRow
          searchId="unpin-confirmation"
          title={t("Unpin confirmation")}
          description={t("Ask before unpinning a thread.")}
          resetAction={
            settings.confirmThreadUnpin !== DEFAULT_UNIFIED_SETTINGS.confirmThreadUnpin ? (
              <SettingResetButton
                label={t("unpin confirmation")}
                onClick={() =>
                  updateSettings({
                    confirmThreadUnpin: DEFAULT_UNIFIED_SETTINGS.confirmThreadUnpin,
                  })
                }
              />
            ) : null
          }
          control={
            <Switch
              checked={settings.confirmThreadUnpin}
              onCheckedChange={(checked) =>
                updateSettings({
                  confirmThreadUnpin: Boolean(checked),
                })
              }
              aria-label={t("Confirm thread unpinning")}
            />
          }
        />

        <SettingsRow
          searchId="delete-confirmation"
          title={t("Delete confirmation")}
          description={t("Ask before deleting a thread and its chat history.")}
          resetAction={
            settings.confirmThreadDelete !== DEFAULT_UNIFIED_SETTINGS.confirmThreadDelete ? (
              <SettingResetButton
                label={t("delete confirmation")}
                onClick={() =>
                  updateSettings({
                    confirmThreadDelete: DEFAULT_UNIFIED_SETTINGS.confirmThreadDelete,
                  })
                }
              />
            ) : null
          }
          control={
            <Switch
              checked={settings.confirmThreadDelete}
              onCheckedChange={(checked) =>
                updateSettings({
                  confirmThreadDelete: Boolean(checked),
                })
              }
              aria-label={t("Confirm thread deletion")}
            />
          }
        />

        <SettingsRow
          searchId="confirm-tab-close"
          title={t("Confirm tab close")}
          description={t("Ask before closing a project tab (cmd/ctrl+W or the tab's × button).")}
          resetAction={
            settings.confirmTabClose !== DEFAULT_UNIFIED_SETTINGS.confirmTabClose ? (
              <SettingResetButton
                label={t("confirm tab close")}
                onClick={() =>
                  updateSettings({
                    confirmTabClose: DEFAULT_UNIFIED_SETTINGS.confirmTabClose,
                  })
                }
              />
            ) : null
          }
          control={
            <Switch
              checked={settings.confirmTabClose}
              onCheckedChange={(checked) =>
                updateSettings({
                  confirmTabClose: Boolean(checked),
                })
              }
              aria-label={t("Confirm before closing a tab")}
            />
          }
        />

        <SettingsRow
          searchId="confirm-quit"
          title={t("Confirm before quitting")}
          description={t(
            "Ask for confirmation when quitting the app (Cmd+Q / closing the window).",
          )}
          control={
            <Switch
              checked={confirmBeforeQuit}
              onCheckedChange={(checked) => {
                const next = Boolean(checked);
                setConfirmBeforeQuit(next);
                void window.desktopBridge?.setConfirmBeforeQuit?.(next);
              }}
              aria-label={t("Confirm before quitting")}
            />
          }
        />
        {window.desktopBridge?.setQuitKeyMode ? (
          <SettingsRow
            title={t("Quit shortcut")}
            description={t(
              "What Cmd/Ctrl+Q does. Hold needs the key held for a moment, so a stray tap cannot close Tabs. If your system handles the shortcut first, the confirmation dialog appears instead.",
            )}
            control={
              <Select
                value={quitKeyMode}
                onValueChange={(value) => {
                  const next =
                    value === "hold" || value === "double-click" ? value : ("dialog" as const);
                  setQuitKeyMode(next);
                  void window.desktopBridge?.setQuitKeyMode?.(next);
                }}
              >
                <SelectTrigger className="w-44" aria-label={t("Quit shortcut")}>
                  <SelectValue>
                    {quitKeyMode === "hold"
                      ? t("Hold to quit")
                      : quitKeyMode === "double-click"
                        ? t("Press twice")
                        : t("Ask first")}
                  </SelectValue>
                </SelectTrigger>
                <SelectPopup align="end" alignItemWithTrigger={false}>
                  <SelectItem hideIndicator value="dialog">
                    {t("Ask first")}
                  </SelectItem>
                  <SelectItem hideIndicator value="hold">
                    {t("Hold to quit")}
                  </SelectItem>
                  <SelectItem hideIndicator value="double-click">
                    {t("Press twice")}
                  </SelectItem>
                </SelectPopup>
              </Select>
            }
          />
        ) : null}
        <SettingsRow
          title={t("System notifications")}
          description={t(
            "Show OS-level notifications for errors and warnings, so you're alerted even when Tabs is in the background. Excludes transient watchdog alerts.",
          )}
          control={<OsNotificationsToggle />}
        />
      </SettingsSection>

      <NewWorkSettings />

      <ComposerFormattingSettings />

      <SnapShotSettings />

      <ThreadFlowSettings />

      <UsageAnalyticsSettings />

      <SettingsSection title={t("Workflows")}>
        <SettingsRow
          searchId="durable-workflows"
          title={t("Durable workflows")}
          description={t("Manage workflow scripts and track runs that can pause and resume.")}
          control={
            <Button size="sm" variant="outline" onClick={() => openWorkflows()}>
              {t("Open workflows")}
            </Button>
          }
        />
      </SettingsSection>

      <SettingsSection title={t("Troubleshooting & Recovery")}>
        <EnvironmentTriageButton />
        <DataRecoverySettings />
        <SettingsRow
          searchId="reload-code-oss"
          title={t("Reload Embedded Code OSS")}
          description={t(
            "If the embedded editor visual state becomes corrupted, click reload to recreate the editor view without restarting Tabs.",
          )}
          control={
            <Button
              size="xs"
              variant="outline"
              disabled={!isElectron || !activeProjectId || isReloadingCode}
              aria-busy={isReloadingCode}
              onClick={async () => {
                if (!activeProjectId) return;
                setIsReloadingCode(true);
                try {
                  const bridge = window.desktopBridge;
                  if (bridge) {
                    await bridge.recreateCodeSession({
                      projectId: activeProjectId,
                    });
                    toastManager.add({
                      type: "success",
                      title: t("Code OSS reloaded"),
                      description: t("Re-created the Code OSS BrowserView successfully."),
                    });
                  }
                } catch (e) {
                  toastManager.add({
                    type: "error",
                    title: t("Reload failed"),
                    description: String(e),
                  });
                } finally {
                  setIsReloadingCode(false);
                }
              }}
            >
              {isReloadingCode ? (
                <LoaderCircleIcon className="mr-1 size-3.5 animate-spin" aria-hidden="true" />
              ) : null}
              {isReloadingCode ? t("Reloading Code OSS…") : t("Reload Code OSS")}
            </Button>
          }
        />

        <SettingsRow
          searchId="reload-browser-previews"
          title={t("Reload Embedded Browser Previews")}
          description={t(
            "If browser previews or custom embeds fail to synchronize, click reload to recreate the browser preview view.",
          )}
          control={
            <Button
              size="xs"
              variant="outline"
              disabled={!isElectron || !activeProjectId || isReloadingBrowser}
              aria-busy={isReloadingBrowser}
              onClick={async () => {
                if (!activeProjectId) return;
                setIsReloadingBrowser(true);
                try {
                  const bridge = window.desktopBridge;
                  if (bridge) {
                    await bridge.recreateBrowserSession({
                      projectId: activeProjectId,
                    });
                    toastManager.add({
                      type: "success",
                      title: t("Browser Preview reloaded"),
                      description: t("Re-created the Browser Preview BrowserView successfully."),
                    });
                  }
                } catch (e) {
                  toastManager.add({
                    type: "error",
                    title: t("Reload failed"),
                    description: String(e),
                  });
                } finally {
                  setIsReloadingBrowser(false);
                }
              }}
            >
              {isReloadingBrowser ? (
                <LoaderCircleIcon className="mr-1 size-3.5 animate-spin" aria-hidden="true" />
              ) : null}
              {isReloadingBrowser ? t("Reloading browser…") : t("Reload Browser Preview")}
            </Button>
          }
        />

        <SettingsRow
          searchId="workspace-tour"
          title={t("Workspace Tour")}
          description={t(
            "A short getting-started checklist that ticks itself off as you try each part of Tabs.",
          )}
          control={
            <Button
              size="xs"
              variant="outline"
              onClick={() => {
                useGuidedTourStore.getState().resetTour(Boolean(activeProjectId));
                void navigate({ to: "/" });
              }}
            >
              {t("Start tour")}
            </Button>
          }
        />
        <SettingsRow
          searchId="first-run-wizard"
          title={t("First-Run Setup Wizard")}
          description={t(
            "Revisit the welcome wizard to review Tabs' core architecture (Code, Agents, Server, Git, Browser, Testing), check AI provider configuration, and setup workspaces.",
          )}
          control={
            <Button
              size="xs"
              variant="outline"
              onClick={() => {
                void resetOnboarding();
              }}
            >
              {t("Re-run Setup Wizard")}
            </Button>
          }
        />
      </SettingsSection>
      {confirmDialog}
    </div>
  );
}

export default GeneralSettings;
