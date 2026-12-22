import { cancelCodexSignIn, receiveCodexSignIn } from "./codexSignIn";
import {
  diskIconPath,
  refreshWindowsShellIcons,
  updateWindowsIconShortcuts,
  windowsIconDetails,
  windowsRelaunchCommand,
} from "./windowsAppIcon";
import {
  applyLinuxIconOverride,
  linuxDesktopEntryFolders,
  linuxIconNames,
  refreshLinuxIconTheme,
} from "./linuxAppIcon";
import { installNativeQuickActionsForwarding } from "./nativeQuickActions";
import { createQuitKeyGate, isQuitChord, type QuitConfirmationMode } from "./quitConfirmation";
import { isTabsLogoVariant, resolveTabsLogoVariant } from "@tabs/shared/tabsBrand";
import {
  PROMPT_LINK_SCHEME,
  promptLinkDeepLink,
  readPromptLinkTarget,
} from "@tabs/shared/promptLinks";
import {
  createDesktopPromptLinks,
  PROMPT_LINKS_PENDING_CHANNEL,
  TAKE_PENDING_PROMPT_LINKS_CHANNEL,
} from "./desktopPromptLinks";
import {
  createDesktopBrowserLinks,
  DESKTOP_BROWSER_LINKS_PENDING_CHANNEL,
  TAKE_PENDING_BROWSER_LINKS_CHANNEL,
} from "./desktopBrowserLinks";
import {
  findDownloadedInstaller,
  installedMacApplication,
  trashVerifiedInstaller,
} from "./installerCleanup";
import { generateCommitDraft } from "./commitDraftClient";
import { extensionHostVersion } from "./extensionHostVersion";
import {
  AGENT_STOP_ALL_ACCELERATOR,
  backendStdio,
  formatAboutCommitHash,
  physicalInputStopShortcut,
  resolveBackendCommitHash,
  stopBackendPhysicalInput,
  writeBackendBootstrap,
} from "./backendBootstrap";
import { waitForBackendListener } from "./backendReadiness";
import {
  lastWorkingReleaseUrl,
  parseStartupRecoveryAction,
  startupRecoveryPage,
  startupRecoveryUpdateVersion,
  TABS_RELEASES_URL,
} from "./startupRecovery";
import { createStartupWindowReveal } from "./startupWindowReveal";
import { officialExchangeTrust } from "./officialExchangeTrust";
import { fetchExchangeListingAsset } from "./exchangeListingAsset";
import { RegistryTrustStore, DEFAULT_EXCHANGE_ORIGIN } from "./registryTrustStore";
import { activateWithExchangeRefresh } from "./extensionActivation";
import { publishDesktopResources } from "./desktopResourceTelemetry";
import { createBackendStartupErrorDecoder } from "@tabs/shared/backendStartup";
import desktopPackage from "../package.json" with { type: "json" };
import { isTrustedIpcFrame, isTrustedTabsUrl } from "./ipcSecurity";
import {
  createDeviceScreenshotAuthorizationRequests,
  DEVICE_SCREENSHOT_AUTHORIZATION_REPLY_CHANNEL,
} from "./deviceScreenshotAuthorizationIpc";
import { AgentsWindowManager } from "./agentsWindowManager";
import { isLightDesktopTheme } from "./desktopTheme";
import { desktopZoomFactor, desktopZoomMenu } from "./desktopZoom";
import { resolveDesktopMenuLocale, translateDesktopMenu } from "./desktopMenuI18n";
import {
  publishWindowFullscreen,
  resolveDesktopTitleBarOptions,
  updateWindowControlsOverlay,
} from "./windowTitleBar";
import { DataRecovery } from "./dataRecovery";
import { probeBrowserReadiness } from "./browserReadiness";
import { BROWSER_CAPTURE_PREVIEW_SCHEME, BrowserCapturePreviews } from "./browserCapturePreviews";
import type {
  BrowserComparisonInput,
  DesktopPreviewTunnelTarget,
  EnvironmentId,
  ThreadId,
} from "@tabs/contracts";
import * as ChildProcess from "node:child_process";
import * as Crypto from "node:crypto";
import * as FS from "node:fs";
import * as OS from "node:os";
import * as Path from "node:path";
import { createClerkBridge } from "@clerk/electron";
import { storage as clerkStorage } from "@clerk/electron/storage";

import {
  app,
  BrowserWindow,
  screen,
  clipboard,
  dialog,
  globalShortcut,
  ipcMain,
  Menu,
  nativeImage,
  nativeTheme,
  powerMonitor,
  protocol,
  safeStorage,
  session,
  shell,
  systemPreferences,
} from "electron";
import type { MenuItemConstructorOptions } from "electron";
import * as Effect from "effect/Effect";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";
import {
  BROWSER_ANNOTATION_COMPLETE,
  BROWSER_ANNOTATION_GUEST_EVENT,
  BROWSER_ANNOTATION_OPEN,
  BROWSER_ANNOTATION_UPDATE,
} from "./browserAnnotationChannels";
import type {
  DesktopIconTheme,
  DesktopTheme,
  DesktopUpdateActionResult,
  DesktopUpdateState,
  DesktopSshEnvironmentTarget,
  DesktopExtensionBoundsInput,
  DesktopExtensionViewInput,
  DesktopExchangeListing,
  TabsExtensionAssignment,
} from "@tabs/contracts";
import {
  BrowserImportInput,
  DESKTOP_PHYSICAL_INPUT_STOPPED,
  DesktopBrowserAnnotationCompleteSchema,
  DesktopBrowserAnnotationOpenSchema,
  DesktopBrowserAnnotationStateSchema,
  ORCHESTRATION_PROTOCOL_QUERY_PARAM,
  ORCHESTRATION_PROTOCOL_VERSION,
  ResolvedKeybindingsConfig,
} from "@tabs/contracts";
import { DEFAULT_DESKTOP_ICON_THEME } from "@tabs/contracts/settings";
import { autoUpdater } from "electron-updater";
import { DEFAULT_KEYBINDINGS, parseKeybindingShortcut } from "@tabs/shared/keybindings";
import type { KeybindingShortcut } from "@tabs/contracts";

import type {
  ContextMenuItem,
  DesktopCloneRepositoryInput,
  DesktopCloneRepositoryResult,
  PickFileOptions,
  PickFolderOptions,
} from "@tabs/contracts";
import { NetService, layer as netServiceLayer } from "@tabs/shared/Net";
import { RotatingFileSink } from "@tabs/shared/logging";
import { showDesktopConfirmDialog } from "./confirmDialog";
import { DesktopShutdown, layer as shutdownLayer } from "./app/DesktopShutdown";
import { syncShellEnvironment } from "./syncShellEnvironment";
import { getAutoUpdateDisabledReason, shouldBroadcastDownloadProgress } from "./updateState";
import {
  createInitialDesktopUpdateState,
  reduceDesktopUpdateStateOnCheckFailure,
  reduceDesktopUpdateStateOnCheckStart,
  reduceDesktopUpdateStateOnDownloadComplete,
  reduceDesktopUpdateStateOnDownloadFailure,
  reduceDesktopUpdateStateOnDownloadProgress,
  reduceDesktopUpdateStateOnDownloadStart,
  reduceDesktopUpdateStateOnInstallFailure,
  reduceDesktopUpdateStateOnInstallStart,
  reduceDesktopUpdateStateOnNoUpdate,
  reduceDesktopUpdateStateOnUpdateAvailable,
} from "./updateMachine";
import { isArm64HostRunningIntelBuild, resolveDesktopRuntimeInfo } from "./runtimeArch";
import { MacPreviewUpdater } from "./macPreviewUpdater";
import {
  assertUpdateInstallEnvironment,
  assertWindowsInstallerReady,
  downloadNativeUpdateWithFallback,
  handOffNativeUpdateAfterCleanup,
} from "./desktopUpdaterRuntime";
import {
  prepareLinuxAppImageUpdate,
  type PreparedLinuxAppImageUpdate,
} from "./linuxAppImageUpdater";
import { CodeHostManager, resolveCodeHostConfig } from "./codeHostManager";
import { clearLegacyEditorCaches } from "./editorCache";
import { BrowserHostManager } from "./browserHostManager";
import { BrowserRecordingPermission } from "./browserRecordingPermission";
import {
  DesktopLoopbackTunnel,
  PREVIEW_TUNNEL_ACCESS_RESPONSE_CHANNEL,
  PREVIEW_TUNNEL_INVALIDATE_CHANNEL,
} from "./preview/LoopbackTunnel";
import {
  resolveDesktopBaseDir,
  resolveDesktopStateDir,
  resolveKnownUserDataPathsWithFs,
  resolveUserDataPathWithFs,
} from "./userDataPath";
import { resetTabsUserData } from "./userDataReset";
import { parseExtensionNotebookRequest } from "./extensionNotebookRequest";
import { ExtensionViewManager } from "./extensionViewManager";
import { RegistryCredentials, registryFetch } from "./registryCredentials";
import { ExtensionAiBrokerServer } from "./extensionAiBrokerServer";
import { configuredExchangeOrigin, discoverExchangePage } from "./exchangeCatalog";
import { ExchangeUpdateMonitor } from "./exchangeUpdateMonitor";
import { ExchangeAutomaticUpdater } from "./exchangeAutomaticUpdater";
import { ExchangeSignedMetadataHints } from "./exchangeSignedMetadataHints";
import { configuredExchangeTrust, ExchangeInstallService } from "./exchangeInstall";
import { NativeViewStackCoordinator } from "./nativeViewStackCoordinator";
import {
  normalizeNotificationToasts,
  NotificationOverlayManager,
} from "./notificationOverlayManager";
import { TourMascotOverlay } from "./tourMascotOverlay";
import {
  TOUR_CHECKLIST_INPUT_CHANNEL,
  TOUR_CHECKLIST_SYNC_CHANNEL,
  TourChecklistOverlay,
} from "./tourChecklistOverlay";
import {
  ensureRuntimeInstalled,
  isRuntimeInstalled,
  resolveInstalledRuntimeDir,
  type RuntimeInstallProgress,
} from "./codeOssRuntimeInstaller";
import { DesktopCaptureCoordinator } from "./capture/DesktopCaptureCoordinator";
import { AppleSpeechManager } from "./speech/AppleSpeech";
import { registerAppleSpeechIpcHandlers } from "./ipc/appleSpeech";
import type { DesktopCaptureOptions } from "@tabs/contracts";
import { CodeControlChannel } from "./codeControlChannel";
import { createDesktopTailscaleServe } from "./tailscaleServe";
import {
  CODE_CHROME_COMMANDS,
  DEFAULT_CODE_CHROME_STATE,
  type CodeChromeState,
} from "@tabs/shared/codeChrome";
import {
  createNativeCodeHostMainBackend,
  type NativeCodeHostMainBackend,
} from "./nativeCodeHostMain";
import { findNativeCodeHostURLs, isNativeCodeHostURL } from "./nativeCodeHostUrl";
import {
  createSshEnvironmentBridge,
  resolveSshPasswordPrompt,
  type SshEnvironmentBridge,
} from "./sshEnvironmentBridge";

// Prevent EPIPE crashes when pipes are closed unexpectedly (e.g. parent process killed)
process.stdout.on("error", () => {});
process.stderr.on("error", () => {});

let shellEnvironmentHydrated = false;
const shellEnvironmentReady = syncShellEnvironment().then((ready) => {
  shellEnvironmentHydrated = ready;
});

const PICK_FOLDER_CHANNEL = "desktop:pick-folder";
const CLONE_REPOSITORY_CHANNEL = "desktop:clone-repository";
const PICK_FILE_CHANNEL = "desktop:pick-file";
const CONFIRM_CHANNEL = "desktop:confirm";
const SET_THEME_CHANNEL = "desktop:set-theme";
const SET_ICON_THEME_CHANNEL = "desktop:set-icon-theme";
const GET_LANGUAGE_PREFERENCE_CHANNEL = "desktop:get-language";
const SET_LANGUAGE_PREFERENCE_CHANNEL = "desktop:set-language";
const GET_PREFERRED_SYSTEM_LANGUAGES_CHANNEL = "desktop:get-preferred-system-languages";
const SET_AI_PROVIDER_CHANNEL = "desktop:set-ai-provider";
const SET_ZOOM_FACTOR_CHANNEL = "desktop:set-zoom-factor";
const CONTEXT_MENU_CHANNEL = "desktop:context-menu";
const OPEN_EXTERNAL_CHANNEL = "desktop:open-external";
const OPEN_POPOUT_WINDOW_CHANNEL = "desktop:open-popout-window";
const MENU_ACTION_CHANNEL = "desktop:menu-action";
const BROWSER_CONTEXT_MENU_READY_CHANNEL = "desktop:browser-context-menu-ready";
const BROWSER_CONTEXT_MENU_RESOLVE_CHANNEL = "desktop:browser-context-menu-resolve";
const EDIT_CONTEXT_MENU_CHANNEL = "desktop:edit-context-menu";
const REPLACE_MISSPELLING_CHANNEL = "desktop:replace-misspelling";
const ADD_TO_DICTIONARY_CHANNEL = "desktop:add-to-dictionary";
const APP_CLOSING_CHANNEL = "desktop:app-closing";
const APP_SETTINGS_FLUSH_DONE_CHANNEL = "desktop:settings-flush-done";
const QUIT_CONFIRMATION_REQUEST_CHANNEL = "desktop:quit-confirmation-request";
const QUIT_CONFIRMATION_RESPONSE_CHANNEL = "desktop:quit-confirmation-response";
const GET_CONFIRM_BEFORE_QUIT_CHANNEL = "desktop:get-confirm-before-quit";
const SET_CONFIRM_BEFORE_QUIT_CHANNEL = "desktop:set-confirm-before-quit";
const GET_QUIT_KEY_MODE_CHANNEL = "desktop:get-quit-key-mode";
const SET_QUIT_KEY_MODE_CHANNEL = "desktop:set-quit-key-mode";
const QUIT_KEY_PROGRESS_CHANNEL = "desktop:quit-key-progress";
const RESET_TABS_USER_DATA_CHANNEL = "desktop:reset-tabs-user-data";
const GET_BACKEND_STARTUP_ERROR_CHANNEL = "desktop:get-backend-startup-error";
const GET_TABS_DATA_RESET_STARTUP_ERROR_CHANNEL = "desktop:get-data-reset-startup-error";
const RESET_TABS_USER_DATA_ARG = "--tabs-reset-user-data";
const UPDATE_STATE_CHANNEL = "desktop:update-state";
const UPDATE_GET_STATE_CHANNEL = "desktop:update-get-state";
const UPDATE_RETRY_CHECK_CHANNEL = "desktop:update-retry-check";
const UPDATE_CHECK_CHANNEL = "desktop:update-check";
const UPDATE_DOWNLOAD_CHANNEL = "desktop:update-download";
const UPDATE_INSTALL_CHANNEL = "desktop:update-install";
const GET_WS_URL_CHANNEL = "desktop:get-ws-url";
const WAIT_FOR_BACKEND_READY_CHANNEL = "desktop:wait-for-backend-ready";
const GET_LOCAL_ENVIRONMENT_BOOTSTRAPS_CHANNEL = "desktop:get-local-environment-bootstraps";
const GET_CONNECTION_CATALOG_CHANNEL = "desktop:get-connection-catalog";
const SET_CONNECTION_CATALOG_CHANNEL = "desktop:set-connection-catalog";
const CLEAR_CONNECTION_CATALOG_CHANNEL = "desktop:clear-connection-catalog";
const DISCOVER_SSH_HOSTS_CHANNEL = "desktop:discover-ssh-hosts";
const ENSURE_SSH_ENVIRONMENT_CHANNEL = "desktop:ensure-ssh-environment";
const DISCONNECT_SSH_ENVIRONMENT_CHANNEL = "desktop:disconnect-ssh-environment";
const FETCH_SSH_ENVIRONMENT_DESCRIPTOR_CHANNEL = "desktop:fetch-ssh-environment-descriptor";
const BOOTSTRAP_SSH_BEARER_SESSION_CHANNEL = "desktop:bootstrap-ssh-bearer-session";
const FETCH_SSH_SESSION_STATE_CHANNEL = "desktop:fetch-ssh-session-state";
const ISSUE_SSH_WEBSOCKET_TOKEN_CHANNEL = "desktop:issue-ssh-websocket-token";
const RESOLVE_SSH_PASSWORD_PROMPT_CHANNEL = "desktop:resolve-ssh-password-prompt";
const SYSTEM_RESUME_CHANNEL = "desktop:system-resume";
const HOST_POWER_GET_CHANNEL = "desktop:host-power:get";
const HOST_POWER_CHANGED_CHANNEL = "desktop:host-power:changed";
const CODE_HOST_GET_STATE_CHANNEL = "desktop:code-host:get-state";
const CODE_HOST_ENSURE_SESSION_CHANNEL = "desktop:code-host:ensure-session";
const CODE_HOST_ACTIVATE_SESSION_CHANNEL = "desktop:code-host:activate-session";
const CODE_HOST_HIDE_SESSION_CHANNEL = "desktop:code-host:hide-session";
const CODE_HOST_SETTINGS_OPEN_CHANNEL = "desktop:code-host:settings-open";
const CODE_HOST_CAPTURE_SESSION_CHANNEL = "desktop:code-host:capture-session";
const CODE_HOST_OPEN_FILE_CHANNEL = "desktop:code-host:open-file";
const CODE_HOST_SET_BOUNDS_CHANNEL = "desktop:code-host:set-bounds";
const CODE_HOST_SYNC_SESSIONS_CHANNEL = "desktop:code-host:sync-sessions";
// Native Code-tab chrome ↔ embedded workbench command bridge (see
// codeControlChannel.ts). The renderer invokes run-command; main pushes
// chrome-state updates back to the renderer.
const CODE_HOST_RUN_COMMAND_CHANNEL = "vscode:tabs-code-host:run-command";
const CODE_HOST_GET_CHROME_STATE_CHANNEL = "desktop:code-host:get-chrome-state";
const CODE_HOST_CHROME_STATE_CHANNEL = "desktop:code-host:chrome-state";
const BROWSER_HOST_SET_SHORTCUTS_CHANNEL = "desktop:browser-host:set-shortcuts";
const BROWSER_HOST_GET_STATE_CHANNEL = "desktop:browser-host:get-state";
const EXTENSION_LIST_CHANNEL = "desktop:extension:list";
const EXTENSION_CHANGED_CHANNEL = "desktop:extension:changed";
const EXTENSION_DISCOVER_CHANNEL = "desktop:extension:discover";
const EXTENSION_CHECK_UPDATE_CHANNEL = "desktop:extension:check-update";
const EXTENSION_EXCHANGE_AVAILABLE_CHANNEL = "desktop:extension:exchange-available";
const EXTENSION_EXCHANGE_PREPARE_CHANNEL = "desktop:extension:exchange-prepare";
const EXTENSION_EXCHANGE_CONFIRM_CHANNEL = "desktop:extension:exchange-confirm";
const EXTENSION_EXCHANGE_CANCEL_CHANNEL = "desktop:extension:exchange-cancel";
const EXTENSION_UNINSTALL_CHANNEL = "desktop:extension:uninstall";
const EXTENSION_SET_DISABLED_CHANNEL = "desktop:extension:set-disabled";
const EXTENSION_SET_UPDATES_PINNED_CHANNEL = "desktop:extension:set-updates-pinned";
const EXTENSION_INSTALL_DEV_CHANNEL = "desktop:extension:install-dev";
const EXTENSION_RELOAD_DEV_CHANNEL = "desktop:extension:reload-dev";
const EXCHANGE_LISTING_ASSET_CHANNEL = "desktop:extension:listing-asset";
const REGISTRY_CONNECTION_CHANNEL = "desktop:extension:registry-connection";
const REGISTRY_CONFIGURE_CHANNEL = "desktop:extension:registry-configure";
const REGISTRY_CREDENTIAL_CHANNEL = "desktop:extension:registry-credential";
const EXTENSION_INSTALL_LOCAL_PACKAGE_CHANNEL = "desktop:extension:install-local-package";
const EXTENSION_ASSIGN_CHANNEL = "desktop:extension:assign";
const EXTENSION_ADD_PROFILE_CHANNEL = "desktop:extension:add-profile";
const EXTENSION_CREDENTIALS_LIST_CHANNEL = "desktop:extension:credentials-list";
const EXTENSION_CREDENTIAL_SET_CHANNEL = "desktop:extension:credential-set";
const EXTENSION_ACTIVATE_CHANNEL = "desktop:extension:activate";
export const EXTENSION_VIEW_ERROR_CHANNEL = "desktop:extension:view-error";
const EXTENSION_SET_BOUNDS_CHANNEL = "desktop:extension:set-bounds";
const EXTENSION_CAPTURE_CHANNEL = "desktop:extension:capture";
const BROWSER_HOST_SET_REST_CHANNEL = "desktop:browser-host:set-rest-after";
const EXTENSION_PALETTE_COMMAND_CHANNEL = "desktop:extension:palette-command";
const EXTENSION_HIDE_CHANNEL = "desktop:extension:hide";
const EXTENSION_STORAGE_CHANNEL = "desktop:extension:storage";
const EXTENSION_WORKSPACE_READ_CHANNEL = "desktop:extension:workspace-read";
const EXTENSION_GIT_STATUS_CHANNEL = "desktop:extension:git-status";
const EXTENSION_NOTEBOOK_CHANNEL = "desktop:extension:notebook";
const EXTENSION_NETWORK_GET_CHANNEL = "desktop:extension:network-get";
const EXTENSION_LOGIC_INVOKE_CHANNEL = "desktop:extension:logic-invoke";
const WRITE_CLIPBOARD_TEXT_CHANNEL = "desktop:clipboard:write-text";
const READ_CLIPBOARD_TEXT_CHANNEL = "desktop:clipboard:read-text";
const DESKTOP_CAPTURE_SCREEN_CHANNEL = "desktop:capture:screen";
const DESKTOP_CAPTURE_GET_PERMISSION_CHANNEL = "desktop:capture:get-permission";
const PHYSICAL_INPUT_STOP_SHORTCUT_CHANNEL = "desktop:physical-input:stop-shortcut";
const DESKTOP_CAPTURE_REQUEST_PERMISSION_CHANNEL = "desktop:capture:request-permission";
const BROWSER_HOST_GET_SESSION_STATE_CHANNEL = "desktop:browser-host:get-session-state";
const BROWSER_HOST_ENSURE_SESSION_CHANNEL = "desktop:browser-host:ensure-session";
const BROWSER_HOST_ACTIVATE_SESSION_CHANNEL = "desktop:browser-host:activate-session";
const BROWSER_HOST_HIDE_SESSION_CHANNEL = "desktop:browser-host:hide-session";
const BROWSER_HOST_NAVIGATE_SESSION_CHANNEL = "desktop:browser-host:navigate-session";
const BROWSER_HOST_RELOAD_SESSION_CHANNEL = "desktop:browser-host:reload-session";
const BROWSER_HOST_STOP_SESSION_CHANNEL = "desktop:browser-host:stop-session";
const BROWSER_HOST_SET_ZOOM_CHANNEL = "desktop:browser-host:set-zoom";
const BROWSER_HOST_FIND_CHANNEL = "desktop:browser-host:find";
const BROWSER_HOST_STOP_FIND_CHANNEL = "desktop:browser-host:stop-find";
const BROWSER_HOST_SET_AUDIO_MUTED_CHANNEL = "desktop:browser-host:set-audio-muted";
const BROWSER_HOST_OPEN_PICTURE_IN_PICTURE_CHANNEL = "desktop:browser-host:open-picture-in-picture";
const BROWSER_HOST_CLOSE_PICTURE_IN_PICTURE_CHANNEL =
  "desktop:browser-host:close-picture-in-picture";
const BROWSER_HOST_SET_COLOR_SCHEME_CHANNEL = "desktop:browser-host:set-color-scheme";
const BROWSER_HOST_BACK_SESSION_CHANNEL = "desktop:browser-host:back-session";
const BROWSER_HOST_FORWARD_SESSION_CHANNEL = "desktop:browser-host:forward-session";
const BROWSER_HOST_TOGGLE_DEVTOOLS_CHANNEL = "desktop:browser-host:toggle-devtools";
const BROWSER_HOST_AUTOMATION_CHANNEL = "desktop:browser-host:automation";
const BROWSER_HOST_CAPTURE_SESSION_CHANNEL = "desktop:browser-host:capture-session";
const BROWSER_HOST_CAPTURE_SCREENSHOT_CHANNEL = "desktop:browser-host:capture-screenshot";
const BROWSER_HOST_MEDIA_SOURCE_CHANNEL = "desktop:browser-host:media-source";
const BROWSER_HOST_SAVE_RECORDING_CHANNEL = "desktop:browser-host:save-recording";
const BROWSER_HOST_EXPORT_CAPTURE_CHANNEL = "desktop:browser-host:export-capture";
const BROWSER_HOST_LIST_CAPTURES_CHANNEL = "desktop:browser-host:list-captures";
const BROWSER_HOST_PREVIEW_CAPTURE_CHANNEL = "desktop:browser-host:preview-capture";
const BROWSER_HOST_OPEN_CAPTURE_CHANNEL = "desktop:browser-host:open-capture";
const BROWSER_HOST_DELETE_CAPTURES_CHANNEL = "desktop:browser-host:delete-captures";
const BROWSER_HOST_PICK_ELEMENT_CHANNEL = "desktop:browser-host:pick-element";
const BROWSER_HOST_REVEAL_ARTIFACT_CHANNEL = "desktop:browser-host:reveal-artifact";
const BROWSER_HOST_COPY_ARTIFACT_CHANNEL = "desktop:browser-host:copy-artifact";
const BROWSER_HOST_SET_BOUNDS_CHANNEL = "desktop:browser-host:set-bounds";
const BROWSER_HOST_SYNC_SESSIONS_CHANNEL = "desktop:browser-host:sync-sessions";
const CODE_HOST_RECREATE_SESSION_CHANNEL = "desktop:code-host:recreate-session";
const BROWSER_HOST_RECREATE_SESSION_CHANNEL = "desktop:browser-host:recreate-session";
const BROWSER_HOST_CLEAR_SESSION_DATA_CHANNEL = "desktop:browser-host:clear-session-data";
const BROWSER_HOST_CLEAR_PROFILE_DATA_CHANNEL = "desktop:browser-host:clear-profile-data";
const BROWSER_HOST_OPEN_PROFILE_LOGIN_WINDOW_CHANNEL =
  "desktop:browser-host:open-profile-login-window";
const BROWSER_HOST_GET_PROFILE_DOMAINS_CHANNEL = "desktop:browser-host:get-profile-domains";
const BROWSER_HOST_INSPECT_PROFILE_CHANNEL = "desktop:browser-host:inspect-profile";
const BROWSER_HOST_CLEAR_PROFILE_DOMAIN_CHANNEL = "desktop:browser-host:clear-profile-domain";
const BROWSER_HOST_LIST_IMPORT_SOURCES_CHANNEL = "desktop:browser-host:list-import-sources";
const BROWSER_HOST_IMPORT_COOKIES_CHANNEL = "desktop:browser-host:import-cookies";
const BROWSER_HOST_RESPOND_PERMISSION_CHANNEL = "desktop:browser-host:respond-permission";
const BROWSER_HOST_GET_PROFILE_PERMISSIONS_CHANNEL = "desktop:browser-host:get-profile-permissions";
const BROWSER_HOST_REVOKE_PROFILE_PERMISSION_CHANNEL =
  "desktop:browser-host:revoke-profile-permission";
const BROWSER_HOST_TAKE_CONTROL_CHANNEL = "desktop:browser-host:take-control";
const BROWSER_HOST_RESUME_AGENT_CHANNEL = "desktop:browser-host:resume-agent";
const BROWSER_HOST_ASSIGN_TAB_TASK_CHANNEL = "desktop:browser-host:assign-tab-task";
const BROWSER_HOST_RETAIN_TAB_CHANNEL = "desktop:browser-host:retain-tab";
const BROWSER_HOST_CLEANUP_AGENT_TABS_CHANNEL = "desktop:browser-host:cleanup-agent-tabs";
const BROWSER_HOST_DESTROY_SESSION_CHANNEL = "desktop:browser-host:destroy-session";
const BROWSER_HOST_GET_RECENTLY_CLOSED_CHANNEL = "desktop:browser-host:get-recently-closed";
const BROWSER_HOST_RESTORE_RECENTLY_CLOSED_CHANNEL = "desktop:browser-host:restore-recently-closed";
const NOTIFICATION_OVERLAY_SYNC_CHANNEL = "desktop:notification-overlay:sync";
const NOTIFICATION_OVERLAY_ACTION_CHANNEL = "desktop:notification-overlay:action";
const NOTIFICATION_OVERLAY_DISMISS_CHANNEL = "desktop:notification-overlay:dismiss";
const NOTIFICATION_OVERLAY_REPORT_BOUNDS_CHANNEL = "desktop:notification-overlay:report-bounds";
const NOTIFICATION_OVERLAY_RESTORE_FOCUS_CHANNEL = "desktop:notification-overlay:restore-focus";

function readBrowserSessionId(input: unknown): string | undefined {
  const value = (input as { sessionId?: unknown }).sessionId;
  return typeof value === "string" ? value : undefined;
}
const VSCODE_FETCH_SHELL_ENV_CHANNEL = "vscode:fetchShellEnv";
const VSCODE_TOGGLE_DEVTOOLS_CHANNEL = "vscode:toggleDevTools";
const VSCODE_OPEN_DEVTOOLS_CHANNEL = "vscode:openDevTools";
const VSCODE_RELOAD_WINDOW_CHANNEL = "vscode:reloadWindow";
const VSCODE_NOTIFY_ZOOM_LEVEL_CHANNEL = "vscode:notifyZoomLevel";
const isDevelopment = Boolean(process.env.VITE_DEV_SERVER_URL || !app.isPackaged);
const BASE_DIR = resolveDesktopBaseDir(isDevelopment);
const STATE_DIR = resolveDesktopStateDir(BASE_DIR, isDevelopment);
const DESKTOP_THEME_STATE_PATH = Path.join(STATE_DIR, "desktop-theme.json");
const DESKTOP_SCHEME = "tabs";
// In packaged apps, ROOT_DIR should point to the Resources directory, not inside the asar.
// __dirname in packaged app: /path/to/Tabs.app/Contents/Resources/app.asar/apps/desktop/dist-electron
// We need ROOT_DIR to be: /path/to/Tabs.app/Contents/Resources (where tabs-code-oss lives).
//
// IMPORTANT: This MUST be a function call — a top-level ternary referencing `app.isPackaged`
// gets tree-shaken by tsdown/esbuild because the bundler evaluates the electron import as
// a static external and folds the branch away.  A function body is opaque to the bundler.
function resolveRootDir(): string {
  // Dynamic require ensures the bundler cannot statically evaluate this branch.
  const _electron = require("electron") as typeof import("electron");
  if (_electron.app.isPackaged && process.resourcesPath) {
    return process.resourcesPath;
  }
  return Path.resolve(__dirname, "../../..");
}

type PersistedDesktopTheme = {
  themeId: string;
  preference?: string;
  appearanceMode?: "system" | "light" | "dark";
  customConfig?: unknown;
  fontPreferences?: unknown;
};

function getSafeAppearanceMode(raw: unknown): "system" | "light" | "dark" | null {
  return raw === "system" || raw === "light" || raw === "dark" ? raw : null;
}

function loadPersistedDesktopTheme(): PersistedDesktopTheme | null {
  try {
    const parsed = JSON.parse(FS.readFileSync(DESKTOP_THEME_STATE_PATH, "utf8")) as Record<
      string,
      unknown
    >;
    const themeId = getSafeTheme(parsed.themeId);
    const preference = getSafeTheme(parsed.preference);
    const appearanceMode = getSafeAppearanceMode(parsed.appearanceMode);
    return themeId
      ? {
          themeId,
          ...(preference ? { preference } : null),
          ...(appearanceMode ? { appearanceMode } : null),
          customConfig: parsed.customConfig,
          fontPreferences: parsed.fontPreferences,
        }
      : null;
  } catch {
    return null;
  }
}

function savePersistedDesktopTheme(theme: PersistedDesktopTheme): void {
  try {
    FS.mkdirSync(Path.dirname(DESKTOP_THEME_STATE_PATH), { recursive: true });
    FS.writeFileSync(DESKTOP_THEME_STATE_PATH, `${JSON.stringify(theme, null, 2)}\n`, "utf8");
  } catch {
    // Theme persistence is best-effort; renderer storage remains the fallback.
  }
}

const ROOT_DIR = resolveRootDir();

const APP_BASE_NAME = "Tabs";
const APP_DISPLAY_NAME = isDevelopment ? "Tabs Dev" : APP_BASE_NAME;
const APP_USER_MODEL_ID = isDevelopment ? "com.tabs.app.dev" : "com.tabs.app";
const ELECTRON_USER_DATA_PATH = resolveUserDataPathWithFs({ isDevelopment });
app.setPath("userData", ELECTRON_USER_DATA_PATH);

app.setName(APP_DISPLAY_NAME);
if (process.platform === "win32") app.setAppUserModelId(APP_USER_MODEL_ID);
// Own the lock on every platform before touching saved data. Clerk reuses it.
if (!app.requestSingleInstanceLock()) app.exit(0);

const recoveryVersion = extensionHostVersion(app);
const recoveryCodeStateDir = Path.join(
  process.env.TABS_HOME?.trim() || Path.join(OS.homedir(), ".tabs"),
  "userdata",
);
let dataRecoveryStartupError: string | null = null;
let dataRecoveryNotice: string | null = null;
let dataRecovery: DataRecovery | null = null;
// Recovery runs before log capture exists; keep its cost for the launch log so a
// slow pre-window phase is visible instead of an unexplained gap.
let dataRecoveryStartupSummary: string | null = null;
const dataRecoveryStartedAt = performance.now();
const restorePrefix = "--tabs-restore-backup=";
const versionSwitchPrefix = "--tabs-prepare-version=";
const versionSwitchArgument = process.argv.find((argument) =>
  argument.startsWith(versionSwitchPrefix),
);
const restoreArgument = process.argv.find((argument) => argument.startsWith(restorePrefix));
const backupRequested = process.argv.includes("--tabs-backup-now");
const recoveryArguments = process.argv.filter(
  (argument) =>
    argument.startsWith(restorePrefix) ||
    argument.startsWith(versionSwitchPrefix) ||
    argument === "--tabs-backup-now",
);
for (const argument of recoveryArguments) process.argv.splice(process.argv.indexOf(argument), 1);
try {
  dataRecovery = new DataRecovery(
    process.env.TABS_DESKTOP_BACKUP_DIR?.trim() ||
      Path.join(BASE_DIR, "backups", isDevelopment ? "desktop-dev" : "desktop"),
    [STATE_DIR, Path.join(BASE_DIR, "userdata"), ELECTRON_USER_DATA_PATH, recoveryCodeStateDir],
    recoveryVersion,
  );
  // The shared Code store may be selected by a different development/profile window.
  dataRecovery.acquireLocks();
  if (versionSwitchArgument) {
    dataRecovery.prepareVersionSwitch(versionSwitchArgument.slice(versionSwitchPrefix.length));
    dataRecovery.releaseLocks();
    // The next launch must be the matching target release, not this controller.
    app.exit(0);
  } else if (restoreArgument) {
    dataRecovery.recoverInterruptedRestore();
    dataRecovery.restore(restoreArgument.slice(restorePrefix.length));
    dataRecovery.releaseLocks();
    app.relaunch({ args: process.argv.slice(1) });
    app.exit(0);
  } else if (app.isPackaged || process.env.TABS_ENABLE_DEV_BACKUPS === "1" || backupRequested) {
    const result = dataRecovery.startup();
    dataRecoveryStartupSummary = `data recovery startup durationMs=${Math.round(performance.now() - dataRecoveryStartedAt)} snapshot=${result.backup ? "created" : result.restored ? "restored" : "skipped"}`;
    if (result.restored) {
      dataRecovery.releaseLocks();
      app.relaunch({ args: process.argv.slice(1) });
      app.exit(0);
    }
    if (backupRequested) dataRecovery.create("manual");
  }
  dataRecoveryNotice = dataRecovery.notice();
} catch (error) {
  dataRecoveryStartupError = `Tabs paused startup to protect your saved data. ${error instanceof Error ? error.message : String(error)}`;
  console.error("[data-recovery]", dataRecoveryStartupError);
}
app.once("will-quit", () => dataRecovery?.releaseLocks());

// Recovery has no authentication shell and must not open the saved auth store.
const clerkBridge = dataRecoveryStartupError
  ? { isPrimaryInstance: true, cleanup() {} }
  : createClerkBridge({
      storage: clerkStorage({ path: STATE_DIR }),
      manageSingleInstanceLock: false,
      passkeys: true,
      renderer: { scheme: DESKTOP_SCHEME, host: "app" },
    });
// Register the complete set after Clerk, which also registers the Tabs scheme.
registerPrivilegedSchemes();
app.once("will-quit", () => clerkBridge.cleanup());

let tabsDataResetStartupError: string | null = null;
const tabsDataResetRequested = process.argv.includes(RESET_TABS_USER_DATA_ARG);
for (
  let index = process.argv.indexOf(RESET_TABS_USER_DATA_ARG);
  index >= 0;
  index = process.argv.indexOf(RESET_TABS_USER_DATA_ARG)
) {
  process.argv.splice(index, 1);
}
if (tabsDataResetRequested && dataRecovery?.ownsStores) {
  try {
    resetTabsUserData({
      baseDir: BASE_DIR,
      stateDir: STATE_DIR,
      electronProfileDirs: resolveKnownUserDataPathsWithFs({ isDevelopment }),
      homeDir: OS.homedir(),
    });
  } catch (error) {
    tabsDataResetStartupError =
      error instanceof Error ? error.message : "Tabs could not clear all local data.";
    console.error("[data-reset] failed during startup", error);
  }
}
const LOG_DIR = Path.join(STATE_DIR, "logs");
const DEV_DESKTOP_LOG_PATH = Path.join(STATE_DIR, "desktop-dev.log");
const DESKTOP_PREFERENCES_PATH = Path.join(STATE_DIR, "desktop-preferences.json");
const LOG_FILE_MAX_BYTES = 10 * 1024 * 1024;
const LOG_FILE_MAX_FILES = 10;

type DesktopPreferences = {
  iconTheme?: DesktopIconTheme;
  language?: string;
  confirmBeforeQuit?: boolean;
  /** Absent means the quit key opens the confirmation dialog, as it always has. */
  quitKeyMode?: Exclude<QuitConfirmationMode, "direct"> | "dialog";
};
const APP_RUN_ID = Crypto.randomBytes(6).toString("hex");
const AUTO_UPDATE_STARTUP_DELAY_MS = 15_000;
const AUTO_UPDATE_POLL_INTERVAL_MS = 4 * 60 * 60 * 1000;
const DESKTOP_UPDATE_ALLOW_PRERELEASE = desktopPackage.tabsReleaseChannel === "beta";
const DESKTOP_UPDATE_CHANNEL = DESKTOP_UPDATE_ALLOW_PRERELEASE ? "beta" : "latest";

type DesktopUpdateErrorContext = DesktopUpdateState["errorContext"];

let mainWindow: BrowserWindow | null = null;
let startupRecoveryWindow: BrowserWindow | null = null;
let startupRecoveryDetails: string | null = null;
let startupRecoveryPageHtml = "";
let applyingStartupRecoveryUpdate = false;
let lastStartedVersion: string | null = null;
let recordedWorkingVersion = false;
let sshEnvironmentBridgePromise: Promise<SshEnvironmentBridge> | null = null;
let hostSuspended = false;

function readHostPowerSnapshot() {
  const idleSeconds = powerMonitor.getSystemIdleTime();
  const idleState = powerMonitor.getSystemIdleState(60);
  return {
    source: "electron-main" as const,
    idle: idleState === "active" ? ("false" as const) : ("true" as const),
    idleSeconds,
    locked: idleState === "locked" ? ("true" as const) : ("false" as const),
    suspended: hostSuspended,
    onBattery: powerMonitor.isOnBatteryPower() ? ("true" as const) : ("false" as const),
    lowPowerMode: "unknown" as const,
    thermalState: powerMonitor.getCurrentThermalState(),
    stale: false,
    updatedAt: DateTime.nowUnsafe(),
  };
}

function broadcastHostPowerSnapshot(): void {
  const window = mainWindow;
  if (!window || window.isDestroyed()) return;
  window.webContents.send(HOST_POWER_CHANGED_CHANNEL, readHostPowerSnapshot());
}

function getSshEnvironmentBridge(): Promise<SshEnvironmentBridge> {
  sshEnvironmentBridgePromise ??= createSshEnvironmentBridge({
    getWindow: () => mainWindow,
    cliPath: process.env.TABS_SSH_REMOTE_CLI,
  });
  return sshEnvironmentBridgePromise;
}
let currentDesktopIconTheme = loadDesktopIconThemePreference();
let backendProcess: ChildProcess.ChildProcess | null = null;
let backendPort = 0;
let resolveBackendConfiguration!: () => void;
const backendConfigurationReady = new Promise<void>((resolve) => {
  resolveBackendConfiguration = resolve;
});
let backendAuthToken = "";
let backendWsUrl = "";
let backendHttpUrl = "";
let restartAttempt = 0;
let backendStartupError: string | null = dataRecoveryStartupError;
let restartTimer: ReturnType<typeof setTimeout> | null = null;
let isQuitting = false;
const desktopServe = createDesktopTailscaleServe(() =>
  !isQuitting && !backendStartupError && backendProcess?.connected ? backendPort : null,
);
let isQuittingConfirmed = false;
let isQuitConfirmationOpen = false;
let tabsDataResetPending = false;
let dataRecoveryRestartArgument: string | null = null;
let desktopProtocolRegistered = false;
let nativeCodeHostMainBackend: NativeCodeHostMainBackend | null = null;
const pendingNativeCodeHostURLs: string[] = [];
let hasCreatedTabsWindow = false;
function notifyDesktopLink(channel: string): void {
  if (!mainWindow || mainWindow.isDestroyed()) {
    if (!hasCreatedTabsWindow || isQuitting) return;
    mainWindow = createWindow();
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
  mainWindow.webContents.send(channel);
}
const desktopPromptLinks = createDesktopPromptLinks(() =>
  notifyDesktopLink(PROMPT_LINKS_PENDING_CHANNEL),
);
const desktopBrowserLinks = createDesktopBrowserLinks(() =>
  notifyDesktopLink(DESKTOP_BROWSER_LINKS_PENDING_CHANNEL),
);

function forwardNativeCodeHostURL(rawUrl: string): void {
  if (!isNativeCodeHostURL(rawUrl, DESKTOP_SCHEME)) return;
  if (!nativeCodeHostMainBackend) {
    pendingNativeCodeHostURLs.push(rawUrl);
    return;
  }
  void nativeCodeHostMainBackend.handleURL(rawUrl).catch((error: unknown) => {
    console.error("[code-oss] failed to route protocol URL", error);
  });
}
let aboutCommitHashCache: string | null | undefined;
let desktopLogSink: RotatingFileSink | null = null;
let backendLogSink: RotatingFileSink | null = null;
let restoreStdIoCapture: (() => void) | null = null;
// Level B (thin installer): when the app is packaged without a bundled runtime,
// resolve a previously-downloaded one for this app version. Never override in dev
// or when a fat runtime is bundled in resourcesPath.
if (
  !isDevelopment &&
  (!process.resourcesPath || !FS.existsSync(Path.join(process.resourcesPath, "tabs-code-oss"))) &&
  !process.env.TABS_CODE_OSS_BUILD_DIR?.trim() &&
  isRuntimeInstalled(app.getVersion())
) {
  process.env.TABS_CODE_OSS_BUILD_DIR = resolveInstalledRuntimeDir(app.getVersion());
}
const codeHostConfig = resolveCodeHostConfig({
  rootDir: ROOT_DIR,
  env: process.env,
});
const nativeViewCoordinator = new NativeViewStackCoordinator({ getWindow: () => mainWindow });
const notificationOverlayManager = new NotificationOverlayManager({
  getWindow: () => mainWindow,
  stackCoordinator: nativeViewCoordinator,
  onAction: (toastId, actionId) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send(NOTIFICATION_OVERLAY_ACTION_CHANNEL, { toastId, actionId });
    }
  },
  onDismiss: (toastId) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send(NOTIFICATION_OVERLAY_DISMISS_CHANNEL, { toastId });
    }
  },
  restoreActiveFocus: () => {
    try {
      nativeViewCoordinator.restoreLastFocusedWebContents();
    } catch {}
  },
});
const tourMascotOverlay = new TourMascotOverlay(() => mainWindow, nativeViewCoordinator);
const tourChecklistOverlay = new TourChecklistOverlay(
  () => mainWindow,
  nativeViewCoordinator,
  (window) => {
    try {
      const page = new URL("/tour-overlay.html", window.webContents.getURL()).href;
      return isInternalTabsUrl(page) ? page : null;
    } catch {
      return null;
    }
  },
);
const codeControlChannel = new CodeControlChannel();
const codeHostManager = new CodeHostManager(
  () => mainWindow,
  codeHostConfig,
  codeControlChannel,
  nativeViewCoordinator,
);
const agentsWindowManager = new AgentsWindowManager(
  codeHostConfig,
  () => nativeCodeHostMainBackend,
);
const persistedDesktopTheme = loadPersistedDesktopTheme();
if (persistedDesktopTheme) {
  const persistedMode = persistedDesktopTheme.appearanceMode ?? persistedDesktopTheme.preference;
  nativeTheme.themeSource =
    !persistedMode || persistedMode === "system"
      ? "system"
      : isLightDesktopTheme(persistedDesktopTheme.themeId, persistedDesktopTheme.customConfig)
        ? "light"
        : "dark";
  codeControlChannel.setTheme(
    persistedDesktopTheme.themeId,
    persistedDesktopTheme.customConfig,
    persistedDesktopTheme.fontPreferences,
  );
  codeHostManager.setTheme(
    persistedDesktopTheme.themeId,
    persistedDesktopTheme.customConfig,
    persistedDesktopTheme.fontPreferences,
  );
  notificationOverlayManager.setTheme({
    themeId: persistedDesktopTheme.themeId,
    isDark: !isLightDesktopTheme(persistedDesktopTheme.themeId, persistedDesktopTheme.customConfig),
  });
}
const loopbackTunnel = new DesktopLoopbackTunnel({
  getWindow: () => mainWindow,
});
const browserHostManager = new BrowserHostManager(
  () => mainWindow,
  nativeViewCoordinator,
  loopbackTunnel,
);
const browserCapturePreviews = new BrowserCapturePreviews((key) =>
  browserHostManager.resolveCapturePath(key),
);
const browserRecordingPermission = new BrowserRecordingPermission();
const extensionViewManager = new ExtensionViewManager(
  () => mainWindow,
  nativeViewCoordinator,
  Path.join(STATE_DIR, "development-extensions.json"),
  extensionHostVersion(app),
  !app.isPackaged,
  safeStorage,
  undefined,
  undefined,
  !dataRecoveryStartupError,
);
const extensionAiBrokerServer = new ExtensionAiBrokerServer(extensionViewManager);
const registryCredentials = new RegistryCredentials(
  Path.join(STATE_DIR, "registry-credentials"),
  safeStorage,
);
const authenticatedRegistryFetch = registryFetch(registryCredentials);
const registryTrustStore = new RegistryTrustStore(Path.join(STATE_DIR, "registry-trust"));
function currentExchangeOrigin(): string | null {
  const configured = configuredExchangeOrigin(process.env.TABS_EXCHANGE_ORIGIN, !app.isPackaged);
  if (configured) return configured;
  try {
    return registryTrustStore.read()?.origin ?? DEFAULT_EXCHANGE_ORIGIN;
  } catch {
    return DEFAULT_EXCHANGE_ORIGIN;
  }
}
function currentExchangeTrust() {
  const origin = currentExchangeOrigin();
  const environmentManaged = Boolean(
    process.env.TABS_EXCHANGE_TRUST_ROOT_PATH ||
    process.env.TABS_EXCHANGE_TRUST_ROOT_SHA256 ||
    process.env.TABS_EXCHANGE_TRUST_ID,
  );
  try {
    return environmentManaged
      ? configuredExchangeTrust(process.env, origin)
      : origin
        ? registryTrustStore.read()
          ? registryTrustStore.configuration(origin)
          : officialExchangeTrust(origin)
        : null;
  } catch {
    return null;
  }
}
let extensionAiBrokerConfig: { readonly endpoint: string; readonly token: string } | null = null;
let exchangeInstallService: ExchangeInstallService | null = null;
let exchangeStatusTimer: ReturnType<typeof setInterval> | null = null;
let exchangeUpdateTimer: ReturnType<typeof setInterval> | null = null;
let exchangeUpdateStartupTimer: ReturnType<typeof setTimeout> | null = null;
let exchangeSignedMetadataHints: ExchangeSignedMetadataHints | null = null;
app.on("will-quit", () => {
  extensionAiBrokerServer.close();
  if (exchangeStatusTimer) clearInterval(exchangeStatusTimer);
  if (exchangeUpdateTimer) clearInterval(exchangeUpdateTimer);
  if (exchangeUpdateStartupTimer) clearTimeout(exchangeUpdateStartupTimer);
  exchangeSignedMetadataHints?.stop();
  exchangeInstallService?.dispose();
  appleSpeechManager.dispose();
});
function restartExchangeHints(): void {
  exchangeSignedMetadataHints?.stop();
  exchangeSignedMetadataHints = null;
  if (currentExchangeTrust()) {
    try {
      const hintOrigin = currentExchangeOrigin();
      if (!hintOrigin) throw new Error("Exchange registry origin is unavailable.");
      exchangeSignedMetadataHints = new ExchangeSignedMetadataHints(
        hintOrigin,
        () => {
          void checkAllInstalledExchangeStatuses();
          checkAllInstalledExchangeUpdates();
        },
        (error) => {
          writeDesktopLogHeader(
            `Exchange signed-metadata hints failed: ${formatErrorMessage(error)}`,
          );
        },
        authenticatedRegistryFetch,
      );
      exchangeSignedMetadataHints.start();
    } catch (error) {
      writeDesktopLogHeader(
        `Exchange signed-metadata hints unavailable: ${formatErrorMessage(error)}`,
      );
    }
  }
}
function requireExchangeInstallService(): ExchangeInstallService {
  if (exchangeInstallService) return exchangeInstallService;
  const configuration = currentExchangeTrust();
  if (!configuration) {
    throw new Error("Exchange installation needs an out-of-band pinned trust root.");
  }
  exchangeInstallService = new ExchangeInstallService(
    configuration,
    Path.join(STATE_DIR, "exchange-trust"),
    extensionHostVersion(app),
    () => extensionViewManager.list(),
    (archive, registryOrigin, digest, options) =>
      extensionViewManager.installVerifiedExchangePackage(archive, registryOrigin, digest, options),
    authenticatedRegistryFetch,
  );
  return exchangeInstallService;
}
const exchangeUpdateMonitor = new ExchangeUpdateMonitor(
  () => extensionViewManager.list(),
  (extension) => requireExchangeInstallService().availableUpdate(extension),
  () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send(EXTENSION_CHANGED_CHANNEL);
    }
  },
  (id, error) => {
    writeDesktopLogHeader(`Exchange update check failed for ${id}: ${formatErrorMessage(error)}`);
  },
);
const exchangeAutomaticUpdater = new ExchangeAutomaticUpdater(
  () => extensionViewManager.list(),
  (entry) => exchangeUpdateMonitor.availableFor(entry),
  (id) =>
    extensionViewManager.canApplySilentUpdate(id) && !exchangeInstallService?.hasManualReview(id),
  (listing, options) => requireExchangeInstallService().prepare(listing, options),
  (token, options) => requireExchangeInstallService().confirm(token, options),
  (token) => exchangeInstallService?.cancel(token),
  () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send(EXTENSION_CHANGED_CHANNEL);
    }
  },
  (id, error) => {
    writeDesktopLogHeader(
      `Exchange automatic update failed for ${id}: ${formatErrorMessage(error)}`,
    );
  },
);
function applyAvailableExchangeUpdates(): void {
  if (process.env.TABS_EXCHANGE_AUTOMATIC_UPDATES !== "true") return;
  void exchangeAutomaticUpdater.applyAvailable().catch((error) => {
    writeDesktopLogHeader(`Exchange automatic update failed: ${formatErrorMessage(error)}`);
  });
}
function checkAllInstalledExchangeUpdates(): void {
  if (!currentExchangeTrust()) return;
  void exchangeUpdateMonitor
    .check()
    .then(applyAvailableExchangeUpdates)
    .catch((error) => {
      writeDesktopLogHeader(`Exchange update monitor failed: ${formatErrorMessage(error)}`);
    });
}
async function checkInstalledExchangeStatus(extensionId: string): Promise<void> {
  const installed = extensionViewManager.list().find((entry) => entry.id === extensionId);
  if (!installed || installed.source !== "exchange" || installed.revoked) return;
  const status = await requireExchangeInstallService().statusFor(installed);
  if (status === "revoked" && installed.registryOrigin && installed.digest) {
    try {
      extensionViewManager.revokeIfCurrent(
        installed.id,
        installed.registryOrigin,
        installed.digest,
      );
    } finally {
      const current = extensionViewManager.list().find((entry) => entry.id === installed.id);
      if (current?.revoked && mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send(EXTENSION_CHANGED_CHANNEL);
      }
    }
  }
}

async function checkAllInstalledExchangeStatuses(): Promise<void> {
  const extensions = extensionViewManager.list().filter((entry) => entry.source === "exchange");
  await Promise.all(
    extensions.map((entry) =>
      checkInstalledExchangeStatus(entry.id).catch((error) => {
        writeDesktopLogHeader(
          `Exchange status check failed for ${entry.id}: ${formatErrorMessage(error)}`,
        );
      }),
    ),
  );
}
const desktopCaptureCoordinator = new DesktopCaptureCoordinator();
const appleSpeechManager = new AppleSpeechManager({
  isPackaged: app.isPackaged,
  resourcesPath: process.resourcesPath ?? "",
  rootDir: resolveRootDir(),
  getMicrophonePermissionStatus: () => {
    if (process.platform !== "darwin") return "unsupported";
    try {
      const status = systemPreferences.getMediaAccessStatus("microphone");
      return status === "granted" ||
        status === "denied" ||
        status === "restricted" ||
        status === "not-determined"
        ? status
        : "unknown";
    } catch {
      return "unknown";
    }
  },
  requestMicrophonePermission: async () => {
    if (process.platform !== "darwin") return false;
    return systemPreferences.askForMediaAccess("microphone");
  },
  logWarning: (message, details) => {
    writeDesktopLogHeader(`apple-speech: ${message}${details ? ` (${String(details)})` : ""}`);
  },
});
nativeTheme.on("updated", () => {
  updateWindowControlsOverlay(
    process.platform,
    [mainWindow, ...popoutWindows],
    nativeTheme.shouldUseDarkColors,
  );
  if (currentDesktopIconTheme === "system") {
    applyDesktopIconTheme("system");
  }
});
const CODE_OSS_PRIMARY_STATE_DIR = Path.join(STATE_DIR, "code-oss-main");

let destructiveMenuIconCache: Electron.NativeImage | null | undefined;
const desktopRuntimeInfo = resolveDesktopRuntimeInfo({
  platform: process.platform,
  processArch: process.arch,
  runningUnderArm64Translation: app.runningUnderARM64Translation === true,
});
const initialUpdateState = (): DesktopUpdateState =>
  createInitialDesktopUpdateState(app.getVersion(), desktopRuntimeInfo);

function logTimestamp(): string {
  return new Date().toISOString();
}

function logScope(scope: string): string {
  return `${scope} run=${APP_RUN_ID}`;
}

function sanitizeLogValue(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function backendChildEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  if (shellEnvironmentHydrated) env.TABS_DESKTOP_SHELL_ENV_READY = "1";
  else delete env.TABS_DESKTOP_SHELL_ENV_READY;
  env.NODE_COMPILE_CACHE ??= Path.join(STATE_DIR, "node-compile-cache");
  const backendCommitHash = resolveBackendCommitHashForChild();
  if (backendCommitHash) env.TABS_COMMIT_HASH = backendCommitHash;
  delete env.TABS_PORT;
  delete env.TABS_AUTH_TOKEN;
  delete env.TABS_MODE;
  delete env.TABS_NO_BROWSER;
  delete env.TABS_HOST;
  delete env.TABS_DESKTOP_WS_URL;
  return env;
}

export function writeDesktopLogHeader(message: string): void {
  if (isDevelopment) {
    const line = `[${logTimestamp()}] [desktop-dev] ${message}\n`;
    try {
      FS.mkdirSync(STATE_DIR, { recursive: true });
      FS.appendFileSync(DEV_DESKTOP_LOG_PATH, line, "utf8");
    } catch {
      // Ignore dev logging failures.
    }
  }
  if (!desktopLogSink) return;
  desktopLogSink.write(`[${logTimestamp()}] [${logScope("desktop")}] ${message}\n`);
}

function writeBackendSessionBoundary(phase: "START" | "END", details: string): void {
  if (!backendLogSink) return;
  const normalizedDetails = sanitizeLogValue(details);
  backendLogSink.write(
    `[${logTimestamp()}] ---- APP SESSION ${phase} run=${APP_RUN_ID} ${normalizedDetails} ----\n`,
  );
}

function formatErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error(message)), timeoutMs);
    promise.then(
      (value) => {
        clearTimeout(timeout);
        resolve(value);
      },
      (error) => {
        clearTimeout(timeout);
        reject(error);
      },
    );
  });
}

function getSafeExternalUrl(rawUrl: unknown): string | null {
  if (typeof rawUrl !== "string" || rawUrl.length === 0) {
    return null;
  }

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(rawUrl);
  } catch {
    return null;
  }

  // The Computer use setup opens exactly these two macOS privacy panes, nothing else.
  if (
    rawUrl === "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility" ||
    rawUrl === "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture"
  ) {
    return rawUrl;
  }

  if (parsedUrl.protocol !== "https:" && parsedUrl.protocol !== "http:") {
    return null;
  }

  return parsedUrl.toString();
}

function getSafeTheme(rawTheme: unknown): string | null {
  if (typeof rawTheme === "string" && rawTheme.trim().length > 0) {
    return rawTheme.trim();
  }

  return null;
}

function writeDesktopStreamChunk(
  streamName: "stdout" | "stderr",
  chunk: unknown,
  encoding: BufferEncoding | undefined,
): void {
  if (!desktopLogSink) return;
  const buffer = Buffer.isBuffer(chunk)
    ? chunk
    : Buffer.from(String(chunk), typeof chunk === "string" ? encoding : undefined);
  desktopLogSink.write(`[${logTimestamp()}] [${logScope(streamName)}] `);
  desktopLogSink.write(buffer);
  if (buffer.length === 0 || buffer[buffer.length - 1] !== 0x0a) {
    desktopLogSink.write("\n");
  }
}

function installStdIoCapture(): void {
  if (!app.isPackaged || desktopLogSink === null || restoreStdIoCapture !== null) {
    return;
  }

  const originalStdoutWrite = process.stdout.write.bind(process.stdout);
  const originalStderrWrite = process.stderr.write.bind(process.stderr);

  const patchWrite =
    (streamName: "stdout" | "stderr", originalWrite: typeof process.stdout.write) =>
    (
      chunk: string | Uint8Array,
      encodingOrCallback?: BufferEncoding | ((error?: Error | null) => void),
      callback?: (error?: Error | null) => void,
    ): boolean => {
      const encoding = typeof encodingOrCallback === "string" ? encodingOrCallback : undefined;
      writeDesktopStreamChunk(streamName, chunk, encoding);
      if (typeof encodingOrCallback === "function") {
        return originalWrite(chunk, encodingOrCallback);
      }
      if (callback !== undefined) {
        return originalWrite(chunk, encoding, callback);
      }
      if (encoding !== undefined) {
        return originalWrite(chunk, encoding);
      }
      return originalWrite(chunk);
    };

  process.stdout.write = patchWrite("stdout", originalStdoutWrite);
  process.stderr.write = patchWrite("stderr", originalStderrWrite);

  restoreStdIoCapture = () => {
    process.stdout.write = originalStdoutWrite;
    process.stderr.write = originalStderrWrite;
    restoreStdIoCapture = null;
  };
}

function initializePackagedLogging(): void {
  if (!app.isPackaged) return;
  try {
    desktopLogSink = new RotatingFileSink({
      filePath: Path.join(LOG_DIR, "desktop-main.log"),
      maxBytes: LOG_FILE_MAX_BYTES,
      maxFiles: LOG_FILE_MAX_FILES,
    });
    backendLogSink = new RotatingFileSink({
      filePath: Path.join(LOG_DIR, "server-child.log"),
      maxBytes: LOG_FILE_MAX_BYTES,
      maxFiles: LOG_FILE_MAX_FILES,
    });
    installStdIoCapture();
    writeDesktopLogHeader(
      `runtime log capture enabled logDir=${LOG_DIR} processUptimeMs=${Math.round(process.uptime() * 1000)}`,
    );
    if (dataRecoveryStartupSummary) writeDesktopLogHeader(dataRecoveryStartupSummary);
  } catch (error) {
    // Logging setup should never block app startup.
    console.error("[desktop] failed to initialize packaged logging", error);
  }
}

function captureBackendOutput(child: ChildProcess.ChildProcess): void {
  if (!app.isPackaged || backendLogSink === null) return;
  const writeChunk = (chunk: unknown): void => {
    if (!backendLogSink) return;
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), "utf8");
    backendLogSink.write(buffer);
  };
  child.stdout?.on("data", writeChunk);
  child.stderr?.on("data", writeChunk);
}

initializePackagedLogging();

function getDestructiveMenuIcon(): Electron.NativeImage | undefined {
  if (process.platform !== "darwin") return undefined;
  if (destructiveMenuIconCache !== undefined) {
    return destructiveMenuIconCache ?? undefined;
  }
  try {
    const icon = nativeImage.createFromNamedImage("trash").resize({
      width: 14,
      height: 14,
    });
    if (icon.isEmpty()) {
      destructiveMenuIconCache = null;
      return undefined;
    }
    icon.setTemplateImage(true);
    destructiveMenuIconCache = icon;
    return icon;
  } catch {
    destructiveMenuIconCache = null;
    return undefined;
  }
}

/**
 * Per-platform title-bar configuration.
 *
 * - macOS: inset traffic lights over our custom top bar (`hiddenInset`).
 * - Windows: hide the native title bar and overlay the caption buttons onto our
 *   own top bar via the Window Controls Overlay. Without this Windows renders a
 *   separate native title-bar strip *above* the tabs, which looks odd.
 * - Linux: keep the previous behavior.
 */
function resolveTitleBarOptions(): Pick<
  Electron.BrowserWindowConstructorOptions,
  "titleBarStyle" | "trafficLightPosition" | "titleBarOverlay"
> {
  return resolveDesktopTitleBarOptions(process.platform, nativeTheme.shouldUseDarkColors);
}
let updatePollTimer: ReturnType<typeof setInterval> | null = null;
let updateStartupTimer: ReturnType<typeof setTimeout> | null = null;
let updateCheckInFlight = false;
let updateDownloadInFlight = false;
let updateStagingInFlight = false;
let updatePreparingLinuxInFlight = false;
let updateInstallInFlight = false;
let nativeUpdateInstallPending = false;
let linuxDownloadedUpdatePath: string | null = null;
let windowsDownloadedUpdatePath: string | null = null;
let preparedLinuxUpdate: PreparedLinuxAppImageUpdate | null = null;
let updateInstallHandoffTimer: ReturnType<typeof setTimeout> | null = null;
let updaterConfigured = false;
let updateState: DesktopUpdateState = initialUpdateState();
let macPreviewUpdater: MacPreviewUpdater | null = null;

function resolveUpdaterErrorContext(): DesktopUpdateErrorContext {
  if (updateInstallInFlight) return "install";
  if (updateDownloadInFlight) return "download";
  if (updateCheckInFlight) return "check";
  return updateState.errorContext;
}

function clearUpdateInstallHandoffTimer(): void {
  if (!updateInstallHandoffTimer) return;
  clearTimeout(updateInstallHandoffTimer);
  updateInstallHandoffTimer = null;
}

function recoverFailedUpdateInstall(message: string): void {
  clearUpdateInstallHandoffTimer();
  isQuitting = false;
  isQuittingConfirmed = false;
  updateInstallInFlight = false;
  nativeUpdateInstallPending = false;
  const stagedLinuxUpdate = preparedLinuxUpdate;
  preparedLinuxUpdate = null;
  if (stagedLinuxUpdate) {
    void stagedLinuxUpdate
      .dispose()
      .catch((error) =>
        console.warn(`[desktop-updater] Could not clean up Linux update staging: ${String(error)}`),
      );
  }
  setUpdateState(reduceDesktopUpdateStateOnInstallFailure(updateState, message));
}

function registerPrivilegedSchemes(): void {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: BROWSER_CAPTURE_PREVIEW_SCHEME,
      privileges: { standard: true, secure: true, stream: true },
    },
    {
      scheme: "tabs-extension",
      privileges: { standard: true, secure: true, supportFetchAPI: true },
    },
    {
      scheme: DESKTOP_SCHEME,
      privileges: {
        standard: true,
        secure: true,
        supportFetchAPI: true,
        corsEnabled: true,
      },
    },
    {
      scheme: "vscode-file",
      privileges: {
        standard: true,
        secure: true,
        supportFetchAPI: true,
        corsEnabled: true,
        codeCache: true,
      },
    },
    {
      scheme: "vscode-webview",
      privileges: {
        standard: true,
        secure: true,
        supportFetchAPI: true,
        corsEnabled: true,
        allowServiceWorkers: true,
        codeCache: true,
      },
    },
  ]);
}

function resolveAppRoot(): string {
  if (!app.isPackaged) {
    return ROOT_DIR;
  }
  return app.getAppPath();
}

/** Read the baked-in app-update.yml config (if applicable). */
function readAppUpdateYml(): Record<string, string> | null {
  try {
    // electron-updater reads from process.resourcesPath in packaged builds,
    // or dev-app-update.yml via app.getAppPath() in dev.
    const ymlPath = app.isPackaged
      ? Path.join(process.resourcesPath, "app-update.yml")
      : Path.join(app.getAppPath(), "dev-app-update.yml");
    const raw = FS.readFileSync(ymlPath, "utf-8");
    // The YAML is simple key-value pairs — avoid pulling in a YAML parser by
    // doing a line-based parse (fields: provider, owner, repo, releaseType, …).
    const entries: Record<string, string> = {};
    for (const line of raw.split("\n")) {
      const match = line.match(/^(\w+):\s*(.+)$/);
      if (match?.[1] && match[2]) entries[match[1]] = match[2].trim();
    }
    return entries.provider ? entries : null;
  } catch {
    return null;
  }
}

function readEmbeddedCommitHashRaw(): unknown {
  const packageJsonPath = Path.join(resolveAppRoot(), "package.json");
  if (!FS.existsSync(packageJsonPath)) {
    return null;
  }

  try {
    const raw = FS.readFileSync(packageJsonPath, "utf8");
    const parsed = JSON.parse(raw) as { tabsCommitHash?: unknown };
    return parsed.tabsCommitHash ?? null;
  } catch {
    return null;
  }
}

function resolveBackendCommitHashForChild(): string | null {
  return resolveBackendCommitHash({
    envCommitHash: process.env.TABS_COMMIT_HASH,
    embeddedCommitHash: app.isPackaged ? readEmbeddedCommitHashRaw() : null,
    isPackaged: app.isPackaged,
  });
}

function resolveAboutCommitHash(): string | null {
  if (aboutCommitHashCache !== undefined) {
    return aboutCommitHashCache;
  }

  const envCommitHash = formatAboutCommitHash(process.env.TABS_COMMIT_HASH);
  if (envCommitHash) {
    aboutCommitHashCache = envCommitHash;
    return aboutCommitHashCache;
  }

  // Only packaged builds are required to expose commit metadata.
  if (!app.isPackaged) {
    aboutCommitHashCache = null;
    return aboutCommitHashCache;
  }

  aboutCommitHashCache = formatAboutCommitHash(readEmbeddedCommitHashRaw());

  return aboutCommitHashCache;
}

function resolveBackendEntry(): string {
  return Path.join(resolveAppRoot(), "apps/server/dist/index.mjs");
}

function resolveBackendCwd(): string {
  if (!app.isPackaged) {
    return resolveAppRoot();
  }
  return OS.homedir();
}

function resolveDesktopStaticDir(): string | null {
  const appRoot = resolveAppRoot();
  const candidates = [
    Path.join(appRoot, "apps/server/dist/client"),
    Path.join(appRoot, "apps/web/dist"),
  ];

  for (const candidate of candidates) {
    if (FS.existsSync(Path.join(candidate, "index.html"))) {
      return candidate;
    }
  }

  return null;
}

function resolveDesktopStaticPath(staticRoot: string, requestUrl: string): string {
  const url = new URL(requestUrl);
  const rawPath = decodeURIComponent(url.pathname);
  const normalizedPath = Path.posix.normalize(rawPath).replace(/^\/+/, "");
  if (normalizedPath.includes("..")) {
    return Path.join(staticRoot, "index.html");
  }

  const requestedPath = normalizedPath.length > 0 ? normalizedPath : "index.html";
  const resolvedPath = Path.join(staticRoot, requestedPath);

  if (Path.extname(resolvedPath)) {
    return resolvedPath;
  }

  const nestedIndex = Path.join(resolvedPath, "index.html");
  if (FS.existsSync(nestedIndex)) {
    return nestedIndex;
  }

  return Path.join(staticRoot, "index.html");
}

function isStaticAssetRequest(requestUrl: string): boolean {
  try {
    const url = new URL(requestUrl);
    return Path.extname(url.pathname).length > 0;
  } catch {
    return false;
  }
}

function handleFatalStartupError(stage: string, error: unknown): void {
  const message = formatErrorMessage(error);
  const detail =
    error instanceof Error && typeof error.stack === "string" ? `\n${error.stack}` : "";
  writeDesktopLogHeader(`fatal startup error stage=${stage} message=${message}`);
  console.error(`[desktop] fatal startup error (${stage})`, error);
  if (isQuitting) return;
  const failure = `Stage: ${stage}\n${message}${detail}`;
  backendStartupError ??= failure;
  stopBackend();
  if (app.isReady()) {
    showStartupRecovery(failure);
  } else {
    isQuittingConfirmed = true;
    app.quit();
  }
}

function refreshStartupRecovery(): void {
  const window = startupRecoveryWindow;
  if (!window || window.isDestroyed() || startupRecoveryDetails === null) return;
  const page = startupRecoveryPage({
    details: startupRecoveryDetails,
    update: updateState,
    lastStartedVersion,
    applyingUpdate: applyingStartupRecoveryUpdate,
  });
  if (page === startupRecoveryPageHtml) return;
  startupRecoveryPageHtml = page;
  void window
    .loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(page)}`)
    .catch((error) => console.warn("[desktop] Could not display startup recovery:", error));
}

function showStartupRecovery(reason: string): void {
  if (isQuitting || startupRecoveryWindow) return;
  startupRecoveryDetails = `${reason.slice(0, 20_000)}\n\nLogs: ${LOG_DIR}`;
  try {
    lastStartedVersion = FS.readFileSync(
      Path.join(app.getPath("userData"), "last-started-version"),
      "utf8",
    ).trim();
  } catch {
    lastStartedVersion = null;
  }
  const window = new BrowserWindow({
    title: "Tabs startup recovery",
    width: 640,
    height: 460,
    minWidth: 340,
    minHeight: 330,
    show: false,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  startupRecoveryWindow = window;
  window.once("ready-to-show", () => window.show());
  window.once("closed", () => {
    startupRecoveryWindow = null;
    startupRecoveryPageHtml = "";
    if (
      !recordedWorkingVersion &&
      (!mainWindow || mainWindow.isDestroyed() || !mainWindow.isVisible())
    ) {
      isQuittingConfirmed = true;
      app.quit();
    }
  });
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  window.webContents.on("will-navigate", (event, url) => {
    event.preventDefault();
    const action = parseStartupRecoveryAction(url);
    if (action === "copy") {
      clipboard.writeText(
        `Tabs ${app.getVersion()} (${process.platform} ${process.arch})\n${startupRecoveryDetails}`,
      );
    } else if (action === "releases" || action === "reinstall") {
      const releaseUrl =
        action === "reinstall"
          ? lastWorkingReleaseUrl(lastStartedVersion, app.getVersion())
          : TABS_RELEASES_URL;
      if (releaseUrl)
        void shell
          .openExternal(releaseUrl)
          .catch((error) => console.warn("[desktop] Could not open the release page:", error));
    } else if (action === "quit") {
      isQuittingConfirmed = true;
      app.quit();
    } else if (
      action === "update" &&
      startupRecoveryUpdateVersion(updateState) &&
      !applyingStartupRecoveryUpdate
    ) {
      applyingStartupRecoveryUpdate = true;
      refreshStartupRecovery();
      void (async () => {
        try {
          if (updateState.status === "downloaded" || (await downloadAvailableUpdate()).completed) {
            await installDownloadedUpdate();
          }
        } finally {
          applyingStartupRecoveryUpdate = false;
          refreshStartupRecovery();
        }
      })().catch((error) => console.warn("[desktop] Recovery update failed:", error));
    }
  });
  refreshStartupRecovery();
  void checkForUpdates("startup-recovery");
}

function getDesktopAssetContentType(pathname: string): string {
  switch (Path.extname(pathname).toLowerCase()) {
    case ".html":
      return "text/html; charset=utf-8";
    case ".js":
    case ".mjs":
      return "text/javascript; charset=utf-8";
    case ".css":
      return "text/css; charset=utf-8";
    case ".json":
    case ".map":
      return "application/json; charset=utf-8";
    case ".svg":
      return "image/svg+xml";
    case ".png":
      return "image/png";
    case ".jpg":
    case ".jpeg":
      return "image/jpeg";
    case ".gif":
      return "image/gif";
    case ".webp":
      return "image/webp";
    case ".ico":
      return "image/x-icon";
    case ".woff":
      return "font/woff";
    case ".woff2":
      return "font/woff2";
    case ".ttf":
      return "font/ttf";
    case ".otf":
      return "font/otf";
    case ".wasm":
      return "application/wasm";
    default:
      return "application/octet-stream";
  }
}

function registerDesktopProtocol(): void {
  if (Boolean(process.env.VITE_DEV_SERVER_URL) || desktopProtocolRegistered) return;

  const staticRoot = resolveDesktopStaticDir();
  if (!staticRoot) {
    throw new Error(
      "Desktop static bundle missing. Build apps/server (with bundled client) first.",
    );
  }

  const staticRootResolved = Path.resolve(staticRoot);
  const staticRootPrefix = `${staticRootResolved}${Path.sep}`;
  const fallbackIndex = Path.join(staticRootResolved, "index.html");

  const targetProtocol = dataRecoveryStartupError
    ? session.fromPartition("tabs-data-recovery").protocol
    : protocol;
  targetProtocol.handle(DESKTOP_SCHEME, async (request) => {
    try {
      const candidate = resolveDesktopStaticPath(staticRootResolved, request.url);
      const resolvedCandidate = Path.resolve(candidate);
      const isInRoot =
        resolvedCandidate === fallbackIndex || resolvedCandidate.startsWith(staticRootPrefix);
      const isAssetRequest = isStaticAssetRequest(request.url);

      if (!isInRoot || !FS.existsSync(resolvedCandidate)) {
        if (isAssetRequest) {
          return new Response(null, { status: 404, statusText: "Not Found" });
        }
        const indexContents = await FS.promises.readFile(fallbackIndex);
        return new Response(indexContents, {
          status: 200,
          headers: {
            "Content-Type": "text/html; charset=utf-8",
            "Access-Control-Allow-Origin": "*",
            "Cross-Origin-Resource-Policy": "cross-origin",
          },
        });
      }

      const contents = await FS.promises.readFile(resolvedCandidate);
      return new Response(contents, {
        status: 200,
        headers: {
          "Content-Type": getDesktopAssetContentType(resolvedCandidate),
          "Access-Control-Allow-Origin": "*",
          "Cross-Origin-Resource-Policy": "cross-origin",
        },
      });
    } catch {
      try {
        const indexContents = await FS.promises.readFile(fallbackIndex);
        return new Response(indexContents, {
          status: 200,
          headers: {
            "Content-Type": "text/html; charset=utf-8",
            "Access-Control-Allow-Origin": "*",
            "Cross-Origin-Resource-Policy": "cross-origin",
          },
        });
      } catch {
        return new Response(null, { status: 500, statusText: "Internal Server Error" });
      }
    }
  });

  desktopProtocolRegistered = true;
}

/**
 * Emergency "stop all agent control" chord. It is global so the user can stop an
 * agent that is driving another app while Tabs is in the background. Withdraw
 * physical input directly and let the renderers stop their conversation's
 * other targets. Neither path needs to activate a window.
 */
function registerAgentStopAllShortcut(): void {
  try {
    const registered = globalShortcut.register(AGENT_STOP_ALL_ACCELERATOR, () => {
      stopBackendPhysicalInput(backendProcess, () =>
        writeDesktopLogHeader("Could not deliver the physical input stop to the backend"),
      );
      broadcastAgentControl("agent-stop-all");
    });
    if (!registered) console.warn("Could not register the stop-all-agent-control shortcut");
    app.once("will-quit", () => globalShortcut.unregister(AGENT_STOP_ALL_ACCELERATOR));
  } catch (error) {
    console.warn("Could not register the stop-all-agent-control shortcut", error);
  }
}

function broadcastAgentControl(action: "agent-stop-all" | typeof DESKTOP_PHYSICAL_INPUT_STOPPED) {
  for (const window of [mainWindow, ...popoutWindows]) {
    if (window && !window.isDestroyed() && !window.webContents.isDestroyed()) {
      window.webContents.send(MENU_ACTION_CHANNEL, action);
    }
  }
}

function dispatchMenuAction(action: string): void {
  const existingWindow =
    BrowserWindow.getFocusedWindow() ?? mainWindow ?? BrowserWindow.getAllWindows()[0];
  const targetWindow = existingWindow ?? createWindow();
  if (!existingWindow) {
    mainWindow = targetWindow;
  }

  const send = () => {
    if (targetWindow.isDestroyed()) return;
    targetWindow.webContents.send(MENU_ACTION_CHANNEL, action);
    if (!targetWindow.isVisible()) {
      targetWindow.show();
    }
    targetWindow.focus();
  };

  if (targetWindow.webContents.isLoadingMainFrame()) {
    targetWindow.webContents.once("did-finish-load", send);
    return;
  }

  send();
}

function handleCheckForUpdatesMenuClick(): void {
  const disabledReason = getAutoUpdateDisabledReason({
    isDevelopment,
    isPackaged: app.isPackaged,
    platform: process.platform,
    appImage: process.env.APPIMAGE,
    windowsStore: process.windowsStore === true,
    disabledByEnv: process.env.TABS_DISABLE_AUTO_UPDATE === "1",
  });
  if (disabledReason) {
    console.info("[desktop-updater] Manual update check requested, but updates are disabled.");
    void dialog.showMessageBox({
      type: "info",
      title: "Updates unavailable",
      message: "Automatic updates are not available right now.",
      detail: disabledReason,
      buttons: ["OK"],
    });
    return;
  }

  if (!BrowserWindow.getAllWindows().length) {
    mainWindow = createWindow();
  }
  void checkForUpdatesFromMenu();
}

async function checkForUpdatesFromMenu(): Promise<void> {
  await checkForUpdates("menu");

  if (updateState.status === "up-to-date") {
    void dialog.showMessageBox({
      type: "info",
      title: "You're up to date!",
      message: `Tabs ${updateState.currentVersion} is currently the newest version available.`,
      buttons: ["OK"],
    });
  } else if (updateState.status === "error") {
    void dialog.showMessageBox({
      type: "warning",
      title: "Update check failed",
      message: "Could not check for updates.",
      detail: updateState.message ?? "An unknown error occurred. Please try again later.",
      buttons: ["OK"],
    });
  }
}

const keybindingsWatchers = new Map<string, FS.FSWatcher>();

function setupKeybindingsWatcher() {
  const directories = [Path.join(CODE_OSS_PRIMARY_STATE_DIR, "profile", "default"), STATE_DIR];
  for (const directory of directories) {
    if (keybindingsWatchers.has(directory)) continue;
    try {
      FS.mkdirSync(directory, { recursive: true });
      let timeout: ReturnType<typeof setTimeout> | null = null;
      const watcher = FS.watch(directory, (_eventType, filename) => {
        if (filename !== "keybindings.json") return;
        if (timeout) clearTimeout(timeout);
        timeout = setTimeout(() => {
          timeout = null;
          configureApplicationMenu();
        }, 500);
      });
      keybindingsWatchers.set(directory, watcher);
      app.once("will-quit", () => {
        if (timeout) clearTimeout(timeout);
        watcher.close();
      });
    } catch (error) {
      console.warn("Could not watch desktop keybindings", error);
    }
  }
}

let nativeQuickActionsEnabled = true;
let nativeQuickActionsShortcut: KeybindingShortcut | undefined;

function getActiveShortcut(command: string): KeybindingShortcut | undefined {
  const keybindingsPath =
    command === "quickActions.toggle"
      ? Path.join(STATE_DIR, "keybindings.json")
      : Path.join(CODE_OSS_PRIMARY_STATE_DIR, "profile", "default", "keybindings.json");
  let userBindings: Array<{ key: string; command: string; when?: string }> = [];
  try {
    if (FS.existsSync(keybindingsPath)) {
      const parsed: unknown = JSON.parse(FS.readFileSync(keybindingsPath, "utf-8"));
      if (Array.isArray(parsed))
        userBindings = parsed.filter(
          (binding) =>
            binding && typeof binding.key === "string" && typeof binding.command === "string",
        );
    }
  } catch (e) {
    // ignore
  }

  // Native menu accelerators have no renderer focus context. Conditional
  // launcher bindings stay in the renderer instead of becoming global shortcuts.
  const custom = [...userBindings].reverse().find((b) => b.command === command);
  if (command === "quickActions.toggle" && custom?.when) return undefined;
  const binding = custom || DEFAULT_KEYBINDINGS.find((b: any) => b.command === command);

  if (!binding) return undefined;

  return parseKeybindingShortcut(binding.key) ?? undefined;
}

function getActiveAccelerator(command: string): string | undefined {
  const shortcut = getActiveShortcut(command);
  if (!shortcut) return undefined;
  const parts: string[] = [];
  if (shortcut.modKey) parts.push("CmdOrCtrl");
  if (shortcut.metaKey) parts.push("Meta");
  if (shortcut.ctrlKey) parts.push("Control");
  if (shortcut.altKey) parts.push("Alt");
  if (shortcut.shiftKey) parts.push("Shift");

  if (!shortcut.key) return parts.join("+");

  let key = shortcut.key.toUpperCase();
  if (key === " ") key = "Space";
  else if (key === "ESCAPE") key = "Esc";
  else if (key === "ARROWUP") key = "Up";
  else if (key === "ARROWDOWN") key = "Down";
  else if (key === "ARROWLEFT") key = "Left";
  else if (key === "ARROWRIGHT") key = "Right";

  parts.push(key);
  return parts.join("+");
}

function configureApplicationMenu(): void {
  nativeQuickActionsShortcut = getActiveShortcut("quickActions.toggle");
  const quickActionsAccelerator = getActiveAccelerator("quickActions.toggle");
  const menuLocale = resolveDesktopMenuLocale(
    currentDesktopLanguage,
    app.getPreferredSystemLanguages(),
  );
  const tMenu = (key: string, variables?: Readonly<Record<string, string | number>>) =>
    translateDesktopMenu(menuLocale, key, variables);
  const template: MenuItemConstructorOptions[] = [];

  if (process.platform === "darwin") {
    template.push({
      label: app.name,
      submenu: [
        { role: "about" },
        {
          label: tMenu("Check for Updates..."),
          click: () => handleCheckForUpdatesMenuClick(),
        },
        { type: "separator" },
        {
          label: tMenu("Settings..."),
          accelerator: getActiveAccelerator("window.settings") ?? "CmdOrCtrl+,",
          click: () => dispatchMenuAction("open-settings"),
        },
        { type: "separator" },
        { role: "services" },
        { type: "separator" },
        { role: "hide" },
        { role: "hideOthers" },
        { role: "unhide" },
        { type: "separator" },
        { role: "quit" },
      ],
    });
  }

  template.push(
    {
      label: tMenu("Workspace"),
      submenu: [
        {
          label: tMenu("New Tab"),
          accelerator: getActiveAccelerator("tab.new") ?? "CmdOrCtrl+Shift+N",
          click: () => dispatchMenuAction("tab-new"),
        },
        ...(process.platform === "darwin"
          ? []
          : [
              {
                label: tMenu("Settings..."),
                accelerator: getActiveAccelerator("window.settings") ?? "CmdOrCtrl+,",
                click: () => dispatchMenuAction("open-settings"),
              },
              { type: "separator" as const },
            ]),
        { type: "separator" as const },
        process.platform === "darwin"
          ? // cmd+W closes the active tab (see Tabs menu); window close moves to
            // cmd+shift+W, matching the browser convention.
            {
              role: "close" as const,
              accelerator: getActiveAccelerator("window.close") ?? "CmdOrCtrl+Shift+W",
            }
          : { role: "quit" as const },
      ],
    },
    { role: "editMenu" },
    {
      label: tMenu("Tabs"),
      submenu: [
        {
          label: tMenu("Close Tab"),
          accelerator: getActiveAccelerator("tab.close") ?? "CmdOrCtrl+W",
          click: () => dispatchMenuAction("tab-close"),
        },
        { type: "separator" },
        {
          label: tMenu("Next Tab"),
          accelerator: getActiveAccelerator("tab.next") ?? "CmdOrCtrl+Shift+]",
          click: () => dispatchMenuAction("tab-next"),
        },
        {
          label: tMenu("Previous Tab"),
          accelerator: getActiveAccelerator("tab.prev") ?? "CmdOrCtrl+Shift+[",
          click: () => dispatchMenuAction("tab-prev"),
        },
        // Hidden duplicates so Ctrl+Tab / Ctrl+Shift+Tab also cycle tabs.
        {
          label: tMenu("Next Tab"),
          accelerator: "Control+Tab",
          visible: false,
          click: () => dispatchMenuAction("tab-next"),
        },
        {
          label: tMenu("Previous Tab"),
          accelerator: "Control+Shift+Tab",
          visible: false,
          click: () => dispatchMenuAction("tab-prev"),
        },
        { type: "separator" },
        ...Array.from({ length: 9 }, (_, index) => ({
          label: tMenu("Go to Tab {index}", { index: index + 1 }),
          accelerator: `Alt+${index + 1}`,
          click: () => dispatchMenuAction(`tab-go-${index + 1}`),
        })),
      ],
    },
    {
      label: tMenu("Tools"),
      submenu: [
        {
          label: tMenu("Quick Actions"),
          enabled: nativeQuickActionsEnabled,
          ...(quickActionsAccelerator ? { accelerator: quickActionsAccelerator } : {}),
          click: () => dispatchMenuAction("quick-actions"),
        },
        { type: "separator" },
        ...(
          [
            ["Code", "code"],
            ["Agents", "agents"],
            ["Server", "server"],
            ["Git", "git"],
            ["Browser", "browser"],
            ["Testing", "testing"],
          ] as const
        ).map(([label, kind]) => ({
          label: tMenu(label),
          click: () => dispatchMenuAction(`tool-kind-${kind}`),
        })),
        { type: "separator" },
        {
          label: tMenu("Switch Tool by Position"),
          submenu: Array.from({ length: 9 }, (_, index) => ({
            label: tMenu("Tool {index}", { index: index + 1 }),
            accelerator: `CmdOrCtrl+${index + 1}`,
            click: () => dispatchMenuAction(`tool-go-${index + 1}`),
          })),
        },
      ],
    },
    {
      label: tMenu("View"),
      submenu: [
        ...(isDevelopment
          ? ([
              { role: "reload" },
              { role: "forceReload" },
              { role: "toggleDevTools" },
              { type: "separator" },
            ] as MenuItemConstructorOptions[])
          : []),
        ...desktopZoomMenu(process.platform, dispatchMenuAction),
        { type: "separator" },
        { role: "togglefullscreen" },
      ],
    },
    { role: "windowMenu" },
    {
      role: "help",
      submenu: [
        {
          label: tMenu("Check for Updates..."),
          click: () => handleCheckForUpdatesMenuClick(),
        },
      ],
    },
  );

  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
  setupKeybindingsWatcher();
}

function resolveResourcePath(fileName: string): string | null {
  const candidates = [
    Path.join(__dirname, "../resources", fileName),
    Path.join(__dirname, "../prod-resources", fileName),
    Path.join(process.resourcesPath, "resources", fileName),
    Path.join(process.resourcesPath, fileName),
  ];

  for (const candidate of candidates) {
    if (FS.existsSync(candidate)) {
      return candidate;
    }
  }

  return null;
}

function getSafeIconTheme(rawTheme: unknown): DesktopIconTheme | null {
  return rawTheme === "light" ||
    rawTheme === "dark" ||
    rawTheme === "system" ||
    isTabsLogoVariant(rawTheme)
    ? rawTheme
    : null;
}

function readDesktopPreferences(): DesktopPreferences {
  try {
    const raw = FS.readFileSync(DESKTOP_PREFERENCES_PATH, "utf8");
    const parsed = JSON.parse(raw) as DesktopPreferences;
    return typeof parsed === "object" && parsed !== null ? parsed : {};
  } catch {
    return {};
  }
}

function writeDesktopPreferences(preferences: DesktopPreferences): void {
  FS.mkdirSync(STATE_DIR, { recursive: true });
  FS.writeFileSync(DESKTOP_PREFERENCES_PATH, `${JSON.stringify(preferences, null, 2)}\n`, "utf8");
}

const LANGUAGE_PREFERENCE_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

function getSafeLanguagePreference(rawLanguage: unknown): string | null {
  if (typeof rawLanguage !== "string") return null;
  const trimmed = rawLanguage.trim();
  return LANGUAGE_PREFERENCE_PATTERN.test(trimmed) ? trimmed : null;
}

function loadDesktopLanguagePreference(): string | null {
  return getSafeLanguagePreference(readDesktopPreferences().language);
}

let currentDesktopLanguage: string | null = loadDesktopLanguagePreference();

function loadDesktopIconThemePreference(): DesktopIconTheme {
  return getSafeIconTheme(readDesktopPreferences().iconTheme) ?? DEFAULT_DESKTOP_ICON_THEME;
}

function shouldConfirmBeforeQuit(): boolean {
  return readDesktopPreferences().confirmBeforeQuit !== false;
}

function readQuitKeyMode(): Exclude<QuitConfirmationMode, "direct"> | "dialog" {
  const mode = readDesktopPreferences().quitKeyMode;
  return mode === "hold" || mode === "double-click" ? mode : "dialog";
}

const quitKeyGate = createQuitKeyGate({
  // Only called while the mode is hold or double-click; "dialog" never reaches the gate.
  mode: () => (readQuitKeyMode() === "double-click" ? "double-click" : "hold"),
  now: () => Date.now(),
  onProgress: (progress, armed) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send(QUIT_KEY_PROGRESS_CHANNEL, { progress, armed });
    }
  },
  onQuit: () => {
    codeHostManager.saveAllOpenSessions();
    isQuittingConfirmed = true;
    app.quit();
  },
});

/**
 * Hold or double-press Cmd/Ctrl+Q. If the platform menu delivers the quit before
 * this sees the key, the normal confirmation dialog still appears, so quitting
 * is never blocked.
 */
function installQuitKeyGate(window: BrowserWindow): void {
  window.webContents.on("before-input-event", (event, input) => {
    if (readQuitKeyMode() === "dialog" || !isQuitChord(input, process.platform)) return;
    if (input.type === "keyDown") {
      event.preventDefault();
      quitKeyGate.keyDown();
    } else if (input.type === "keyUp") {
      quitKeyGate.keyUp();
    }
  });
  window.on("blur", () => quitKeyGate.reset());
}

function setConfirmBeforeQuit(confirmBeforeQuit: boolean): void {
  writeDesktopPreferences({ ...readDesktopPreferences(), confirmBeforeQuit });
}

function resolveIconPath(
  ext: "ico" | "icns" | "png",
  theme: DesktopIconTheme = currentDesktopIconTheme,
): string | null {
  const resolved = resolveTabsLogoVariant(theme, nativeTheme.shouldUseDarkColors);
  const folder = process.platform === "darwin" && ext === "png" ? "brand/macos" : "brand";
  return (
    [resolveResourcePath(`${folder}/icon-${resolved}.${ext}`), resolveResourcePath(`icon.${ext}`)]
      .filter((path): path is string => Boolean(path))
      .map((path) => diskIconPath(path))
      .find((path) => path !== null) ?? null
  );
}

function applyDesktopIconTheme(theme: DesktopIconTheme): void {
  currentDesktopIconTheme = theme;
  writeDesktopPreferences({ ...readDesktopPreferences(), iconTheme: theme });

  const effectiveTheme = resolveTabsLogoVariant(theme, nativeTheme.shouldUseDarkColors);

  if (process.platform === "darwin" && app.dock) {
    const iconPath = resolveIconPath("png", effectiveTheme);
    if (iconPath) {
      try {
        const image = nativeImage.createFromPath(iconPath);
        if (!image.isEmpty()) {
          app.dock.setIcon(image);
        } else {
          app.dock.setIcon(iconPath);
        }
      } catch {
        app.dock.setIcon(iconPath);
      }
    }
    return;
  }

  const ext = process.platform === "win32" ? "ico" : "png";
  const iconPath = resolveIconPath(ext, effectiveTheme);
  if (!iconPath) {
    return;
  }

  for (const window of BrowserWindow.getAllWindows()) {
    if (window.isDestroyed()) {
      continue;
    }
    window.setIcon(iconPath);
    if (process.platform === "win32") window.setAppDetails(windowsAppDetails(iconPath));
  }
  if (process.platform === "linux" && app.isPackaged) {
    applyLinuxDockIcon(theme, effectiveTheme, iconPath);
  }
  // Store packages have no installer shortcuts; their tiles and pins come from the package manifest.
  if (process.platform === "win32" && app.isPackaged && process.windowsStore !== true) {
    const appData = app.getPath("appData");
    const updatedShortcuts = updateWindowsIconShortcuts({
      roots: [
        app.getPath("desktop"),
        Path.join(appData, "Microsoft/Windows/Start Menu/Programs"),
        Path.join(appData, "Microsoft/Internet Explorer/Quick Launch/User Pinned/TaskBar"),
      ],
      executable: process.execPath,
      appId: APP_USER_MODEL_ID,
      icon: iconPath,
      read: (path) => shell.readShortcutLink(path),
      write: (path, operation, details) => shell.writeShortcutLink(path, operation, details),
      report: writeDesktopLogHeader,
    });
    // Explorer is never told a shortcut's icon changed; without this the old artwork stays cached.
    if (updatedShortcuts > 0) refreshWindowsShellIcons(runDetachedIconTool);
  }
}

/** Fire-and-forget helper for shell icon refresh tools; a missing tool is not an error. */
function runDetachedIconTool(file: string, args: readonly string[]): void {
  const child = ChildProcess.execFile(file, [...args], { windowsHide: true }, () => undefined);
  child.unref();
}

/** Window identity on Windows. Packaged builds add the relaunch details Windows needs to use the icon. */
function windowsAppDetails(icon: string): Electron.AppDetailsOptions {
  return windowsIconDetails(
    APP_USER_MODEL_ID,
    icon,
    // A Store (MSIX) package is launched through its package identity; a relaunch command
    // pointing into WindowsApps would make pins that cannot start Tabs.
    app.isPackaged && process.windowsStore !== true
      ? { command: windowsRelaunchCommand(process.execPath), displayName: APP_DISPLAY_NAME }
      : undefined,
  );
}

let linuxDockIconNames: string[] | null = null;

/**
 * Linux docks draw the `.desktop` entry's themed icon, so the chosen finish is placed under that
 * name in the user's icon theme. Following the system appearance restores the installed icon.
 */
function applyLinuxDockIcon(
  preference: DesktopIconTheme,
  variant: string,
  sourcePath: string,
): void {
  const home = OS.homedir();
  linuxDockIconNames ??= linuxIconNames({
    folders: linuxDesktopEntryFolders(process.env, home),
    executables: [process.execPath, process.env.APPIMAGE ?? ""].filter(Boolean),
    ...(process.env.APPDIR ? { appDir: process.env.APPDIR } : {}),
  });
  const iconsRoot = Path.join(
    process.env.XDG_DATA_HOME || Path.join(home, ".local/share"),
    "icons",
  );
  const followsSystem = preference === "system";
  let source: Electron.NativeImage | null = null;
  const changed = applyLinuxIconOverride({
    iconsRoot,
    names: linuxDockIconNames,
    markerPath: Path.join(STATE_DIR, "linux-dock-icon.json"),
    key: followsSystem ? "installed" : variant,
    render: followsSystem
      ? null
      : (size) => {
          source ??= nativeImage.createFromPath(sourcePath);
          if (source.isEmpty()) return null;
          return source.resize({ width: size, height: size, quality: "best" }).toPNG();
        },
  });
  if (changed) refreshLinuxIconTheme(iconsRoot, runDetachedIconTool);
}

function isDirectory(pathname: string): boolean {
  return FS.existsSync(pathname) && FS.statSync(pathname).isDirectory();
}

/**
 * Resolve the Electron userData directory path.
 *
 * Electron derives the default userData path from `productName` in
 * package.json, which currently produces directories with spaces and
 * parentheses (e.g. `~/.config/Tabs` on Linux). This is
 * unfriendly for shell usage and violates Linux naming conventions.
 *
 * We override it to a clean lowercase name (`tabs`). If the legacy
 * directory already exists we keep using it so existing users don't
 * lose their Chromium profile data (localStorage, cookies, sessions).
 */
function configureAppIdentity(): void {
  app.setName(APP_DISPLAY_NAME);
  const commitHash = resolveAboutCommitHash();
  app.setAboutPanelOptions({
    applicationName: APP_DISPLAY_NAME,
    applicationVersion: app.getVersion(),
    version: commitHash ?? "unknown",
  });

  if (process.platform === "win32") {
    app.setAppUserModelId(APP_USER_MODEL_ID);
  }

  applyDesktopIconTheme(currentDesktopIconTheme);
}

function clearUpdatePollTimer(): void {
  if (updateStartupTimer) {
    clearTimeout(updateStartupTimer);
    updateStartupTimer = null;
  }
  if (updatePollTimer) {
    clearInterval(updatePollTimer);
    updatePollTimer = null;
  }
}

function emitUpdateState(): void {
  for (const window of BrowserWindow.getAllWindows()) {
    if (window.isDestroyed()) continue;
    window.webContents.send(UPDATE_STATE_CHANNEL, updateState);
  }
}

function setUpdateState(patch: Partial<DesktopUpdateState>): void {
  updateState = { ...updateState, ...patch };
  emitUpdateState();
  refreshStartupRecovery();
}

function normalizeUpdateReleaseNotes(
  notes: string | ReadonlyArray<{ readonly note?: string | null }> | null | undefined,
): string | null {
  const text = Array.isArray(notes)
    ? notes
        .map((entry) => entry.note?.trim() ?? "")
        .filter(Boolean)
        .join("\n\n")
    : typeof notes === "string"
      ? notes.trim()
      : "";
  return text ? text.slice(0, 50_000) : null;
}

function shouldEnableAutoUpdates(): boolean {
  return (
    getAutoUpdateDisabledReason({
      isDevelopment,
      isPackaged: app.isPackaged,
      platform: process.platform,
      appImage: process.env.APPIMAGE,
      windowsStore: process.windowsStore === true,
      disabledByEnv: process.env.TABS_DISABLE_AUTO_UPDATE === "1",
    }) === null
  );
}

async function checkForUpdates(reason: string): Promise<void> {
  if (isQuitting || !updaterConfigured || updateCheckInFlight) return;
  if (
    updateState.status === "downloading" ||
    updateState.status === "downloaded" ||
    updateState.status === "installing"
  ) {
    console.info(
      `[desktop-updater] Skipping update check (${reason}) while status=${updateState.status}.`,
    );
    return;
  }
  updateCheckInFlight = true;
  setUpdateState(reduceDesktopUpdateStateOnCheckStart(updateState, new Date().toISOString()));
  console.info(`[desktop-updater] Checking for updates (${reason})...`);

  try {
    if (macPreviewUpdater) {
      const update = await macPreviewUpdater.checkForUpdates();
      if (update) {
        setUpdateState(
          reduceDesktopUpdateStateOnUpdateAvailable(
            updateState,
            update.version,
            new Date().toISOString(),
            update.releaseNotes,
          ),
        );
      } else {
        setUpdateState(reduceDesktopUpdateStateOnNoUpdate(updateState, new Date().toISOString()));
      }
    } else {
      await autoUpdater.checkForUpdates();
    }
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    setUpdateState(
      reduceDesktopUpdateStateOnCheckFailure(updateState, message, new Date().toISOString()),
    );
    console.error(`[desktop-updater] Failed to check for updates: ${message}`);
  } finally {
    updateCheckInFlight = false;
  }
}

async function downloadAvailableUpdate(): Promise<{
  accepted: boolean;
  completed: boolean;
}> {
  if (!updaterConfigured || updateDownloadInFlight || updateState.status !== "available") {
    return { accepted: false, completed: false };
  }
  updateDownloadInFlight = true;
  linuxDownloadedUpdatePath = null;
  windowsDownloadedUpdatePath = null;
  setUpdateState(reduceDesktopUpdateStateOnDownloadStart(updateState));
  autoUpdater.disableDifferentialDownload = isArm64HostRunningIntelBuild(desktopRuntimeInfo);
  console.info("[desktop-updater] Downloading update...");

  try {
    if (macPreviewUpdater) {
      const version = await macPreviewUpdater.downloadUpdate((percent) => {
        if (shouldBroadcastDownloadProgress(updateState, percent) || updateState.message !== null) {
          setUpdateState(reduceDesktopUpdateStateOnDownloadProgress(updateState, percent));
        }
      });
      setUpdateState(reduceDesktopUpdateStateOnDownloadComplete(updateState, version));
      // Pre-stage the update in the background immediately after download.
      // ditto extraction no longer takes 20-30 minutes (codesign verify was
      // removed), so this completes in seconds. When the user clicks
      // "Restart to Install", stageUpdate() fast-paths via the reuse check.
      void (async () => {
        if (updateStagingInFlight || isQuitting) return;
        updateStagingInFlight = true;
        console.info("[desktop-updater] Pre-staging macOS update in background...");
        try {
          await macPreviewUpdater!.stageUpdate();
          console.info("[desktop-updater] macOS update pre-staged successfully.");
        } catch (err) {
          // Non-fatal: installDownloadedUpdate() will retry staging on demand.
          console.warn(
            `[desktop-updater] Background pre-staging failed: ${formatErrorMessage(err)}`,
          );
        } finally {
          updateStagingInFlight = false;
        }
      })();
    } else {
      const downloadedFiles = await downloadNativeUpdateWithFallback({
        isDifferentialDownloadDisabled: () => autoUpdater.disableDifferentialDownload,
        setDifferentialDownloadDisabled: (disabled) => {
          autoUpdater.disableDifferentialDownload = disabled;
        },
        download: () => autoUpdater.downloadUpdate(),
        log: (message) => console.warn(`[desktop-updater] ${message}`),
      });
      if (process.platform === "linux") {
        linuxDownloadedUpdatePath =
          downloadedFiles.find((file) => file.toLowerCase().endsWith(".appimage")) ?? null;
        if (!linuxDownloadedUpdatePath) {
          throw new Error("The updater did not provide a downloaded AppImage file.");
        }
        // Pre-prepare the AppImage in the background immediately after download.
        // copyFile on a 3.3 GB file can take several seconds; doing it here
        // (while the user is still in the UI) means "Restart to Install" is
        // near-instant when they click it.
        const capturedPath = linuxDownloadedUpdatePath;
        void (async () => {
          if (updatePreparingLinuxInFlight || isQuitting || !process.env.APPIMAGE) return;
          updatePreparingLinuxInFlight = true;
          console.info("[desktop-updater] Pre-preparing Linux AppImage update in background...");
          try {
            preparedLinuxUpdate = await prepareLinuxAppImageUpdate({
              currentAppImagePath: process.env.APPIMAGE,
              downloadedAppImagePath: capturedPath,
              logPath: Path.join(app.getPath("userData"), "appimage-update.log"),
            });
            console.info("[desktop-updater] Linux AppImage update pre-prepared successfully.");
          } catch (err) {
            // Non-fatal: installDownloadedUpdate() will prepare on demand.
            console.warn(
              `[desktop-updater] Background Linux pre-prepare failed: ${formatErrorMessage(err)}`,
            );
          } finally {
            updatePreparingLinuxInFlight = false;
          }
        })();
      } else if (process.platform === "win32") {
        windowsDownloadedUpdatePath =
          downloadedFiles.find((file) => file.toLowerCase().endsWith(".exe")) ?? null;
        assertWindowsInstallerReady(windowsDownloadedUpdatePath);
      }
    }
    return { accepted: true, completed: true };
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    setUpdateState(reduceDesktopUpdateStateOnDownloadFailure(updateState, message));
    console.error(`[desktop-updater] Failed to download update: ${message}`);
    return { accepted: true, completed: false };
  } finally {
    updateDownloadInFlight = false;
  }
}

async function installDownloadedUpdate(): Promise<{
  accepted: boolean;
  completed: boolean;
}> {
  if (
    isQuitting ||
    updateStagingInFlight ||
    updatePreparingLinuxInFlight ||
    !updaterConfigured ||
    updateState.status !== "downloaded"
  ) {
    return { accepted: false, completed: false };
  }

  // For the macOS preview updater, stageUpdate() runs `ditto` (ZIP extraction).
  // Previously this also ran `codesign --verify --deep --strict`, which took
  // 20–30 minutes on a 3+ GB bundle. That check is now skipped (the SHA-512
  // hash against the Ed25519-signed manifest already guarantees integrity).
  // Run staging BEFORE isQuitting=true so that failures surface as actionable
  // errors rather than an indefinite "Preparing to restart..." with no retry.
  //
  // Pre-staging: stageUpdate() may have already run in the background right
  // after the download completed. In that case stageUpdate() fast-paths via
  // reuseVerifiedMacPreviewStage() and returns in milliseconds.
  if (macPreviewUpdater) {
    updateStagingInFlight = true;
    console.info("[desktop-updater] Staging macOS update (extracting ZIP)...");
    try {
      await macPreviewUpdater.stageUpdate();
      console.info("[desktop-updater] macOS update staged successfully.");
    } catch (error: unknown) {
      const message = formatErrorMessage(error);
      console.error(`[desktop-updater] Failed to stage update: ${message}`);
      // State is still "downloaded" — surface a proper error so the user can retry.
      setUpdateState(reduceDesktopUpdateStateOnInstallFailure(updateState, message));
      return { accepted: true, completed: false };
    } finally {
      updateStagingInFlight = false;
    }
  }

  // For Linux, prepareLinuxAppImageUpdate() copies the 3.3 GB AppImage to a
  // staging directory. Run it BEFORE isQuitting=true so failures surface as
  // retryable errors. Pre-preparation may have already run in the background
  // right after download; in that case preparedLinuxUpdate is already set and
  // we skip the copy entirely.
  if (!macPreviewUpdater && process.platform === "linux" && !preparedLinuxUpdate) {
    updatePreparingLinuxInFlight = true;
    console.info("[desktop-updater] Preparing Linux AppImage update (copying AppImage)...");
    try {
      if (!linuxDownloadedUpdatePath || !process.env.APPIMAGE) {
        throw new Error("The downloaded AppImage is unavailable; download the update again.");
      }
      preparedLinuxUpdate = await prepareLinuxAppImageUpdate({
        currentAppImagePath: process.env.APPIMAGE,
        downloadedAppImagePath: linuxDownloadedUpdatePath,
        logPath: Path.join(app.getPath("userData"), "appimage-update.log"),
      });
      console.info("[desktop-updater] Linux AppImage update prepared successfully.");
    } catch (error: unknown) {
      const message = formatErrorMessage(error);
      console.error(`[desktop-updater] Failed to prepare Linux update: ${message}`);
      setUpdateState(reduceDesktopUpdateStateOnInstallFailure(updateState, message));
      return { accepted: true, completed: false };
    } finally {
      updatePreparingLinuxInFlight = false;
    }
  }

  isQuitting = true;
  updateInstallInFlight = true;
  setUpdateState(reduceDesktopUpdateStateOnInstallStart(updateState));
  try {
    if (macPreviewUpdater) {
      // stageUpdate() already completed above; just hand off to the installer.
      await macPreviewUpdater.quitAndInstall(process.pid);
    } else {
      assertUpdateInstallEnvironment({
        platform: process.platform,
        appImagePath: process.env.APPIMAGE,
      });
      if (process.platform === "linux") {
        // prepareLinuxAppImageUpdate() already ran above (or via background pre-prepare).
        if (!preparedLinuxUpdate) {
          throw new Error("The Linux update was not prepared; try installing again.");
        }
      } else {
        assertWindowsInstallerReady(windowsDownloadedUpdatePath);
        nativeUpdateInstallPending = true;
      }
    }

    // From here onward the regular before-quit path owns session flushing and
    // backend shutdown. A refused native install must leave the app usable.
    isQuittingConfirmed = true;
    updateInstallHandoffTimer = setTimeout(() => {
      updateInstallHandoffTimer = null;
      if (!updateInstallInFlight || isCleaningUp) return;
      const message = "The update installer did not begin shutdown. Try installing again.";
      recoverFailedUpdateInstall(message);
      console.error(`[desktop-updater] ${message}`);
    }, 15_000);
    updateInstallHandoffTimer.unref();
    // Native quitAndInstall starts the installer before Electron emits
    // before-quit. Begin a normal quit instead, then hand off to the installer
    // after the shared async cleanup path has flushed every session.
    app.quit();
    return { accepted: true, completed: true };
  } catch (error: unknown) {
    const message = formatErrorMessage(error);
    recoverFailedUpdateInstall(message);
    console.error(`[desktop-updater] Failed to install update: ${message}`);
    return { accepted: true, completed: false };
  }
}

function configureAutoUpdater(): void {
  const enabled = shouldEnableAutoUpdates();
  setUpdateState({
    ...createInitialDesktopUpdateState(app.getVersion(), desktopRuntimeInfo),
    enabled,
    status: enabled ? "idle" : "disabled",
  });
  if (!enabled) {
    return;
  }
  updaterConfigured = true;

  const githubToken =
    process.env.TABS_DESKTOP_UPDATE_GITHUB_TOKEN?.trim() || process.env.GH_TOKEN?.trim() || "";
  const appUpdateYml = readAppUpdateYml();
  if (process.platform === "darwin") {
    const owner = appUpdateYml?.owner?.trim();
    const repo = appUpdateYml?.repo?.trim();
    if (!owner || !repo) {
      updaterConfigured = false;
      setUpdateState({
        ...updateState,
        enabled: false,
        status: "disabled",
        message: "The macOS preview update repository is not configured.",
      });
      return;
    }
    const appBundlePath = Path.resolve(process.execPath, "..", "..", "..");
    macPreviewUpdater = new MacPreviewUpdater({
      appBundlePath,
      currentVersion: app.getVersion(),
      releaseChannel: DESKTOP_UPDATE_ALLOW_PRERELEASE ? "beta" : "stable",
      repository: `${owner}/${repo}`,
      arch: desktopRuntimeInfo.hostArch === "arm64" ? "arm64" : "x64",
      tempDirectory: app.getPath("temp"),
      downloadCacheDirectory: Path.join(app.getPath("userData"), "update-cache"),
      ...(githubToken ? { requestHeaders: { Authorization: `Bearer ${githubToken}` } } : {}),
    });
    setUpdateState({ ...updateState, distribution: "unsigned-preview" });
    console.info(
      "[desktop-updater] Using Ed25519-verified macOS preview updates. The app remains ad-hoc signed and is not notarized.",
    );
  }
  if (githubToken) {
    // When a token is provided, re-configure the feed with `private: true` so
    // electron-updater uses the GitHub API (api.github.com) instead of the
    // public Atom feed (github.com/…/releases.atom) which rejects Bearer auth.
    if (!macPreviewUpdater && appUpdateYml?.provider === "github") {
      autoUpdater.setFeedURL({
        ...appUpdateYml,
        provider: "github" as const,
        private: true,
        token: githubToken,
      });
    }
  }

  autoUpdater.autoDownload = false;
  autoUpdater.autoInstallOnAppQuit = false;
  // Keep alpha branding, but force all installs onto the stable update track.
  autoUpdater.channel = DESKTOP_UPDATE_CHANNEL;
  autoUpdater.allowPrerelease = DESKTOP_UPDATE_ALLOW_PRERELEASE;
  autoUpdater.allowDowngrade = false;
  autoUpdater.disableDifferentialDownload = isArm64HostRunningIntelBuild(desktopRuntimeInfo);
  let lastLoggedDownloadMilestone = -1;

  if (isArm64HostRunningIntelBuild(desktopRuntimeInfo)) {
    console.info(
      "[desktop-updater] Apple Silicon host detected while running Intel build; updates will switch to arm64 packages.",
    );
  }

  if (!macPreviewUpdater)
    autoUpdater.on("checking-for-update", () => {
      console.info("[desktop-updater] Looking for updates...");
    });
  if (!macPreviewUpdater)
    autoUpdater.on("update-available", (info) => {
      setUpdateState(
        reduceDesktopUpdateStateOnUpdateAvailable(
          updateState,
          info.version,
          new Date().toISOString(),
          normalizeUpdateReleaseNotes(info.releaseNotes),
        ),
      );
      lastLoggedDownloadMilestone = -1;
      console.info(`[desktop-updater] Update available: ${info.version}`);
    });
  if (!macPreviewUpdater)
    autoUpdater.on("update-not-available", () => {
      setUpdateState(reduceDesktopUpdateStateOnNoUpdate(updateState, new Date().toISOString()));
      lastLoggedDownloadMilestone = -1;
      console.info("[desktop-updater] No updates available.");
    });
  if (!macPreviewUpdater)
    autoUpdater.on("error", (error) => {
      const message = formatErrorMessage(error);
      if (
        !autoUpdater.disableDifferentialDownload &&
        message.toLowerCase().includes("differential")
      ) {
        console.warn(
          "[desktop-updater] Differential download failed, falling back to full download",
        );
        autoUpdater.disableDifferentialDownload = true;
      }
      if (updateInstallInFlight && !isCleaningUp) {
        recoverFailedUpdateInstall(message);
        console.error(`[desktop-updater] Native installer failed to start: ${message}`);
        return;
      }
      if (!updateCheckInFlight && !updateDownloadInFlight) {
        setUpdateState({
          status: "error",
          message,
          checkedAt: new Date().toISOString(),
          downloadPercent: null,
          errorContext: resolveUpdaterErrorContext(),
          canRetry: updateState.availableVersion !== null || updateState.downloadedVersion !== null,
        });
      }
      console.error(`[desktop-updater] Updater error: ${message}`);
    });
  if (!macPreviewUpdater)
    autoUpdater.on("download-progress", (progress) => {
      const percent = Math.floor(progress.percent);
      if (
        shouldBroadcastDownloadProgress(updateState, progress.percent) ||
        updateState.message !== null
      ) {
        setUpdateState(reduceDesktopUpdateStateOnDownloadProgress(updateState, progress.percent));
      }
      const milestone = percent - (percent % 10);
      if (milestone > lastLoggedDownloadMilestone) {
        lastLoggedDownloadMilestone = milestone;
        console.info(`[desktop-updater] Download progress: ${percent}%`);
      }
    });
  if (!macPreviewUpdater)
    autoUpdater.on("update-downloaded", (info) => {
      setUpdateState(reduceDesktopUpdateStateOnDownloadComplete(updateState, info.version));
      console.info(`[desktop-updater] Update downloaded: ${info.version}`);
    });

  clearUpdatePollTimer();

  updateStartupTimer = setTimeout(() => {
    updateStartupTimer = null;
    void checkForUpdates("startup");
  }, AUTO_UPDATE_STARTUP_DELAY_MS);
  updateStartupTimer.unref();

  updatePollTimer = setInterval(() => {
    void checkForUpdates("poll");
  }, AUTO_UPDATE_POLL_INTERVAL_MS);
  updatePollTimer.unref();
}
function scheduleBackendRestart(reason: string): void {
  if (isQuitting || restartTimer || backendStartupError) return;
  if (restartAttempt >= 5) {
    backendStartupError = `Tabs could not start its workspace server after repeated attempts (${reason}). Your saved data has been preserved. Quit and reopen Tabs after resolving the error. Diagnostic logs: ${LOG_DIR}`;
    if (app.isReady() && !recordedWorkingVersion) showStartupRecovery(backendStartupError);
    return;
  }

  const delayMs = Math.min(500 * 2 ** restartAttempt, 10_000);
  restartAttempt += 1;
  try {
    console.error(`[desktop] backend exited unexpectedly (${reason}); restarting in ${delayMs}ms`);
  } catch {
    // Ignore EPIPE if pipes are closed during shutdown
  }

  restartTimer = setTimeout(() => {
    restartTimer = null;
    startBackend();
  }, delayMs);
}

function startBackend(): void {
  if (isQuitting || backendProcess || dataRecoveryStartupError) return;

  const backendEntry = resolveBackendEntry();
  if (!FS.existsSync(backendEntry)) {
    scheduleBackendRestart(`missing server entry at ${backendEntry}`);
    return;
  }

  const captureBackendLogs = app.isPackaged && backendLogSink !== null;
  const child = ChildProcess.spawn(process.execPath, [backendEntry, "--bootstrap-fd", "3"], {
    cwd: resolveBackendCwd(),
    // In Electron main, process.execPath points to the Electron binary.
    // Run the child in Node mode so this backend process does not become a GUI app instance.
    env: {
      ...backendChildEnv(),
      ELECTRON_RUN_AS_NODE: "1",
    },
    stdio: backendStdio,
  });
  const bootstrapStream = child.stdio[3];
  if (bootstrapStream && "write" in bootstrapStream) {
    void writeBackendBootstrap(
      bootstrapStream,
      Promise.all([shellEnvironmentReady, backendConfigurationReady]),
      () => ({
        mode: "desktop",
        desktopTelemetryFd: 4,
        noBrowser: true,
        port: backendPort,
        host: "127.0.0.1",
        tabsHome: BASE_DIR,
        t3Home: BASE_DIR,
        authToken: backendAuthToken,
        desktopBootstrapToken: backendAuthToken,
        tailscaleServeEnabled: false,
        tailscaleServePort: 443,
        ...(shellEnvironmentHydrated && process.env.PATH
          ? {
              shellEnvironment: {
                PATH: process.env.PATH,
                ...(process.env.SSH_AUTH_SOCK ? { SSH_AUTH_SOCK: process.env.SSH_AUTH_SOCK } : {}),
              },
            }
          : {}),
        ...(extensionAiBrokerConfig ? { desktopExtensionBroker: extensionAiBrokerConfig } : {}),
      }),
      () => {
        writeDesktopLogHeader("backend bootstrap pipe failed");
        child.kill("SIGTERM");
      },
    );
  } else {
    child.kill("SIGTERM");
    scheduleBackendRestart("missing desktop bootstrap pipe");
    return;
  }
  const telemetryStream = child.stdio[4];
  // Electron metrics/power APIs require readiness; loading the Node backend does not.
  let stopTelemetry = () => {};
  let telemetryStopped = false;
  const stopResourceTelemetry = () => {
    telemetryStopped = true;
    stopTelemetry();
  };
  void app
    .whenReady()
    .then(() => {
      if (telemetryStopped || child.exitCode !== null || child.signalCode !== null) return;
      if (!telemetryStream || !("write" in telemetryStream) || telemetryStream.destroyed) return;
      stopTelemetry = publishDesktopResources(
        telemetryStream,
        () => app.getAppMetrics(),
        readHostPowerSnapshot,
        process.pid,
      );
    })
    .catch((error) => {
      writeDesktopLogHeader(`backend telemetry could not start: ${formatErrorMessage(error)}`);
    });
  child.once("exit", stopResourceTelemetry);
  child.once("error", stopResourceTelemetry);
  backendProcess = child;
  child.on("message", (message) => {
    if (backendProcess === child && message === DESKTOP_PHYSICAL_INPUT_STOPPED)
      broadcastAgentControl(message);
  });
  let backendSessionClosed = false;
  const closeBackendSession = (details: string) => {
    if (backendSessionClosed) return;
    backendSessionClosed = true;
    writeBackendSessionBoundary("END", details);
  };
  writeBackendSessionBoundary(
    "START",
    `pid=${child.pid ?? "unknown"} port=${backendPort} cwd=${resolveBackendCwd()}`,
  );
  captureBackendOutput(child);
  const decodeStartupError = createBackendStartupErrorDecoder((message) => {
    backendStartupError = `${message}\nDatabase: ${Path.join(STATE_DIR, "state.sqlite")}\nDiagnostic logs: ${LOG_DIR}`;
  });
  child.stderr?.on("data", (chunk: Buffer) => decodeStartupError(chunk.toString("utf8")));
  if (!captureBackendLogs) {
    child.stdout?.on("data", (chunk: Buffer) => process.stdout.write(chunk));
    child.stderr?.on("data", (chunk: Buffer) => process.stderr.write(chunk));
  }
  const startedAt = Date.now();

  child.on("error", (error) => {
    if (backendProcess === child) {
      void desktopServe.stop();
      backendProcess = null;
    }
    closeBackendSession(`pid=${child.pid ?? "unknown"} error=${error.message}`);
    scheduleBackendRestart(error.message);
  });

  child.on("exit", (code, signal) => {
    if (backendProcess === child) {
      void desktopServe.stop();
      backendProcess = null;
    }
    closeBackendSession(
      `pid=${child.pid ?? "unknown"} code=${code ?? "null"} signal=${signal ?? "null"}`,
    );
    if (isQuitting) return;
    if (Date.now() - startedAt > 60_000) restartAttempt = 0;
    const reason = `code=${code ?? "null"} signal=${signal ?? "null"}`;
    scheduleBackendRestart(reason);
  });
}

function stopBackend(): void {
  void desktopServe.stop();
  if (restartTimer) {
    clearTimeout(restartTimer);
    restartTimer = null;
  }

  const child = backendProcess;
  backendProcess = null;
  if (!child) return;

  if (child.exitCode === null && child.signalCode === null) {
    child.kill("SIGTERM");
    setTimeout(() => {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill("SIGKILL");
      }
    }, 2_000).unref();
  }
}

async function stopBackendProcessAndWait(
  child: ChildProcess.ChildProcess,
  timeoutMs = 5_000,
): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;

  await new Promise<void>((resolve) => {
    let settled = false;
    let forceKillTimer: ReturnType<typeof setTimeout> | null = null;
    let exitTimeoutTimer: ReturnType<typeof setTimeout> | null = null;

    function settle(): void {
      if (settled) return;
      settled = true;
      child.off("exit", onExit);
      if (forceKillTimer) {
        clearTimeout(forceKillTimer);
      }
      if (exitTimeoutTimer) {
        clearTimeout(exitTimeoutTimer);
      }
      resolve();
    }

    function onExit(): void {
      settle();
    }

    child.once("exit", onExit);

    if (process.platform === "win32" && typeof child.pid === "number") {
      try {
        const killer = ChildProcess.spawn("taskkill", ["/F", "/T", "/PID", String(child.pid)], {
          stdio: "ignore",
          windowsHide: true,
        });
        killer.once("error", (error) => {
          writeDesktopLogHeader(`Could not stop backend process tree: ${error.message}`);
          if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
        });
        killer.once("close", (code) => {
          if (code !== 0 && child.exitCode === null && child.signalCode === null) {
            writeDesktopLogHeader(`taskkill exited with code ${code}; stopping backend directly`);
            child.kill("SIGKILL");
          }
        });
      } catch (error) {
        writeDesktopLogHeader(`Could not launch taskkill: ${String(error)}`);
        if (child.exitCode === null && child.signalCode === null) {
          child.kill("SIGKILL");
        }
      }
    } else {
      child.kill("SIGTERM");
      forceKillTimer = setTimeout(() => {
        if (child.exitCode === null && child.signalCode === null) {
          child.kill("SIGKILL");
        }
      }, 2_000);
      forceKillTimer.unref();
    }

    exitTimeoutTimer = setTimeout(() => {
      settle();
    }, timeoutMs);
    exitTimeoutTimer.unref();
  });
}

async function stopBackendAndWaitForExit(timeoutMs = 5_000): Promise<void> {
  void desktopServe.stop();
  if (restartTimer) {
    clearTimeout(restartTimer);
    restartTimer = null;
  }

  const child = backendProcess;
  backendProcess = null;
  if (!child) return;
  await stopBackendProcessAndWait(child, timeoutMs);
}

const resolvedShutdown = Effect.runSync(
  Effect.service(DesktopShutdown).pipe(Effect.provide(shutdownLayer)),
);

const performShutdownEffect = Effect.gen(function* () {
  const shutdown = yield* DesktopShutdown;

  yield* Effect.addFinalizer(() =>
    Effect.gen(function* () {
      writeDesktopLogHeader("shutdown finalizer running: stopping active backends");
      const activeInstances = backendProcess ? [backendProcess] : [];
      yield* Effect.forEach(
        activeInstances,
        (child) =>
          Effect.tryPromise({
            try: () => stopBackendProcessAndWait(child, 5000),
            catch: (error) => error,
          }).pipe(Effect.catch(() => Effect.void)),
        { concurrency: "unbounded" },
      );
      backendProcess = null;
      writeDesktopLogHeader("shutdown finalizer finished: backends stopped");
    }).pipe(Effect.ensuring(shutdown.markComplete)),
  );

  yield* shutdown.awaitRequest;
}).pipe(Effect.provideService(DesktopShutdown, resolvedShutdown), Effect.scoped);

const shutdownPromise = Effect.runPromise(
  performShutdownEffect.pipe(Effect.catch(() => Effect.void)),
);

function registerIpcHandlers(): void {
  ipcMain.removeHandler(TAKE_PENDING_PROMPT_LINKS_CHANNEL);
  handleTabsIpc(TAKE_PENDING_PROMPT_LINKS_CHANNEL, (event) =>
    mainWindow?.webContents === event.sender ? desktopPromptLinks.take() : [],
  );
  ipcMain.removeHandler(TAKE_PENDING_BROWSER_LINKS_CHANNEL);
  handleTabsIpc(TAKE_PENDING_BROWSER_LINKS_CHANNEL, (event) =>
    mainWindow?.webContents === event.sender ? desktopBrowserLinks.take() : [],
  );
  const canCleanInstaller = () =>
    installedMacApplication(
      process.platform,
      app.isPackaged,
      process.execPath,
      app.getPath("home"),
    );
  ipcMain.removeHandler("desktop:installer-cleanup:candidate");
  handleTabsIpc("desktop:installer-cleanup:candidate", async () => {
    if (!canCleanInstaller()) return null;
    const candidate = await findDownloadedInstaller(
      app.getPath("downloads"),
      app.getVersion(),
      process.arch,
    );
    return candidate ? { name: candidate.name, size: candidate.size } : null;
  });
  ipcMain.removeHandler("desktop:installer-cleanup:trash");
  handleTabsIpc("desktop:installer-cleanup:trash", async () => {
    if (!canCleanInstaller())
      throw new Error("Launch the installed Tabs app from Applications first.");
    await trashVerifiedInstaller({
      downloads: app.getPath("downloads"),
      version: app.getVersion(),
      arch: process.arch,
      fetchRelease: async (version) => {
        const response = await fetch(
          `https://api.github.com/repos/PanicMako/Tabs-ide/releases/tags/v${version}`,
          {
            signal: AbortSignal.timeout(15_000),
            headers: { Accept: "application/vnd.github+json" },
          },
        );
        if (!response.ok)
          throw new Error("Unable to verify the published installer. Try again later.");
        return response.json();
      },
      trash: (file) => shell.trashItem(file),
    });
  });

  ipcMain.removeHandler("desktop:build-info");
  handleTabsIpc("desktop:build-info", () => ({
    version: app.getVersion(),
    channel: DESKTOP_UPDATE_ALLOW_PRERELEASE ? "beta" : "stable",
    commit: resolveAboutCommitHash(),
    platform: process.platform,
    arch: process.arch,
    electron: process.versions.electron,
  }));

  const requireMainRenderer = (event: Electron.IpcMainInvokeEvent): void => {
    if (!mainWindow || event.sender !== mainWindow.webContents) {
      throw new Error("Extension management is available only to the Tabs window.");
    }
  };
  ipcMain.removeHandler(EXTENSION_LIST_CHANNEL);
  ipcMain.handle(EXTENSION_LIST_CHANNEL, async (event) => {
    requireMainRenderer(event);
    return extensionViewManager.list().map((entry) => {
      const availableUpdate = exchangeUpdateMonitor.availableFor(entry);
      return availableUpdate ? { ...entry, availableUpdate } : entry;
    });
  });
  ipcMain.removeHandler(EXTENSION_DISCOVER_CHANNEL);
  ipcMain.handle(EXTENSION_DISCOVER_CHANNEL, async (event, query: unknown, cursor: unknown) => {
    requireMainRenderer(event);
    if (typeof query !== "string") throw new Error("Invalid Exchange search query.");
    if (cursor !== undefined && typeof cursor !== "string")
      throw new Error("Invalid Exchange search cursor.");
    const origin = currentExchangeOrigin();
    if (!origin) return null;
    return discoverExchangePage(
      origin,
      extensionHostVersion(app),
      query,
      cursor ?? null,
      authenticatedRegistryFetch,
    );
  });
  ipcMain.removeHandler(EXTENSION_CHECK_UPDATE_CHANNEL);
  ipcMain.handle(EXTENSION_CHECK_UPDATE_CHANNEL, async (event, id: unknown) => {
    requireMainRenderer(event);
    if (typeof id !== "string" || !/^[a-z][a-z0-9-]{1,62}\.[a-z][a-z0-9-]{1,62}$/.test(id)) {
      throw new Error("Invalid extension identity.");
    }
    const installed = extensionViewManager.list().find((entry) => entry.id === id);
    if (!installed) throw new Error("Extension is not installed.");
    return requireExchangeInstallService().availableUpdate(installed);
  });
  ipcMain.removeHandler(EXTENSION_EXCHANGE_AVAILABLE_CHANNEL);
  ipcMain.handle(EXTENSION_EXCHANGE_AVAILABLE_CHANNEL, (event) => {
    requireMainRenderer(event);
    return currentExchangeTrust() !== null;
  });
  ipcMain.removeHandler(EXTENSION_EXCHANGE_PREPARE_CHANNEL);
  ipcMain.handle(EXTENSION_EXCHANGE_PREPARE_CHANNEL, async (event, listing: unknown) => {
    requireMainRenderer(event);
    if (!listing || typeof listing !== "object" || Array.isArray(listing)) {
      throw new Error("Invalid Exchange listing.");
    }
    return requireExchangeInstallService().prepare(listing as DesktopExchangeListing);
  });
  ipcMain.removeHandler(EXTENSION_EXCHANGE_CONFIRM_CHANNEL);
  ipcMain.handle(EXTENSION_EXCHANGE_CONFIRM_CHANNEL, async (event, token: unknown) => {
    requireMainRenderer(event);
    if (typeof token !== "string" || !/^[a-f0-9]{48}$/.test(token)) {
      throw new Error("Invalid Exchange install token.");
    }
    return requireExchangeInstallService().confirm(token);
  });
  ipcMain.removeHandler(EXTENSION_EXCHANGE_CANCEL_CHANNEL);
  ipcMain.handle(EXTENSION_EXCHANGE_CANCEL_CHANNEL, (event, token: unknown) => {
    requireMainRenderer(event);
    if (typeof token !== "string" || !/^[a-f0-9]{48}$/.test(token)) {
      throw new Error("Invalid Exchange install token.");
    }
    exchangeInstallService?.cancel(token);
  });
  ipcMain.removeHandler(EXTENSION_UNINSTALL_CHANNEL);
  ipcMain.handle(EXTENSION_UNINSTALL_CHANNEL, async (event, id: unknown, deleteData: unknown) => {
    requireMainRenderer(event);
    if (
      typeof id !== "string" ||
      !/^[a-z][a-z0-9-]{1,62}\.[a-z][a-z0-9-]{1,62}$/.test(id) ||
      typeof deleteData !== "boolean"
    ) {
      throw new Error("Invalid extension identity.");
    }
    try {
      if (deleteData) await extensionViewManager.uninstallAndDeleteData(id);
      else extensionViewManager.uninstall(id);
    } finally {
      if (
        !extensionViewManager.list().some((entry) => entry.id === id) &&
        mainWindow &&
        !mainWindow.isDestroyed()
      ) {
        mainWindow.webContents.send(EXTENSION_CHANGED_CHANNEL);
      }
    }
  });
  ipcMain.removeHandler(EXTENSION_SET_DISABLED_CHANNEL);
  ipcMain.handle(EXTENSION_SET_DISABLED_CHANNEL, (event, id: unknown, disabled: unknown) => {
    requireMainRenderer(event);
    if (
      typeof id !== "string" ||
      !/^[a-z][a-z0-9-]{1,62}\.[a-z][a-z0-9-]{1,62}$/.test(id) ||
      typeof disabled !== "boolean"
    ) {
      throw new Error("Invalid extension disabled state.");
    }
    extensionViewManager.setDisabled(id, disabled);
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send(EXTENSION_CHANGED_CHANNEL);
    }
  });
  ipcMain.removeHandler(EXTENSION_SET_UPDATES_PINNED_CHANNEL);
  ipcMain.handle(EXTENSION_SET_UPDATES_PINNED_CHANNEL, (event, id: unknown, pinned: unknown) => {
    requireMainRenderer(event);
    if (
      typeof id !== "string" ||
      !/^[a-z][a-z0-9-]{1,62}\.[a-z][a-z0-9-]{1,62}$/.test(id) ||
      typeof pinned !== "boolean"
    ) {
      throw new Error("Invalid extension update pin.");
    }
    extensionViewManager.setUpdatesPinned(id, pinned);
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send(EXTENSION_CHANGED_CHANNEL);
    }
  });
  ipcMain.removeHandler(EXTENSION_INSTALL_DEV_CHANNEL);
  ipcMain.removeHandler(EXTENSION_RELOAD_DEV_CHANNEL);
  ipcMain.removeHandler(EXCHANGE_LISTING_ASSET_CHANNEL);
  ipcMain.handle(
    EXCHANGE_LISTING_ASSET_CHANNEL,
    (event, listing: unknown, asset: unknown, index: unknown) => {
      requireMainRenderer(event);
      const origin = currentExchangeOrigin();
      if (!origin) throw new Error("No Exchange registry configured.");
      return fetchExchangeListingAsset(origin, listing, asset, index, authenticatedRegistryFetch);
    },
  );
  ipcMain.removeHandler(REGISTRY_CONNECTION_CHANNEL);
  ipcMain.handle(REGISTRY_CONNECTION_CHANNEL, (event) => {
    requireMainRenderer(event);
    const origin = currentExchangeOrigin();
    return {
      origin,
      connected: origin?.startsWith("https:") ? registryCredentials.has(origin) : false,
      trusted: currentExchangeTrust() !== null,
      managed: Boolean(
        process.env.TABS_EXCHANGE_ORIGIN ||
        process.env.TABS_EXCHANGE_TRUST_ROOT_PATH ||
        process.env.TABS_EXCHANGE_TRUST_ROOT_SHA256 ||
        process.env.TABS_EXCHANGE_TRUST_ID,
      ),
    };
  });
  ipcMain.removeHandler(REGISTRY_CONFIGURE_CHANNEL);
  ipcMain.handle(REGISTRY_CONFIGURE_CHANNEL, (event, input: unknown) => {
    requireMainRenderer(event);
    if (
      process.env.TABS_EXCHANGE_ORIGIN ||
      process.env.TABS_EXCHANGE_TRUST_ROOT_PATH ||
      process.env.TABS_EXCHANGE_TRUST_ROOT_SHA256 ||
      process.env.TABS_EXCHANGE_TRUST_ID
    )
      throw new Error(
        "This connection is managed by desktop environment settings. Update those settings before using guided setup.",
      );
    registryTrustStore.save(input);
    exchangeInstallService?.dispose();
    exchangeInstallService = null;
    restartExchangeHints();
    return {
      origin: currentExchangeOrigin(),
      connected: registryCredentials.has(currentExchangeOrigin()!),
      trusted: true,
      managed: false,
    };
  });
  ipcMain.removeHandler(REGISTRY_CREDENTIAL_CHANNEL);
  ipcMain.handle(REGISTRY_CREDENTIAL_CHANNEL, (event, origin: unknown, token: unknown) => {
    requireMainRenderer(event);
    const configured = currentExchangeOrigin();
    if (
      typeof origin !== "string" ||
      origin !== configured ||
      (token !== null && typeof token !== "string")
    )
      throw new Error("Registry credential does not match the configured origin.");
    if (token === null) registryCredentials.remove(origin);
    else registryCredentials.set(origin, token);
    exchangeInstallService?.dispose();
    exchangeInstallService = null;
    restartExchangeHints();
  });
  ipcMain.handle(EXTENSION_RELOAD_DEV_CHANNEL, (event, id: unknown) => {
    requireMainRenderer(event);
    if (typeof id !== "string") throw new Error("Invalid extension identity.");
    return extensionViewManager.reloadDevelopment(id);
  });
  ipcMain.handle(EXTENSION_INSTALL_DEV_CHANNEL, async (event, directory: unknown) => {
    requireMainRenderer(event);
    if (app.isPackaged || typeof directory !== "string") {
      throw new Error("Unpacked extensions can only be loaded in development builds.");
    }
    return extensionViewManager.installDevelopment(directory);
  });
  ipcMain.removeHandler(EXTENSION_INSTALL_LOCAL_PACKAGE_CHANNEL);
  ipcMain.handle(EXTENSION_INSTALL_LOCAL_PACKAGE_CHANNEL, async (event, archive: unknown) => {
    requireMainRenderer(event);
    if (app.isPackaged || typeof archive !== "string") {
      throw new Error("Local extension packages can only be loaded in development builds.");
    }
    return extensionViewManager.installLocalPackage(archive);
  });
  ipcMain.removeHandler(EXTENSION_ASSIGN_CHANNEL);
  ipcMain.handle(EXTENSION_ASSIGN_CHANNEL, async (event, id: unknown, assignment: unknown) => {
    requireMainRenderer(event);
    if (typeof id !== "string" || !assignment || typeof assignment !== "object") {
      throw new Error("Invalid extension assignment.");
    }
    extensionViewManager.setAssignment(id, assignment as TabsExtensionAssignment);
  });
  ipcMain.removeHandler(EXTENSION_ADD_PROFILE_CHANNEL);
  ipcMain.handle(
    EXTENSION_ADD_PROFILE_CHANNEL,
    async (event, id: unknown, profile: unknown, label: unknown, scope: unknown) => {
      requireMainRenderer(event);
      if (typeof id !== "string" || typeof profile !== "string" || typeof label !== "string") {
        throw new Error("Invalid extension profile.");
      }
      if (scope !== "shared" && scope !== "project") {
        throw new Error("Invalid extension profile scope.");
      }
      extensionViewManager.addProfile(id, profile, label, scope);
    },
  );
  ipcMain.removeHandler(EXTENSION_CREDENTIALS_LIST_CHANNEL);
  ipcMain.handle(EXTENSION_CREDENTIALS_LIST_CHANNEL, (event, id: unknown) => {
    requireMainRenderer(event);
    if (typeof id !== "string") throw new Error("Invalid extension identity.");
    return extensionViewManager.listCredentialStatuses(id);
  });
  ipcMain.removeHandler(EXTENSION_CREDENTIAL_SET_CHANNEL);
  ipcMain.handle(
    EXTENSION_CREDENTIAL_SET_CHANNEL,
    (event, id: unknown, profileId: unknown, host: unknown, value: unknown, projectId: unknown) => {
      requireMainRenderer(event);
      if (
        typeof id !== "string" ||
        typeof profileId !== "string" ||
        typeof host !== "string" ||
        (value !== null && typeof value !== "string") ||
        (projectId !== undefined && typeof projectId !== "string")
      ) {
        throw new Error("Invalid extension credential request.");
      }
      extensionViewManager.setProfileCredential(id, profileId, host, value, projectId);
      mainWindow?.webContents.send(EXTENSION_CHANGED_CHANNEL);
    },
  );
  ipcMain.removeHandler(EXTENSION_ACTIVATE_CHANNEL);
  ipcMain.handle(EXTENSION_ACTIVATE_CHANNEL, async (event, input: unknown) => {
    requireMainRenderer(event);
    if (!input || typeof input !== "object") throw new Error("Invalid extension view.");
    const value = input as DesktopExtensionViewInput;
    if (
      ![value.extensionId, value.toolId, value.projectId, value.profileId].every(
        (item) => typeof item === "string" && item.length > 0,
      )
    )
      throw new Error("Invalid extension view.");
    if (
      typeof value.activationId !== "string" ||
      value.activationId.length === 0 ||
      value.activationId.length > 128 ||
      !/^[a-zA-Z0-9_-]+$/.test(value.activationId)
    ) {
      throw new Error("Invalid activation attempt ID.");
    }
    const before = extensionViewManager.list().find((entry) => entry.id === value.extensionId);
    await activateWithExchangeRefresh({
      source: before?.source,
      revoked: before?.revoked,
      activate: () => extensionViewManager.activate(value),
      refresh: () => checkInstalledExchangeStatus(value.extensionId),
      reportRefreshError: (error) => {
        writeDesktopLogHeader(
          `Exchange background activation status check failed for ${value.extensionId}: ${formatErrorMessage(error)}`,
        );
      },
    });
  });
  ipcMain.removeHandler(EXTENSION_SET_BOUNDS_CHANNEL);
  ipcMain.handle(EXTENSION_SET_BOUNDS_CHANNEL, async (event, input: unknown) => {
    requireMainRenderer(event);
    if (!input || typeof input !== "object") return;
    const value = input as DesktopExtensionBoundsInput;
    if (
      typeof value.activationId !== "string" ||
      value.activationId.length === 0 ||
      value.activationId.length > 128 ||
      !/^[a-zA-Z0-9_-]+$/.test(value.activationId)
    ) {
      return;
    }
    extensionViewManager.setBounds(value);
  });
  ipcMain.removeHandler(EXTENSION_PALETTE_COMMAND_CHANNEL);
  ipcMain.handle(EXTENSION_PALETTE_COMMAND_CHANNEL, async (event, input: unknown) => {
    // Only the main Tabs renderer (the Command Palette) may run these.
    requireMainRenderer(event);
    if (!input || typeof input !== "object") throw new Error("Invalid palette command request.");
    const value = input as Record<string, unknown>;
    if (
      typeof value.projectId !== "string" ||
      !value.projectId ||
      value.projectId.length > 200 ||
      typeof value.extensionId !== "string" ||
      typeof value.paletteCommandId !== "string"
    ) {
      throw new Error("Invalid palette command request.");
    }
    return extensionViewManager.runPaletteCommand({
      projectId: value.projectId,
      extensionId: value.extensionId,
      paletteCommandId: value.paletteCommandId,
    });
  });
  ipcMain.removeHandler(BROWSER_HOST_SET_REST_CHANNEL);
  ipcMain.handle(BROWSER_HOST_SET_REST_CHANNEL, async (event, minutes: unknown) => {
    requireMainRenderer(event);
    browserHostManager.setRestAfterMinutes(typeof minutes === "number" ? minutes : 0);
  });
  ipcMain.removeHandler(EXTENSION_CAPTURE_CHANNEL);
  ipcMain.handle(EXTENSION_CAPTURE_CHANNEL, async (event, input: unknown) => {
    requireMainRenderer(event);
    const activationId =
      input && typeof input === "object"
        ? (input as { activationId?: unknown }).activationId
        : null;
    if (
      typeof activationId !== "string" ||
      activationId.length === 0 ||
      activationId.length > 128 ||
      !/^[a-zA-Z0-9_-]+$/.test(activationId)
    ) {
      return null;
    }
    return extensionViewManager.captureActive(activationId);
  });
  ipcMain.removeHandler(EXTENSION_HIDE_CHANNEL);
  ipcMain.handle(EXTENSION_HIDE_CHANNEL, async (event, input?: unknown) => {
    requireMainRenderer(event);
    let activationId: string | undefined;
    if (typeof input === "string") {
      activationId = input;
    } else if (input === undefined) {
      // Legacy unscoped hide request.
    } else if (input && typeof input === "object" && "activationId" in input) {
      const candidate = (input as { activationId?: unknown }).activationId;
      if (typeof candidate !== "string") return;
      activationId = candidate;
    } else {
      return;
    }
    if (
      activationId !== undefined &&
      (activationId.length === 0 ||
        activationId.length > 128 ||
        !/^[a-zA-Z0-9_-]+$/.test(activationId))
    ) {
      return;
    }
    extensionViewManager.hide(activationId ? { activationId } : undefined);
    applyAvailableExchangeUpdates();
  });
  ipcMain.removeHandler(EXTENSION_STORAGE_CHANNEL);
  ipcMain.handle(EXTENSION_STORAGE_CHANNEL, (event, operation: unknown) => {
    if (event.senderFrame !== event.sender.mainFrame) {
      throw new Error("Extension storage is available only to the main frame.");
    }
    return extensionViewManager.invokeStorage(
      event.sender,
      operation as Parameters<ExtensionViewManager["invokeStorage"]>[1],
    );
  });
  ipcMain.removeHandler(EXTENSION_WORKSPACE_READ_CHANNEL);
  ipcMain.removeHandler(EXTENSION_GIT_STATUS_CHANNEL);
  ipcMain.removeHandler(EXTENSION_NOTEBOOK_CHANNEL);
  ipcMain.removeHandler(EXTENSION_NETWORK_GET_CHANNEL);
  ipcMain.removeHandler(EXTENSION_LOGIC_INVOKE_CHANNEL);
  ipcMain.handle(EXTENSION_LOGIC_INVOKE_CHANNEL, (event, commandId: unknown, input: unknown) => {
    if (event.senderFrame !== event.sender.mainFrame) {
      throw new Error("Extension commands are available only to the main frame.");
    }
    return extensionViewManager.invokeLogic(event.sender, commandId as string, input);
  });
  ipcMain.handle(
    EXTENSION_NETWORK_GET_CHANNEL,
    (event, rawUrl: unknown, useCredential: unknown) => {
      if (event.senderFrame !== event.sender.mainFrame) {
        throw new Error("Extension network access is available only to the main frame.");
      }
      if (useCredential !== undefined && typeof useCredential !== "boolean") {
        throw new Error("Invalid network credential option.");
      }
      return extensionViewManager.invokeNetworkGetText(
        event.sender,
        rawUrl as string,
        useCredential === true,
      );
    },
  );
  ipcMain.handle(EXTENSION_WORKSPACE_READ_CHANNEL, async (event, relativePath: unknown) => {
    if (event.senderFrame !== event.sender.mainFrame) {
      throw new Error("Extension workspace access is available only to the main frame.");
    }
    return extensionViewManager.invokeWorkspaceRead(
      event.sender,
      relativePath as string,
      async (projectId, path) => {
        if (!backendHttpUrl || !backendAuthToken)
          throw new Error("Project backend is unavailable.");
        const response = await fetch(`${backendHttpUrl}/internal/extensions/read-project-file`, {
          method: "POST",
          redirect: "error",
          headers: {
            "Content-Type": "application/json",
            "X-Tabs-Backend-Token": backendAuthToken,
          },
          body: JSON.stringify({ projectId, relativePath: path }),
          signal: AbortSignal.timeout(10_000),
        });
        if (!response.ok)
          throw new Error("Project file is unavailable or outside the granted workspace.");
        const value: unknown = await response.json();
        if (
          !value ||
          typeof value !== "object" ||
          typeof (value as { contents?: unknown }).contents !== "string"
        ) {
          throw new Error("Invalid project file response.");
        }
        return (value as { contents: string }).contents;
      },
    );
  });
  ipcMain.handle(EXTENSION_GIT_STATUS_CHANNEL, async (event) => {
    if (event.senderFrame !== event.sender.mainFrame) {
      throw new Error("Extension Git status is available only to the main frame.");
    }
    return extensionViewManager.invokeGitStatus(event.sender, async (projectId) => {
      if (!backendHttpUrl || !backendAuthToken) throw new Error("Project backend is unavailable.");
      const response = await fetch(`${backendHttpUrl}/internal/extensions/git-status`, {
        method: "POST",
        redirect: "error",
        headers: {
          "Content-Type": "application/json",
          "X-Tabs-Backend-Token": backendAuthToken,
        },
        body: JSON.stringify({ projectId }),
        signal: AbortSignal.timeout(10_000),
      });
      if (!response.ok) throw new Error("Git status is unavailable for this project.");
      const value: unknown = await response.json();
      if (
        !value ||
        typeof value !== "object" ||
        typeof (value as { branch?: unknown }).branch !== "string" ||
        typeof (value as { dirty?: unknown }).dirty !== "boolean"
      ) {
        throw new Error("Invalid Git status response.");
      }
      return value as { branch: string; dirty: boolean };
    });
  });
  ipcMain.handle(EXTENSION_NOTEBOOK_CHANNEL, async (event, request: unknown) => {
    if (event.senderFrame !== event.sender.mainFrame) {
      throw new Error("Extension notebook access is available only to the main frame.");
    }
    const call = parseExtensionNotebookRequest(request);
    return extensionViewManager.invokeAgentNotebook(event.sender, async (projectId) => {
      if (!backendHttpUrl || !backendAuthToken) throw new Error("Project backend is unavailable.");
      const response = await fetch(`${backendHttpUrl}${call.path}`, {
        method: "POST",
        redirect: "error",
        headers: {
          "Content-Type": "application/json",
          "X-Tabs-Backend-Token": backendAuthToken,
        },
        // The project is the active view's; the extension never supplies it.
        body: JSON.stringify({ ...call.body, projectId }),
        signal: AbortSignal.timeout(call.timeoutMs),
      });
      const value: unknown = await response.json().catch(() => null);
      if (!response.ok) {
        const reason =
          value &&
          typeof value === "object" &&
          typeof (value as { error?: unknown }).error === "string"
            ? (value as { error: string }).error
            : "The notebook request failed.";
        throw new Error(reason.slice(0, 300));
      }
      return value;
    });
  });
  ipcMain.removeHandler(HOST_POWER_GET_CHANNEL);
  handleTabsIpc(HOST_POWER_GET_CHANNEL, () => readHostPowerSnapshot());

  ipcMain.removeHandler(WAIT_FOR_BACKEND_READY_CHANNEL);
  handleTabsIpc(WAIT_FOR_BACKEND_READY_CHANNEL, () => waitForBackendListener(backendPort));

  ipcMain.removeAllListeners(GET_WS_URL_CHANNEL);
  ipcMain.on(GET_WS_URL_CHANNEL, (event) => {
    if (!isTrustedTabsSender(event)) {
      event.returnValue = null;
      return;
    }
    event.returnValue = backendWsUrl;
  });

  ipcMain.removeAllListeners(GET_LOCAL_ENVIRONMENT_BOOTSTRAPS_CHANNEL);
  ipcMain.on(GET_LOCAL_ENVIRONMENT_BOOTSTRAPS_CHANNEL, (event) => {
    if (!isTrustedTabsSender(event)) {
      event.returnValue = null;
      return;
    }
    event.returnValue =
      backendHttpUrl && backendWsUrl
        ? [
            {
              id: "primary",
              label: OS.hostname() || "This Mac",
              httpBaseUrl: backendHttpUrl,
              wsBaseUrl: backendWsUrl,
            },
          ]
        : [];
  });

  const connectionCatalogPath = Path.join(app.getPath("userData"), "connection-catalog.json");
  ipcMain.removeHandler(GET_CONNECTION_CATALOG_CHANNEL);
  handleTabsIpc(GET_CONNECTION_CATALOG_CHANNEL, async () => {
    try {
      return await FS.promises.readFile(connectionCatalogPath, "utf8");
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === "ENOENT" ? null : Promise.reject(error);
    }
  });
  ipcMain.removeHandler(SET_CONNECTION_CATALOG_CHANNEL);
  handleTabsIpc(SET_CONNECTION_CATALOG_CHANNEL, async (_event, catalog: unknown) => {
    if (typeof catalog !== "string") return false;
    await FS.promises.mkdir(Path.dirname(connectionCatalogPath), {
      recursive: true,
    });
    await FS.promises.writeFile(connectionCatalogPath, catalog, {
      encoding: "utf8",
      mode: 0o600,
    });
    return true;
  });
  ipcMain.removeHandler(CLEAR_CONNECTION_CATALOG_CHANNEL);
  handleTabsIpc(CLEAR_CONNECTION_CATALOG_CHANNEL, async () => {
    await FS.promises.rm(connectionCatalogPath, { force: true });
  });

  ipcMain.removeHandler(DISCOVER_SSH_HOSTS_CHANNEL);
  handleTabsIpc(DISCOVER_SSH_HOSTS_CHANNEL, async () =>
    (await getSshEnvironmentBridge()).discoverHosts(),
  );
  ipcMain.removeHandler(ENSURE_SSH_ENVIRONMENT_CHANNEL);
  handleTabsIpc(
    ENSURE_SSH_ENVIRONMENT_CHANNEL,
    async (
      _event,
      input: {
        target: DesktopSshEnvironmentTarget;
        options?: { issuePairingToken?: boolean };
      },
    ) =>
      (await getSshEnvironmentBridge()).ensureEnvironment(
        input.target,
        input.options?.issuePairingToken ?? true,
      ),
  );
  ipcMain.removeHandler(DISCONNECT_SSH_ENVIRONMENT_CHANNEL);
  handleTabsIpc(
    DISCONNECT_SSH_ENVIRONMENT_CHANNEL,
    async (_event, target: DesktopSshEnvironmentTarget) =>
      (await getSshEnvironmentBridge()).disconnectEnvironment(target),
  );
  ipcMain.removeHandler(FETCH_SSH_ENVIRONMENT_DESCRIPTOR_CHANNEL);
  handleTabsIpc(
    FETCH_SSH_ENVIRONMENT_DESCRIPTOR_CHANNEL,
    async (_event, input: { httpBaseUrl: string }) =>
      (await getSshEnvironmentBridge()).fetchDescriptor(input.httpBaseUrl),
  );
  ipcMain.removeHandler(BOOTSTRAP_SSH_BEARER_SESSION_CHANNEL);
  handleTabsIpc(
    BOOTSTRAP_SSH_BEARER_SESSION_CHANNEL,
    async (
      _event,
      input: {
        httpBaseUrl: string;
        credential: string;
      },
    ) =>
      (await getSshEnvironmentBridge()).bootstrapBearerSession(input.httpBaseUrl, input.credential),
  );
  ipcMain.removeHandler(FETCH_SSH_SESSION_STATE_CHANNEL);
  handleTabsIpc(
    FETCH_SSH_SESSION_STATE_CHANNEL,
    async (
      _event,
      input: {
        httpBaseUrl: string;
        bearerToken: string;
      },
    ) => (await getSshEnvironmentBridge()).fetchSessionState(input.httpBaseUrl, input.bearerToken),
  );
  ipcMain.removeHandler(ISSUE_SSH_WEBSOCKET_TOKEN_CHANNEL);
  handleTabsIpc(
    ISSUE_SSH_WEBSOCKET_TOKEN_CHANNEL,
    async (
      _event,
      input: {
        httpBaseUrl: string;
        bearerToken: string;
      },
    ) =>
      (await getSshEnvironmentBridge()).issueWebSocketTicket(input.httpBaseUrl, input.bearerToken),
  );
  ipcMain.removeHandler(RESOLVE_SSH_PASSWORD_PROMPT_CHANNEL);
  handleTabsIpc(
    RESOLVE_SSH_PASSWORD_PROMPT_CHANNEL,
    async (
      _event,
      input: {
        requestId: string;
        password: string | null;
      },
    ) => resolveSshPasswordPrompt(input.requestId, input.password),
  );

  ipcMain.removeHandler(GET_CONFIRM_BEFORE_QUIT_CHANNEL);
  handleTabsIpc(GET_CONFIRM_BEFORE_QUIT_CHANNEL, async () => shouldConfirmBeforeQuit());

  ipcMain.removeHandler(GET_QUIT_KEY_MODE_CHANNEL);
  handleTabsIpc(GET_QUIT_KEY_MODE_CHANNEL, async () => readQuitKeyMode());

  ipcMain.removeHandler(SET_QUIT_KEY_MODE_CHANNEL);
  handleTabsIpc(SET_QUIT_KEY_MODE_CHANNEL, async (_event, value: unknown) => {
    if (value === "dialog" || value === "hold" || value === "double-click") {
      writeDesktopPreferences({ ...readDesktopPreferences(), quitKeyMode: value });
      quitKeyGate.reset();
    }
  });

  ipcMain.removeHandler(SET_CONFIRM_BEFORE_QUIT_CHANNEL);
  handleTabsIpc(SET_CONFIRM_BEFORE_QUIT_CHANNEL, async (_event, value: unknown) => {
    if (typeof value === "boolean") {
      setConfirmBeforeQuit(value);
    }
  });

  ipcMain.removeHandler("desktop:data-backups:list");
  handleTabsIpc("desktop:data-backups:list", () => ({
    version: recoveryVersion,
    directory: dataRecovery?.directory ?? "",
    notice: dataRecoveryNotice,
    backups: dataRecovery?.list() ?? [],
  }));
  ipcMain.removeHandler("desktop:data-backups:restart");
  handleTabsIpc("desktop:data-backups:restart", (event, id: unknown, prepareVersion: unknown) => {
    if (event.sender !== mainWindow?.webContents || dataRecoveryRestartArgument || isQuitting)
      return false;
    if (prepareVersion !== undefined && typeof prepareVersion !== "boolean")
      throw new Error("Invalid version preparation request.");
    if (id !== undefined && id !== null) {
      if (typeof id !== "string") throw new Error("Invalid backup identifier.");
      const backup = dataRecovery?.list().find((entry) => entry.id === id);
      if (
        !backup ||
        (prepareVersion
          ? backup.version === "unknown" || backup.version === recoveryVersion
          : backup.version !== recoveryVersion)
      )
        throw new Error("Choose a snapshot for the requested app version.");
      dataRecoveryRestartArgument = `${prepareVersion ? versionSwitchPrefix : restorePrefix}${id}`;
    } else dataRecoveryRestartArgument = "--tabs-backup-now";
    isQuittingConfirmed = true;
    setTimeout(() => app.quit(), 50);
    return true;
  });
  ipcMain.removeHandler("desktop:data-backups:open");
  handleTabsIpc("desktop:data-backups:open", async () => {
    if (dataRecovery) {
      const error = await shell.openPath(dataRecovery.directory);
      if (error) throw new Error(error);
    }
  });
  ipcMain.removeHandler("desktop:data-backups:delete");
  handleTabsIpc("desktop:data-backups:delete", (event, id: unknown) => {
    if (event.sender !== mainWindow?.webContents || typeof id !== "string")
      throw new Error("Invalid backup request.");
    if (!dataRecovery?.ownsStores)
      throw new Error("Close the other Tabs session before managing its backups.");
    dataRecovery.remove(id);
  });

  ipcMain.removeHandler(GET_BACKEND_STARTUP_ERROR_CHANNEL);
  handleTabsIpc(GET_BACKEND_STARTUP_ERROR_CHANNEL, (event) => {
    if (event.sender !== mainWindow?.webContents) return null;
    return backendStartupError;
  });

  ipcMain.removeHandler(GET_TABS_DATA_RESET_STARTUP_ERROR_CHANNEL);
  handleTabsIpc(GET_TABS_DATA_RESET_STARTUP_ERROR_CHANNEL, (event) => {
    if (event.sender !== mainWindow?.webContents) return null;
    return tabsDataResetStartupError;
  });

  ipcMain.removeHandler(RESET_TABS_USER_DATA_CHANNEL);
  handleTabsIpc(RESET_TABS_USER_DATA_CHANNEL, (event) => {
    if (event.sender !== mainWindow?.webContents || tabsDataResetPending) {
      return false;
    }
    tabsDataResetPending = true;
    tabsDataResetStartupError = null;
    isQuittingConfirmed = true;
    // Let Electron deliver the invoke response before shutdown starts.
    setTimeout(() => app.quit(), 50);
    return true;
  });

  ipcMain.removeAllListeners(QUIT_CONFIRMATION_RESPONSE_CHANNEL);
  ipcMain.on(QUIT_CONFIRMATION_RESPONSE_CHANNEL, (event, choice: unknown) => {
    if (event.sender !== mainWindow?.webContents || event.senderFrame !== event.sender.mainFrame)
      return;
    if (!isQuitConfirmationOpen) return;
    if (choice === "cancel") {
      isQuitConfirmationOpen = false;
      nativeViewCoordinator.setToolViewsSuspended(false);
      return;
    }
    if (choice !== "save-and-quit") return;

    isQuitConfirmationOpen = false;
    codeHostManager.saveAllOpenSessions();
    isQuittingConfirmed = true;
    app.quit();
  });

  ipcMain.removeHandler("get-tailscale-status");
  handleTabsIpc("get-tailscale-status", () => desktopServe.getStatus());

  ipcMain.removeHandler("set-tailscale-serve-enabled");
  handleTabsIpc("set-tailscale-serve-enabled", (event, enabled: unknown) => {
    if (event.sender !== mainWindow?.webContents || typeof enabled !== "boolean") {
      throw new Error("Invalid private access request.");
    }
    return desktopServe.setEnabled(enabled);
  });

  ipcMain.removeHandler(PICK_FOLDER_CHANNEL);
  handleTabsIpc(PICK_FOLDER_CHANNEL, async (_event, rawOptions?: unknown) => {
    const options = (rawOptions ?? null) as Partial<PickFolderOptions> | null;
    const owner = BrowserWindow.getFocusedWindow() ?? mainWindow;
    const openOptions: Electron.OpenDialogOptions = {
      properties: ["openDirectory", "createDirectory"],
      ...(options?.initialPath ? { defaultPath: options.initialPath } : {}),
    };
    const result = owner
      ? await dialog.showOpenDialog(owner, openOptions)
      : await dialog.showOpenDialog(openOptions);
    if (result.canceled) return null;
    return result.filePaths[0] ?? null;
  });

  ipcMain.removeHandler(PICK_FILE_CHANNEL);
  handleTabsIpc(PICK_FILE_CHANNEL, async (_event, rawOptions?: unknown) => {
    const options = (rawOptions ?? null) as Partial<PickFileOptions> | null;
    const owner = BrowserWindow.getFocusedWindow() ?? mainWindow;
    const openOptions: Electron.OpenDialogOptions = {
      properties: ["openFile"],
      ...(options?.title ? { title: options.title } : {}),
      ...(options?.buttonLabel ? { buttonLabel: options.buttonLabel } : {}),
      ...(options?.initialPath ? { defaultPath: options.initialPath } : {}),
      ...(Array.isArray(options?.filters) && options.filters.length > 0
        ? { filters: options.filters }
        : {}),
    };
    const result = owner
      ? await dialog.showOpenDialog(owner, openOptions)
      : await dialog.showOpenDialog(openOptions);
    if (result.canceled) return null;
    return result.filePaths[0] ?? null;
  });

  ipcMain.removeHandler(CLONE_REPOSITORY_CHANNEL);
  handleTabsIpc(
    CLONE_REPOSITORY_CHANNEL,
    async (_event, rawInput: unknown): Promise<DesktopCloneRepositoryResult> => {
      const input = (rawInput ?? null) as Partial<DesktopCloneRepositoryInput> | null;
      const url = typeof input?.url === "string" ? input.url.trim() : "";
      const parentDir = typeof input?.parentDir === "string" ? input.parentDir : "";

      // Accept remote URLs git understands: scheme-based (https/http/git/ssh) or
      // scp-like (user@host:path). Local-path "URLs" are rejected on purpose —
      // this surface is for cloning remotes, and it keeps the input unambiguous.
      const isPlausibleGitUrl =
        /^(?:https?|git|ssh):\/\/.+/i.test(url) || /^[^@\s]+@[^:\s]+:.+/.test(url);
      if (!isPlausibleGitUrl) {
        return {
          ok: false,
          error: "Enter a valid git URL (https://…, git@…:…, or ssh://…).",
        };
      }
      if (!parentDir || !isDirectory(parentDir)) {
        return { ok: false, error: "Choose a valid destination folder." };
      }

      // Mirror git's own default: the folder is the last path segment minus .git.
      const dirName = url
        .replace(/[/]+$/, "")
        .replace(/\.git$/i, "")
        .split(/[/:]/)
        .pop()
        ?.replace(/[^A-Za-z0-9._-]/g, "");
      if (!dirName) {
        return {
          ok: false,
          error: "Could not derive a folder name from that URL.",
        };
      }

      const dest = Path.join(parentDir, dirName);
      if (FS.existsSync(dest) && FS.readdirSync(dest).length > 0) {
        return {
          ok: false,
          error: `"${dirName}" already exists and is not empty.`,
        };
      }

      try {
        await new Promise<void>((resolve, reject) => {
          ChildProcess.execFile(
            "git",
            ["clone", "--progress", "--", url, dest],
            {
              cwd: parentDir,
              env: process.env,
              timeout: 10 * 60_000,
              maxBuffer: 32 * 1024 * 1024,
            },
            (error, _stdout, stderr) => {
              if (error) {
                const detail = stderr ? stderr.toString().trim() : "";
                reject(new Error(detail || error.message));
              } else {
                resolve();
              }
            },
          );
        });
        return { ok: true, path: dest };
      } catch (error) {
        return {
          ok: false,
          error: error instanceof Error ? error.message : "git clone failed.",
        };
      }
    },
  );

  ipcMain.removeHandler(CONFIRM_CHANNEL);
  handleTabsIpc(CONFIRM_CHANNEL, async (_event, message: unknown) => {
    if (typeof message !== "string") {
      return false;
    }

    const owner = BrowserWindow.getFocusedWindow() ?? mainWindow;
    return showDesktopConfirmDialog(message, owner);
  });

  ipcMain.removeHandler(SET_THEME_CHANNEL);
  handleTabsIpc(SET_THEME_CHANNEL, async (_event, payload: unknown) => {
    let themeId: string | null = null;
    let preference: string | null = null;
    let appearanceMode: "system" | "light" | "dark" | null = null;
    let customConfig: any = null;
    let fontPreferences: any = null;

    if (typeof payload === "object" && payload !== null && "themeId" in payload) {
      themeId = getSafeTheme((payload as any).themeId);
      preference = getSafeTheme((payload as any).preference);
      appearanceMode = getSafeAppearanceMode((payload as any).appearanceMode);
      customConfig = (payload as any).customConfig ?? null;
      fontPreferences = (payload as any).fontPreferences ?? null;
    } else {
      themeId = getSafeTheme(payload);
    }

    if (!themeId) {
      return;
    }

    const isSystem = (appearanceMode ?? preference) === "system";
    nativeTheme.themeSource = isSystem
      ? "system"
      : isLightDesktopTheme(themeId, customConfig)
        ? "light"
        : "dark";
    savePersistedDesktopTheme({
      themeId,
      preference: preference ?? themeId,
      ...(appearanceMode ? { appearanceMode } : null),
      customConfig,
      fontPreferences,
    });
    codeControlChannel.setTheme(themeId, customConfig, fontPreferences);
    codeHostManager.setTheme(themeId, customConfig, fontPreferences);
    notificationOverlayManager.setTheme({
      themeId,
      isDark: !isLightDesktopTheme(themeId, customConfig),
    });
  });

  ipcMain.removeHandler(SET_ICON_THEME_CHANNEL);
  handleTabsIpc(SET_ICON_THEME_CHANNEL, async (_event, rawTheme: unknown) => {
    const theme = getSafeIconTheme(rawTheme);
    if (!theme) {
      return;
    }

    applyDesktopIconTheme(theme);
  });

  ipcMain.removeAllListeners(GET_LANGUAGE_PREFERENCE_CHANNEL);
  ipcMain.on(GET_LANGUAGE_PREFERENCE_CHANNEL, (event) => {
    if (!isTrustedTabsSender(event)) {
      event.returnValue = null;
      return;
    }
    event.returnValue = currentDesktopLanguage;
  });

  ipcMain.removeAllListeners(GET_PREFERRED_SYSTEM_LANGUAGES_CHANNEL);
  ipcMain.on(GET_PREFERRED_SYSTEM_LANGUAGES_CHANNEL, (event) => {
    if (!isTrustedTabsSender(event)) {
      event.returnValue = [];
      return;
    }
    event.returnValue = app.getPreferredSystemLanguages();
  });

  ipcMain.removeHandler(SET_LANGUAGE_PREFERENCE_CHANNEL);
  handleTabsIpc(SET_LANGUAGE_PREFERENCE_CHANNEL, async (_event, rawLanguage: unknown) => {
    const language = getSafeLanguagePreference(rawLanguage);
    if (!language) {
      return;
    }
    if (currentDesktopLanguage === language) {
      return;
    }
    currentDesktopLanguage = language;
    writeDesktopPreferences({ ...readDesktopPreferences(), language });
    configureApplicationMenu();
  });

  ipcMain.removeHandler(SET_AI_PROVIDER_CHANNEL);
  handleTabsIpc(SET_AI_PROVIDER_CHANNEL, async (_event, rawProvider: unknown) => {
    if (rawProvider === "tabs" || rawProvider === "copilot") {
      codeHostManager.setAiProvider(rawProvider);
    }
  });

  ipcMain.removeHandler(SET_ZOOM_FACTOR_CHANNEL);
  handleTabsIpc(SET_ZOOM_FACTOR_CHANNEL, async (event, rawFactor: unknown) => {
    if (typeof rawFactor === "number" && Number.isFinite(rawFactor) && rawFactor > 0) {
      if (!event.sender.isDestroyed()) {
        event.sender.setZoomFactor(desktopZoomFactor(process.platform, rawFactor));
        if (event.sender === mainWindow?.webContents) notificationOverlayManager.syncZoomFactor();
      }
    }
  });

  ipcMain.removeHandler(CONTEXT_MENU_CHANNEL);
  handleTabsIpc(
    CONTEXT_MENU_CHANNEL,
    async (_event, items: ContextMenuItem[], position?: { x: number; y: number }) => {
      const normalizedItems = items
        .filter((item) => typeof item.id === "string" && typeof item.label === "string")
        .map((item) => ({
          id: item.id,
          label: item.label,
          destructive: item.destructive === true,
        }));
      if (normalizedItems.length === 0) {
        return null;
      }

      const popupPosition =
        position &&
        Number.isFinite(position.x) &&
        Number.isFinite(position.y) &&
        position.x >= 0 &&
        position.y >= 0
          ? {
              x: Math.floor(position.x),
              y: Math.floor(position.y),
            }
          : null;

      const window = BrowserWindow.getFocusedWindow() ?? mainWindow;
      if (!window) return null;

      return new Promise<string | null>((resolve) => {
        const template: MenuItemConstructorOptions[] = [];
        let hasInsertedDestructiveSeparator = false;
        for (const item of normalizedItems) {
          if (item.destructive && !hasInsertedDestructiveSeparator && template.length > 0) {
            template.push({ type: "separator" });
            hasInsertedDestructiveSeparator = true;
          }
          const itemOption: MenuItemConstructorOptions = {
            label: item.label,
            click: () => resolve(item.id),
          };
          if (item.destructive) {
            const destructiveIcon = getDestructiveMenuIcon();
            if (destructiveIcon) {
              itemOption.icon = destructiveIcon;
            }
          }
          template.push(itemOption);
        }

        const menu = Menu.buildFromTemplate(template);
        menu.popup({
          window,
          ...popupPosition,
          callback: () => resolve(null),
        });
      });
    },
  );

  ipcMain.removeHandler(REPLACE_MISSPELLING_CHANNEL);
  handleTabsIpc(REPLACE_MISSPELLING_CHANNEL, (event, word: unknown) => {
    if (typeof word === "string" && word.length > 0 && word.length < 200) {
      event.sender.replaceMisspelling(word);
    }
  });
  ipcMain.removeHandler(ADD_TO_DICTIONARY_CHANNEL);
  handleTabsIpc(ADD_TO_DICTIONARY_CHANNEL, (event, word: unknown) => {
    if (typeof word === "string" && word.length > 0 && word.length < 200) {
      event.sender.session.addWordToSpellCheckerDictionary(word);
    }
  });

  ipcMain.removeHandler("desktop:receive-codex-auth");
  handleTabsIpc("desktop:receive-codex-auth", async (event, url: unknown) => {
    const callback = await receiveCodexSignIn(event.sender, url, (target) =>
      shell.openExternal(target),
    );
    if (!event.sender.isDestroyed()) BrowserWindow.fromWebContents(event.sender)?.focus();
    return callback;
  });
  ipcMain.removeHandler("desktop:cancel-codex-auth");
  handleTabsIpc("desktop:cancel-codex-auth", (event, url: unknown) =>
    cancelCodexSignIn(event.sender, url),
  );

  ipcMain.removeHandler(OPEN_EXTERNAL_CHANNEL);
  handleTabsIpc(OPEN_EXTERNAL_CHANNEL, async (_event, rawUrl: unknown) => {
    const externalUrl = getSafeExternalUrl(rawUrl);
    if (!externalUrl) {
      return false;
    }

    try {
      await shell.openExternal(externalUrl);
      return true;
    } catch {
      return false;
    }
  });

  ipcMain.removeHandler(OPEN_POPOUT_WINDOW_CHANNEL);
  handleTabsIpc(OPEN_POPOUT_WINDOW_CHANNEL, async (_event, input: unknown) => {
    if (typeof input !== "object" || input === null) return;
    const { url, title, width, height } = input as {
      url?: unknown;
      title?: unknown;
      width?: unknown;
      height?: unknown;
    };
    if (typeof url !== "string" || url.trim().length === 0) return;
    createPopoutWindow(url.trim(), {
      title: typeof title === "string" ? title : undefined,
      width: typeof width === "number" ? width : undefined,
      height: typeof height === "number" ? height : undefined,
    });
  });

  handleTabsIpc("desktop:cursor-position", (event) => {
    const owner = BrowserWindow.fromWebContents(event.sender);
    if (!owner) throw new Error("Window unavailable.");
    const pointer = screen.getCursorScreenPoint();
    const bounds = owner.getContentBounds();
    const zoom = event.sender.getZoomFactor();
    return { x: (pointer.x - bounds.x) / zoom, y: (pointer.y - bounds.y) / zoom };
  });

  handleTabsIpc("desktop:dock-conversation", (event, input: unknown) => {
    const owner = BrowserWindow.fromWebContents(event.sender);
    if (
      !owner ||
      !popoutWindows.has(owner) ||
      typeof input !== "string" ||
      !/^\/[^/?#]+\/[^/?#]+$/.test(input)
    ) {
      throw new Error("Invalid conversation window.");
    }
    if (!mainWindow || mainWindow.isDestroyed())
      throw new Error("Workspace window is unavailable.");
    mainWindow.webContents.send(MENU_ACTION_CHANNEL, `conversation-dock:${input}`);
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
    owner.close();
  });

  ipcMain.removeHandler(UPDATE_GET_STATE_CHANNEL);
  handleTabsIpc(UPDATE_GET_STATE_CHANNEL, async () => updateState);

  ipcMain.removeHandler(UPDATE_CHECK_CHANNEL);
  handleTabsIpc(UPDATE_CHECK_CHANNEL, async () => {
    await checkForUpdates("settings");
    return updateState;
  });

  ipcMain.removeHandler(UPDATE_RETRY_CHECK_CHANNEL);
  handleTabsIpc(UPDATE_RETRY_CHECK_CHANNEL, async () => {
    if (updateState.status === "error" && updateState.errorContext === "check") {
      await checkForUpdates("retry");
    }
    return updateState;
  });

  ipcMain.removeHandler(UPDATE_DOWNLOAD_CHANNEL);
  handleTabsIpc(UPDATE_DOWNLOAD_CHANNEL, async () => {
    const result = await downloadAvailableUpdate();
    return {
      accepted: result.accepted,
      completed: result.completed,
      state: updateState,
    } satisfies DesktopUpdateActionResult;
  });

  ipcMain.removeHandler(UPDATE_INSTALL_CHANNEL);
  handleTabsIpc(UPDATE_INSTALL_CHANNEL, async () => {
    if (isQuitting) {
      return {
        accepted: false,
        completed: false,
        state: updateState,
      } satisfies DesktopUpdateActionResult;
    }
    const result = await installDownloadedUpdate();
    return {
      accepted: result.accepted,
      completed: result.completed,
      state: updateState,
    } satisfies DesktopUpdateActionResult;
  });

  ipcMain.removeHandler(CODE_HOST_GET_STATE_CHANNEL);
  handleTabsIpc(CODE_HOST_GET_STATE_CHANNEL, async () => codeHostManager.getState());

  ipcMain.removeHandler(CODE_HOST_ENSURE_SESSION_CHANNEL);
  handleTabsIpc(CODE_HOST_ENSURE_SESSION_CHANNEL, async (_event, input: unknown) => {
    if (
      typeof input !== "object" ||
      input === null ||
      typeof (input as { projectId?: unknown }).projectId !== "string" ||
      typeof (input as { workspaceRoot?: unknown }).workspaceRoot !== "string"
    ) {
      return;
    }
    const projectId = (input as { projectId: string }).projectId;
    const workspaceRoot = (input as { workspaceRoot: string }).workspaceRoot;
    const prewarm = (input as { prewarm?: unknown }).prewarm === true;
    try {
      await codeHostManager.ensureSession({ projectId, workspaceRoot });
      if (prewarm) await codeHostManager.prewarmSession(projectId);
    } catch (error) {
      console.error(`[code-oss:${projectId}] ensureSession IPC failed`, error);
      throw error;
    }
  });

  ipcMain.removeHandler(CODE_HOST_ACTIVATE_SESSION_CHANNEL);
  handleTabsIpc(CODE_HOST_ACTIVATE_SESSION_CHANNEL, async (_event, input: unknown) => {
    if (
      typeof input !== "object" ||
      input === null ||
      typeof (input as { projectId?: unknown }).projectId !== "string"
    ) {
      return;
    }
    const projectId = (input as { projectId: string }).projectId;
    try {
      await codeHostManager.activateSession({ projectId });
    } catch (error) {
      console.error(`[code-oss:${projectId}] activateSession IPC failed`, error);
      throw error;
    }
  });

  ipcMain.removeHandler(CODE_HOST_HIDE_SESSION_CHANNEL);
  handleTabsIpc(CODE_HOST_HIDE_SESSION_CHANNEL, async () => {
    codeHostManager.hideActiveSession();
  });

  ipcMain.removeHandler(CODE_HOST_SETTINGS_OPEN_CHANNEL);
  handleTabsIpc(CODE_HOST_SETTINGS_OPEN_CHANNEL, (event, open: unknown) => {
    if (event.sender !== mainWindow?.webContents || typeof open !== "boolean") return;
    codeHostManager.setSettingsOpen(open);
  });

  ipcMain.removeHandler(CODE_HOST_CAPTURE_SESSION_CHANNEL);
  handleTabsIpc(CODE_HOST_CAPTURE_SESSION_CHANNEL, async (_event, input: unknown) => {
    if (
      typeof input !== "object" ||
      input === null ||
      typeof (input as { projectId?: unknown }).projectId !== "string"
    ) {
      throw new Error("Invalid Code-OSS capture request");
    }
    return codeHostManager.captureSession((input as { projectId: string }).projectId);
  });

  ipcMain.removeHandler(CODE_HOST_OPEN_FILE_CHANNEL);
  handleTabsIpc(CODE_HOST_OPEN_FILE_CHANNEL, async (_event, input: unknown) => {
    if (
      typeof input !== "object" ||
      input === null ||
      typeof (input as { projectId?: unknown }).projectId !== "string" ||
      typeof (input as { relativePath?: unknown }).relativePath !== "string" ||
      typeof (input as { navigationNonce?: unknown }).navigationNonce !== "number"
    ) {
      return;
    }
    await codeHostManager.openFile({
      projectId: (input as { projectId: string }).projectId,
      relativePath: (input as { relativePath: string }).relativePath,
      navigationNonce: (input as { navigationNonce: number }).navigationNonce,
    });
  });

  ipcMain.removeHandler(CODE_HOST_SET_BOUNDS_CHANNEL);
  handleTabsIpc(CODE_HOST_SET_BOUNDS_CHANNEL, async (_event, input: unknown) => {
    if (
      typeof input !== "object" ||
      input === null ||
      typeof (input as { projectId?: unknown }).projectId !== "string" ||
      typeof (input as { x?: unknown }).x !== "number" ||
      typeof (input as { y?: unknown }).y !== "number" ||
      typeof (input as { width?: unknown }).width !== "number" ||
      typeof (input as { height?: unknown }).height !== "number" ||
      typeof (input as { visible?: unknown }).visible !== "boolean"
    ) {
      return;
    }
    codeHostManager.setBounds({
      projectId: (input as { projectId: string }).projectId,
      x: (input as { x: number }).x,
      y: (input as { y: number }).y,
      width: (input as { width: number }).width,
      height: (input as { height: number }).height,
      visible: (input as { visible: boolean }).visible,
    });
  });

  ipcMain.removeHandler(CODE_HOST_SYNC_SESSIONS_CHANNEL);
  handleTabsIpc(CODE_HOST_SYNC_SESSIONS_CHANNEL, async (_event, projectIds: unknown) => {
    if (
      !Array.isArray(projectIds) ||
      !projectIds.every((projectId) => typeof projectId === "string")
    ) {
      return;
    }
    codeHostManager.syncSessions(projectIds);
  });

  ipcMain.removeHandler(CODE_HOST_RECREATE_SESSION_CHANNEL);
  handleTabsIpc(CODE_HOST_RECREATE_SESSION_CHANNEL, async (_event, input: unknown) => {
    if (
      typeof input !== "object" ||
      input === null ||
      typeof (input as { projectId?: unknown }).projectId !== "string"
    ) {
      return;
    }
    await codeHostManager.recreateSession((input as { projectId: string }).projectId);
  });

  ipcMain.removeHandler(CODE_HOST_RUN_COMMAND_CHANNEL);
  handleTabsIpc(CODE_HOST_RUN_COMMAND_CHANNEL, async (_event, input: unknown) => {
    // The control channel re-validates against the allowlist; this is just the
    // shape guard for the IPC boundary.
    if (
      typeof input !== "object" ||
      input === null ||
      typeof (input as { projectId?: unknown }).projectId !== "string" ||
      typeof (input as { commandId?: unknown }).commandId !== "string"
    ) {
      return false;
    }
    const projectId = (input as { projectId: string }).projectId;
    const commandId = (input as { commandId: string }).commandId;
    const presentation = (input as { presentation?: unknown }).presentation;
    if (
      commandId !== CODE_CHROME_COMMANDS.railPresentation &&
      commandId !== CODE_CHROME_COMMANDS.railSpotlightOn &&
      commandId !== CODE_CHROME_COMMANDS.railSpotlightOff
    ) {
      codeHostManager.focusSession(projectId);
    }
    return codeControlChannel.runCommand(projectId, commandId, presentation);
  });

  ipcMain.removeHandler(CODE_HOST_GET_CHROME_STATE_CHANNEL);
  handleTabsIpc(CODE_HOST_GET_CHROME_STATE_CHANNEL, async (_event, input: unknown) => {
    if (
      typeof input !== "object" ||
      input === null ||
      typeof (input as { projectId?: unknown }).projectId !== "string"
    ) {
      return DEFAULT_CODE_CHROME_STATE;
    }
    return (
      codeControlChannel.getChromeState((input as { projectId: string }).projectId) ??
      DEFAULT_CODE_CHROME_STATE
    );
  });

  ipcMain.removeHandler(WRITE_CLIPBOARD_TEXT_CHANNEL);
  handleTabsIpc(WRITE_CLIPBOARD_TEXT_CHANNEL, async (_event, value: unknown) => {
    if (typeof value !== "string" || value.length > 1_000_000) {
      throw new Error("Invalid clipboard text payload.");
    }
    clipboard.writeText(value);
  });

  ipcMain.removeHandler(READ_CLIPBOARD_TEXT_CHANNEL);
  handleTabsIpc(READ_CLIPBOARD_TEXT_CHANNEL, async (_event, type: unknown) => {
    const clipboardType = type === "selection" ? "selection" : "clipboard";
    return (clipboard as unknown as { readText: (type?: string) => string }).readText(
      clipboardType,
    );
  });

  ipcMain.removeHandler("desktop:quick-actions:enabled");
  handleTabsIpc("desktop:quick-actions:enabled", (event, enabled: unknown) => {
    if (
      event.sender !== mainWindow?.webContents ||
      typeof enabled !== "boolean" ||
      enabled === nativeQuickActionsEnabled
    )
      return;
    nativeQuickActionsEnabled = enabled;
    configureApplicationMenu();
  });

  ipcMain.removeHandler(TOUR_CHECKLIST_SYNC_CHANNEL);
  handleTabsIpc(TOUR_CHECKLIST_SYNC_CHANNEL, (event, state: unknown) => {
    if (!mainWindow || event.sender !== mainWindow.webContents) return false;
    return tourChecklistOverlay.sync(state);
  });
  ipcMain.removeAllListeners(TOUR_CHECKLIST_INPUT_CHANNEL);
  ipcMain.on(TOUR_CHECKLIST_INPUT_CHANNEL, (event, value: unknown) => {
    tourChecklistOverlay.input(event.sender, value);
  });

  ipcMain.removeHandler("desktop:tour-mascot:sync");
  handleTabsIpc("desktop:tour-mascot:sync", (event, state: unknown) => {
    if (!mainWindow || event.sender !== mainWindow.webContents) return false;
    return tourMascotOverlay.sync(state);
  });
  ipcMain.removeAllListeners("desktop:tour-mascot:input");
  ipcMain.on("desktop:tour-mascot:input", (event, value: unknown) => {
    tourMascotOverlay.input(event.sender, value);
  });

  ipcMain.removeHandler(NOTIFICATION_OVERLAY_SYNC_CHANNEL);
  handleTabsIpc(NOTIFICATION_OVERLAY_SYNC_CHANNEL, async (event, rawToasts: unknown) => {
    if (!mainWindow || event.sender !== mainWindow.webContents) return;
    notificationOverlayManager.setToasts(normalizeNotificationToasts(rawToasts));
  });

  ipcMain.removeAllListeners(NOTIFICATION_OVERLAY_REPORT_BOUNDS_CHANNEL);
  ipcMain.on(NOTIFICATION_OVERLAY_REPORT_BOUNDS_CHANNEL, (event, bounds: unknown) => {
    if (!notificationOverlayManager.ownsWebContents(event.sender)) return;
    if (
      bounds &&
      typeof bounds === "object" &&
      typeof (bounds as { width?: unknown }).width === "number" &&
      typeof (bounds as { height?: unknown }).height === "number" &&
      Number.isFinite((bounds as { width: number }).width) &&
      Number.isFinite((bounds as { height: number }).height)
    ) {
      notificationOverlayManager.handleReportBounds({
        width: (bounds as { width: number }).width,
        height: (bounds as { height: number }).height,
      });
    }
  });

  ipcMain.removeAllListeners(NOTIFICATION_OVERLAY_ACTION_CHANNEL);
  ipcMain.on(NOTIFICATION_OVERLAY_ACTION_CHANNEL, (event, payload: unknown) => {
    if (!notificationOverlayManager.ownsWebContents(event.sender)) return;
    if (
      payload &&
      typeof payload === "object" &&
      typeof (payload as { toastId?: unknown }).toastId === "string" &&
      typeof (payload as { actionId?: unknown }).actionId === "string"
    ) {
      notificationOverlayManager.handleAction(
        (payload as { toastId: string }).toastId,
        (payload as { actionId: string }).actionId,
      );
    }
  });

  ipcMain.removeAllListeners(NOTIFICATION_OVERLAY_DISMISS_CHANNEL);
  ipcMain.on(NOTIFICATION_OVERLAY_DISMISS_CHANNEL, (event, payload: unknown) => {
    if (!notificationOverlayManager.ownsWebContents(event.sender)) return;
    if (
      payload &&
      typeof payload === "object" &&
      typeof (payload as { toastId?: unknown }).toastId === "string"
    ) {
      notificationOverlayManager.handleDismiss((payload as { toastId: string }).toastId);
    }
  });

  ipcMain.removeAllListeners(NOTIFICATION_OVERLAY_RESTORE_FOCUS_CHANNEL);
  ipcMain.on(NOTIFICATION_OVERLAY_RESTORE_FOCUS_CHANNEL, (event) => {
    if (!notificationOverlayManager.ownsWebContents(event.sender)) return;
    notificationOverlayManager.restoreFocus();
  });

  ipcMain.removeHandler(PHYSICAL_INPUT_STOP_SHORTCUT_CHANNEL);
  handleTabsIpc(PHYSICAL_INPUT_STOP_SHORTCUT_CHANNEL, () =>
    physicalInputStopShortcut(backendProcess, (key) => globalShortcut.isRegistered(key)),
  );

  ipcMain.removeHandler(DESKTOP_CAPTURE_GET_PERMISSION_CHANNEL);
  handleTabsIpc(DESKTOP_CAPTURE_GET_PERMISSION_CHANNEL, async () =>
    desktopCaptureCoordinator.getPermissionStatus(),
  );

  ipcMain.removeHandler(DESKTOP_CAPTURE_REQUEST_PERMISSION_CHANNEL);
  handleTabsIpc(DESKTOP_CAPTURE_REQUEST_PERMISSION_CHANNEL, async () =>
    desktopCaptureCoordinator.requestPermission(),
  );

  ipcMain.removeHandler(DESKTOP_CAPTURE_SCREEN_CHANNEL);
  handleTabsIpc(DESKTOP_CAPTURE_SCREEN_CHANNEL, async (_event, options: unknown) =>
    desktopCaptureCoordinator.captureScreen((options as DesktopCaptureOptions) ?? {}),
  );

  registerAppleSpeechIpcHandlers({
    ipcMain,
    handleTabsIpc,
    manager: appleSpeechManager,
  });

  ipcMain.removeHandler(BROWSER_HOST_GET_STATE_CHANNEL);
  ipcMain.removeHandler(BROWSER_CONTEXT_MENU_READY_CHANNEL);
  handleTabsIpc(BROWSER_CONTEXT_MENU_READY_CHANNEL, (_event, token: unknown) => {
    browserHostManager.confirmContextMenuSnapshot(token);
  });
  ipcMain.removeHandler(BROWSER_CONTEXT_MENU_RESOLVE_CHANNEL);
  handleTabsIpc(BROWSER_CONTEXT_MENU_RESOLVE_CHANNEL, (_event, token: unknown, id: unknown) => {
    browserHostManager.resolveContextMenu({ token, id });
  });

  handleTabsIpc(BROWSER_HOST_GET_STATE_CHANNEL, async () => browserHostManager.getState());
  handleTabsIpc("desktop:browser-host:list-workflow-tabs", () =>
    browserHostManager.listBrowserWorkflowTabs(),
  );

  ipcMain.removeHandler(BROWSER_HOST_SET_SHORTCUTS_CHANNEL);
  handleTabsIpc(
    BROWSER_HOST_SET_SHORTCUTS_CHANNEL,
    (event, rules: unknown, terminalOpen: unknown) => {
      if (event.sender !== mainWindow?.webContents) return;
      const keybindings = Schema.decodeUnknownSync(ResolvedKeybindingsConfig)(rules);
      browserHostManager.setShortcuts(keybindings, terminalOpen === true);
    },
  );

  ipcMain.removeHandler(BROWSER_HOST_GET_SESSION_STATE_CHANNEL);
  handleTabsIpc(BROWSER_HOST_GET_SESSION_STATE_CHANNEL, async (_event, input: unknown) => {
    if (
      typeof input !== "object" ||
      input === null ||
      typeof (input as { projectId?: unknown }).projectId !== "string"
    ) {
      return null;
    }
    return browserHostManager.getSessionState(
      (input as { projectId: string }).projectId,
      readBrowserSessionId(input),
    );
  });

  function parseRemoteEnvironmentIdInput(value: unknown): EnvironmentId | null {
    return typeof value === "string" && value.trim().length > 0
      ? (value.trim() as EnvironmentId)
      : null;
  }

  function parseBrowserRemoteEnvironmentIdInput(value: unknown): EnvironmentId | null {
    if (value == null) return null;
    const environmentId = parseRemoteEnvironmentIdInput(value);
    if (!environmentId) throw new Error("Invalid remote browser environment.");
    return environmentId;
  }

  function parseRemoteTargetInput(value: unknown): DesktopPreviewTunnelTarget | null {
    if (value == null) return null;
    const invalidTarget = new Error("Invalid remote browser target.");
    if (typeof value !== "object" || Array.isArray(value)) throw invalidTarget;
    const candidate = value as Record<string, unknown>;
    const environmentId = parseRemoteEnvironmentIdInput(candidate.environmentId);
    const threadId =
      typeof candidate.threadId === "string" && candidate.threadId.trim().length > 0
        ? (candidate.threadId.trim() as ThreadId)
        : null;
    const port = candidate.port;
    if (
      !environmentId ||
      !threadId ||
      typeof port !== "number" ||
      !Number.isInteger(port) ||
      port < 1 ||
      port > 65_535
    ) {
      throw invalidTarget;
    }
    const terminalId =
      typeof candidate.terminalId === "string" && candidate.terminalId.trim().length > 0
        ? candidate.terminalId.trim()
        : undefined;
    if (candidate.terminalId !== undefined && !terminalId) throw invalidTarget;
    const target = { environmentId, threadId, port, ...(terminalId ? { terminalId } : {}) };
    const pid = candidate.pid;
    if (pid === undefined && candidate.companionPorts === undefined) return target;
    if (typeof pid !== "number" || !Number.isSafeInteger(pid) || pid <= 1 || !terminalId) {
      throw invalidTarget;
    }
    if (candidate.companionPorts === undefined) return { ...target, pid };
    if (!Array.isArray(candidate.companionPorts) || candidate.companionPorts.length > 65_534) {
      throw invalidTarget;
    }
    const ports = new Set([port]);
    const companions: Array<{ port: number; pid: number }> = [];
    for (const value of candidate.companionPorts as unknown[]) {
      if (typeof value !== "object" || value === null || Array.isArray(value)) throw invalidTarget;
      const { port: companionPort, pid: companionPid } = value as Record<string, unknown>;
      if (
        typeof companionPort !== "number" ||
        !Number.isInteger(companionPort) ||
        companionPort < 1 ||
        companionPort > 65_535 ||
        ports.has(companionPort) ||
        typeof companionPid !== "number" ||
        !Number.isSafeInteger(companionPid) ||
        companionPid <= 1
      ) {
        throw invalidTarget;
      }
      ports.add(companionPort);
      companions.push({ port: companionPort, pid: companionPid });
    }
    companions.sort((left, right) => left.port - right.port);
    return { ...target, pid, companionPorts: companions };
  }

  ipcMain.removeHandler("desktop:browser-readiness");
  handleTabsIpc("desktop:browser-readiness", (_event, input) => {
    if (!input || typeof input.url !== "string") throw new Error("Invalid readiness probe.");
    const remoteEnvironmentId = parseBrowserRemoteEnvironmentIdInput(
      (input as { remoteEnvironmentId?: unknown }).remoteEnvironmentId,
    );
    const remoteTarget = parseRemoteTargetInput((input as { remoteTarget?: unknown }).remoteTarget);
    return probeBrowserReadiness(
      input.url,
      typeof input.timeoutMs === "number" && Number.isFinite(input.timeoutMs)
        ? input.timeoutMs
        : 2500,
      undefined,
      remoteEnvironmentId || remoteTarget
        ? {
            remoteEnvironmentId,
            remoteTarget,
            probeRemote: (probeInput) => loopbackTunnel.probeReadiness(probeInput),
          }
        : undefined,
    );
  });

  ipcMain.removeHandler(PREVIEW_TUNNEL_ACCESS_RESPONSE_CHANNEL);
  handleTabsIpc(PREVIEW_TUNNEL_ACCESS_RESPONSE_CHANNEL, async (event, input: unknown) => {
    if (
      typeof input !== "object" ||
      input === null ||
      typeof (input as { requestId?: unknown }).requestId !== "string"
    ) {
      return;
    }
    const rawEndpoint = (input as { endpointUrl?: unknown }).endpointUrl;
    loopbackTunnel.respondAccess(
      {
        requestId: (input as { requestId: string }).requestId,
        endpointUrl: typeof rawEndpoint === "string" && rawEndpoint.length > 0 ? rawEndpoint : null,
      },
      event.sender.id,
    );
  });

  ipcMain.removeHandler(PREVIEW_TUNNEL_INVALIDATE_CHANNEL);
  handleTabsIpc(PREVIEW_TUNNEL_INVALIDATE_CHANNEL, async (_event, input: unknown) => {
    if (typeof input !== "object" || input === null) return;
    const candidate = input as Record<string, unknown>;
    const environmentId = parseRemoteEnvironmentIdInput(candidate.environmentId);
    if (!environmentId) return;
    const threadId =
      typeof candidate.threadId === "string" && candidate.threadId.trim().length > 0
        ? (candidate.threadId.trim() as ThreadId)
        : undefined;
    const port =
      typeof candidate.port === "number" &&
      Number.isInteger(candidate.port) &&
      candidate.port >= 1 &&
      candidate.port <= 65_535
        ? candidate.port
        : undefined;
    await loopbackTunnel.invalidate({
      environmentId,
      ...(threadId ? { threadId } : {}),
      ...(port !== undefined ? { port } : {}),
    });
  });

  for (const [channel, action] of [
    [
      "desktop:browser-comparison:configure",
      (input: BrowserComparisonInput) => browserHostManager.comparisons.configure(input),
    ],
    [
      "desktop:browser-comparison:close",
      (input: BrowserComparisonInput) =>
        browserHostManager.comparisons.close(input.projectId, input.comparisonId),
    ],
    [
      "desktop:browser-comparison:capture",
      (input: BrowserComparisonInput) =>
        browserHostManager.comparisons.capture(input.projectId, input.comparisonId),
    ],
  ] as const) {
    ipcMain.removeHandler(channel);
    handleTabsIpc(channel, (_event, input) => {
      if (!input || typeof input.projectId !== "string" || typeof input.comparisonId !== "string")
        throw new Error("Invalid comparison request.");
      return action(input);
    });
  }

  ipcMain.removeHandler(BROWSER_HOST_ENSURE_SESSION_CHANNEL);
  handleTabsIpc(BROWSER_HOST_ENSURE_SESSION_CHANNEL, async (_event, input: unknown) => {
    if (
      typeof input !== "object" ||
      input === null ||
      typeof (input as { projectId?: unknown }).projectId !== "string" ||
      typeof (input as { initialUrl?: unknown }).initialUrl !== "string"
    ) {
      return;
    }
    // Allow an empty initialUrl: create a blank "new tab" view that loads
    // nothing until the user navigates. A non-empty URL must be a safe http(s).
    const rawUrl = (input as { initialUrl: string }).initialUrl;
    const safeUrl = rawUrl.trim().length === 0 ? "" : getSafeExternalUrl(rawUrl);
    if (safeUrl === null) {
      return;
    }
    const partition =
      typeof (input as { partition?: unknown }).partition === "string"
        ? (input as { partition: string }).partition
        : undefined;
    await browserHostManager.ensureSession({
      projectId: (input as { projectId: string }).projectId,
      sessionId: readBrowserSessionId(input),
      initialUrl: safeUrl,
      requireExisting: (input as { requireExisting?: unknown }).requireExisting === true,
      partition,
      profileId:
        typeof (input as { profileId?: unknown }).profileId === "string"
          ? (input as { profileId: string }).profileId
          : undefined,
      taskId:
        typeof (input as { taskId?: unknown }).taskId === "string"
          ? (input as { taskId: string }).taskId
          : undefined,
      temporaryAgentTab: (input as { temporaryAgentTab?: unknown }).temporaryAgentTab === true,
      remoteEnvironmentId: parseBrowserRemoteEnvironmentIdInput(
        (input as { remoteEnvironmentId?: unknown }).remoteEnvironmentId,
      ),
      remoteTarget: parseRemoteTargetInput((input as { remoteTarget?: unknown }).remoteTarget),
      waitForLoad: (input as { waitForLoad?: unknown }).waitForLoad !== false,
    });
  });

  ipcMain.removeHandler(BROWSER_HOST_ACTIVATE_SESSION_CHANNEL);
  handleTabsIpc(BROWSER_HOST_ACTIVATE_SESSION_CHANNEL, async (_event, input: unknown) => {
    if (
      typeof input !== "object" ||
      input === null ||
      typeof (input as { projectId?: unknown }).projectId !== "string"
    ) {
      return;
    }
    await browserHostManager.activateSession({
      projectId: (input as { projectId: string }).projectId,
      sessionId: readBrowserSessionId(input),
    });
  });

  ipcMain.removeHandler(BROWSER_HOST_HIDE_SESSION_CHANNEL);
  handleTabsIpc(BROWSER_HOST_HIDE_SESSION_CHANNEL, async () => {
    browserHostManager.hideActiveSession();
  });

  ipcMain.removeHandler(BROWSER_HOST_NAVIGATE_SESSION_CHANNEL);
  handleTabsIpc(BROWSER_HOST_NAVIGATE_SESSION_CHANNEL, async (_event, input: unknown) => {
    if (
      typeof input !== "object" ||
      input === null ||
      typeof (input as { projectId?: unknown }).projectId !== "string" ||
      typeof (input as { url?: unknown }).url !== "string"
    ) {
      return;
    }
    const safeUrl = getSafeExternalUrl((input as { url: string }).url);
    if (!safeUrl) {
      return;
    }
    await browserHostManager.navigate({
      projectId: (input as { projectId: string }).projectId,
      sessionId: readBrowserSessionId(input),
      url: safeUrl,
      remoteEnvironmentId: parseBrowserRemoteEnvironmentIdInput(
        (input as { remoteEnvironmentId?: unknown }).remoteEnvironmentId,
      ),
      remoteTarget:
        "remoteTarget" in input
          ? parseRemoteTargetInput((input as { remoteTarget?: unknown }).remoteTarget)
          : undefined,
    });
  });

  ipcMain.removeHandler(BROWSER_HOST_RELOAD_SESSION_CHANNEL);
  handleTabsIpc(BROWSER_HOST_RELOAD_SESSION_CHANNEL, async (_event, input: unknown) => {
    if (
      typeof input !== "object" ||
      input === null ||
      typeof (input as { projectId?: unknown }).projectId !== "string"
    ) {
      return;
    }
    await browserHostManager.reload({
      projectId: (input as { projectId: string }).projectId,
      sessionId: readBrowserSessionId(input),
      ignoreCache: (input as { ignoreCache?: unknown }).ignoreCache === true,
    });
  });

  ipcMain.removeHandler(BROWSER_HOST_STOP_SESSION_CHANNEL);
  handleTabsIpc(BROWSER_HOST_STOP_SESSION_CHANNEL, async (_event, input: unknown) => {
    if (
      typeof input !== "object" ||
      input === null ||
      typeof (input as { projectId?: unknown }).projectId !== "string"
    ) {
      return;
    }
    browserHostManager.stop({
      projectId: (input as { projectId: string }).projectId,
      sessionId: readBrowserSessionId(input),
    });
  });

  ipcMain.removeHandler(BROWSER_HOST_FIND_CHANNEL);
  handleTabsIpc(BROWSER_HOST_FIND_CHANNEL, async (_event, input: unknown) => {
    if (
      typeof input !== "object" ||
      input === null ||
      typeof (input as { projectId?: unknown }).projectId !== "string" ||
      typeof (input as { text?: unknown }).text !== "string"
    ) {
      return { matches: 0, activeMatch: 0 };
    }
    const value = input as {
      projectId: string;
      text: string;
      forward?: unknown;
      findNext?: unknown;
    };
    return browserHostManager.find({
      projectId: value.projectId,
      sessionId: readBrowserSessionId(input),
      text: value.text.slice(0, 500),
      ...(typeof value.forward === "boolean" ? { forward: value.forward } : {}),
      ...(typeof value.findNext === "boolean" ? { findNext: value.findNext } : {}),
    });
  });

  ipcMain.removeHandler(BROWSER_HOST_STOP_FIND_CHANNEL);
  handleTabsIpc(BROWSER_HOST_STOP_FIND_CHANNEL, async (_event, input: unknown) => {
    if (
      typeof input !== "object" ||
      input === null ||
      typeof (input as { projectId?: unknown }).projectId !== "string"
    ) {
      return;
    }
    browserHostManager.stopFind({
      projectId: (input as { projectId: string }).projectId,
      sessionId: readBrowserSessionId(input),
    });
  });

  ipcMain.removeHandler(BROWSER_HOST_SET_ZOOM_CHANNEL);
  handleTabsIpc(BROWSER_HOST_SET_ZOOM_CHANNEL, async (_event, input: unknown) => {
    if (
      typeof input !== "object" ||
      input === null ||
      typeof (input as { projectId?: unknown }).projectId !== "string" ||
      typeof (input as { zoomFactor?: unknown }).zoomFactor !== "number"
    ) {
      return;
    }
    browserHostManager.setZoomFactor({
      projectId: (input as { projectId: string }).projectId,
      sessionId: readBrowserSessionId(input),
      zoomFactor: (input as { zoomFactor: number }).zoomFactor,
    });
  });

  ipcMain.removeHandler(BROWSER_HOST_SET_AUDIO_MUTED_CHANNEL);
  handleTabsIpc(BROWSER_HOST_SET_AUDIO_MUTED_CHANNEL, async (_event, input: unknown) => {
    if (
      typeof input !== "object" ||
      input === null ||
      typeof (input as { projectId?: unknown }).projectId !== "string" ||
      typeof (input as { audioMuted?: unknown }).audioMuted !== "boolean"
    ) {
      return;
    }
    browserHostManager.setAudioMuted({
      projectId: (input as { projectId: string }).projectId,
      sessionId: readBrowserSessionId(input),
      audioMuted: (input as { audioMuted: boolean }).audioMuted,
    });
  });

  ipcMain.removeHandler(BROWSER_HOST_OPEN_PICTURE_IN_PICTURE_CHANNEL);
  handleTabsIpc(BROWSER_HOST_OPEN_PICTURE_IN_PICTURE_CHANNEL, async (_event, input: unknown) => {
    if (
      typeof input !== "object" ||
      input === null ||
      typeof (input as { projectId?: unknown }).projectId !== "string"
    ) {
      return;
    }
    browserHostManager.openPictureInPicture({
      projectId: (input as { projectId: string }).projectId,
      sessionId: readBrowserSessionId(input),
    });
  });

  ipcMain.removeHandler(BROWSER_HOST_CLOSE_PICTURE_IN_PICTURE_CHANNEL);
  handleTabsIpc(BROWSER_HOST_CLOSE_PICTURE_IN_PICTURE_CHANNEL, async (_event, input: unknown) => {
    if (
      typeof input !== "object" ||
      input === null ||
      typeof (input as { projectId?: unknown }).projectId !== "string"
    ) {
      return;
    }
    browserHostManager.closePictureInPicture({
      projectId: (input as { projectId: string }).projectId,
      sessionId: readBrowserSessionId(input),
    });
  });

  ipcMain.removeHandler(BROWSER_HOST_SET_COLOR_SCHEME_CHANNEL);
  handleTabsIpc(BROWSER_HOST_SET_COLOR_SCHEME_CHANNEL, async (_event, input: unknown) => {
    const colorScheme =
      typeof input === "object" && input !== null
        ? (input as { colorScheme?: unknown }).colorScheme
        : null;
    if (
      typeof input !== "object" ||
      input === null ||
      typeof (input as { projectId?: unknown }).projectId !== "string" ||
      (colorScheme !== "system" && colorScheme !== "light" && colorScheme !== "dark")
    ) {
      return;
    }
    await browserHostManager.setColorScheme({
      projectId: (input as { projectId: string }).projectId,
      sessionId: readBrowserSessionId(input),
      colorScheme,
    });
  });

  ipcMain.removeHandler(BROWSER_HOST_BACK_SESSION_CHANNEL);
  handleTabsIpc(BROWSER_HOST_BACK_SESSION_CHANNEL, async (_event, input: unknown) => {
    if (
      typeof input !== "object" ||
      input === null ||
      typeof (input as { projectId?: unknown }).projectId !== "string"
    ) {
      return;
    }
    await browserHostManager.goBack({
      projectId: (input as { projectId: string }).projectId,
      sessionId: readBrowserSessionId(input),
    });
  });

  ipcMain.removeHandler(BROWSER_HOST_FORWARD_SESSION_CHANNEL);
  handleTabsIpc(BROWSER_HOST_FORWARD_SESSION_CHANNEL, async (_event, input: unknown) => {
    if (
      typeof input !== "object" ||
      input === null ||
      typeof (input as { projectId?: unknown }).projectId !== "string"
    ) {
      return;
    }
    await browserHostManager.goForward({
      projectId: (input as { projectId: string }).projectId,
      sessionId: readBrowserSessionId(input),
    });
  });

  ipcMain.removeHandler(BROWSER_HOST_TOGGLE_DEVTOOLS_CHANNEL);
  handleTabsIpc(BROWSER_HOST_TOGGLE_DEVTOOLS_CHANNEL, async (_event, input: unknown) => {
    if (
      typeof input !== "object" ||
      input === null ||
      typeof (input as { projectId?: unknown }).projectId !== "string"
    ) {
      return;
    }
    await browserHostManager.toggleDevTools({
      projectId: (input as { projectId: string }).projectId,
      sessionId: readBrowserSessionId(input),
    });
  });

  ipcMain.removeHandler(BROWSER_HOST_SET_BOUNDS_CHANNEL);
  const screenshotAuthorizations = createDeviceScreenshotAuthorizationRequests();
  ipcMain.removeHandler(DEVICE_SCREENSHOT_AUTHORIZATION_REPLY_CHANNEL);
  handleTabsIpc(
    DEVICE_SCREENSHOT_AUTHORIZATION_REPLY_CHANNEL,
    (event, id: unknown, result: unknown) => {
      screenshotAuthorizations.reply(event.senderFrame, id, result);
    },
  );
  ipcMain.removeHandler(BROWSER_HOST_AUTOMATION_CHANNEL);
  handleTabsIpc(
    BROWSER_HOST_AUTOMATION_CHANNEL,
    async (event, input: unknown, authorizationId?: unknown) => {
      if (
        typeof input !== "object" ||
        input === null ||
        typeof (input as { projectId?: unknown }).projectId !== "string" ||
        typeof (input as { operation?: unknown }).operation !== "string"
      ) {
        throw new Error("Invalid browser automation request.");
      }
      const request = input as {
        projectId: string;
        sessionId?: string;
        operation: string;
        input?: unknown;
      };
      const frame = event.senderFrame;
      const authorizeDeviceScreenshot =
        request.operation === "deviceScreenshotUpload" &&
        frame &&
        typeof authorizationId === "string" &&
        /^[a-f0-9-]{36}$/u.test(authorizationId)
          ? () => screenshotAuthorizations.request(frame, authorizationId)
          : undefined;
      return browserHostManager.runAutomation(request, undefined, authorizeDeviceScreenshot);
    },
  );

  ipcMain.removeHandler(BROWSER_HOST_CAPTURE_SESSION_CHANNEL);
  handleTabsIpc(BROWSER_HOST_CAPTURE_SESSION_CHANNEL, async (_event, input: unknown) => {
    if (
      typeof input !== "object" ||
      input === null ||
      typeof (input as { projectId?: unknown }).projectId !== "string"
    ) {
      throw new Error("Invalid browser backdrop request.");
    }
    return browserHostManager.captureSession({
      projectId: (input as { projectId: string }).projectId,
      sessionId: readBrowserSessionId(input),
    });
  });

  ipcMain.removeHandler(BROWSER_HOST_CAPTURE_SCREENSHOT_CHANNEL);
  handleTabsIpc(BROWSER_HOST_CAPTURE_SCREENSHOT_CHANNEL, async (_event, input: unknown) => {
    if (
      typeof input !== "object" ||
      input === null ||
      typeof (input as { projectId?: unknown }).projectId !== "string"
    ) {
      throw new Error("Invalid browser screenshot request.");
    }
    return browserHostManager.captureScreenshot({
      projectId: (input as { projectId: string }).projectId,
      sessionId: readBrowserSessionId(input),
    });
  });

  ipcMain.removeHandler(BROWSER_HOST_MEDIA_SOURCE_CHANNEL);
  handleTabsIpc(BROWSER_HOST_MEDIA_SOURCE_CHANNEL, async (event, input: unknown) => {
    if (
      typeof input !== "object" ||
      input === null ||
      typeof (input as { projectId?: unknown }).projectId !== "string"
    ) {
      throw new Error("Invalid browser media-source request.");
    }
    const frame = event.senderFrame;
    if (!frame) throw new Error("The browser recording renderer is unavailable.");
    const sourceId = browserHostManager.getMediaSourceId(
      {
        projectId: (input as { projectId: string }).projectId,
        sessionId: readBrowserSessionId(input),
      },
      event.sender,
    );
    browserRecordingPermission.authorize(frame);
    return sourceId;
  });

  ipcMain.removeHandler(BROWSER_HOST_SAVE_RECORDING_CHANNEL);
  handleTabsIpc(BROWSER_HOST_SAVE_RECORDING_CHANNEL, async (_event, input: unknown) => {
    if (
      typeof input !== "object" ||
      input === null ||
      typeof (input as { projectId?: unknown }).projectId !== "string" ||
      typeof (input as { mimeType?: unknown }).mimeType !== "string" ||
      !((input as { data?: unknown }).data instanceof Uint8Array)
    ) {
      throw new Error("Invalid browser recording artifact.");
    }
    return browserHostManager.saveRecording({
      projectId: (input as { projectId: string }).projectId,
      sessionId: readBrowserSessionId(input),
      mimeType: (input as { mimeType: string }).mimeType,
      data: (input as { data: Uint8Array }).data,
    });
  });

  ipcMain.removeHandler(BROWSER_HOST_PICK_ELEMENT_CHANNEL);
  handleTabsIpc(BROWSER_HOST_PICK_ELEMENT_CHANNEL, async (event, input: unknown) => {
    if (
      typeof input !== "object" ||
      input === null ||
      typeof (input as { projectId?: unknown }).projectId !== "string"
    ) {
      throw new Error("Invalid browser element-picker request.");
    }
    return browserHostManager.pickElement(
      {
        projectId: (input as { projectId: string }).projectId,
        sessionId: readBrowserSessionId(input),
      },
      event.sender,
    );
  });

  ipcMain.removeHandler(BROWSER_ANNOTATION_OPEN);
  handleTabsIpc(BROWSER_ANNOTATION_OPEN, (event, input: unknown) =>
    browserHostManager.openAnnotationEditor(
      event.sender,
      Schema.decodeUnknownSync(DesktopBrowserAnnotationOpenSchema)(input),
    ),
  );
  ipcMain.removeHandler(BROWSER_ANNOTATION_UPDATE);
  handleTabsIpc(BROWSER_ANNOTATION_UPDATE, (event, input: unknown) => {
    browserHostManager.updateAnnotationEditor(
      event.sender,
      Schema.decodeUnknownSync(DesktopBrowserAnnotationStateSchema)(input),
    );
  });
  ipcMain.removeHandler(BROWSER_ANNOTATION_COMPLETE);
  handleTabsIpc(BROWSER_ANNOTATION_COMPLETE, (event, input: unknown) => {
    browserHostManager.completeAnnotationEditor(
      event.sender,
      Schema.decodeUnknownSync(DesktopBrowserAnnotationCompleteSchema)(input),
    );
  });
  ipcMain.removeAllListeners(BROWSER_ANNOTATION_GUEST_EVENT);
  ipcMain.on(BROWSER_ANNOTATION_GUEST_EVENT, (event, input: unknown) => {
    browserHostManager.receiveAnnotationEditorEvent(event.sender, event.senderFrame, input);
  });

  ipcMain.removeHandler(BROWSER_HOST_EXPORT_CAPTURE_CHANNEL);
  handleTabsIpc(BROWSER_HOST_EXPORT_CAPTURE_CHANNEL, async (_event, input: unknown) => {
    const exportRequest = input as {
      path?: unknown;
      action?: unknown;
      folder?: unknown;
      name?: unknown;
    } | null;
    if (typeof exportRequest?.path === "string") {
      const { path, action, folder, name } = exportRequest;
      if (action === "copy") return browserHostManager.exportCapture({ path, action });
      if (
        action === "save" &&
        typeof folder === "string" &&
        (name === undefined || typeof name === "string")
      ) {
        return browserHostManager.exportCapture({
          path,
          action,
          folder,
          ...(name !== undefined ? { name } : {}),
        });
      }
    }
    throw new Error("Invalid browser capture export request.");
  });

  ipcMain.removeHandler(BROWSER_HOST_LIST_CAPTURES_CHANNEL);
  handleTabsIpc(BROWSER_HOST_LIST_CAPTURES_CHANNEL, () => browserHostManager.listCaptures());

  ipcMain.removeHandler(BROWSER_HOST_PREVIEW_CAPTURE_CHANNEL);
  handleTabsIpc(BROWSER_HOST_PREVIEW_CAPTURE_CHANNEL, (_event, key: unknown) => {
    if (typeof key !== "string") throw new Error("Invalid browser capture selection.");
    return browserCapturePreviews.createUrl(key);
  });

  ipcMain.removeHandler(BROWSER_HOST_OPEN_CAPTURE_CHANNEL);
  handleTabsIpc(BROWSER_HOST_OPEN_CAPTURE_CHANNEL, (_event, name: unknown) => {
    if (typeof name !== "string") throw new Error("Invalid browser capture name.");
    return browserHostManager.openCapture(name);
  });

  ipcMain.removeHandler(BROWSER_HOST_DELETE_CAPTURES_CHANNEL);
  handleTabsIpc(BROWSER_HOST_DELETE_CAPTURES_CHANNEL, (_event, names: unknown) => {
    if (!Array.isArray(names) || !names.every((name) => typeof name === "string")) {
      throw new Error("Invalid browser capture selection.");
    }
    return browserHostManager.deleteCaptures(names);
  });

  ipcMain.removeHandler(BROWSER_HOST_REVEAL_ARTIFACT_CHANNEL);
  handleTabsIpc(BROWSER_HOST_REVEAL_ARTIFACT_CHANNEL, async (_event, artifactPath: unknown) => {
    if (typeof artifactPath !== "string") throw new Error("Invalid browser artifact path.");
    browserHostManager.revealArtifact(artifactPath);
  });

  ipcMain.removeHandler(BROWSER_HOST_COPY_ARTIFACT_CHANNEL);
  handleTabsIpc(BROWSER_HOST_COPY_ARTIFACT_CHANNEL, async (_event, artifactPath: unknown) => {
    if (typeof artifactPath !== "string") throw new Error("Invalid browser artifact path.");
    await browserHostManager.copyArtifactToClipboard(artifactPath);
  });

  handleTabsIpc(BROWSER_HOST_SET_BOUNDS_CHANNEL, async (_event, input: unknown) => {
    if (
      typeof input !== "object" ||
      input === null ||
      typeof (input as { projectId?: unknown }).projectId !== "string" ||
      typeof (input as { x?: unknown }).x !== "number" ||
      typeof (input as { y?: unknown }).y !== "number" ||
      typeof (input as { width?: unknown }).width !== "number" ||
      typeof (input as { height?: unknown }).height !== "number" ||
      typeof (input as { visible?: unknown }).visible !== "boolean"
    ) {
      return;
    }
    browserHostManager.setBounds({
      projectId: (input as { projectId: string }).projectId,
      sessionId: readBrowserSessionId(input),
      x: (input as { x: number }).x,
      y: (input as { y: number }).y,
      width: (input as { width: number }).width,
      height: (input as { height: number }).height,
      visible: (input as { visible: boolean }).visible,
    });
  });

  ipcMain.removeHandler(BROWSER_HOST_SYNC_SESSIONS_CHANNEL);
  handleTabsIpc(BROWSER_HOST_SYNC_SESSIONS_CHANNEL, async (_event, projectIds: unknown) => {
    if (
      !Array.isArray(projectIds) ||
      !projectIds.every((projectId) => typeof projectId === "string")
    ) {
      return;
    }
    browserHostManager.syncSessions(projectIds);
  });

  ipcMain.removeHandler(BROWSER_HOST_RECREATE_SESSION_CHANNEL);
  handleTabsIpc(BROWSER_HOST_RECREATE_SESSION_CHANNEL, async (_event, input: unknown) => {
    if (
      typeof input !== "object" ||
      input === null ||
      typeof (input as { projectId?: unknown }).projectId !== "string"
    ) {
      return;
    }
    const partition =
      typeof (input as { partition?: unknown }).partition === "string"
        ? (input as { partition: string }).partition
        : undefined;
    await browserHostManager.recreateSession(
      (input as { projectId: string }).projectId,
      readBrowserSessionId(input),
      partition,
    );
  });

  ipcMain.removeHandler(BROWSER_HOST_CLEAR_PROFILE_DATA_CHANNEL);
  handleTabsIpc(BROWSER_HOST_CLEAR_PROFILE_DATA_CHANNEL, async (_event, input: unknown) => {
    if (
      typeof input !== "object" ||
      input === null ||
      typeof (input as { profileId?: unknown }).profileId !== "string"
    ) {
      return;
    }
    await browserHostManager.clearProfileData((input as { profileId: string }).profileId);
  });

  ipcMain.removeHandler(BROWSER_HOST_CLEAR_SESSION_DATA_CHANNEL);
  handleTabsIpc(BROWSER_HOST_CLEAR_SESSION_DATA_CHANNEL, async (_event, input: unknown) => {
    if (
      typeof input !== "object" ||
      input === null ||
      typeof (input as { projectId?: unknown }).projectId !== "string"
    ) {
      return;
    }
    const clear = (input as { clear?: unknown }).clear;
    if (clear !== undefined && clear !== "cookies" && clear !== "cache") {
      throw new Error("Invalid browser data type.");
    }
    await browserHostManager.clearSessionData(
      (input as { projectId: string }).projectId,
      readBrowserSessionId(input),
      clear,
    );
  });

  ipcMain.removeHandler(BROWSER_HOST_OPEN_PROFILE_LOGIN_WINDOW_CHANNEL);
  handleTabsIpc(BROWSER_HOST_OPEN_PROFILE_LOGIN_WINDOW_CHANNEL, async (_event, input: unknown) => {
    if (
      typeof input !== "object" ||
      input === null ||
      typeof (input as { profileId?: unknown }).profileId !== "string"
    ) {
      return;
    }
    const profileId = (input as { profileId: string }).profileId;
    const url =
      typeof (input as { url?: unknown }).url === "string"
        ? (input as { url: string }).url
        : undefined;
    await browserHostManager.openProfileLoginWindow(profileId, url);
  });

  ipcMain.removeHandler(BROWSER_HOST_GET_PROFILE_DOMAINS_CHANNEL);
  handleTabsIpc(BROWSER_HOST_GET_PROFILE_DOMAINS_CHANNEL, async (_event, input: unknown) => {
    if (
      typeof input !== "object" ||
      input === null ||
      typeof (input as { profileId?: unknown }).profileId !== "string"
    ) {
      throw new Error("Invalid input: profileId is required");
    }
    return await browserHostManager.getProfileDomains((input as { profileId: string }).profileId);
  });

  ipcMain.removeHandler(BROWSER_HOST_INSPECT_PROFILE_CHANNEL);
  handleTabsIpc(BROWSER_HOST_INSPECT_PROFILE_CHANNEL, async (_event, input: unknown) => {
    if (
      typeof input !== "object" ||
      input === null ||
      typeof (input as { profileId?: unknown }).profileId !== "string"
    ) {
      throw new Error("Invalid input: profileId is required");
    }
    return await browserHostManager.inspectProfile((input as { profileId: string }).profileId);
  });

  ipcMain.removeHandler(BROWSER_HOST_CLEAR_PROFILE_DOMAIN_CHANNEL);
  handleTabsIpc(BROWSER_HOST_CLEAR_PROFILE_DOMAIN_CHANNEL, async (_event, input: unknown) => {
    if (
      typeof input !== "object" ||
      input === null ||
      typeof (input as { profileId?: unknown }).profileId !== "string" ||
      typeof (input as { domain?: unknown }).domain !== "string"
    ) {
      return;
    }
    const { profileId, domain } = input as {
      profileId: string;
      domain: string;
    };
    await browserHostManager.clearProfileDomain(profileId, domain);
  });

  ipcMain.removeHandler(BROWSER_HOST_LIST_IMPORT_SOURCES_CHANNEL);
  handleTabsIpc(BROWSER_HOST_LIST_IMPORT_SOURCES_CHANNEL, async () => {
    return await browserHostManager.listBrowserImportSources();
  });

  ipcMain.removeHandler("desktop:browser-host:cancel-import");
  handleTabsIpc("desktop:browser-host:cancel-import", (_event, requestId: unknown) => {
    if (typeof requestId === "string") browserHostManager.cancelBrowserImport(requestId);
  });

  ipcMain.removeHandler(BROWSER_HOST_IMPORT_COOKIES_CHANNEL);
  handleTabsIpc(BROWSER_HOST_IMPORT_COOKIES_CHANNEL, async (_event, input: unknown) => {
    const decoded = Schema.decodeUnknownSync(BrowserImportInput)(input);
    return await browserHostManager.importBrowserCookies(decoded);
  });

  ipcMain.removeHandler(BROWSER_HOST_RESPOND_PERMISSION_CHANNEL);
  handleTabsIpc(BROWSER_HOST_RESPOND_PERMISSION_CHANNEL, async (_event, input: unknown) => {
    if (typeof input !== "object" || input === null) return;
    const { requestId, granted, remember } = input as {
      requestId: string;
      granted: boolean;
      remember?: boolean;
    };
    if (typeof requestId !== "string" || typeof granted !== "boolean") return;
    browserHostManager.respondPermission(requestId, granted, remember ?? true);
  });

  ipcMain.removeHandler(BROWSER_HOST_GET_PROFILE_PERMISSIONS_CHANNEL);
  handleTabsIpc(BROWSER_HOST_GET_PROFILE_PERMISSIONS_CHANNEL, async (_event, input: unknown) => {
    if (typeof input !== "object" || input === null) return [];
    const profileId = (input as { profileId?: unknown }).profileId;
    if (typeof profileId !== "string") return [];
    return browserHostManager.getProfilePermissions(profileId);
  });

  ipcMain.removeHandler(BROWSER_HOST_REVOKE_PROFILE_PERMISSION_CHANNEL);
  handleTabsIpc(BROWSER_HOST_REVOKE_PROFILE_PERMISSION_CHANNEL, async (_event, input: unknown) => {
    if (typeof input !== "object" || input === null) return;
    const { profileId, origin, permission } = input as {
      profileId: string;
      origin: string;
      permission: string;
    };
    if (
      typeof profileId !== "string" ||
      typeof origin !== "string" ||
      typeof permission !== "string"
    )
      return;
    browserHostManager.revokeProfilePermission(profileId, origin, permission);
  });

  ipcMain.removeHandler(BROWSER_HOST_TAKE_CONTROL_CHANNEL);
  handleTabsIpc(BROWSER_HOST_TAKE_CONTROL_CHANNEL, async (_event, input: unknown) => {
    if (
      typeof input !== "object" ||
      input === null ||
      typeof (input as { projectId?: unknown }).projectId !== "string"
    )
      return;
    browserHostManager.takeControl({
      projectId: (input as { projectId: string }).projectId,
      sessionId: readBrowserSessionId(input),
      demonstrate: (input as { demonstrate?: unknown }).demonstrate === true,
    });
  });

  ipcMain.removeHandler(BROWSER_HOST_RESUME_AGENT_CHANNEL);
  handleTabsIpc(BROWSER_HOST_RESUME_AGENT_CHANNEL, async (_event, input: unknown) => {
    if (
      typeof input !== "object" ||
      input === null ||
      typeof (input as { projectId?: unknown }).projectId !== "string"
    )
      return;
    const generation = (input as { expectedGeneration?: unknown }).expectedGeneration;
    let expectedGeneration: Parameters<BrowserHostManager["resumeAgent"]>[0]["expectedGeneration"];
    if (generation !== undefined) {
      if (
        typeof generation !== "object" ||
        generation === null ||
        !("instanceId" in generation) ||
        !("controlEpoch" in generation)
      )
        throw new Error("Invalid browser control generation.");
      const { instanceId, controlEpoch } = generation;
      if (
        typeof instanceId !== "string" ||
        !instanceId ||
        typeof controlEpoch !== "number" ||
        !Number.isSafeInteger(controlEpoch) ||
        controlEpoch < 0
      )
        throw new Error("Invalid browser control generation.");
      expectedGeneration = { instanceId, controlEpoch };
    }
    const taskId =
      typeof (input as { taskId?: unknown }).taskId === "string"
        ? (input as { taskId: string }).taskId
        : undefined;
    return browserHostManager.resumeAgent({
      projectId: (input as { projectId: string }).projectId,
      sessionId: readBrowserSessionId(input),
      taskId,
      ...(typeof (input as { meaning?: unknown }).meaning === "string"
        ? { meaning: (input as { meaning: string }).meaning }
        : {}),
      ...(expectedGeneration ? { expectedGeneration } : {}),
    });
  });

  ipcMain.removeHandler(BROWSER_HOST_ASSIGN_TAB_TASK_CHANNEL);
  handleTabsIpc(BROWSER_HOST_ASSIGN_TAB_TASK_CHANNEL, async (_event, input: unknown) => {
    if (
      typeof input !== "object" ||
      input === null ||
      typeof (input as { projectId?: unknown }).projectId !== "string"
    )
      return;
    const taskId =
      typeof (input as { taskId?: unknown }).taskId === "string"
        ? (input as { taskId: string }).taskId
        : null;
    browserHostManager.assignTabTask({
      projectId: (input as { projectId: string }).projectId,
      sessionId: readBrowserSessionId(input),
      taskId,
    });
  });

  ipcMain.removeHandler(BROWSER_HOST_RETAIN_TAB_CHANNEL);
  handleTabsIpc(BROWSER_HOST_RETAIN_TAB_CHANNEL, async (_event, input: unknown) => {
    if (
      typeof input !== "object" ||
      input === null ||
      typeof (input as { projectId?: unknown }).projectId !== "string"
    )
      return;
    browserHostManager.retainTab({
      projectId: (input as { projectId: string }).projectId,
      sessionId: readBrowserSessionId(input),
    });
  });

  ipcMain.removeHandler(BROWSER_HOST_CLEANUP_AGENT_TABS_CHANNEL);
  handleTabsIpc(BROWSER_HOST_CLEANUP_AGENT_TABS_CHANNEL, async (_event, input: unknown) => {
    if (
      typeof input !== "object" ||
      input === null ||
      typeof (input as { projectId?: unknown }).projectId !== "string" ||
      typeof (input as { taskId?: unknown }).taskId !== "string"
    ) {
      return [];
    }
    return browserHostManager.cleanupAgentTabs({
      projectId: (input as { projectId: string }).projectId,
      taskId: (input as { taskId: string }).taskId,
    });
  });

  ipcMain.removeHandler(BROWSER_HOST_DESTROY_SESSION_CHANNEL);
  handleTabsIpc(BROWSER_HOST_DESTROY_SESSION_CHANNEL, async (_event, input: unknown) => {
    if (
      typeof input !== "object" ||
      input === null ||
      typeof (input as { projectId?: unknown }).projectId !== "string"
    )
      return;
    browserHostManager.destroySession({
      projectId: (input as { projectId: string }).projectId,
      sessionId: readBrowserSessionId(input),
    });
  });

  ipcMain.removeHandler(BROWSER_HOST_GET_RECENTLY_CLOSED_CHANNEL);
  handleTabsIpc(BROWSER_HOST_GET_RECENTLY_CLOSED_CHANNEL, async (_event, input: unknown) => {
    if (typeof input !== "string") return [];
    return browserHostManager.getRecentlyClosedTabs(input);
  });

  ipcMain.removeHandler(BROWSER_HOST_RESTORE_RECENTLY_CLOSED_CHANNEL);
  handleTabsIpc(BROWSER_HOST_RESTORE_RECENTLY_CLOSED_CHANNEL, async (_event, input: unknown) => {
    if (
      typeof input !== "object" ||
      input === null ||
      typeof (input as { projectId?: unknown }).projectId !== "string"
    )
      return null;
    const id =
      typeof (input as { id?: unknown }).id === "string" ? (input as { id: string }).id : undefined;
    return browserHostManager.restoreRecentlyClosedTab(
      (input as { projectId: string }).projectId,
      id,
    );
  });

  ipcMain.removeHandler(VSCODE_FETCH_SHELL_ENV_CHANNEL);
  ipcMain.handle(VSCODE_FETCH_SHELL_ENV_CHANNEL, async (event) => {
    if (
      event.senderFrame !== event.sender.mainFrame ||
      !(
        codeHostManager.ownsWebContents(event.sender.id) ||
        agentsWindowManager.ownsWebContents(event.sender.id)
      )
    ) {
      throw new Error("Untrusted Code-OSS IPC sender");
    }
    return { ...process.env };
  });

  ipcMain.removeAllListeners(VSCODE_TOGGLE_DEVTOOLS_CHANNEL);
  ipcMain.on(VSCODE_TOGGLE_DEVTOOLS_CHANNEL, (event) => {
    if (
      event.senderFrame !== event.sender.mainFrame ||
      !(
        codeHostManager.ownsWebContents(event.sender.id) ||
        agentsWindowManager.ownsWebContents(event.sender.id)
      )
    )
      return;
    event.sender.toggleDevTools();
  });

  ipcMain.removeAllListeners(VSCODE_OPEN_DEVTOOLS_CHANNEL);
  ipcMain.on(VSCODE_OPEN_DEVTOOLS_CHANNEL, (event) => {
    if (
      event.senderFrame !== event.sender.mainFrame ||
      !(
        codeHostManager.ownsWebContents(event.sender.id) ||
        agentsWindowManager.ownsWebContents(event.sender.id)
      )
    )
      return;
    event.sender.openDevTools({ mode: "detach" });
  });

  ipcMain.removeAllListeners(VSCODE_RELOAD_WINDOW_CHANNEL);
  ipcMain.on(VSCODE_RELOAD_WINDOW_CHANNEL, (event) => {
    if (
      event.senderFrame !== event.sender.mainFrame ||
      !(
        codeHostManager.ownsWebContents(event.sender.id) ||
        agentsWindowManager.ownsWebContents(event.sender.id)
      )
    )
      return;
    event.sender.reload();
  });

  ipcMain.removeHandler(VSCODE_NOTIFY_ZOOM_LEVEL_CHANNEL);
  ipcMain.handle(VSCODE_NOTIFY_ZOOM_LEVEL_CHANNEL, async () => undefined);
}

function getIconOption(): { icon: string } | Record<string, never> {
  if (process.platform === "darwin") return {}; // macOS uses .icns from app bundle
  const ext = process.platform === "win32" ? "ico" : "png";
  const iconPath = resolveIconPath(ext);
  return iconPath ? { icon: iconPath } : {};
}

const popoutWindows = new Set<BrowserWindow>();
const popoutWindowUrls = new WeakMap<BrowserWindow, string>();

function isTrustedTabsSender(event: {
  sender: Electron.WebContents;
  senderFrame: Electron.WebFrameMain | null;
}): boolean {
  const windows = [mainWindow, ...popoutWindows].filter((window): window is BrowserWindow =>
    Boolean(window && !window.isDestroyed()),
  );
  return isTrustedIpcFrame({
    senderId: event.sender.id,
    trustedIds: windows.map((window) => window.webContents.id),
    isMainFrame: event.senderFrame === event.sender.mainFrame,
    frameUrl: event.senderFrame?.url ?? "",
    scheme: DESKTOP_SCHEME,
    ...(isDevelopment && process.env.VITE_DEV_SERVER_URL
      ? { devUrl: process.env.VITE_DEV_SERVER_URL }
      : {}),
  });
}

function handleTabsIpc(channel: string, listener: Parameters<typeof ipcMain.handle>[1]): void {
  ipcMain.handle(channel, (event, ...args) => {
    if (!isTrustedTabsSender(event)) throw new Error("Untrusted desktop IPC sender");
    return listener(event, ...args);
  });
}

function isInternalTabsUrl(rawUrl: string): boolean {
  return isTrustedTabsUrl(
    rawUrl,
    DESKTOP_SCHEME,
    isDevelopment ? process.env.VITE_DEV_SERVER_URL : undefined,
  );
}

function resolveInternalTabsUrl(rawUrl: string): string {
  if (
    rawUrl.startsWith("http://") ||
    rawUrl.startsWith("https://") ||
    rawUrl.startsWith(`${DESKTOP_SCHEME}://`)
  ) {
    return rawUrl;
  }
  const cleanPath = rawUrl.startsWith("/") ? rawUrl : `/${rawUrl}`;
  if (isDevelopment && process.env.VITE_DEV_SERVER_URL) {
    const devOrigin = new URL(process.env.VITE_DEV_SERVER_URL).origin;
    return `${devOrigin}/#${cleanPath}`;
  }
  return `${DESKTOP_SCHEME}://app/index.html#${cleanPath}`;
}

function createPopoutWindow(
  targetUrl: string,
  options?: {
    title?: string | undefined;
    width?: number | undefined;
    height?: number | undefined;
  },
): BrowserWindow {
  const resolvedUrl = resolveInternalTabsUrl(targetUrl);
  if (!isInternalTabsUrl(resolvedUrl))
    throw new Error("Pop-out windows must use an internal Tabs route.");
  for (const existing of popoutWindows) {
    if (!existing.isDestroyed() && popoutWindowUrls.get(existing) === resolvedUrl) {
      if (existing.isMinimized()) {
        existing.restore();
      }
      existing.show();
      existing.focus();
      return existing;
    }
  }

  const width = options?.width ?? 780;
  const height = options?.height ?? 560;

  const window = new BrowserWindow({
    width,
    height,
    minWidth: 540,
    minHeight: 380,
    fullscreen: false,
    show: false,
    backgroundColor: nativeTheme.shouldUseDarkColors ? "#141414" : "#f8f8f8",
    autoHideMenuBar: true,
    ...getIconOption(),
    title: options?.title || "Resources Explorer",
    ...resolveTitleBarOptions(),
    ...(process.platform === "darwin"
      ? {
          trafficLightPosition: { x: 14, y: 14 },
        }
      : {}),
    webPreferences: {
      preload: Path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      additionalArguments: ["--tabs-popout-window"],
      zoomFactor: desktopZoomFactor(process.platform),
    },
  });

  if (process.platform === "win32") {
    const icon = resolveIconPath("ico");
    if (icon) window.setAppDetails(windowsAppDetails(icon));
  }
  popoutWindows.add(window);
  publishWindowFullscreen(window);
  popoutWindowUrls.set(window, resolvedUrl);
  window.on("closed", () => {
    popoutWindows.delete(window);
  });

  window.webContents.setWindowOpenHandler(({ url }) => {
    if (isInternalTabsUrl(url)) {
      createPopoutWindow(url);
      return { action: "deny" };
    }
    const externalUrl = getSafeExternalUrl(url);
    if (externalUrl) {
      void shell.openExternal(externalUrl);
    }
    return { action: "deny" };
  });

  window.webContents.on("will-navigate", (event, navUrl) => {
    if (!isInternalTabsUrl(navUrl)) {
      event.preventDefault();
      const externalUrl = getSafeExternalUrl(navUrl);
      if (externalUrl) {
        void shell.openExternal(externalUrl);
      }
    }
  });

  window.once("ready-to-show", () => {
    const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
    const bounds = window.getBounds();
    window.setBounds({
      x: Math.round(display.x + Math.max(0, (display.width - bounds.width) / 2)),
      y: Math.round(display.y + Math.max(0, (display.height - bounds.height) / 2)),
      width: Math.min(bounds.width, display.width),
      height: Math.min(bounds.height, display.height),
    });
    window.show();
    window.focus();
  });

  void window.loadURL(resolvedUrl);
  return window;
}

function createTabsWindow(): BrowserWindow {
  const window = new BrowserWindow({
    width: 1100,
    height: 780,
    minWidth: 840,
    minHeight: 620,
    show: false,
    backgroundColor: nativeTheme.shouldUseDarkColors ? "#141414" : "#f8f8f8",
    autoHideMenuBar: true,
    ...getIconOption(),
    title: APP_DISPLAY_NAME,
    ...resolveTitleBarOptions(),
    webPreferences: {
      ...(dataRecoveryStartupError ? { partition: "tabs-data-recovery" } : {}),
      zoomFactor: desktopZoomFactor(process.platform),
      preload: Path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  publishWindowFullscreen(window);

  if (process.platform === "win32") {
    const icon = resolveIconPath("ico");
    if (icon) window.setAppDetails(windowsAppDetails(icon));
  }

  // The renderer draws the (themed) edit menu; Electron only reports what was clicked, including
  // spellcheck results the DOM cannot see. No native menu is ever popped for the app window.
  window.webContents.on("context-menu", (event, params) => {
    event.preventDefault();
    if (!params.isEditable && !params.misspelledWord) return;
    window.webContents.send(EDIT_CONTEXT_MENU_CHANNEL, {
      x: params.x,
      y: params.y,
      misspelledWord: params.misspelledWord,
      dictionarySuggestions: params.dictionarySuggestions.slice(0, 5),
      canCut: params.editFlags.canCut,
      canCopy: params.editFlags.canCopy,
      canPaste: params.editFlags.canPaste,
      canSelectAll: params.editFlags.canSelectAll,
    });
  });

  window.webContents.setWindowOpenHandler(({ url }) => {
    if (isInternalTabsUrl(url)) {
      createPopoutWindow(url);
      return { action: "deny" };
    }
    const externalUrl = getSafeExternalUrl(url);
    if (externalUrl) {
      void shell.openExternal(externalUrl);
    }
    return { action: "deny" };
  });

  window.webContents.on("will-navigate", (event, url) => {
    if (!isInternalTabsUrl(url)) event.preventDefault();
  });

  window.on("page-title-updated", (event) => {
    event.preventDefault();
    window.setTitle(APP_DISPLAY_NAME);
  });
  window.webContents.on("did-finish-load", () => {
    window.setTitle(APP_DISPLAY_NAME);
    emitUpdateState();
  });
  const reveal = createStartupWindowReveal(() => {
    if (process.env.TABS_DEV_RESTART === "1") window.showInactive();
    else window.show();
  });
  window.once("ready-to-show", reveal.frameReady);
  let splashPainted = false;
  let startupRecovery: ReturnType<typeof setTimeout> | undefined;
  const onStartupPaint = (event: Electron.IpcMainEvent) => {
    if (!isTrustedTabsSender(event)) return;
    splashPainted = true;
    clearTimeout(startupRecovery);
    reveal.contentReady();
  };
  window.webContents.once("did-finish-load", () => {
    if (splashPainted) return;
    // Recover visibly if even the small entry chunk failed. Successful startup
    // never waits for this timeout; it reveals the actual animation immediately.
    startupRecovery = setTimeout(() => {
      if (window.isDestroyed() || window.isVisible()) return;
      if (window === mainWindow && app.isPackaged) {
        showStartupRecovery("The workspace did not render its first frame.");
        return;
      }
      void window.webContents
        .executeJavaScript(`(() => {
        const root = document.getElementById('root');
        if (root) {
          root.textContent = 'Tabs could not start. Reload the window to try again.';
          root.setAttribute('role', 'alert');
        }
      })()`)
        .catch(() => {})
        .finally(() => {
          if (!window.isDestroyed()) reveal.contentReady();
        });
    }, 10_000);
  });
  const startupIpc = window.webContents.ipc;
  const onWorkspaceReady = (event: Electron.IpcMainEvent) => {
    if (
      !isTrustedTabsSender(event) ||
      window !== mainWindow ||
      recordedWorkingVersion ||
      backendStartupError
    )
      return;
    recordedWorkingVersion = true;
    startupRecoveryWindow?.close();
    if (!app.isPackaged) return;
    const file = Path.join(app.getPath("userData"), "last-started-version");
    void FS.promises
      .writeFile(`${file}.new`, app.getVersion(), "utf8")
      .then(() => FS.promises.rename(`${file}.new`, file))
      .catch((error) => console.warn("[desktop] Could not remember the working version:", error));
  };
  startupIpc.on("desktop:workspace-ready", onWorkspaceReady);
  startupIpc.on("desktop:startup-painted", onStartupPaint);
  window.once("closed", () => {
    startupIpc.removeListener("desktop:startup-painted", onStartupPaint);
    startupIpc.removeListener("desktop:workspace-ready", onWorkspaceReady);
    clearTimeout(startupRecovery);
  });

  if (isDevelopment && process.env.VITE_DEV_SERVER_URL) {
    const url = new URL(process.env.VITE_DEV_SERVER_URL);
    if (dataRecoveryStartupError) url.searchParams.set("data-recovery", "1");
    void window.loadURL(url.href);
  } else {
    void window.loadURL(
      `${DESKTOP_SCHEME}://app/index.html${dataRecoveryStartupError ? "?data-recovery=1" : ""}`,
    );
  }

  window.on("closed", () => {
    if (mainWindow === window) {
      mainWindow = null;
      notificationOverlayManager.destroy();
      tourMascotOverlay.destroy();
      tourChecklistOverlay.destroy();
      nativeViewCoordinator.destroy();
      for (const popout of popoutWindows) {
        if (!popout.isDestroyed()) {
          popout.close();
        }
      }
      popoutWindows.clear();
    }
  });

  window.webContents.on(
    "did-fail-load",
    (_event, errorCode, description, _validatedURL, isMainFrame) => {
      if (isMainFrame && errorCode !== -3 && window === mainWindow && !recordedWorkingVersion) {
        showStartupRecovery(`The workspace could not load: ${description}`);
        return;
      }
      if (isMainFrame && !window.isVisible()) {
        window.show();
      }
    },
  );

  return window;
}

function createWindow(): BrowserWindow {
  const window = createTabsWindow();
  hasCreatedTabsWindow = true;
  installQuitKeyGate(window);
  window.on("close", (event) => {
    const nonPopoutWindowsCount = BrowserWindow.getAllWindows().filter(
      (w) => !popoutWindows.has(w),
    ).length;
    if (isQuittingConfirmed || !shouldConfirmBeforeQuit() || nonPopoutWindowsCount > 1) {
      return;
    }
    event.preventDefault();
    requestQuitConfirmation();
  });
  return window;
}

configureAppIdentity();

app.on("open-url", (event, rawUrl) => {
  if (desktopPromptLinks.receive(rawUrl)) {
    event.preventDefault();
    return;
  }
  if (process.platform === "darwin") {
    const promptTarget = readPromptLinkTarget(rawUrl);
    if (
      (promptTarget && desktopPromptLinks.receive(promptLinkDeepLink(promptTarget))) ||
      desktopBrowserLinks.receiveWeb(rawUrl)
    ) {
      event.preventDefault();
      return;
    }
  }
  forwardNativeCodeHostURL(rawUrl);
});

app.on("open-file", (event, filePath) => {
  if (process.platform === "darwin" && desktopBrowserLinks.receiveHtml(filePath)) {
    event.preventDefault();
  }
});

for (const rawUrl of findNativeCodeHostURLs(process.argv, DESKTOP_SCHEME)) {
  desktopPromptLinks.receive(rawUrl);
}

app.on("second-instance", (_event, commandLine) => {
  for (const rawUrl of findNativeCodeHostURLs(commandLine, DESKTOP_SCHEME)) {
    if (!desktopPromptLinks.receive(rawUrl)) forwardNativeCodeHostURL(rawUrl);
  }
  const targetWindow = mainWindow ?? BrowserWindow.getAllWindows()[0] ?? null;
  if (!targetWindow) {
    return;
  }

  if (targetWindow.isMinimized()) {
    targetWindow.restore();
  }
  if (!targetWindow.isVisible()) {
    targetWindow.show();
  }
  targetWindow.focus();
});

const getAppVersion = () =>
  app.isPackaged ? app.getVersion() : process.env.npm_package_version || app.getVersion();

function formatRuntimeDownloadStatus(progress: RuntimeInstallProgress): string {
  if (progress.phase === "downloading") {
    if (progress.totalBytes && progress.receivedBytes) {
      const pct = Math.floor((progress.receivedBytes / progress.totalBytes) * 100);
      const mb = Math.round(progress.totalBytes / 1_000_000);
      return `Preparing the editor… downloading runtime (${pct}% of ~${mb} MB).`;
    }
    return "Preparing the editor… downloading runtime.";
  }
  if (progress.phase === "verifying") return "Preparing the editor… verifying download.";
  if (progress.phase === "extracting") return "Preparing the editor… installing runtime.";
  return "Editor runtime ready.";
}

let codeOssRuntimeDownloadStarted = false;

/**
 * Level B (thin installer): when no runtime is bundled or already downloaded,
 * fetch it on demand and adopt it once ready. Download progress is reflected in
 * the Code-OSS state `reason` (surfaced in the Code tab). No-op for fat/dev
 * builds where a runtime is already resolvable.
 */
function ensureDownloadedCodeOssRuntime(): void {
  // In development, the editor runtime must come from the local checkout (../tabs-code-oss
  // or TABS_CODE_OSS_BUILD_DIR). Never attempt to download release zips from GitHub in dev.
  if (isDevelopment) {
    return;
  }
  // If the app was built as a bundled (fat) desktop app, tabs-code-oss is in resourcesPath.
  // On-demand download is only for thin installers where tabs-code-oss was deliberately excluded.
  if (process.resourcesPath && FS.existsSync(Path.join(process.resourcesPath, "tabs-code-oss"))) {
    return;
  }
  if (codeOssRuntimeDownloadStarted || codeHostConfig.state.available) {
    return;
  }
  const appVersion = getAppVersion();
  if (isRuntimeInstalled(appVersion)) {
    return; // already resolved synchronously at startup
  }
  codeOssRuntimeDownloadStarted = true;
  codeHostConfig.state.available = false;
  codeHostConfig.state.reason = "Preparing the editor… downloading runtime.";

  void ensureRuntimeInstalled({
    version: appVersion,
    onProgress: (progress) => {
      codeHostConfig.state.reason = formatRuntimeDownloadStatus(progress);
    },
  })
    .then(() => {
      process.env.TABS_CODE_OSS_BUILD_DIR = resolveInstalledRuntimeDir(appVersion);
      const next = resolveCodeHostConfig({
        rootDir: ROOT_DIR,
        env: process.env,
      });
      if (next.state.available) {
        codeHostManager.reconfigure(next);
        writeDesktopLogHeader("code-oss runtime downloaded and activated");
      } else {
        codeHostManager.disableEmbeddedHost(
          next.state.reason ?? "Downloaded editor runtime could not be resolved.",
        );
      }
    })
    .catch((error: unknown) => {
      codeOssRuntimeDownloadStarted = false; // allow a retry on next launch
      codeHostManager.disableEmbeddedHost(
        `Could not download the editor runtime: ${formatErrorMessage(error)}. It will retry next launch.`,
      );
    });
}

async function bootstrap(): Promise<void> {
  const bootstrapStartedAt = performance.now();
  writeDesktopLogHeader("bootstrap start");
  if (dataRecoveryStartupError) {
    registerIpcHandlers();
    mainWindow = createWindow();
    return;
  }
  // Code-OSS main-process compatibility services and the Tabs loopback
  // backend are independent. Start the expensive compatibility imports now
  // and overlap them with port/control-channel initialization.
  const nativeCodeHostBackendPromise = codeHostConfig.runtime
    ? createNativeCodeHostMainBackend(
        codeHostConfig.runtime.vscodeRoot,
        codeHostConfig.runtime.stateDir,
        {
          openFile(projectId, path) {
            if (!codeControlChannel.openFile(projectId, path, { pinned: true })) {
              throw new Error(`Code-OSS is not ready to open ${path}`);
            }
          },
          openAgentsWindow(payload) {
            return agentsWindowManager.open(payload);
          },
          onWindowReady(webContents) {
            agentsWindowManager.notifyReady(webContents);
          },
          openFolder(path) {
            if (mainWindow && !mainWindow.isDestroyed()) {
              mainWindow.webContents.send(
                MENU_ACTION_CHANNEL,
                path ? `code-open-folder:${encodeURIComponent(path)}` : "tab-new",
              );
            }
          },
          dispatchTabAction(action) {
            if (mainWindow && !mainWindow.isDestroyed()) {
              mainWindow.webContents.send(MENU_ACTION_CHANNEL, action);
            }
          },
        },
      )
    : Promise.resolve(null);
  ensureDownloadedCodeOssRuntime();
  backendPort = await Effect.service(NetService).pipe(
    Effect.flatMap((net) => net.reserveLoopbackPort()),
    Effect.provide(netServiceLayer),
    Effect.runPromise,
  );
  writeDesktopLogHeader(`reserved backend port via NetService port=${backendPort}`);
  backendAuthToken = Crypto.randomBytes(24).toString("hex");
  const wsBaseUrl = `ws://127.0.0.1:${backendPort}`;
  backendWsUrl = `${wsBaseUrl}/ws?${ORCHESTRATION_PROTOCOL_QUERY_PARAM}=${ORCHESTRATION_PROTOCOL_VERSION}&token=${encodeURIComponent(backendAuthToken)}`;
  backendHttpUrl = `http://127.0.0.1:${backendPort}`;
  writeDesktopLogHeader(`bootstrap resolved websocket endpoint baseUrl=${wsBaseUrl}`);
  try {
    extensionAiBrokerConfig = await extensionAiBrokerServer.start();
    writeDesktopLogHeader("bootstrap extension AI broker started");
  } catch (error) {
    writeDesktopLogHeader(
      `bootstrap extension AI broker unavailable: ${formatErrorMessage(error)}`,
    );
  }

  if (codeHostConfig.runtime) {
    // Do not hold first paint behind Code-OSS's large compatibility imports.
    // The shell and agent workspace are useful before the editor is opened;
    // attach the native workbench registrar as soon as its backend is ready.
    void nativeCodeHostBackendPromise
      .then((backend) => {
        nativeCodeHostMainBackend = backend;
        for (const rawUrl of pendingNativeCodeHostURLs.splice(0)) {
          forwardNativeCodeHostURL(rawUrl);
        }
        codeHostManager.setNativeWebContentsRegistrar(
          (webContents, getBounds, projectId, workspaceId, browserViewContainer) => {
            nativeCodeHostMainBackend?.registerWebContents(
              webContents,
              getBounds,
              mainWindow ?? undefined,
              projectId,
              false,
              workspaceId,
              browserViewContainer,
            );
          },
        );
        writeDesktopLogHeader("bootstrap native Code-OSS main-process backend started");
      })
      .catch((error: unknown) => {
        const reason = `Embedded editor services failed to start: ${formatErrorMessage(error)}`;
        codeHostManager.disableEmbeddedHost(reason);
        writeDesktopLogHeader(`bootstrap native Code-OSS backend failed: ${reason}`);
      });
  }

  // Start the loopback control channel and expose its URL to the embedded
  // Code-OSS extension host via env (inherited by the spawned REH server). Done
  // before creating the window so the env is in place when the code session later
  // spawns its server. Non-fatal if it fails — the chrome simply can't drive
  // the workbench (clicks become no-ops) but the editor still works.
  try {
    // Deterministic path (stable across restarts) so a reused/long-lived
    // workbench can re-read the current URL after a main-process restart.
    const controlUrlFile = Path.join(STATE_DIR, "code-control.json");
    const control = await codeControlChannel.start(controlUrlFile);
    process.env.TABS_CODE_CONTROL_URL = control.url;
    process.env.TABS_CODE_CONTROL_FILE = controlUrlFile;
    codeControlChannel.onChromeState((projectId: string, state: CodeChromeState) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send(CODE_HOST_CHROME_STATE_CHANNEL, {
          projectId,
          state,
        });
      }
    });
    codeControlChannel.onGenerateCommitDraft(async (projectId, cwd, signal) => {
      const root = codeHostManager.getWorkspaceRoot(projectId);
      if (!root || !backendWsUrl)
        throw new Error("Open a project before generating a commit message.");
      const [realRoot, realCwd] = await Promise.all([
        FS.promises.realpath(root),
        FS.promises.realpath(cwd),
      ]);
      const relative = Path.relative(realRoot, realCwd);
      if (relative === ".." || relative.startsWith(`..${Path.sep}`) || Path.isAbsolute(relative)) {
        throw new Error("The repository must belong to this project.");
      }
      return generateCommitDraft(backendWsUrl, realCwd, signal);
    });
    codeControlChannel.onOpenTabsProjectTab(() => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send(MENU_ACTION_CHANNEL, "tab-new");
      }
    });
    writeDesktopLogHeader("bootstrap code control channel started");
  } catch (error) {
    writeDesktopLogHeader(`bootstrap code control channel failed: ${formatErrorMessage(error)}`);
  }

  registerIpcHandlers();
  writeDesktopLogHeader("bootstrap ipc handlers registered");
  // Release configuration and paint the shell while the backend finishes loading.
  // Provider processes still receive the resolved shell through the bootstrap pipe.
  resolveBackendConfiguration();
  mainWindow = createWindow();
  startBackend();
  writeDesktopLogHeader("bootstrap backend configuration released");
  void checkAllInstalledExchangeStatuses();
  restartExchangeHints();
  exchangeStatusTimer = setInterval(() => {
    void checkAllInstalledExchangeStatuses();
  }, 60_000);
  exchangeStatusTimer.unref();
  exchangeUpdateStartupTimer = setTimeout(() => {
    exchangeUpdateStartupTimer = null;
    checkAllInstalledExchangeUpdates();
  }, 30_000);
  exchangeUpdateStartupTimer.unref();
  exchangeUpdateTimer = setInterval(checkAllInstalledExchangeUpdates, 6 * 60 * 60_000);
  exchangeUpdateTimer.unref();
  writeDesktopLogHeader(
    `bootstrap main window created durationMs=${Math.round(performance.now() - bootstrapStartedAt)}`,
  );
}

let isCleanupFinished = false;
let isCleaningUp = false;

function requestQuitConfirmation(): void {
  if (isQuitConfirmationOpen || isQuittingConfirmed) return;
  if (!mainWindow || mainWindow.isDestroyed()) return;
  isQuitConfirmationOpen = true;
  nativeViewCoordinator.setToolViewsSuspended(true);
  const sendRequest = () => {
    if (isQuitConfirmationOpen && mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send(QUIT_CONFIRMATION_REQUEST_CHANNEL);
    }
  };
  if (mainWindow.webContents.isLoadingMainFrame()) {
    mainWindow.webContents.once("did-finish-load", sendRequest);
  } else {
    sendRequest();
  }
}

/** Resolves once the renderer has painted two frames, or after a short cap if it is stuck. */
function waitForCloseScreenPaint(window: BrowserWindow | null): Promise<void> {
  if (!window || window.isDestroyed()) return Promise.resolve();
  const painted = window.webContents
    .executeJavaScript(
      "new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))",
      true,
    )
    .then(() => undefined)
    .catch(() => undefined);
  const cap = new Promise<void>((resolve) => setTimeout(resolve, 300));
  return Promise.race([painted, cap]);
}

function flushRendererStorageQuietly(): void {
  try {
    const storageSession =
      mainWindow && !mainWindow.isDestroyed()
        ? mainWindow.webContents.session
        : session.defaultSession;
    storageSession.flushStorageData();
  } catch (error) {
    writeDesktopLogHeader(`early storage flush failed: ${String(error)}`);
  }
}

app.once("will-quit", flushRendererStorageQuietly);
// Chromium batches DOM storage commits; flush periodically so a crash or
// kill never loses more than a short window of workspace session state.
setInterval(flushRendererStorageQuietly, 15_000).unref();

app.on("before-quit", (event) => {
  clearUpdateInstallHandoffTimer();
  if (
    !isCleanupFinished &&
    !isQuittingConfirmed &&
    shouldConfirmBeforeQuit() &&
    mainWindow &&
    !mainWindow.isDestroyed()
  ) {
    event.preventDefault();
    requestQuitConfirmation();
    return;
  }
  if (isCleanupFinished) {
    return;
  }
  if (isCleaningUp) {
    event.preventDefault();
    return;
  }

  isCleaningUp = true;
  event.preventDefault(); // Hold the quit to perform async cleanup
  isQuitting = true;
  void desktopServe.stop();
  // Commit the renderer's localStorage (open project tabs, onboarding flag) right
  // away. The later flush only runs if the long async cleanup finishes, so a
  // hang, crash or forced exit in between used to lose the latest session.
  flushRendererStorageQuietly();
  writeDesktopLogHeader("before-quit received, performing async cleanup");

  const rendererSettingsFlush =
    mainWindow && !mainWindow.isDestroyed()
      ? new Promise<void>((resolve) => {
          const handleFlushDone = () => {
            clearTimeout(timeoutId);
            resolve();
          };
          const timeoutId = setTimeout(() => {
            ipcMain.removeListener(APP_SETTINGS_FLUSH_DONE_CHANNEL, handleFlushDone);
            writeDesktopLogHeader("renderer settings flush timed out after 2000ms");
            resolve();
          }, 2000);
          ipcMain.once(APP_SETTINGS_FLUSH_DONE_CHANNEL, handleFlushDone);
        })
      : Promise.resolve();

  // Notify the renderer to show the close animation and flush pending settings.
  mainWindow?.webContents.send(APP_CLOSING_CHANNEL);
  // Native tool views (Code, Browser) sit above the page. Hiding them before the close screen
  // has painted showed the app with those panes torn out, so wait for the overlay's first frames.
  const closeScreenPainted = waitForCloseScreenPaint(mainWindow).then(() =>
    nativeViewCoordinator.setToolViewsSuspended(true),
  );

  clearUpdatePollTimer();
  codeControlChannel.dispose();

  void (async () => {
    await closeScreenPainted;
    await rendererSettingsFlush;

    try {
      writeDesktopLogHeader("flushing Browser session storage to disk...");
      await browserHostManager.flushAndShutdownSessions();
    } catch (err: any) {
      writeDesktopLogHeader(`Browser session flush failed: ${err?.message}`);
    }

    try {
      await loopbackTunnel.dispose();
    } catch (err: any) {
      writeDesktopLogHeader(`Preview loopback tunnel cleanup failed: ${err?.message}`);
    }

    try {
      writeDesktopLogHeader("flushing Code-OSS session storage to disk...");
      await codeHostManager.flushAndShutdownSessions();
    } catch (err: any) {
      writeDesktopLogHeader(`Code-OSS session flush failed: ${err?.message}`);
    }

    try {
      await agentsWindowManager.shutdown();
    } catch (error) {
      writeDesktopLogHeader(`Agents window shutdown failed: ${error}`);
    }
    try {
      await nativeCodeHostMainBackend?.dispose();
    } catch (error) {
      writeDesktopLogHeader(`Code-OSS native backend shutdown failed: ${error}`);
    }
    nativeCodeHostMainBackend = null;
    codeHostManager.setNativeWebContentsRegistrar(null);

    try {
      await sshEnvironmentBridgePromise?.then((bridge) => bridge.close());
      sshEnvironmentBridgePromise = null;
    } catch (error) {
      writeDesktopLogHeader(`SSH environment shutdown failed: ${error}`);
    }

    try {
      await Effect.runPromise(resolvedShutdown.request);
      await Promise.race([
        (async () => {
          await shutdownPromise;
          await Effect.runPromise(resolvedShutdown.awaitComplete);
        })(),
        new Promise<void>((_, reject) =>
          setTimeout(() => reject(new Error("App shutdown timed out after 10 seconds")), 10000),
        ),
      ]);
    } catch (error) {
      writeDesktopLogHeader(`shutdown failed or timed out: ${error}`);
    } finally {
      isCleanupFinished = true;
      restoreStdIoCapture?.();
      writeDesktopLogHeader("cleanup finished, notifying renderer to finalize close animation");

      // Tell renderer that cleanup is done so it can trigger the squash/drain
      mainWindow?.webContents.send("desktop:app-cleanup-done");

      // Wait for renderer to signal that animation is finished
      try {
        await Promise.race([
          new Promise<void>((resolve) => {
            ipcMain.once("desktop:app-ready-to-exit", () => resolve());
          }),
          new Promise<void>((_, reject) =>
            setTimeout(
              () => reject(new Error("Renderer close animation timed out after 5 seconds")),
              5000,
            ),
          ),
        ]);
        writeDesktopLogHeader("renderer animation done, exiting app");
      } catch (err: any) {
        writeDesktopLogHeader(err.message);
      }

      // Flush storage to ensure localStorage and IndexedDB writes from the renderer are saved to disk
      try {
        if (mainWindow && !mainWindow.isDestroyed()) {
          writeDesktopLogHeader("flushing storage data to disk");
          mainWindow.webContents.session.flushStorageData();
          await withTimeout(
            mainWindow.webContents.session.cookies.flushStore(),
            5000,
            "Default cookie flush timed out after 5000ms",
          );
        } else {
          writeDesktopLogHeader("flushing default session storage data to disk");
          const storageSession = dataRecoveryStartupError
            ? session.fromPartition("tabs-data-recovery")
            : session.defaultSession;
          storageSession.flushStorageData();
          await withTimeout(
            storageSession.cookies.flushStore(),
            5000,
            "Default cookie flush timed out after 5000ms",
          );
        }
      } catch (err: any) {
        writeDesktopLogHeader(`flush storage failed: ${err.message}`);
      }

      const quitWithFailsafe = (): void => {
        if (dataRecoveryRestartArgument) {
          app.relaunch({ args: [...process.argv.slice(1), dataRecoveryRestartArgument] });
          dataRecovery?.releaseLocks();
          app.exit(0);
          return;
        }
        if (tabsDataResetPending) {
          try {
            app.relaunch({
              args: [...process.argv.slice(1), RESET_TABS_USER_DATA_ARG],
            });
            app.exit(0);
            return;
          } catch (error) {
            tabsDataResetPending = false;
            writeDesktopLogHeader(
              `failed to relaunch for local data reset: ${formatErrorMessage(error)}`,
            );
          }
        }
        app.quit();
        setTimeout(() => {
          app.exit(0);
        }, 4000).unref();
      };

      if (preparedLinuxUpdate) {
        const prepared = preparedLinuxUpdate;
        preparedLinuxUpdate = null;
        writeDesktopLogHeader("cleanup finished, starting Linux AppImage update helper");
        app.releaseSingleInstanceLock();
        void prepared
          .launch(process.pid)
          .catch((error) => {
            writeDesktopLogHeader(
              `Linux update helper failed to start: ${formatErrorMessage(error)}`,
            );
            void prepared.dispose();
          })
          .finally(() => quitWithFailsafe());
      } else if (nativeUpdateInstallPending) {
        // Release the lock before Windows launches the updated app.
        nativeUpdateInstallPending = false;
        writeDesktopLogHeader("cleanup finished, starting native update installer");
        handOffNativeUpdateAfterCleanup({
          releaseSingleInstanceLock: () => app.releaseSingleInstanceLock(),
          updater: autoUpdater,
          quit: () => quitWithFailsafe(),
        });
      } else {
        quitWithFailsafe();
      }
    }
  })();
});

if (clerkBridge.isPrimaryInstance) {
  // Parse backend modules while Electron initializes. The bootstrap pipe stays
  // closed until ports, broker configuration and the login shell are ready.
  startBackend();
  app
    .whenReady()
    .then(() => {
      writeDesktopLogHeader("app ready");
      if (!dataRecoveryStartupError) {
        // Electron's cache APIs are safe for live sessions; keep maintenance
        // off the critical path while the application opens its first window.
        void clearLegacyEditorCaches(
          app.getPath("sessionData"),
          (partition, options) => session.fromPartition(partition, options),
          (message) => console.warn(message),
        ).catch((error) => console.warn(`[editor-cache] Cleanup failed: ${String(error)}`));
      }
      configureAppIdentity();
      if (app.isPackaged && process.platform === "win32" && process.windowsStore !== true) {
        app.setAsDefaultProtocolClient(PROMPT_LINK_SCHEME);
      }
      const disposeNativeQuickActions = installNativeQuickActionsForwarding({
        app,
        getWindows: () =>
          [mainWindow, ...popoutWindows].filter((window): window is BrowserWindow =>
            Boolean(window && !window.isDestroyed()),
          ),
        getShortcut: () => (nativeQuickActionsEnabled ? nativeQuickActionsShortcut : undefined),
        forward: (window) => {
          window.webContents.focus();
          window.webContents.send(MENU_ACTION_CHANNEL, "quick-actions");
        },
      });
      app.once("will-quit", disposeNativeQuickActions);
      registerAgentStopAllShortcut();
      configureApplicationMenu();
      registerDesktopProtocol();
      browserCapturePreviews.register();
      void browserHostManager.purgeExpiredRecordingCopies().catch((error) => {
        console.warn("[browser] Could not clear expired recording copies:", error);
      });
      if (dataRecoveryStartupError) {
        void bootstrap().catch((error) => handleFatalStartupError("recovery", error));
        return;
      }
      configureAutoUpdater();

      powerMonitor.on("resume", () => {
        hostSuspended = false;
        void checkAllInstalledExchangeStatuses();
        const window = mainWindow;
        if (!window || window.isDestroyed()) return;
        window.webContents.send(SYSTEM_RESUME_CHANNEL);
        broadcastHostPowerSnapshot();
      });
      powerMonitor.on("suspend", () => {
        hostSuspended = true;
        broadcastHostPowerSnapshot();
      });
      powerMonitor.on("lock-screen", broadcastHostPowerSnapshot);
      powerMonitor.on("unlock-screen", broadcastHostPowerSnapshot);
      powerMonitor.on("on-ac", broadcastHostPowerSnapshot);
      powerMonitor.on("on-battery", broadcastHostPowerSnapshot);
      powerMonitor.on("thermal-state-change", broadcastHostPowerSnapshot);

      const allowedPermissions = new Set([
        "clipboard-read",
        "clipboard-write",
        "clipboard-sanitized-write",
        "pointerLock",
        "notifications",
      ]);
      // Voice input records in the app's own window; camera and other windows stay denied.
      const isAppWindow = (contents: Electron.WebContents | null) =>
        contents !== null && mainWindow !== null && contents === mainWindow.webContents;
      session.defaultSession.setPermissionRequestHandler(
        (webContents, permission, callback, details) => {
          if (permission === "media") {
            const mediaTypes = "mediaTypes" in details ? details.mediaTypes : undefined;
            if (webContents && !webContents.isDestroyed() && details.isMainFrame) {
              const frame = webContents.mainFrame;
              if (
                isTrustedTabsSender({ sender: webContents, senderFrame: frame }) &&
                browserRecordingPermission.consume(frame, mediaTypes)
              ) {
                callback(true);
                return;
              }
            }
            callback(
              isAppWindow(webContents) &&
                mediaTypes !== undefined &&
                mediaTypes.length > 0 &&
                mediaTypes.every((type) => type === "audio"),
            );
            return;
          }
          callback(allowedPermissions.has(permission));
        },
      );
      session.defaultSession.setPermissionCheckHandler(
        (webContents, permission, _origin, details) => {
          if (permission === "media") {
            return isAppWindow(webContents) && details.mediaType === "audio";
          }
          return allowedPermissions.has(permission);
        },
      );

      void bootstrap().catch((error) => {
        handleFatalStartupError("bootstrap", error);
      });

      app.on("activate", () => {
        if (BrowserWindow.getAllWindows().length === 0) {
          mainWindow = createWindow();
        }
      });
    })
    .catch((error) => {
      handleFatalStartupError("whenReady", error);
    });
}

// Window-all-closed unconditionally calls app.quit() on all platforms (including darwin).
// This is intentional IDE behavior (exits the app when the main editor window is closed,
// rather than leaving a headless backend process running).
app.on("window-all-closed", () => {
  writeDesktopLogHeader("window-all-closed emitted, calling app.quit()");
  app.quit();
});

if (process.platform !== "win32") {
  process.on("SIGINT", () => {
    writeDesktopLogHeader("SIGINT received");
    app.quit();
  });

  process.on("SIGTERM", () => {
    writeDesktopLogHeader("SIGTERM received");
    app.quit();
  });
}
