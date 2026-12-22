import { contextBridge, ipcRenderer } from "electron";
import { exposeClerkBridge } from "@clerk/electron/preload";
import { WINDOW_FULLSCREEN_CHANNEL } from "./windowTitleBar";
import type {
  CodeRailPresentation,
  DesktopBridge,
  DesktopBrowserAnnotationEvent,
} from "@tabs/contracts";
import {
  BROWSER_ANNOTATION_COMPLETE,
  BROWSER_ANNOTATION_EVENT,
  BROWSER_ANNOTATION_OPEN,
  BROWSER_ANNOTATION_UPDATE,
} from "./browserAnnotationChannels";
import {
  PROMPT_LINKS_PENDING_CHANNEL,
  TAKE_PENDING_PROMPT_LINKS_CHANNEL,
} from "./desktopPromptLinks";
import {
  DESKTOP_BROWSER_LINKS_PENDING_CHANNEL,
  TAKE_PENDING_BROWSER_LINKS_CHANNEL,
} from "./desktopBrowserLinks";
import {
  APPLE_SPEECH_AVAILABLE_CHANNEL,
  APPLE_SPEECH_CANCEL_CHANNEL,
  APPLE_SPEECH_PREPARE_CHANNEL,
  APPLE_SPEECH_REQUEST_MIC_PERMISSION_CHANNEL,
  APPLE_SPEECH_STATUS_CHANNEL,
  APPLE_SPEECH_TRANSCRIBE_CHANNEL,
} from "./ipc/appleSpeechChannels";
import {
  DEVICE_SCREENSHOT_AUTHORIZATION_CHANNEL,
  DEVICE_SCREENSHOT_AUTHORIZATION_REPLY_CHANNEL,
} from "./deviceScreenshotAuthorizationIpc";

exposeClerkBridge({ passkeys: true });

const isPopoutProcess = process.argv.includes("--tabs-popout-window");
if (isPopoutProcess) {
  try {
    contextBridge.exposeInMainWorld("__TABS_IS_POPOUT__", true);
  } catch {}
}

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
const BROWSER_CONTEXT_MENU_CHANNEL = "desktop:browser-context-menu";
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
const APP_CLEANUP_DONE_CHANNEL = "desktop:app-cleanup-done";
const APP_READY_TO_EXIT_CHANNEL = "desktop:app-ready-to-exit";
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
const SSH_PASSWORD_PROMPT_CHANNEL = "desktop:ssh-password-prompt";
const RESOLVE_SSH_PASSWORD_PROMPT_CHANNEL = "desktop:resolve-ssh-password-prompt";
const SYSTEM_RESUME_CHANNEL = "desktop:system-resume";
const WRITE_CLIPBOARD_TEXT_CHANNEL = "desktop:clipboard:write-text";
const READ_CLIPBOARD_TEXT_CHANNEL = "desktop:clipboard:read-text";
const DESKTOP_CAPTURE_SCREEN_CHANNEL = "desktop:capture:screen";
const DESKTOP_CAPTURE_GET_PERMISSION_CHANNEL = "desktop:capture:get-permission";
const PHYSICAL_INPUT_STOP_SHORTCUT_CHANNEL = "desktop:physical-input:stop-shortcut";
const DESKTOP_CAPTURE_REQUEST_PERMISSION_CHANNEL = "desktop:capture:request-permission";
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
const CODE_HOST_RUN_COMMAND_CHANNEL = "vscode:tabs-code-host:run-command";
const CODE_HOST_GET_CHROME_STATE_CHANNEL = "desktop:code-host:get-chrome-state";
const CODE_HOST_CHROME_STATE_CHANNEL = "desktop:code-host:chrome-state";
const BROWSER_HOST_SHORTCUT_CHANNEL = "desktop:browser-host:shortcut";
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
const EXTENSION_VIEW_ERROR_CHANNEL = "desktop:extension:view-error";
const EXTENSION_SET_BOUNDS_CHANNEL = "desktop:extension:set-bounds";
const EXTENSION_CAPTURE_CHANNEL = "desktop:extension:capture";
const BROWSER_HOST_SET_REST_CHANNEL = "desktop:browser-host:set-rest-after";
const EXTENSION_PALETTE_COMMAND_CHANNEL = "desktop:extension:palette-command";
const EXTENSION_HIDE_CHANNEL = "desktop:extension:hide";
const BROWSER_HOST_GET_SESSION_STATE_CHANNEL = "desktop:browser-host:get-session-state";
const BROWSER_HOST_ENSURE_SESSION_CHANNEL = "desktop:browser-host:ensure-session";
const BROWSER_HOST_ACTIVATE_SESSION_CHANNEL = "desktop:browser-host:activate-session";
const BROWSER_HOST_HIDE_SESSION_CHANNEL = "desktop:browser-host:hide-session";
const BROWSER_HOST_NAVIGATE_SESSION_CHANNEL = "desktop:browser-host:navigate-session";
const PREVIEW_TUNNEL_ACCESS_REQUEST_CHANNEL = "desktop:preview-tunnel:access-request";
const PREVIEW_TUNNEL_ACCESS_RESPONSE_CHANNEL = "desktop:preview-tunnel:access-response";
const PREVIEW_TUNNEL_INVALIDATE_CHANNEL = "desktop:preview-tunnel:invalidate";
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
const BROWSER_HOST_SESSION_STATE_CHANNEL = "desktop:browser-host:session-state";
const CODE_HOST_RECREATE_SESSION_CHANNEL = "desktop:code-host:recreate-session";
const BROWSER_HOST_RECREATE_SESSION_CHANNEL = "desktop:browser-host:recreate-session";
const BROWSER_HOST_CLEAR_SESSION_DATA_CHANNEL = "desktop:browser-host:clear-session-data";
const BROWSER_HOST_CLEAR_PROFILE_DATA_CHANNEL = "desktop:browser-host:clear-profile-data";
const BROWSER_HOST_OPEN_PROFILE_LOGIN_WINDOW_CHANNEL =
  "desktop:browser-host:open-profile-login-window";
const BROWSER_HOST_GET_PROFILE_DOMAINS_CHANNEL = "desktop:browser-host:get-profile-domains";
const BROWSER_HOST_INSPECT_PROFILE_CHANNEL = "desktop:browser-host:inspect-profile";
const BROWSER_HOST_CLEAR_PROFILE_DOMAIN_CHANNEL = "desktop:browser-host:clear-profile-domain";
const BROWSER_HOST_PROFILE_DATA_CHANGED_CHANNEL = "desktop:browser-host:profile-data-changed";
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

// Persistence channels
const GET_PERSISTED_ITEM_CHANNEL = "desktop:get-persisted-item";
const SET_PERSISTED_ITEM_CHANNEL = "desktop:set-persisted-item";
const REMOVE_PERSISTED_ITEM_CHANNEL = "desktop:remove-persisted-item";

// Notification overlay channels
const NOTIFICATION_OVERLAY_SYNC_CHANNEL = "desktop:notification-overlay:sync";
const NOTIFICATION_OVERLAY_ACTION_CHANNEL = "desktop:notification-overlay:action";
const NOTIFICATION_OVERLAY_DISMISS_CHANNEL = "desktop:notification-overlay:dismiss";

const screenshotAuthorizations = new Map<string, () => Promise<boolean>>();
ipcRenderer.on(DEVICE_SCREENSHOT_AUTHORIZATION_CHANNEL, (_event, id: unknown) => {
  if (typeof id !== "string") return;
  const authorize = screenshotAuthorizations.get(id);
  if (!authorize) return;
  screenshotAuthorizations.delete(id);
  void Promise.resolve()
    .then(authorize)
    .then(
      (approved) =>
        ipcRenderer.invoke(DEVICE_SCREENSHOT_AUTHORIZATION_REPLY_CHANNEL, id, approved === true),
      () => ipcRenderer.invoke(DEVICE_SCREENSHOT_AUTHORIZATION_REPLY_CHANNEL, id, false),
    )
    .catch(() => undefined);
});

let windowFullscreen: boolean | undefined;
const fullscreenListeners = new Set<() => void>();
ipcRenderer.on(WINDOW_FULLSCREEN_CHANNEL, (_event, fullscreen: unknown) => {
  if (typeof fullscreen !== "boolean" || fullscreen === windowFullscreen) return;
  windowFullscreen = fullscreen;
  for (const listener of fullscreenListeners) listener();
});

contextBridge.exposeInMainWorld("desktopBridge", {
  writeClipboardText: (text) => ipcRenderer.invoke(WRITE_CLIPBOARD_TEXT_CHANNEL, text),
  readClipboardText: (type) => ipcRenderer.invoke(READ_CLIPBOARD_TEXT_CHANNEL, type),
  getDesktopCapturePermissionStatus: () =>
    ipcRenderer.invoke(DESKTOP_CAPTURE_GET_PERMISSION_CHANNEL),
  getPhysicalInputStopShortcut: () => ipcRenderer.invoke(PHYSICAL_INPUT_STOP_SHORTCUT_CHANNEL),
  requestDesktopCapturePermission: () =>
    ipcRenderer.invoke(DESKTOP_CAPTURE_REQUEST_PERMISSION_CHANNEL),
  captureDesktopScreen: (options) => ipcRenderer.invoke(DESKTOP_CAPTURE_SCREEN_CHANNEL, options),
  getClientPlatform: () => process.platform,
  getWindowFullscreen: () => windowFullscreen,
  onWindowFullscreenChange: (listener) => {
    fullscreenListeners.add(listener);
    return () => void fullscreenListeners.delete(listener);
  },
  getInstallerCleanupCandidate: () => ipcRenderer.invoke("desktop:installer-cleanup:candidate"),
  trashInstalledDmg: () => ipcRenderer.invoke("desktop:installer-cleanup:trash"),
  getBuildInfo: () => ipcRenderer.invoke("desktop:build-info"),
  getLocalEnvironmentBootstraps: () => {
    const result = ipcRenderer.sendSync(GET_LOCAL_ENVIRONMENT_BOOTSTRAPS_CHANNEL);
    return Array.isArray(result) ? result : [];
  },
  getConnectionCatalog: () => ipcRenderer.invoke(GET_CONNECTION_CATALOG_CHANNEL),
  setConnectionCatalog: (catalog: string) =>
    ipcRenderer.invoke(SET_CONNECTION_CATALOG_CHANNEL, catalog),
  clearConnectionCatalog: () => ipcRenderer.invoke(CLEAR_CONNECTION_CATALOG_CHANNEL),
  discoverSshHosts: () => ipcRenderer.invoke(DISCOVER_SSH_HOSTS_CHANNEL),
  ensureSshEnvironment: async (target, options) => {
    const result = await ipcRenderer.invoke(ENSURE_SSH_ENVIRONMENT_CHANNEL, {
      target,
      options,
    });
    if (result?.type === "ssh-password-prompt-cancelled") {
      throw new Error(result.message ?? "SSH authentication cancelled.");
    }
    return result;
  },
  disconnectSshEnvironment: (target) =>
    ipcRenderer.invoke(DISCONNECT_SSH_ENVIRONMENT_CHANNEL, target),
  fetchSshEnvironmentDescriptor: (httpBaseUrl) =>
    ipcRenderer.invoke(FETCH_SSH_ENVIRONMENT_DESCRIPTOR_CHANNEL, {
      httpBaseUrl,
    }),
  bootstrapSshBearerSession: (httpBaseUrl, credential) =>
    ipcRenderer.invoke(BOOTSTRAP_SSH_BEARER_SESSION_CHANNEL, {
      httpBaseUrl,
      credential,
    }),
  fetchSshSessionState: (httpBaseUrl, bearerToken) =>
    ipcRenderer.invoke(FETCH_SSH_SESSION_STATE_CHANNEL, {
      httpBaseUrl,
      bearerToken,
    }),
  issueSshWebSocketTicket: (httpBaseUrl, bearerToken) =>
    ipcRenderer.invoke(ISSUE_SSH_WEBSOCKET_TOKEN_CHANNEL, {
      httpBaseUrl,
      bearerToken,
    }),
  onSshPasswordPrompt: (listener) => {
    const wrapped = (_event: Electron.IpcRendererEvent, request: unknown) => {
      if (typeof request === "object" && request !== null) {
        listener(request as Parameters<typeof listener>[0]);
      }
    };
    ipcRenderer.on(SSH_PASSWORD_PROMPT_CHANNEL, wrapped);
    return () => ipcRenderer.removeListener(SSH_PASSWORD_PROMPT_CHANNEL, wrapped);
  },
  resolveSshPasswordPrompt: (requestId, password) =>
    ipcRenderer.invoke(RESOLVE_SSH_PASSWORD_PROMPT_CHANNEL, {
      requestId,
      password,
    }),
  onSystemResume: (listener) => {
    const wrapped = () => listener();
    ipcRenderer.on(SYSTEM_RESUME_CHANNEL, wrapped);
    return () => ipcRenderer.removeListener(SYSTEM_RESUME_CHANNEL, wrapped);
  },
  getHostPowerSnapshot: () => ipcRenderer.invoke(HOST_POWER_GET_CHANNEL),
  onHostPowerSnapshot: (listener) => {
    const wrapped = (_event: Electron.IpcRendererEvent, snapshot: unknown) =>
      listener(snapshot as Parameters<typeof listener>[0]);
    ipcRenderer.on(HOST_POWER_CHANGED_CHANNEL, wrapped);
    return () => ipcRenderer.removeListener(HOST_POWER_CHANGED_CHANNEL, wrapped);
  },
  waitForBackendReady: () => ipcRenderer.invoke(WAIT_FOR_BACKEND_READY_CHANNEL),
  getWsUrl: () => {
    const result = ipcRenderer.sendSync(GET_WS_URL_CHANNEL);
    return typeof result === "string" ? result : null;
  },
  pickFolder: (options) => ipcRenderer.invoke(PICK_FOLDER_CHANNEL, options),
  cloneRepository: (input) => ipcRenderer.invoke(CLONE_REPOSITORY_CHANNEL, input),
  pickFile: (options) => ipcRenderer.invoke(PICK_FILE_CHANNEL, options),
  confirm: (message) => ipcRenderer.invoke(CONFIRM_CHANNEL, message),
  setTheme: (theme) => ipcRenderer.invoke(SET_THEME_CHANNEL, theme),
  setIconTheme: (theme) => ipcRenderer.invoke(SET_ICON_THEME_CHANNEL, theme),
  getLanguagePreference: () => {
    const result = ipcRenderer.sendSync(GET_LANGUAGE_PREFERENCE_CHANNEL);
    return typeof result === "string" ? result : null;
  },
  setLanguagePreference: (language) =>
    ipcRenderer.invoke(SET_LANGUAGE_PREFERENCE_CHANNEL, language),
  getPreferredSystemLanguages: () => {
    const result = ipcRenderer.sendSync(GET_PREFERRED_SYSTEM_LANGUAGES_CHANNEL);
    return Array.isArray(result) ? result : [];
  },
  setAiProvider: (provider) => ipcRenderer.invoke(SET_AI_PROVIDER_CHANNEL, provider),
  setZoomFactor: (factor) => ipcRenderer.invoke(SET_ZOOM_FACTOR_CHANNEL, factor),
  showContextMenu: (items, position) => ipcRenderer.invoke(CONTEXT_MENU_CHANNEL, items, position),
  onEditContextMenu: (listener) => {
    const wrapped = (_event: Electron.IpcRendererEvent, params: unknown) => {
      if (typeof params === "object" && params !== null) {
        listener(params as Parameters<typeof listener>[0]);
      }
    };
    ipcRenderer.on(EDIT_CONTEXT_MENU_CHANNEL, wrapped);
    return () => {
      ipcRenderer.removeListener(EDIT_CONTEXT_MENU_CHANNEL, wrapped);
    };
  },
  onBrowserContextMenu: (listener) => {
    const wrapped = (_event: Electron.IpcRendererEvent, payload: unknown) => {
      if (typeof payload === "object" && payload !== null) {
        listener(payload as Parameters<typeof listener>[0]);
      }
    };
    ipcRenderer.on(BROWSER_CONTEXT_MENU_CHANNEL, wrapped);
    return () => {
      ipcRenderer.removeListener(BROWSER_CONTEXT_MENU_CHANNEL, wrapped);
    };
  },
  browserContextMenuReady: (token: string) =>
    ipcRenderer.invoke(BROWSER_CONTEXT_MENU_READY_CHANNEL, token),
  resolveBrowserContextMenu: (token: string, id: string | null) =>
    ipcRenderer.invoke(BROWSER_CONTEXT_MENU_RESOLVE_CHANNEL, token, id),
  replaceMisspelling: (word: string) => ipcRenderer.invoke(REPLACE_MISSPELLING_CHANNEL, word),
  addWordToDictionary: (word: string) => ipcRenderer.invoke(ADD_TO_DICTIONARY_CHANNEL, word),
  openExternal: (url: string) => ipcRenderer.invoke(OPEN_EXTERNAL_CHANNEL, url),
  receiveCodexAuthCallback: (url: string) => ipcRenderer.invoke("desktop:receive-codex-auth", url),
  cancelCodexAuthCallback: (url: string) => ipcRenderer.invoke("desktop:cancel-codex-auth", url),
  isPopout: isPopoutProcess,
  getCursorPosition: () => ipcRenderer.invoke("desktop:cursor-position"),
  dockConversation: (path: string) => ipcRenderer.invoke("desktop:dock-conversation", path),
  openPopoutWindow: (options: { url: string; title?: string; width?: number; height?: number }) =>
    ipcRenderer.invoke(OPEN_POPOUT_WINDOW_CHANNEL, options),
  onMenuAction: (listener) => {
    const wrappedListener = (_event: Electron.IpcRendererEvent, action: unknown) => {
      if (typeof action !== "string") return;
      listener(action);
    };

    ipcRenderer.on(MENU_ACTION_CHANNEL, wrappedListener);
    return () => {
      ipcRenderer.removeListener(MENU_ACTION_CHANNEL, wrappedListener);
    };
  },
  takePendingPromptLinks: () => ipcRenderer.invoke(TAKE_PENDING_PROMPT_LINKS_CHANNEL),
  onPromptLinksPending: (listener) => {
    const wrapped = () => listener();
    ipcRenderer.on(PROMPT_LINKS_PENDING_CHANNEL, wrapped);
    return () => ipcRenderer.removeListener(PROMPT_LINKS_PENDING_CHANNEL, wrapped);
  },
  takePendingBrowserLinks: () => ipcRenderer.invoke(TAKE_PENDING_BROWSER_LINKS_CHANNEL),
  onBrowserLinksPending: (listener) => {
    const wrapped = () => listener();
    ipcRenderer.on(DESKTOP_BROWSER_LINKS_PENDING_CHANNEL, wrapped);
    return () => ipcRenderer.removeListener(DESKTOP_BROWSER_LINKS_PENDING_CHANNEL, wrapped);
  },
  listDataBackups: () => ipcRenderer.invoke("desktop:data-backups:list"),
  restartForDataBackup: (id, prepareVersion) =>
    ipcRenderer.invoke("desktop:data-backups:restart", id, prepareVersion),
  openDataBackupFolder: () => ipcRenderer.invoke("desktop:data-backups:open"),
  deleteDataBackup: (id) => ipcRenderer.invoke("desktop:data-backups:delete", id),
  getUpdateState: () => ipcRenderer.invoke(UPDATE_GET_STATE_CHANNEL),
  retryUpdateCheck: () => ipcRenderer.invoke(UPDATE_RETRY_CHECK_CHANNEL),
  checkForUpdates: () => ipcRenderer.invoke(UPDATE_CHECK_CHANNEL),
  downloadUpdate: () => ipcRenderer.invoke(UPDATE_DOWNLOAD_CHANNEL),
  installUpdate: () => ipcRenderer.invoke(UPDATE_INSTALL_CHANNEL),
  getCodeHostState: () => ipcRenderer.invoke(CODE_HOST_GET_STATE_CHANNEL),
  ensureCodeSession: (input) => ipcRenderer.invoke(CODE_HOST_ENSURE_SESSION_CHANNEL, input),
  activateCodeSession: (input) => ipcRenderer.invoke(CODE_HOST_ACTIVATE_SESSION_CHANNEL, input),
  hideCodeSession: () => ipcRenderer.invoke(CODE_HOST_HIDE_SESSION_CHANNEL),
  setCodeSettingsOpen: (open) => ipcRenderer.invoke(CODE_HOST_SETTINGS_OPEN_CHANNEL, open),
  captureBrowserSession: (input) => ipcRenderer.invoke(BROWSER_HOST_CAPTURE_SESSION_CHANNEL, input),
  captureCodeSession: (input) => ipcRenderer.invoke(CODE_HOST_CAPTURE_SESSION_CHANNEL, input),
  openCodeFile: (input) => ipcRenderer.invoke(CODE_HOST_OPEN_FILE_CHANNEL, input),
  setCodeBounds: (input) => ipcRenderer.invoke(CODE_HOST_SET_BOUNDS_CHANNEL, input),
  syncCodeSessions: (projectIds) => ipcRenderer.invoke(CODE_HOST_SYNC_SESSIONS_CHANNEL, projectIds),
  recreateCodeSession: (input) => ipcRenderer.invoke(CODE_HOST_RECREATE_SESSION_CHANNEL, input),
  runCodeCommand: (projectId: string, commandId: string, presentation?: CodeRailPresentation) =>
    ipcRenderer.invoke(CODE_HOST_RUN_COMMAND_CHANNEL, { projectId, commandId, presentation }),
  getCodeChromeState: (input: { projectId: string }) =>
    ipcRenderer.invoke(CODE_HOST_GET_CHROME_STATE_CHANNEL, input),
  onCodeChromeState: (listener) => {
    const wrappedListener = (_event: Electron.IpcRendererEvent, state: unknown) => {
      if (typeof state !== "object" || state === null) return;
      listener(state as Parameters<typeof listener>[0]);
    };

    ipcRenderer.on(CODE_HOST_CHROME_STATE_CHANNEL, wrappedListener);
    return () => {
      ipcRenderer.removeListener(CODE_HOST_CHROME_STATE_CHANNEL, wrappedListener);
    };
  },
  probeBrowserReadiness: (input) => ipcRenderer.invoke("desktop:browser-readiness", input),
  supportsRemoteLoopbackPreview: process.platform === "darwin" || process.platform === "linux",
  onPreviewTunnelAccessRequest: (listener) => {
    const wrappedListener = (_event: Electron.IpcRendererEvent, request: unknown) => {
      if (typeof request !== "object" || request === null) return;
      listener(request as Parameters<typeof listener>[0]);
    };
    ipcRenderer.on(PREVIEW_TUNNEL_ACCESS_REQUEST_CHANNEL, wrappedListener);
    return () => {
      ipcRenderer.removeListener(PREVIEW_TUNNEL_ACCESS_REQUEST_CHANNEL, wrappedListener);
    };
  },
  respondPreviewTunnelAccess: (response) =>
    ipcRenderer.invoke(PREVIEW_TUNNEL_ACCESS_RESPONSE_CHANNEL, response),
  invalidatePreviewTunnel: (input) => ipcRenderer.invoke(PREVIEW_TUNNEL_INVALIDATE_CHANNEL, input),
  configureBrowserComparison: (input) =>
    ipcRenderer.invoke("desktop:browser-comparison:configure", input),
  closeBrowserComparison: (input) => ipcRenderer.invoke("desktop:browser-comparison:close", input),
  captureBrowserComparison: (input) =>
    ipcRenderer.invoke("desktop:browser-comparison:capture", input),
  getBrowserHostState: () => ipcRenderer.invoke(BROWSER_HOST_GET_STATE_CHANNEL),
  listExtensions: () => ipcRenderer.invoke(EXTENSION_LIST_CHANNEL),
  onExtensionsChanged: (listener) => {
    const handler = () => listener();
    ipcRenderer.on(EXTENSION_CHANGED_CHANNEL, handler);
    return () => ipcRenderer.removeListener(EXTENSION_CHANGED_CHANNEL, handler);
  },
  onExtensionViewError: (listener) => {
    const handler = (
      _event: Electron.IpcRendererEvent,
      payload: Parameters<NonNullable<DesktopBridge["onExtensionViewError"]>>[0] extends (
        event: infer E,
      ) => void
        ? E
        : never,
    ) => listener(payload);
    ipcRenderer.on(EXTENSION_VIEW_ERROR_CHANNEL, handler);
    return () => ipcRenderer.removeListener(EXTENSION_VIEW_ERROR_CHANNEL, handler);
  },
  discoverExchangeExtensions: (query, cursor) =>
    ipcRenderer.invoke(EXTENSION_DISCOVER_CHANNEL, query, cursor),
  checkExtensionUpdate: (extensionId) =>
    ipcRenderer.invoke(EXTENSION_CHECK_UPDATE_CHANNEL, extensionId),
  exchangeInstallAvailable: () => ipcRenderer.invoke(EXTENSION_EXCHANGE_AVAILABLE_CHANNEL),
  prepareExchangeInstall: (listing) =>
    ipcRenderer.invoke(EXTENSION_EXCHANGE_PREPARE_CHANNEL, listing),
  confirmExchangeInstall: (token) => ipcRenderer.invoke(EXTENSION_EXCHANGE_CONFIRM_CHANNEL, token),
  cancelExchangeInstall: (token) => ipcRenderer.invoke(EXTENSION_EXCHANGE_CANCEL_CHANNEL, token),
  uninstallExtension: (extensionId, deleteData) =>
    ipcRenderer.invoke(EXTENSION_UNINSTALL_CHANNEL, extensionId, deleteData ?? false),
  setExtensionDisabled: (extensionId, disabled) =>
    ipcRenderer.invoke(EXTENSION_SET_DISABLED_CHANNEL, extensionId, disabled),
  setExtensionUpdatesPinned: (extensionId, pinned) =>
    ipcRenderer.invoke(EXTENSION_SET_UPDATES_PINNED_CHANNEL, extensionId, pinned),
  installDevelopmentExtension: (directory) =>
    ipcRenderer.invoke(EXTENSION_INSTALL_DEV_CHANNEL, directory),
  reloadDevelopmentExtension: (id) => ipcRenderer.invoke(EXTENSION_RELOAD_DEV_CHANNEL, id),
  getExchangeListingAsset: (listing, asset, index) =>
    ipcRenderer.invoke(EXCHANGE_LISTING_ASSET_CHANNEL, listing, asset, index),
  getRegistryConnection: () => ipcRenderer.invoke(REGISTRY_CONNECTION_CHANNEL),
  configureRegistryConnection: (input) => ipcRenderer.invoke(REGISTRY_CONFIGURE_CHANNEL, input),
  setRegistryCredential: (origin, token) =>
    ipcRenderer.invoke(REGISTRY_CREDENTIAL_CHANNEL, origin, token),
  installLocalExtensionPackage: (archive) =>
    ipcRenderer.invoke(EXTENSION_INSTALL_LOCAL_PACKAGE_CHANNEL, archive),
  setExtensionAssignment: (extensionId, assignment) =>
    ipcRenderer.invoke(EXTENSION_ASSIGN_CHANNEL, extensionId, assignment),
  addExtensionProfile: (extensionId, id, label, scope) =>
    ipcRenderer.invoke(EXTENSION_ADD_PROFILE_CHANNEL, extensionId, id, label, scope),
  listExtensionCredentials: (extensionId) =>
    ipcRenderer.invoke(EXTENSION_CREDENTIALS_LIST_CHANNEL, extensionId),
  setExtensionCredential: (extensionId, profileId, host, value, projectId) =>
    ipcRenderer.invoke(
      EXTENSION_CREDENTIAL_SET_CHANNEL,
      extensionId,
      profileId,
      host,
      value,
      projectId,
    ),
  activateExtensionTool: (input) => ipcRenderer.invoke(EXTENSION_ACTIVATE_CHANNEL, input),
  setExtensionBounds: (input) => ipcRenderer.invoke(EXTENSION_SET_BOUNDS_CHANNEL, input),
  captureExtensionView: (input) => ipcRenderer.invoke(EXTENSION_CAPTURE_CHANNEL, input),
  setBrowserRestAfterMinutes: (minutes) =>
    ipcRenderer.invoke(BROWSER_HOST_SET_REST_CHANNEL, minutes),
  runExtensionPaletteCommand: (input) =>
    ipcRenderer.invoke(EXTENSION_PALETTE_COMMAND_CHANNEL, input),
  hideExtensionTool: (input) => ipcRenderer.invoke(EXTENSION_HIDE_CHANNEL, input),
  setBrowserShortcuts: (keybindings, terminalOpen) =>
    ipcRenderer.invoke(BROWSER_HOST_SET_SHORTCUTS_CHANNEL, keybindings, terminalOpen),
  onBrowserShortcut: (listener) => {
    const wrapped = (_event: Electron.IpcRendererEvent, shortcut: Parameters<typeof listener>[0]) =>
      listener(shortcut);
    ipcRenderer.on(BROWSER_HOST_SHORTCUT_CHANNEL, wrapped);
    return () => {
      ipcRenderer.removeListener(BROWSER_HOST_SHORTCUT_CHANNEL, wrapped);
    };
  },
  getBrowserSessionState: (input) =>
    ipcRenderer.invoke(BROWSER_HOST_GET_SESSION_STATE_CHANNEL, input),
  listBrowserWorkflowTabs: () => ipcRenderer.invoke("desktop:browser-host:list-workflow-tabs"),
  ensureBrowserSession: (input) => ipcRenderer.invoke(BROWSER_HOST_ENSURE_SESSION_CHANNEL, input),
  activateBrowserSession: (input) =>
    ipcRenderer.invoke(BROWSER_HOST_ACTIVATE_SESSION_CHANNEL, input),
  hideBrowserSession: () => ipcRenderer.invoke(BROWSER_HOST_HIDE_SESSION_CHANNEL),
  navigateBrowserSession: (input) =>
    ipcRenderer.invoke(BROWSER_HOST_NAVIGATE_SESSION_CHANNEL, input),
  reloadBrowserSession: (input) => ipcRenderer.invoke(BROWSER_HOST_RELOAD_SESSION_CHANNEL, input),
  stopBrowserSession: (input) => ipcRenderer.invoke(BROWSER_HOST_STOP_SESSION_CHANNEL, input),
  setBrowserZoomFactor: (input) => ipcRenderer.invoke(BROWSER_HOST_SET_ZOOM_CHANNEL, input),
  findInBrowser: (input) => ipcRenderer.invoke(BROWSER_HOST_FIND_CHANNEL, input),
  stopFindInBrowser: (input) => ipcRenderer.invoke(BROWSER_HOST_STOP_FIND_CHANNEL, input),
  setBrowserAudioMuted: (input) => ipcRenderer.invoke(BROWSER_HOST_SET_AUDIO_MUTED_CHANNEL, input),
  openBrowserPictureInPicture: (input) =>
    ipcRenderer.invoke(BROWSER_HOST_OPEN_PICTURE_IN_PICTURE_CHANNEL, input),
  closeBrowserPictureInPicture: (input) =>
    ipcRenderer.invoke(BROWSER_HOST_CLOSE_PICTURE_IN_PICTURE_CHANNEL, input),
  setBrowserColorScheme: (input) =>
    ipcRenderer.invoke(BROWSER_HOST_SET_COLOR_SCHEME_CHANNEL, input),
  goBackBrowserSession: (input) => ipcRenderer.invoke(BROWSER_HOST_BACK_SESSION_CHANNEL, input),
  goForwardBrowserSession: (input) =>
    ipcRenderer.invoke(BROWSER_HOST_FORWARD_SESSION_CHANNEL, input),
  toggleBrowserDevTools: (input) => ipcRenderer.invoke(BROWSER_HOST_TOGGLE_DEVTOOLS_CHANNEL, input),
  runBrowserAutomation: (input) => ipcRenderer.invoke(BROWSER_HOST_AUTOMATION_CHANNEL, input),
  runDeviceScreenshotTransfer: async (input, authorize) => {
    const authorizationId = crypto.randomUUID();
    screenshotAuthorizations.set(authorizationId, authorize);
    try {
      return await ipcRenderer.invoke(BROWSER_HOST_AUTOMATION_CHANNEL, input, authorizationId);
    } finally {
      screenshotAuthorizations.delete(authorizationId);
    }
  },
  captureBrowserScreenshot: (input) =>
    ipcRenderer.invoke(BROWSER_HOST_CAPTURE_SCREENSHOT_CHANNEL, input),
  getBrowserMediaSourceId: (input) => ipcRenderer.invoke(BROWSER_HOST_MEDIA_SOURCE_CHANNEL, input),
  saveBrowserRecording: (input) => ipcRenderer.invoke(BROWSER_HOST_SAVE_RECORDING_CHANNEL, input),
  exportBrowserCapture: (input) => ipcRenderer.invoke(BROWSER_HOST_EXPORT_CAPTURE_CHANNEL, input),
  listBrowserCaptures: () => ipcRenderer.invoke(BROWSER_HOST_LIST_CAPTURES_CHANNEL),
  getBrowserCapturePreviewUrl: (key) =>
    ipcRenderer.invoke(BROWSER_HOST_PREVIEW_CAPTURE_CHANNEL, key),
  openBrowserCapture: (name) => ipcRenderer.invoke(BROWSER_HOST_OPEN_CAPTURE_CHANNEL, name),
  deleteBrowserCaptures: (names) => ipcRenderer.invoke(BROWSER_HOST_DELETE_CAPTURES_CHANNEL, names),
  pickBrowserElement: (input) => ipcRenderer.invoke(BROWSER_HOST_PICK_ELEMENT_CHANNEL, input),
  browserAnnotationEditor: {
    open: (input) => ipcRenderer.invoke(BROWSER_ANNOTATION_OPEN, input),
    update: (input) => ipcRenderer.invoke(BROWSER_ANNOTATION_UPDATE, input),
    complete: (input) => ipcRenderer.invoke(BROWSER_ANNOTATION_COMPLETE, input),
    onEvent: (callback) => {
      const listener = (_event: Electron.IpcRendererEvent, input: DesktopBrowserAnnotationEvent) =>
        callback(input);
      ipcRenderer.on(BROWSER_ANNOTATION_EVENT, listener);
      return () => {
        ipcRenderer.removeListener(BROWSER_ANNOTATION_EVENT, listener);
      };
    },
  },
  revealBrowserArtifact: (path) => ipcRenderer.invoke(BROWSER_HOST_REVEAL_ARTIFACT_CHANNEL, path),
  copyBrowserArtifactToClipboard: (path) =>
    ipcRenderer.invoke(BROWSER_HOST_COPY_ARTIFACT_CHANNEL, path),
  setBrowserBounds: (input) => ipcRenderer.invoke(BROWSER_HOST_SET_BOUNDS_CHANNEL, input),
  syncBrowserSessions: (projectIds) =>
    ipcRenderer.invoke(BROWSER_HOST_SYNC_SESSIONS_CHANNEL, projectIds),
  recreateBrowserSession: (input) =>
    ipcRenderer.invoke(BROWSER_HOST_RECREATE_SESSION_CHANNEL, input),
  clearBrowserSessionData: (input) =>
    ipcRenderer.invoke(BROWSER_HOST_CLEAR_SESSION_DATA_CHANNEL, input),
  clearBrowserProfileData: (input) =>
    ipcRenderer.invoke(BROWSER_HOST_CLEAR_PROFILE_DATA_CHANNEL, input),
  openBrowserProfileLoginWindow: (input) =>
    ipcRenderer.invoke(BROWSER_HOST_OPEN_PROFILE_LOGIN_WINDOW_CHANNEL, input),
  getBrowserProfileDomains: (input) =>
    ipcRenderer.invoke(BROWSER_HOST_GET_PROFILE_DOMAINS_CHANNEL, input),
  inspectBrowserProfile: (input) => ipcRenderer.invoke(BROWSER_HOST_INSPECT_PROFILE_CHANNEL, input),
  clearBrowserProfileDomain: (input) =>
    ipcRenderer.invoke(BROWSER_HOST_CLEAR_PROFILE_DOMAIN_CHANNEL, input),
  listBrowserImportSources: () => ipcRenderer.invoke(BROWSER_HOST_LIST_IMPORT_SOURCES_CHANNEL),
  cancelBrowserImport: (requestId) =>
    ipcRenderer.invoke("desktop:browser-host:cancel-import", requestId),
  importBrowserCookies: (input) => ipcRenderer.invoke(BROWSER_HOST_IMPORT_COOKIES_CHANNEL, input),
  respondBrowserPermission: (response) =>
    ipcRenderer.invoke(BROWSER_HOST_RESPOND_PERMISSION_CHANNEL, response),
  getBrowserProfilePermissions: (input) =>
    ipcRenderer.invoke(BROWSER_HOST_GET_PROFILE_PERMISSIONS_CHANNEL, input),
  revokeBrowserProfilePermission: (input) =>
    ipcRenderer.invoke(BROWSER_HOST_REVOKE_PROFILE_PERMISSION_CHANNEL, input),
  takeBrowserControl: (input) => ipcRenderer.invoke(BROWSER_HOST_TAKE_CONTROL_CHANNEL, input),
  resumeBrowserAgent: (input) => ipcRenderer.invoke(BROWSER_HOST_RESUME_AGENT_CHANNEL, input),
  assignBrowserTabTask: (input) => ipcRenderer.invoke(BROWSER_HOST_ASSIGN_TAB_TASK_CHANNEL, input),
  retainBrowserTab: (input) => ipcRenderer.invoke(BROWSER_HOST_RETAIN_TAB_CHANNEL, input),
  cleanupAgentBrowserTabs: (input) =>
    ipcRenderer.invoke(BROWSER_HOST_CLEANUP_AGENT_TABS_CHANNEL, input),
  destroyBrowserSession: (input) => ipcRenderer.invoke(BROWSER_HOST_DESTROY_SESSION_CHANNEL, input),
  getRecentlyClosedBrowserTabs: (projectId) =>
    ipcRenderer.invoke(BROWSER_HOST_GET_RECENTLY_CLOSED_CHANNEL, projectId),
  restoreRecentlyClosedBrowserTab: (input) =>
    ipcRenderer.invoke(BROWSER_HOST_RESTORE_RECENTLY_CLOSED_CHANNEL, input),
  onBrowserProfileDataChanged: (listener) => {
    const wrappedListener = (_event: Electron.IpcRendererEvent, profileId: unknown) => {
      if (typeof profileId === "string") listener(profileId);
    };
    ipcRenderer.on(BROWSER_HOST_PROFILE_DATA_CHANGED_CHANNEL, wrappedListener);
    return () => {
      ipcRenderer.removeListener(BROWSER_HOST_PROFILE_DATA_CHANGED_CHANNEL, wrappedListener);
    };
  },
  onBrowserSessionState: (listener) => {
    const wrappedListener = (_event: Electron.IpcRendererEvent, state: unknown) => {
      if (typeof state !== "object" || state === null) return;
      listener(state as Parameters<typeof listener>[0]);
    };

    ipcRenderer.on(BROWSER_HOST_SESSION_STATE_CHANNEL, wrappedListener);
    return () => {
      ipcRenderer.removeListener(BROWSER_HOST_SESSION_STATE_CHANNEL, wrappedListener);
    };
  },
  onUpdateState: (listener) => {
    const wrappedListener = (_event: Electron.IpcRendererEvent, state: unknown) => {
      if (typeof state !== "object" || state === null) return;
      listener(state as Parameters<typeof listener>[0]);
    };

    ipcRenderer.on(UPDATE_STATE_CHANNEL, wrappedListener);
    return () => {
      ipcRenderer.removeListener(UPDATE_STATE_CHANNEL, wrappedListener);
    };
  },

  // Persistence methods
  getPersistedItem: (key: string) => {
    return ipcRenderer.invoke(GET_PERSISTED_ITEM_CHANNEL, key);
  },

  setPersistedItem: (key: string, value: string) => {
    return ipcRenderer.invoke(SET_PERSISTED_ITEM_CHANNEL, key, value);
  },

  removePersistedItem: (key: string) => {
    return ipcRenderer.invoke(REMOVE_PERSISTED_ITEM_CHANNEL, key);
  },

  getTailscaleStatus: () => {
    return ipcRenderer.invoke("get-tailscale-status");
  },
  setTailscaleServeEnabled: (enabled) => ipcRenderer.invoke("set-tailscale-serve-enabled", enabled),
  onAppClosing: (listener) => {
    const wrapped = () => listener();
    ipcRenderer.on(APP_CLOSING_CHANNEL, wrapped);
    return () => {
      ipcRenderer.removeListener(APP_CLOSING_CHANNEL, wrapped);
    };
  },
  notifySettingsFlushDone: () => {
    ipcRenderer.send(APP_SETTINGS_FLUSH_DONE_CHANNEL);
  },
  getConfirmBeforeQuit: () => ipcRenderer.invoke(GET_CONFIRM_BEFORE_QUIT_CHANNEL),
  resetTabsUserData: () => ipcRenderer.invoke(RESET_TABS_USER_DATA_CHANNEL),
  getBackendStartupError: () => ipcRenderer.invoke(GET_BACKEND_STARTUP_ERROR_CHANNEL),
  getDataResetStartupError: () => ipcRenderer.invoke(GET_TABS_DATA_RESET_STARTUP_ERROR_CHANNEL),
  setConfirmBeforeQuit: (value: boolean) =>
    ipcRenderer.invoke(SET_CONFIRM_BEFORE_QUIT_CHANNEL, value),
  getQuitKeyMode: () => ipcRenderer.invoke(GET_QUIT_KEY_MODE_CHANNEL),
  setQuitKeyMode: (value) => ipcRenderer.invoke(SET_QUIT_KEY_MODE_CHANNEL, value),
  onQuitKeyProgress: (listener) => {
    const wrapped = (_event: unknown, payload: { progress: number | null; armed: boolean }) =>
      listener(payload);
    ipcRenderer.on(QUIT_KEY_PROGRESS_CHANNEL, wrapped);
    return () => {
      ipcRenderer.removeListener(QUIT_KEY_PROGRESS_CHANNEL, wrapped);
    };
  },
  onQuitConfirmationRequested: (listener) => {
    const wrapped = () => listener();
    ipcRenderer.on(QUIT_CONFIRMATION_REQUEST_CHANNEL, wrapped);
    return () => {
      ipcRenderer.removeListener(QUIT_CONFIRMATION_REQUEST_CHANNEL, wrapped);
    };
  },
  respondToQuitConfirmation: (choice) => {
    ipcRenderer.send(QUIT_CONFIRMATION_RESPONSE_CHANNEL, choice);
  },
  onAppCleanupDone: (listener) => {
    const wrapped = () => listener();
    ipcRenderer.on(APP_CLEANUP_DONE_CHANNEL, wrapped);
    return () => {
      ipcRenderer.removeListener(APP_CLEANUP_DONE_CHANNEL, wrapped);
    };
  },
  notifyStartupPaint: () => ipcRenderer.send("desktop:startup-painted"),
  notifyWorkspaceReady: () => ipcRenderer.send("desktop:workspace-ready"),
  notifyReadyToExit: () => {
    ipcRenderer.send(APP_READY_TO_EXIT_CHANNEL);
    return Promise.resolve();
  },
  setQuickActionsEnabled: (enabled) => ipcRenderer.invoke("desktop:quick-actions:enabled", enabled),
  syncTourChecklist: (state) => ipcRenderer.invoke("desktop:tour-checklist:sync", state),
  onTourChecklistEvent: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, value: Parameters<typeof listener>[0]) =>
      listener(value);
    ipcRenderer.on("desktop:tour-checklist:event", handler);
    return () => ipcRenderer.removeListener("desktop:tour-checklist:event", handler);
  },
  syncTourMascot: (state) => ipcRenderer.invoke("desktop:tour-mascot:sync", state),
  onTourMascotEvent: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, value: Parameters<typeof listener>[0]) =>
      listener(value);
    ipcRenderer.on("desktop:tour-mascot:event", handler);
    return () => ipcRenderer.removeListener("desktop:tour-mascot:event", handler);
  },
  syncNotificationOverlay: (toasts) => {
    return ipcRenderer.invoke(NOTIFICATION_OVERLAY_SYNC_CHANNEL, toasts);
  },
  onNotificationOverlayAction: (listener) => {
    const handler = (
      _event: Electron.IpcRendererEvent,
      action: { toastId: string; actionId: string },
    ) => {
      if (action && typeof action.toastId === "string" && typeof action.actionId === "string") {
        listener(action);
      }
    };
    ipcRenderer.on(NOTIFICATION_OVERLAY_ACTION_CHANNEL, handler);
    return () => {
      ipcRenderer.removeListener(NOTIFICATION_OVERLAY_ACTION_CHANNEL, handler);
    };
  },
  onNotificationOverlayDismiss: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, dismiss: { toastId: string }) => {
      if (dismiss && typeof dismiss.toastId === "string") {
        listener(dismiss);
      }
    };
    ipcRenderer.on(NOTIFICATION_OVERLAY_DISMISS_CHANNEL, handler);
    return () => {
      ipcRenderer.removeListener(NOTIFICATION_OVERLAY_DISMISS_CHANNEL, handler);
    };
  },
  appleSpeech: {
    getStatus: () => ipcRenderer.invoke(APPLE_SPEECH_STATUS_CHANNEL),
    requestMicrophonePermission: () =>
      ipcRenderer.invoke(APPLE_SPEECH_REQUEST_MIC_PERMISSION_CHANNEL),
    supportedLocales: () => ipcRenderer.invoke(APPLE_SPEECH_AVAILABLE_CHANNEL),
    prepare: (locale, options) =>
      ipcRenderer.invoke(
        APPLE_SPEECH_PREPARE_CHANNEL,
        options?.requestId ? { locale, requestId: options.requestId } : locale,
      ),
    transcribe: (input) => ipcRenderer.invoke(APPLE_SPEECH_TRANSCRIBE_CHANNEL, input),
    cancel: (requestId) => ipcRenderer.invoke(APPLE_SPEECH_CANCEL_CHANNEL, requestId),
  },
} satisfies DesktopBridge);
