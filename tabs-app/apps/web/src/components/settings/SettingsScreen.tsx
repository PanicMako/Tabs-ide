import { readTourProjectTool } from "~/stores/guidedTourStore";
import {
  SettingsNavigation,
  SETTINGS_NAV,
  type SettingsPageId,
} from "~/components/settings/SettingsNavigation";
import { usePanelAnimationSettings, useSurfaceMotionSettings } from "~/panelAnimations";
import { playScreenEnter, type ScreenPart } from "~/lib/motion";
import { navigateUrgently } from "~/lib/urgentNavigation";
import { settingsReturnHref } from "~/lib/settingsReturn";
import { closeSettingsLayer, goToSetting, useSettingsLayerStore } from "~/lib/settingsLayerStore";
import { findSettingElement, type SettingSearchEntry } from "~/components/settings/settingsSearch";
import { useGsapEnter } from "~/hooks/useGsapSurface";
import {
  lazy,
  Suspense,
  useCallback,
  useDeferredValue,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import { useNavigate, useRouterState } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeftIcon,
  ArrowUpCircleIcon,
  DownloadIcon,
  LogInIcon,
  LogOutIcon,
  XIcon,
  TerminalIcon,
} from "lucide-react";
import {
  SettingsEditorialFrame,
  SettingsWorkspaceIdentity,
} from "~/components/settings/SettingsEditorialFrame";
import { Button } from "~/components/ui/button";
import { Dialog, DialogDescription, DialogPopup, DialogTitle } from "~/components/ui/dialog";
import { SidebarTrigger } from "~/components/ui/sidebar";
import { toastManager } from "~/components/ui/toast";
import { SettingsPersistenceStatus } from "~/components/settings/SettingsPersistenceStatus";
import { SettingsLoadingState } from "~/components/settings/SettingsLoadingState";
import { useUnreadNotificationCount } from "~/stores/notificationStore";
import { useSettings, useUpdateSettings } from "~/hooks/useSettings";
import { refreshServerConfig, useServerConfig } from "~/state/settings";
import { useSettingsViewState } from "~/state/scopedStateStore";
import ThreadTerminalDrawer from "~/components/ThreadTerminalDrawer";
import { DEFAULT_THREAD_TERMINAL_ID } from "~/types";
import { ensureNativeApi, readNativeApi } from "~/nativeApi";
import { serverQueryKeys } from "~/lib/serverReactQuery";
import { getHashAwareSearchParams, isPopoutMode } from "~/lib/utils";
import { isElectron } from "~/env";
import { useWindowControlsInset } from "~/hooks/useWindowControlsInset";
import { useConfirm } from "~/hooks/useConfirm";
import { quoteShellArg, resolveAgentCliBinary } from "~/agentCli";
import { useT } from "~/i18n/I18nProvider";

import {
  useIsAnyDraftDirty,
  useDirtyDraftSources,
  clearAllDraftSources,
} from "~/state/settingsDraftRegistry";
import { clearProjectWorkspaceDrafts } from "~/components/projectWorkspaceDrafts";
import {
  DEFAULT_UNIFIED_SETTINGS,
  PROVIDER_DISPLAY_NAMES,
  type KeybindingRule,
  type ProviderInstanceId,
  type ResolvedKeybindingsConfig,
  type ServerProvider,
  ThreadId,
} from "@tabs/contracts";
import {
  PROVIDER_SETTINGS_KEYS,
  type ProviderSettingsKey,
} from "~/components/settings/providerSettings.shared";

const NotificationsSettings = lazy(() =>
  import("~/components/settings/NotificationsSettings").then((m) => ({
    default: m.NotificationsSettings,
  })),
);

import { NotificationHistoryPanel } from "~/components/NotificationHistoryPanel";

function NotificationBellButton({
  active,
  onOpenSettings,
}: {
  active: boolean;
  onOpenSettings: () => void;
}) {
  return (
    <NotificationHistoryPanel
      variant="settings-header"
      active={active}
      onOpenSettings={onOpenSettings}
    />
  );
}

function NotificationsBadge() {
  const unreadCount = useUnreadNotificationCount();
  if (unreadCount === 0) return null;
  return (
    <span className="flex h-4 min-w-4 items-center justify-center rounded-control bg-primary px-1 text-[9px] font-bold text-primary-foreground tabular-nums">
      {unreadCount > 99 ? "99+" : unreadCount}
    </span>
  );
}

const AgentPluginsSettings = lazy(() =>
  import("~/components/settings/AgentPluginsSettings").then((module) => ({
    default: module.AgentPluginsSettings,
  })),
);
const QuickActionsSettings = lazy(() => import("~/components/settings/QuickActionsSettings"));
const TerminalCommandsSettings = lazy(
  () => import("~/components/settings/TerminalCommandsSettings"),
);
const WorkspaceMaintenanceSettings = lazy(
  () => import("~/components/settings/WorkspaceMaintenanceSettings"),
);
const GeneralSettings = lazy(() => import("~/components/settings/GeneralSettings"));
const DeviceSettings = lazy(() => import("~/components/settings/DeviceSettings"));
const LabsSettings = lazy(() => import("~/components/settings/LabsSettings"));
const TeammatesSettings = lazy(() => import("~/components/settings/TeammatesSettings"));
const ThemesSettings = lazy(() => import("~/components/settings/ThemesSettings"));
const AnimationsSettings = lazy(() => import("~/components/settings/AnimationsSettings"));
const ProvidersSettings = lazy(() => import("~/components/settings/ProvidersSettings"));
const AboutSettings = lazy(() => import("~/components/settings/AboutSettings"));

const SETTINGS_ENTRANCE: ReadonlyArray<ScreenPart> = [
  {
    selector: '[data-slot="settings-scroll"]',
    from: { opacity: 0.6, y: 3 },
    at: 0,
    duration: 0.26,
  },
];

function SettingsSurface({ children, animate }: { children: React.ReactNode; animate: boolean }) {
  const ref = useGsapEnter<HTMLDivElement>("panel");
  return (
    <div ref={animate ? ref : undefined} data-slot="settings-surface">
      {children}
    </div>
  );
}

const ProjectWorkspaceSettingsSection = lazy(() =>
  import("~/components/ProjectWorkspaceSettingsSection").then((m) => ({
    default: m.ProjectWorkspaceSettingsSection,
  })),
);
const BrowserProfilesSettings = lazy(() =>
  import("~/components/settings/BrowserProfilesSettings").then((m) => ({
    default: m.BrowserProfilesSettings,
  })),
);
const KeybindingsSettings = lazy(() =>
  import("~/components/settings/KeybindingsSettings").then((m) => ({
    default: m.KeybindingsSettings,
  })),
);
const UsageLimitsPage = lazy(() =>
  import("~/components/settings/usage/UsageLimitsPage").then((m) => ({
    default: m.UsageLimitsPage,
  })),
);
const DiagnosticsSettings = lazy(() =>
  import("~/components/settings/DiagnosticsSettings").then((m) => ({
    default: m.DiagnosticsSettings,
  })),
);
const DocumentationSettings = lazy(() =>
  import("~/components/settings/DocumentationSettings").then((m) => ({
    default: m.DocumentationSettings,
  })),
);
const RemoteMachinesSettings = lazy(() =>
  import("~/components/settings/remoteMachines/RemoteMachinesSettings").then((m) => ({
    default: m.RemoteMachinesSettings,
  })),
);
const SourceControlSettingsPanel = lazy(() =>
  import("~/components/settings/SourceControlSettings").then((m) => ({
    default: m.SourceControlSettingsPanel,
  })),
);

export type SettingsSectionId = SettingsPageId;

const EMPTY_KEYBINDINGS: ResolvedKeybindingsConfig = [];

/**
 * The Settings screen. Opened from the workspace it is a layer over it (`layer`): the workspace
 * stays mounted underneath, so opening and leaving Settings never rebuilds either screen (see
 * lib/settingsLayerStore.ts). The `/settings` route renders the same screen for deep links.
 */
export function SettingsScreen({ layer = false }: { layer?: boolean } = {}) {
  const t = useT();
  const iconMotion = usePanelAnimationSettings();
  const surfaceMotion = useSurfaceMotionSettings();
  const shellRef = useRef<HTMLDivElement>(null);
  const [hasSwitchedSection, setHasSwitchedSection] = useState(false);
  const { confirm, confirmDialog } = useConfirm();
  const navigate = useNavigate();
  const isAnyDraftDirty = useIsAnyDraftDirty();
  const dirtySources = useDirtyDraftSources();

  const handleBack = useCallback(async () => {
    if (isAnyDraftDirty) {
      const sourceLabels = dirtySources.map((s) => s.label || s.sourceId).join(", ");
      const shouldDiscard = await confirm(
        t("You have unsaved changes in {sources}. Discard these changes and leave Settings?", {
          sources: sourceLabels || t("Settings"),
        }),
      );
      if (!shouldDiscard) {
        return false;
      }
      clearProjectWorkspaceDrafts();
      clearAllDraftSources();
    }
    // As a layer, leaving is just showing the workspace again. From the deep-link route, go
    // straight back to where the user was: one navigation, committed at once.
    if (layer) closeSettingsLayer();
    else await navigateUrgently(() => navigate({ href: settingsReturnHref() }));
    return true;
  }, [isAnyDraftDirty, dirtySources, confirm, layer, navigate, t]);

  const serverConfig = useServerConfig();
  const settings = useSettings();
  const { updateSettings } = useUpdateSettings();
  const queryClient = useQueryClient();

  const titlebar = useWindowControlsInset(20);

  const isPopout = isPopoutMode();

  const [settingsViewState, updateSettingsViewState] = useSettingsViewState();
  const urlSearch = useRouterState({ select: (state) => state.location.searchStr });
  // As a layer, the URL still belongs to the workspace underneath; the page lives in app state.
  const routeSearch = layer ? "" : urlSearch;
  const layerSection = useSettingsLayerStore((state) => state.section);
  const layerReveal = useSettingsLayerStore((state) => state.reveal);
  const routeReveal = useRouterState({ select: (state) => state.location.state.settingsReveal });
  const reveal = layer ? layerReveal : routeReveal;
  const requestedSection = layer
    ? layerSection
    : (new URLSearchParams(routeSearch).get("section") ??
      getHashAwareSearchParams().get("section"));
  const activeSettingsSection = SETTINGS_NAV.some((item) => item.id === requestedSection)
    ? (requestedSection as SettingsSectionId)
    : ((settingsViewState.activeSection as SettingsSectionId) ?? "general");
  const loadedSettingsSection = useDeferredValue(activeSettingsSection);
  const setActiveSettingsSection = useCallback(
    (section: SettingsSectionId) => {
      updateSettingsViewState({ activeSection: section });
      if (layer) {
        useSettingsLayerStore.getState().setSection(section);
        return;
      }
      void navigateUrgently(() =>
        navigate({ to: "/settings", search: { section }, replace: true }),
      );
    },
    [layer, updateSettingsViewState, navigate],
  );
  const selectSettingsSection = useCallback(
    (section: SettingsSectionId) => {
      if (section === activeSettingsSection) return;
      setHasSwitchedSection(true);
      setActiveSettingsSection(section);
    },
    [activeSettingsSection, setActiveSettingsSection],
  );
  const selectSetting = useCallback(
    (entry: SettingSearchEntry) => {
      updateSettingsViewState({ activeSection: entry.section });
      goToSetting(navigate, entry, layer);
    },
    [layer, navigate, updateSettingsViewState],
  );

  useEffect(() => {
    const root = shellRef.current;
    if (!root || !reveal || loadedSettingsSection !== activeSettingsSection) return;
    let setting: HTMLElement | null = null;
    const revealSetting = () => {
      setting = findSettingElement(root, reveal.id);
      if (!setting) return false;
      for (
        let parent = setting.parentElement;
        parent && parent !== root;
        parent = parent.parentElement
      ) {
        if (parent instanceof HTMLDetailsElement) parent.open = true;
      }
      setting.dataset.settingRevealed = "";
      setting.scrollIntoView({ block: "center", inline: "nearest" });
      setting.focus({ preventScroll: true });
      return true;
    };
    const observer = new MutationObserver(() => {
      if (revealSetting()) observer.disconnect();
    });
    if (!revealSetting()) observer.observe(root, { childList: true, subtree: true });
    return () => {
      observer.disconnect();
      if (setting) delete setting.dataset.settingRevealed;
    };
  }, [activeSettingsSection, loadedSettingsSection, reveal]);

  // Settings eases in when it opens (see SETTINGS_ENTRANCE).
  useLayoutEffect(() => {
    const root = shellRef.current;
    if (!root || !surfaceMotion.active) return;
    return playScreenEnter(root, SETTINGS_ENTRANCE, surfaceMotion);
    // Plays once, when Settings opens.
  }, []);

  const openSettingsSection = useCallback(
    (section: string) => {
      const target = SETTINGS_NAV.find((item) => item.id === section)?.id;
      if (target) setActiveSettingsSection(target);
    },
    [setActiveSettingsSection],
  );

  const [isRefreshingProviders, setIsRefreshingProviders] = useState(false);
  const refreshingRef = useRef(false);

  const refreshProviders = useCallback(() => {
    if (refreshingRef.current) return;
    refreshingRef.current = true;
    setIsRefreshingProviders(true);
    const api = ensureNativeApi();
    api.server
      .refreshProviders()
      .then((res: any) => {
        try {
          localStorage.setItem("tabs_last_models_refresh_time", String(Date.now()));
        } catch {}
        void refreshServerConfig();
        void queryClient.invalidateQueries({
          queryKey: serverQueryKeys.config(),
        });
        void queryClient.invalidateQueries({
          queryKey: ["source-control-discovery"],
        });

        const providersList: ReadonlyArray<ServerProvider> = res?.providers ?? [];
        if (providersList.length > 0) {
          const readyCount = providersList.filter(
            (p) => p.status === "ready" || p.auth.status === "authenticated",
          ).length;
          const failedProviders = providersList
            .filter((p) => p.status === "error")
            .map(
              (p) =>
                PROVIDER_DISPLAY_NAMES[p.driver as keyof typeof PROVIDER_DISPLAY_NAMES] ?? p.driver,
            );

          if (failedProviders.length > 0) {
            toastManager.add({
              type: "warning",
              title: "Providers refreshed with warnings",
              description: `${readyCount} of ${providersList.length} providers refreshed — ${failedProviders.join(", ")} failed.`,
            });
          } else {
            toastManager.add({
              type: "success",
              title: "Models refreshed",
              description: `${providersList.length} of ${providersList.length} providers refreshed successfully.`,
            });
          }
        } else {
          toastManager.add({
            type: "success",
            title: "Models refreshed",
            description: "Provider model discovery refresh completed.",
          });
        }
      })
      .catch((error: unknown) => {
        console.warn("Failed to refresh providers", error);
        toastManager.add({
          type: "error",
          title: "Refresh failed",
          description:
            error instanceof Error ? error.message : "Failed to query provider model endpoints.",
        });
      })
      .finally(() => {
        refreshingRef.current = false;
        setIsRefreshingProviders(false);
      });
  }, [queryClient]);

  type ProviderActionKind = "login" | "logout" | "install" | "update" | "plugins";
  const [providerActionSession, setProviderActionSession] = useState<{
    provider: ProviderSettingsKey;
    providerInstanceId?: ProviderInstanceId;
    providerName: string;
    command: string;
    followUpCommand?: string;
    kind: ProviderActionKind;
    threadId: ThreadId;
  } | null>(null);
  const providerActionCommandSentRef = useRef<string | null>(null);
  const [managedProviderActionBusy, setManagedProviderActionBusy] = useState(false);

  const startProviderAction = useCallback(
    (input: {
      provider: ProviderSettingsKey;
      providerInstanceId?: ProviderInstanceId | undefined;
      providerName: string;
      command: string;
      followUpCommand?: string;
      kind: ProviderActionKind;
    }) => {
      if (input.provider === "antigravity" && input.kind === "install") {
        const api = readNativeApi();
        const instance = serverConfig?.providers.find(
          (provider) =>
            provider.driver === "antigravity" &&
            provider.instanceId === (input.providerInstanceId ?? "antigravity"),
        );
        if (!api || !instance || !serverConfig?.canManageProviders) {
          toastManager.add({ type: "error", title: "Antigravity provider is unavailable" });
          return;
        }
        setManagedProviderActionBusy(true);
        toastManager.add({ type: "info", title: "Installing Antigravity runtime" });
        void api.server
          .runProviderMaintenance({ instanceId: instance.instanceId, action: "install" })
          .then((result) => {
            const installed = result.providers.find(
              (provider) => provider.instanceId === instance.instanceId,
            );
            const verified =
              installed?.driver === "antigravity" &&
              installed.installed &&
              installed.updateState?.status === "succeeded";
            toastManager.add({
              type: verified ? "success" : "error",
              title: verified ? "Antigravity installed" : "Antigravity installation failed",
              description: installed?.updateState?.message ?? installed?.message ?? undefined,
            });
          })
          .catch((error: unknown) => {
            toastManager.add({
              type: "error",
              title: "Antigravity installation failed",
              description: error instanceof Error ? error.message : "Installation failed.",
            });
          })
          .finally(() => {
            setManagedProviderActionBusy(false);
            refreshProviders();
          });
        return;
      }
      let command = input.command.trim();
      if (command.length === 0) return;
      if (
        input.providerInstanceId &&
        input.provider === "codex" &&
        (command === "codex login" || command === "codex logout")
      ) {
        const binary = resolveAgentCliBinary({
          driver: input.provider,
          instanceId: input.providerInstanceId,
          settings,
        });
        if (!binary || /\p{Cc}/u.test(binary)) {
          toastManager.add({ type: "error", title: "Invalid Codex binary path" });
          return;
        }
        const inHome = binary.startsWith("~/") || binary.startsWith("~\\");
        const windows = serverConfig?.environment.platform.os === "windows";
        const executable = windows
          ? inHome
            ? `& (Join-Path $HOME '${binary.slice(2).replace(/['‘’]/g, "$&$&")}')`
            : `& '${binary.replace(/['‘’]/g, "$&$&")}'`
          : inHome
            ? `"$HOME"/${quoteShellArg(binary.slice(2))}`
            : quoteShellArg(binary);
        command = `${executable} ${command.slice("codex ".length)}`;
      }
      if (input.provider === "copilot" && input.kind === "login") {
        const gheHost = settings.providers.copilot?.gheHost?.trim();
        if (gheHost && !command.includes("--host")) {
          command = `${command} --host ${gheHost}`;
        }
      }
      providerActionCommandSentRef.current = null;
      setProviderActionSession({
        provider: input.provider,
        ...(input.providerInstanceId ? { providerInstanceId: input.providerInstanceId } : {}),
        providerName: input.providerName,
        command,
        ...(input.followUpCommand ? { followUpCommand: input.followUpCommand } : {}),
        kind: input.kind,
        threadId: ThreadId.makeUnsafe(`settings-${input.kind}-${input.provider}-${Date.now()}`),
      });
    },
    [
      settings,
      serverConfig?.environment.platform.os,
      serverConfig?.providers,
      serverConfig?.canManageProviders,
      refreshProviders,
    ],
  );

  const closeProviderAction = useCallback(() => {
    setProviderActionSession((current) => {
      if (current) {
        const api = readNativeApi();
        void api?.terminal.close({ threadId: current.threadId }).catch(() => undefined);
      }
      return null;
    });
    providerActionCommandSentRef.current = null;
    refreshProviders();
  }, [refreshProviders]);

  useEffect(() => {
    if (!providerActionSession) return;
    const api = readNativeApi();
    if (!api) return;
    const { threadId, command, followUpCommand, kind } = providerActionSession;
    let commandTimer: ReturnType<typeof setTimeout> | undefined;
    let followUpTimer: ReturnType<typeof setTimeout> | undefined;
    const sendOnce = () => {
      if (providerActionCommandSentRef.current === threadId) return;
      providerActionCommandSentRef.current = threadId;
      commandTimer = setTimeout(() => {
        const api = readNativeApi();
        if (!api) return;
        void api.terminal
          .write({
            threadId,
            terminalId: DEFAULT_THREAD_TERMINAL_ID,
            data: `${command}\r`,
          })
          .catch((error: unknown) => {
            providerActionCommandSentRef.current = null;
            toastManager.add({
              type: "error",
              title: "Could not run provider command",
              description: error instanceof Error ? error.message : "Terminal command failed.",
            });
          });
        if (followUpCommand) {
          followUpTimer = setTimeout(() => {
            void api.terminal
              .write({
                threadId,
                terminalId: DEFAULT_THREAD_TERMINAL_ID,
                data: `${followUpCommand}\r`,
              })
              .then(() => {
                if (kind === "logout") {
                  setTimeout(() => refreshProviders(), 1_500);
                }
              })
              .catch(() => undefined);
          }, 1_250);
        }
      }, 750);
    };
    const unsubscribe = api.terminal.onEvent((event) => {
      if (event.threadId !== threadId || event.terminalId !== DEFAULT_THREAD_TERMINAL_ID) return;
      if (event.type === "output" || event.type === "started" || event.type === "restarted") {
        sendOnce();
      }
    });
    return () => {
      unsubscribe();
      clearTimeout(commandTimer);
      clearTimeout(followUpTimer);
    };
  }, [providerActionSession, refreshProviders]);

  useEffect(() => {
    const hasAnyEnabled = PROVIDER_SETTINGS_KEYS.some((provider) => {
      const cfg = settings.providers[provider];
      return cfg ? cfg.enabled : true;
    });
    if (!hasAnyEnabled) {
      updateSettings({
        providers: {
          ...settings.providers,
          codex: {
            ...(settings.providers.codex ?? DEFAULT_UNIFIED_SETTINGS.providers.codex),
            enabled: true,
          },
        },
      });
    }
  }, [settings.providers, updateSettings]);

  const keybindingsConfigPath = serverConfig?.keybindingsConfigPath ?? null;
  const loginCwd = serverConfig?.cwd ?? null;
  const availableEditors = serverConfig?.availableEditors;
  const resolvedKeybindings = serverConfig?.keybindings ?? EMPTY_KEYBINDINGS;

  const applyKeybindingMutation = useCallback(
    (run: Promise<unknown>) =>
      run
        .then(() => {
          void refreshServerConfig();
          return queryClient.invalidateQueries({
            queryKey: serverQueryKeys.config(),
          });
        })
        .catch((error: unknown) => {
          toastManager.add({
            type: "error",
            title: "Couldn't update keybinding",
            description: error instanceof Error ? error.message : "Please try again.",
          });
        }),
    [queryClient],
  );

  const handleUpsertKeybinding = useCallback(
    (rule: KeybindingRule) =>
      applyKeybindingMutation(ensureNativeApi().server.upsertKeybinding(rule)),
    [applyKeybindingMutation],
  );

  const handleBatchUpsertKeybindings = useCallback(
    async (rules: ReadonlyArray<KeybindingRule>) => {
      const result = await ensureNativeApi().server.batchUpsertKeybindings({ rules: [...rules] });
      void refreshServerConfig();
      await queryClient.invalidateQueries({
        queryKey: serverQueryKeys.config(),
      });
      return result;
    },
    [queryClient],
  );

  const handleRemoveKeybinding = useCallback(
    (rule: KeybindingRule) =>
      applyKeybindingMutation(ensureNativeApi().server.removeKeybinding(rule)),
    [applyKeybindingMutation],
  );

  const handleBatchRemoveKeybindings = useCallback(
    async (rules: ReadonlyArray<KeybindingRule>) => {
      const result = await ensureNativeApi().server.batchRemoveKeybindings({ rules: [...rules] });
      await Promise.all([
        refreshServerConfig(),
        queryClient.invalidateQueries({ queryKey: serverQueryKeys.config() }),
      ]);
      return {
        removedCount: result.removedCount,
        failedCount: Math.max(0, rules.length - result.removedCount),
      };
    },
    [queryClient],
  );

  const activeSectionLabel = SETTINGS_NAV.find((item) => item.id === activeSettingsSection)?.label;
  const localizedSectionLabel = activeSectionLabel ? t(activeSectionLabel) : undefined;
  const loadingSection = (
    <SettingsLoadingState
      label={t("Loading {section}", { section: localizedSectionLabel ?? t("settings") })}
    />
  );

  if (isPopout) {
    return (
      <SettingsEditorialFrame className="isolate flex h-screen min-h-0 min-w-0 flex-col overflow-y-auto overscroll-y-none bg-background text-foreground">
        <Suspense
          fallback={<SettingsLoadingState label={t("Loading settings")} className="h-64" />}
        >
          {activeSettingsSection === "documentation" ? (
            <div className="mx-auto w-full max-w-7xl p-6">
              <DocumentationSettings />
            </div>
          ) : (
            <DiagnosticsSettings />
          )}
        </Suspense>
        {confirmDialog}
      </SettingsEditorialFrame>
    );
  }

  return (
    <SettingsEditorialFrame className="isolate flex h-full min-h-0 min-w-0 flex-col overflow-hidden overscroll-y-none bg-background text-foreground">
      <div
        ref={shellRef}
        data-slot="settings-shell"
        className="flex min-h-0 min-w-0 flex-1 flex-col bg-background text-foreground"
      >
        {!isElectron && (
          <header data-slot="settings-topbar" className="border-b border-border px-3 py-2 sm:px-5">
            <div className="settings-header-row flex min-w-0 flex-wrap items-center gap-2">
              <SidebarTrigger className="size-7 shrink-0 md:hidden" />
              <Button
                data-slot="settings-classic-back"
                size="xs"
                variant="ghost"
                onClick={handleBack}
              >
                <ArrowLeftIcon className="size-3.5" />
                {t("Back")}
              </Button>
              <span
                data-slot="settings-classic-label"
                className="text-sm font-medium text-foreground"
              >
                {t("Settings")}
              </span>
              <SettingsWorkspaceIdentity
                onBack={handleBack}
                pageName={localizedSectionLabel}
                onSettingsHome={() => setActiveSettingsSection("general")}
              />
              <div
                id="settings-header-actions"
                className="ms-auto flex min-w-0 max-w-full flex-wrap items-center justify-end gap-2"
              >
                <NotificationBellButton
                  active={activeSettingsSection === "notifications"}
                  onOpenSettings={() => setActiveSettingsSection("notifications")}
                />
                <SettingsPersistenceStatus />
              </div>
            </div>
          </header>
        )}

        {isElectron && (
          <div
            data-slot="settings-topbar"
            data-settings-desktop-titlebar=""
            className="settings-header-row drag-region flex min-w-0 shrink-0 flex-wrap items-center gap-y-1 border-b border-border py-1"
            style={
              {
                "--settings-caption-left": `${titlebar.style.paddingLeft}px`,
                "--settings-caption-right": `${titlebar.style.paddingRight}px`,
                "--settings-caption-height": `${titlebar.style.minHeight ?? 0}px`,
              } as CSSProperties
            }
          >
            <Button
              data-slot="settings-classic-back"
              size="xs"
              variant="ghost"
              className="no-drag"
              onClick={handleBack}
            >
              <ArrowLeftIcon className="size-3.5" />
              {t("Back")}
            </Button>
            <span
              data-slot="settings-classic-label"
              className="ml-2 text-xs font-medium tracking-wide text-muted-foreground/70"
            >
              {t("Settings")}
            </span>
            <SettingsWorkspaceIdentity
              onBack={handleBack}
              pageName={localizedSectionLabel}
              onSettingsHome={() => setActiveSettingsSection("general")}
            />
            <div
              id="settings-header-actions"
              className="no-drag ms-auto flex min-w-0 max-w-full flex-wrap items-center justify-end gap-2"
            >
              <NotificationBellButton
                active={activeSettingsSection === "notifications"}
                onOpenSettings={() => setActiveSettingsSection("notifications")}
              />
              <SettingsPersistenceStatus />
            </div>
          </div>
        )}

        <div className="min-h-0 flex-1 overflow-hidden">
          <div
            data-slot="settings-columns"
            className="settings-shell-columns flex h-full w-full gap-6 px-6 sm:px-10 lg:px-16"
          >
            <SettingsNavigation
              activeSection={activeSettingsSection}
              onSelect={selectSettingsSection}
              onSelectSetting={selectSetting}
              reducedMotion={iconMotion.reducedMotion}
              notificationBadge={<NotificationsBadge />}
            />
            <div
              data-slot="settings-scroll"
              className="min-w-0 flex-1 overflow-y-auto overscroll-y-contain py-6"
            >
              <div
                data-slot="settings-content"
                className="mx-auto flex w-full max-w-5xl flex-col gap-6 pb-12"
              >
                <Suspense fallback={loadingSection}>
                  {loadedSettingsSection !== activeSettingsSection ? (
                    loadingSection
                  ) : (
                    <SettingsSurface key={activeSettingsSection} animate={hasSwitchedSection}>
                      {activeSettingsSection === "general" ? (
                        <GeneralSettings leaveSettings={handleBack} />
                      ) : null}
                      {activeSettingsSection === "quick-actions" ? <QuickActionsSettings /> : null}
                      {activeSettingsSection === "terminal-commands" ? (
                        <TerminalCommandsSettings />
                      ) : null}
                      {activeSettingsSection === "maintenance" ? (
                        <WorkspaceMaintenanceSettings />
                      ) : null}
                      {activeSettingsSection === "notifications" ? <NotificationsSettings /> : null}
                      {activeSettingsSection === "themes" ? <ThemesSettings /> : null}
                      {activeSettingsSection === "startup-animation" ? (
                        <AnimationsSettings />
                      ) : null}
                      {activeSettingsSection === "workspace" ? (
                        <ProjectWorkspaceSettingsSection
                          tourTool={readTourProjectTool(routeSearch)}
                        />
                      ) : null}
                      {activeSettingsSection === "profiles" ? <BrowserProfilesSettings /> : null}
                      {activeSettingsSection === "source-control" ? (
                        <SourceControlSettingsPanel
                          startProviderAction={startProviderAction}
                          providerActionBusy={
                            providerActionSession !== null || managedProviderActionBusy
                          }
                        />
                      ) : null}
                      {activeSettingsSection === "connections" ? (
                        <RemoteMachinesSettings
                          key={reveal?.key ?? "connections"}
                          showProfiles={reveal?.id === "customer-profiles"}
                        />
                      ) : null}
                      {activeSettingsSection === "documentation" ? (
                        <DocumentationSettings onOpenSettingsSection={openSettingsSection} />
                      ) : null}
                      {activeSettingsSection === "agent-plugins" ? (
                        <AgentPluginsSettings
                          onRunCommand={(command, name) =>
                            startProviderAction({
                              provider: "openrouter",
                              providerName: name,
                              command,
                              kind: "plugins",
                            })
                          }
                        />
                      ) : null}
                      {activeSettingsSection === "providers" ? (
                        <ProvidersSettings
                          refreshProviders={refreshProviders}
                          isRefreshingProviders={isRefreshingProviders}
                          startProviderAction={startProviderAction}
                          providerActionBusy={
                            providerActionSession !== null || managedProviderActionBusy
                          }
                        />
                      ) : null}
                      {activeSettingsSection === "keybindings" ? (
                        <KeybindingsSettings
                          keybindings={resolvedKeybindings}
                          onUpsert={handleUpsertKeybinding}
                          onBatchUpsert={handleBatchUpsertKeybindings}
                          onBatchRemove={handleBatchRemoveKeybindings}
                          onRemove={handleRemoveKeybinding}
                          keybindingsConfigPath={keybindingsConfigPath as string}
                          availableEditors={(availableEditors as any) ?? []}
                        />
                      ) : null}
                      {activeSettingsSection === "usage" ? <UsageLimitsPage /> : null}
                      {activeSettingsSection === "diagnostics" ? <DiagnosticsSettings /> : null}
                      {activeSettingsSection === "about" ? <AboutSettings /> : null}
                      {activeSettingsSection === "devices" ? <DeviceSettings /> : null}
                      {activeSettingsSection === "labs" ? (
                        <LabsSettings key={reveal?.key ?? "labs"} revealPane={reveal?.pane} />
                      ) : null}
                      {activeSettingsSection === "teammates" ? <TeammatesSettings /> : null}
                    </SettingsSurface>
                  )}
                </Suspense>
                <footer data-slot="settings-footer">
                  <span>{t("Built around your workflow.")}</span>
                  <span>{t("Settings · Experimental layout")}</span>
                </footer>
              </div>
            </div>
          </div>
        </div>

        <Dialog
          open={providerActionSession !== null && Boolean(loginCwd)}
          onOpenChange={(open) => {
            if (!open) closeProviderAction();
          }}
        >
          {providerActionSession && loginCwd ? (
            <DialogPopup
              showCloseButton={false}
              className="w-[92vw] max-w-5xl h-[640px] max-h-[85vh] overflow-hidden p-0 flex flex-col shadow-2xl border-border/80"
            >
              <div className="flex shrink-0 items-center gap-2 border-b border-border px-4 py-3 sm:px-5">
                {providerActionSession.kind === "install" ? (
                  <DownloadIcon className="size-3.5 shrink-0 text-muted-foreground" />
                ) : providerActionSession.kind === "update" ? (
                  <ArrowUpCircleIcon className="size-3.5 shrink-0 text-muted-foreground" />
                ) : providerActionSession.kind === "logout" ? (
                  <LogOutIcon className="size-3.5 shrink-0 text-muted-foreground" />
                ) : providerActionSession.kind === "plugins" ? (
                  <TerminalIcon className="size-3.5 shrink-0 text-muted-foreground" />
                ) : (
                  <LogInIcon className="size-3.5 shrink-0 text-muted-foreground" />
                )}
                <DialogTitle className="shrink-0 text-sm font-semibold text-foreground">
                  {providerActionSession.kind === "install"
                    ? `Installing ${providerActionSession.providerName}`
                    : providerActionSession.kind === "update"
                      ? `Updating ${providerActionSession.providerName}`
                      : providerActionSession.kind === "logout"
                        ? `Signing out of ${providerActionSession.providerName}`
                        : providerActionSession.kind === "plugins"
                          ? `Plugins · ${providerActionSession.providerName}`
                          : `Signing in to ${providerActionSession.providerName}`}
                </DialogTitle>
                <code className="min-w-0 truncate rounded-control bg-muted px-2.5 py-0.5 text-[11px] font-mono text-muted-foreground">
                  {providerActionSession.command}
                </code>
                <Button
                  size="xs"
                  variant="ghost"
                  className="ms-auto h-6 shrink-0 gap-1 px-2 text-xs text-muted-foreground hover:text-foreground"
                  onClick={closeProviderAction}
                  aria-label="Close provider action terminal"
                >
                  <XIcon className="size-3.5" />
                  {t("Close")}
                </Button>
              </div>
              <DialogDescription className="sr-only">
                Interactive terminal for installing, updating, signing in to, or logging out of a
                provider.
              </DialogDescription>
              <div role="status" aria-live="polite" className="sr-only">
                {providerActionSession.kind === "login"
                  ? "Sign-in terminal opened"
                  : providerActionSession.kind === "logout"
                    ? "Log-out terminal opened"
                    : "Provider command terminal opened"}
              </div>
              {/^npm\s/.test(providerActionSession.command) && (
                <p className="border-b border-border px-4 py-2 text-xs text-muted-foreground">
                  If npm is missing, install Node.js and npm or activate your Node version first. On
                  macOS or Linux, NVM users can try <code>nvm use --lts</code> in this terminal
                  before retrying the command.
                </p>
              )}
              <div className="min-h-0 w-full flex-1 bg-background p-2">
                <ThreadTerminalDrawer
                  variant="embedded"
                  showControls={false}
                  threadId={providerActionSession.threadId}
                  cwd={loginCwd}
                  launchProfiles={
                    providerActionSession.providerInstanceId
                      ? {
                          [DEFAULT_THREAD_TERMINAL_ID]: {
                            providerInstanceId: providerActionSession.providerInstanceId,
                          },
                        }
                      : undefined
                  }
                  height={580}
                  terminalIds={[DEFAULT_THREAD_TERMINAL_ID]}
                  activeTerminalId={DEFAULT_THREAD_TERMINAL_ID}
                  terminalGroups={[{ id: "action", terminalIds: [DEFAULT_THREAD_TERMINAL_ID] }]}
                  activeTerminalGroupId="action"
                  focusRequestId={0}
                  terminalLabels={{
                    [DEFAULT_THREAD_TERMINAL_ID]: providerActionSession.providerName,
                  }}
                  onNewTerminal={() => {}}
                  onActiveTerminalChange={() => {}}
                  onCloseTerminal={closeProviderAction}
                  onHeightChange={() => {}}
                  onAddTerminalContext={() => {}}
                />
              </div>
            </DialogPopup>
          ) : null}
        </Dialog>
      </div>
      {confirmDialog}
    </SettingsEditorialFrame>
  );
}
