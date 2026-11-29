import { agentNotebookAllowed } from "@tabs/shared/extensionNotebook";
import * as FS from "node:fs";
import * as Path from "node:path";
import * as Crypto from "node:crypto";
import { type BrowserWindow, type Session, WebContentsView, session } from "electron";
import { extractTabsext, inspectTabsext } from "@tabs/extension-package";
import {
  TabsExtensionAssignment,
  type DesktopExtensionBoundsInput,
  type DesktopExtensionViewInput,
  type DesktopInstalledExtension,
  type DesktopExtensionCredentialStatus,
  type DesktopExtensionAiTool,
} from "@tabs/contracts";
import * as Schema from "effect/Schema";
import {
  extensionPermissionIncrease,
  extensionProfileForProject,
  isExtensionEnabledForProject,
  validateTabsExtensionManifest,
} from "@tabs/shared/extensions";
import { compareSemverVersions } from "@tabs/shared/semver";
import type { NativeViewStackCoordinator } from "./nativeViewStackCoordinator";
import { ExtensionStorage, type ExtensionStorageOperation } from "./extensionStorage";
import { ExtensionCredentials, type CredentialCryptography } from "./extensionCredentials";
import { extensionNetworkGetText, validateExtensionNetworkUrl } from "./extensionNetwork";
import { runExtensionLogicSpike } from "./extensionLogicSpike";
import { readProtocolFile } from "./protocolFile";

const SCHEME = "tabs-extension";
const EXTENSION_CONTENT_SECURITY_POLICY =
  "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'none'; object-src 'none'; frame-src 'none'; form-action 'none'; base-uri 'none'";
/** Sent on every packaged file, so the policy never depends on a webRequest hook. */
const EXTENSION_RESPONSE_HEADERS: HeadersInit = {
  "Content-Security-Policy": EXTENSION_CONTENT_SECURITY_POLICY,
  "X-Content-Type-Options": "nosniff",
  "Cross-Origin-Opener-Policy": "same-origin",
  // Development reloads must see new assets; packaged files are tiny and local.
  "Cache-Control": "no-store",
};
const EXTENSION_VIEW_ERROR_CHANNEL = "desktop:extension:view-error";
const MAX_FILES = 1_000;
const MAX_TOTAL_BYTES = 50 * 1024 * 1024;
const PROFILE_ID = /^[a-z][a-z0-9-]{0,62}$/;
const MAX_PARTITIONS = 1_024;

class SupersededActivationError extends Error {}

interface StoredExtension extends DesktopInstalledExtension {
  readonly directory: string;
  readonly dataInventoryVersion?: 1;
  readonly usedPartitions?: ReadonlyArray<string>;
  readonly pendingRollback?: {
    readonly manifest: DesktopInstalledExtension["manifest"];
    readonly assignment: TabsExtensionAssignment;
    readonly digest: string;
    readonly directory: string;
  };
}

interface RetainedProfiles {
  readonly id: string;
  readonly source: DesktopInstalledExtension["source"];
  readonly registryOrigin?: string;
  readonly profiles: DesktopInstalledExtension["profiles"];
  readonly dataInventoryVersion?: 1;
  readonly usedPartitions?: ReadonlyArray<string>;
}

interface ActiveView {
  readonly key: string;
  readonly view: WebContentsView;
  readonly projectId: string;
  readonly extensionId: string;
  readonly toolId: string;
  readonly profileId: string;
  readonly activationId: string;
  isCommitted: boolean;
}

/** Registry origin is part of storage and Chromium partition identity. */
export function extensionDataIdentity(
  extensionId: string,
  registryOrigin?: string,
  source?: DesktopInstalledExtension["source"],
): string {
  if (!registryOrigin) {
    return source === "local-package" ? `local-package-${extensionId}` : extensionId;
  }
  const originHash = Crypto.createHash("sha256").update(registryOrigin).digest("hex");
  return `exchange-${originHash}-${extensionId}`;
}

function retainedProfilesIdentity(
  id: string,
  source: DesktopInstalledExtension["source"],
  registryOrigin?: string,
): string {
  return JSON.stringify([id, source, registryOrigin ?? null]);
}

export function extensionSessionPartition(
  extensionId: string,
  profileId: string,
  scope: "shared" | "project" | undefined,
  projectId: string,
  registryOrigin?: string,
  source?: DesktopInstalledExtension["source"],
): string {
  const projectSuffix =
    scope === "project" ? `:${Crypto.createHash("sha256").update(projectId).digest("hex")}` : "";
  return `persist:tabs-extension:${extensionDataIdentity(extensionId, registryOrigin, source)}:${profileId}${projectSuffix}`;
}

export function extensionAiToolName(
  extensionId: string,
  commandId: string,
  registryOrigin?: string,
  source?: DesktopInstalledExtension["source"],
): string {
  const identity = extensionDataIdentity(extensionId, registryOrigin, source);
  const hash = Crypto.createHash("sha256").update(identity).digest("hex").slice(0, 16);
  return `tabs_ext_${hash}_${commandId}`;
}

function inspectDirectory(root: string): void {
  let count = 0;
  let bytes = 0;
  const visit = (directory: string, depth: number): void => {
    if (depth > 16) throw new Error("Extension directory is too deeply nested.");
    for (const entry of FS.readdirSync(directory, { withFileTypes: true })) {
      count++;
      if (count > MAX_FILES) throw new Error("Extension has too many files or directories.");
      const path = Path.join(directory, entry.name);
      const stat = FS.lstatSync(path);
      if (stat.isSymbolicLink() || (!stat.isFile() && !stat.isDirectory())) {
        throw new Error("Extension directories may contain only regular files and directories.");
      }
      if (stat.isDirectory()) {
        visit(path, depth + 1);
      } else {
        bytes += stat.size;
        if (count > MAX_FILES || bytes > MAX_TOTAL_BYTES) {
          throw new Error("Extension exceeds the development size limit.");
        }
      }
    }
  };
  visit(root, 0);
}

export class ExtensionViewManager {
  private readonly installed = new Map<string, StoredExtension>();
  private readonly deleting = new Set<string>();
  private deletionEpoch = 0;
  private readonly configuredSessions = new Set<string>();
  private readonly networkRequests = new Set<{
    readonly extensionId: string;
    readonly controller: AbortController;
  }>();
  private readonly logicRequests = new Set<{
    readonly extensionId: string;
    readonly controller: AbortController;
    readonly origin: "view" | "agent" | "palette";
  }>();
  private active: ActiveView | null = null;
  private activationSequence = 0;
  private loadingActivation: {
    readonly key: string;
    readonly activationId: string;
    readonly controller: AbortController;
    readonly promise: Promise<void>;
  } | null = null;
  private readonly storage: ExtensionStorage;
  private readonly credentials: ExtensionCredentials | null;

  constructor(
    private readonly getWindow: () => BrowserWindow | null,
    private readonly coordinator: NativeViewStackCoordinator,
    private readonly statePath: string,
    private readonly tabsVersion: string,
    private readonly allowDevelopment: boolean,
    cryptography?: CredentialCryptography,
    private readonly networkGetText: typeof extensionNetworkGetText = extensionNetworkGetText,
    private readonly logicRun: typeof runExtensionLogicSpike = runExtensionLogicSpike,
    loadOnStartup = true,
  ) {
    this.storage = new ExtensionStorage(Path.join(Path.dirname(statePath), "extension-storage"));
    this.credentials = cryptography
      ? new ExtensionCredentials(
          Path.join(Path.dirname(statePath), "extension-credentials"),
          cryptography,
        )
      : null;
    if (loadOnStartup) this.load();
  }

  invokeStorage(sender: Electron.WebContents, operation: ExtensionStorageOperation): unknown {
    const active = this.active;
    if (!active || active.view.webContents !== sender || sender.isDestroyed()) {
      throw new Error("Extension view is no longer active.");
    }
    const installed = this.requireInstalled(active.extensionId);
    this.assertNotDeleting(installed.id);
    if (installed.revoked) throw new Error("This extension version has been revoked.");
    if (this.isDisabled(installed)) throw new Error("This extension is disabled.");
    if (!installed.manifest.capabilities?.includes("profile-storage")) {
      throw new Error("Extension did not request profile storage.");
    }
    if (
      !isExtensionEnabledForProject(installed.assignment, active.projectId) ||
      !installed.assignment.storageGrantedProjectIds?.includes(active.projectId) ||
      extensionProfileForProject(installed.assignment, active.projectId) !== active.profileId
    ) {
      throw new Error("Profile storage permission is not granted for this project.");
    }
    const profile = this.requireProfile(installed, active.profileId);
    return this.storage.invoke(
      {
        extensionId: extensionDataIdentity(
          active.extensionId,
          installed.registryOrigin,
          installed.source,
        ),
        profileId: active.profileId,
        ...(profile.scope === "project" ? { projectId: active.projectId } : {}),
      },
      operation,
      { allowLegacy: installed.dataInventoryVersion !== 1 },
    );
  }

  async invokeWorkspaceRead(
    sender: Electron.WebContents,
    relativePath: string,
    read: (projectId: string, relativePath: string) => Promise<string>,
  ): Promise<string> {
    const active = this.active;
    if (!active || active.view.webContents !== sender || sender.isDestroyed()) {
      throw new Error("Extension view is no longer active.");
    }
    if (typeof relativePath !== "string" || !relativePath || relativePath.length > 240) {
      throw new Error("Invalid workspace path.");
    }
    const authorize = () => {
      const installed = this.requireInstalled(active.extensionId);
      this.assertNotDeleting(installed.id);
      if (installed.revoked || this.isDisabled(installed))
        throw new Error("Extension is unavailable.");
      if (!installed.manifest.capabilities?.includes("workspace-read")) {
        throw new Error("Extension did not request workspace read access.");
      }
      if (
        !isExtensionEnabledForProject(installed.assignment, active.projectId) ||
        !installed.assignment.workspaceReadGrantedProjectIds?.includes(active.projectId) ||
        extensionProfileForProject(installed.assignment, active.projectId) !== active.profileId
      ) {
        throw new Error("Workspace read access is not granted for this project.");
      }
    };
    authorize();
    const contents = await read(active.projectId, relativePath);
    if (this.active !== active || sender.isDestroyed()) {
      throw new Error("Extension view changed during workspace read.");
    }
    authorize();
    return contents;
  }

  async invokeGitStatus(
    sender: Electron.WebContents,
    read: (projectId: string) => Promise<{ readonly branch: string; readonly dirty: boolean }>,
  ): Promise<{ readonly branch: string; readonly dirty: boolean }> {
    const active = this.active;
    if (!active || active.view.webContents !== sender || sender.isDestroyed()) {
      throw new Error("Extension view is no longer active.");
    }
    const authorize = () => {
      const installed = this.requireInstalled(active.extensionId);
      this.assertNotDeleting(installed.id);
      if (
        installed.revoked ||
        this.isDisabled(installed) ||
        !installed.manifest.capabilities?.includes("git-status") ||
        !isExtensionEnabledForProject(installed.assignment, active.projectId) ||
        !installed.assignment.gitStatusGrantedProjectIds?.includes(active.projectId) ||
        extensionProfileForProject(installed.assignment, active.projectId) !== active.profileId
      ) {
        throw new Error("Git status access is not granted for this project.");
      }
    };
    authorize();
    const status = await read(active.projectId);
    if (this.active !== active || sender.isDestroyed()) {
      throw new Error("Extension view changed during Git status request.");
    }
    authorize();
    return status;
  }

  /**
   * Notebook bridge calls. The project is always the active view's project and
   * is never taken from the extension; `call` receives it after authorization.
   */
  async invokeAgentNotebook<T>(
    sender: Electron.WebContents,
    call: (projectId: string) => Promise<T>,
  ): Promise<T> {
    const active = this.active;
    if (!active || active.view.webContents !== sender || sender.isDestroyed()) {
      throw new Error("Extension view is no longer active.");
    }
    const authorize = () => {
      const installed = this.requireInstalled(active.extensionId);
      this.assertNotDeleting(installed.id);
      if (
        installed.revoked ||
        this.isDisabled(installed) ||
        !installed.manifest.capabilities?.includes("agent-notebook") ||
        !isExtensionEnabledForProject(installed.assignment, active.projectId) ||
        !agentNotebookAllowed(installed.id, installed.assignment, active.projectId) ||
        extensionProfileForProject(installed.assignment, active.projectId) !== active.profileId
      ) {
        throw new Error("Agent notebook access is not granted for this project.");
      }
    };
    authorize();
    const result = await call(active.projectId);
    if (this.active !== active || sender.isDestroyed()) {
      throw new Error("Extension view changed during the notebook request.");
    }
    authorize();
    return result;
  }

  async invokeNetworkGetText(
    sender: Electron.WebContents,
    rawUrl: string,
    useProfileCredential = false,
  ): Promise<string> {
    const active = this.active;
    if (!active || active.view.webContents !== sender || sender.isDestroyed()) {
      throw new Error("Extension view is no longer active.");
    }
    const authorize = () => {
      const installed = this.requireInstalled(active.extensionId);
      this.assertNotDeleting(installed.id);
      if (
        installed.revoked ||
        this.isDisabled(installed) ||
        !installed.manifest.capabilities?.includes("network") ||
        !isExtensionEnabledForProject(installed.assignment, active.projectId) ||
        !installed.assignment.networkGrantedProjectIds?.includes(active.projectId) ||
        extensionProfileForProject(installed.assignment, active.projectId) !== active.profileId
      ) {
        throw new Error("Network access is not granted for this project.");
      }
      if (
        useProfileCredential &&
        (!installed.manifest.capabilities?.includes("credentials") ||
          !installed.assignment.credentialGrantedProjectIds?.includes(active.projectId))
      ) {
        throw new Error("Credential access is not granted for this project.");
      }
      return installed;
    };
    const installed = authorize();
    const hosts = installed.manifest.networkHosts ?? [];
    const host = validateExtensionNetworkUrl(rawUrl, hosts).hostname;
    const profile = this.requireProfile(installed, active.profileId);
    const bearerToken = useProfileCredential
      ? this.requireCredentials().get({
          extensionId: extensionDataIdentity(
            installed.id,
            installed.registryOrigin,
            installed.source,
          ),
          profileId: active.profileId,
          ...(profile.scope === "project" ? { projectId: active.projectId } : {}),
          host,
        })
      : null;
    if (useProfileCredential && !bearerToken)
      throw new Error("No credential is saved for this profile and host.");
    const controller = new AbortController();
    const request = { extensionId: installed.id, controller };
    this.networkRequests.add(request);
    let result: string;
    try {
      result = await this.networkGetText(
        rawUrl,
        hosts,
        bearerToken ?? undefined,
        undefined,
        controller.signal,
      );
    } finally {
      this.networkRequests.delete(request);
    }
    if (this.active !== active || sender.isDestroyed())
      throw new Error("Extension view changed during network request.");
    authorize();
    return result;
  }

  async invokeLogic(
    sender: Electron.WebContents,
    commandId: string,
    input: unknown,
  ): Promise<unknown> {
    const active = this.active;
    if (!active || active.view.webContents !== sender || sender.isDestroyed()) {
      throw new Error("Extension view is no longer active.");
    }
    if (typeof commandId !== "string" || !/^[a-z][a-z0-9-]{1,62}$/.test(commandId)) {
      throw new Error("Invalid extension command ID.");
    }
    const authorize = () => {
      const installed = this.requireInstalled(active.extensionId);
      this.assertNotDeleting(installed.id);
      if (
        installed.revoked ||
        this.isDisabled(installed) ||
        !isExtensionEnabledForProject(installed.assignment, active.projectId) ||
        extensionProfileForProject(installed.assignment, active.projectId) !== active.profileId ||
        !installed.manifest.logic?.entry ||
        !installed.manifest.contributes.commands?.some((command) => command.id === commandId)
      ) {
        throw new Error("Extension command is unavailable for this project.");
      }
      return installed;
    };
    const installed = authorize();
    return this.runLogicCommand(
      installed,
      commandId,
      input,
      () => {
        if (this.active !== active || sender.isDestroyed()) {
          throw new Error("Extension view changed during command.");
        }
        return authorize();
      },
      "view",
    );
  }

  /**
   * Run the pure logic command a Command Palette entry names, for the user, in
   * the given project. Same checks as a call from the extension's own view
   * (enabled for the project, not revoked or paused, command declared), same
   * disposable runtime, no extra capability, and `{}` as the only input.
   */
  async runPaletteCommand(input: {
    readonly projectId: string;
    readonly extensionId: string;
    readonly paletteCommandId: string;
  }): Promise<unknown> {
    if (
      typeof input.paletteCommandId !== "string" ||
      !/^[a-z][a-z0-9-]{1,62}$/.test(input.paletteCommandId)
    ) {
      throw new Error("Invalid palette command ID.");
    }
    const authorize = () => {
      const installed = this.requireInstalled(input.extensionId);
      this.assertNotDeleting(installed.id);
      const entry = installed.manifest.contributes.paletteCommands?.find(
        (candidate) => candidate.id === input.paletteCommandId,
      );
      const commandId = entry?.command;
      if (
        installed.revoked ||
        this.isDisabled(installed) ||
        this.compatibilityError(installed) ||
        !isExtensionEnabledForProject(installed.assignment, input.projectId) ||
        !installed.manifest.logic?.entry ||
        !commandId ||
        !installed.manifest.contributes.commands?.some((command) => command.id === commandId)
      ) {
        throw new Error("This command is not available in this project.");
      }
      return { installed, commandId };
    };
    const { installed, commandId } = authorize();
    return this.runLogicCommand(installed, commandId, {}, () => authorize().installed, "palette");
  }

  listAiToolsForProject(projectId: string): DesktopExtensionAiTool[] {
    const tools: DesktopExtensionAiTool[] = [];
    for (const installed of this.installed.values()) {
      if (
        this.isDisabled(installed) ||
        installed.revoked ||
        this.deleting.has(installed.id) ||
        !installed.manifest.capabilities?.includes("ai-tools") ||
        !isExtensionEnabledForProject(installed.assignment, projectId) ||
        !installed.assignment.aiToolGrantedProjectIds?.includes(projectId) ||
        !this.profileExists(installed, extensionProfileForProject(installed.assignment, projectId))
      )
        continue;
      for (const command of installed.manifest.contributes.commands ?? []) {
        if (command.aiCallable !== true) continue;
        tools.push({
          name: extensionAiToolName(
            installed.id,
            command.id,
            installed.registryOrigin,
            installed.source,
          ),
          extensionId: installed.id,
          commandId: command.id,
          description: `${installed.manifest.displayName}: ${command.description}`,
        });
      }
    }
    return tools;
  }

  async invokeAiTool(projectId: string, toolName: string, input: unknown): Promise<unknown> {
    const tool = this.listAiToolsForProject(projectId).find((entry) => entry.name === toolName);
    if (!tool) throw new Error("Extension AI tool is unavailable for this project.");
    const installed = this.requireInstalled(tool.extensionId);
    const profileId = extensionProfileForProject(installed.assignment, projectId);
    return this.runLogicCommand(
      installed,
      tool.commandId,
      input,
      () => {
        const current = this.requireInstalled(tool.extensionId);
        if (
          extensionProfileForProject(current.assignment, projectId) !== profileId ||
          !this.listAiToolsForProject(projectId).some((entry) => entry.name === toolName)
        ) {
          throw new Error("Extension AI tool permission or profile changed during command.");
        }
        return current;
      },
      "agent",
    );
  }

  private async runLogicCommand(
    installed: StoredExtension,
    commandId: string,
    input: unknown,
    reauthorize: () => StoredExtension,
    origin: "view" | "agent" | "palette",
  ): Promise<unknown> {
    if (
      this.logicRequests.size >= 4 ||
      [...this.logicRequests].filter((request) => request.extensionId === installed.id).length >= 2
    ) {
      throw new Error("Too many extension commands are running.");
    }
    const entry = installed.manifest.logic!.entry;
    const file = this.resolveAsset(installed.directory, entry);
    if (FS.statSync(file).size > 256 * 1024) {
      throw new Error("Extension logic exceeds its size limit.");
    }
    const source = FS.readFileSync(file, "utf8");
    const controller = new AbortController();
    const request = { extensionId: installed.id, controller, origin };
    this.logicRequests.add(request);
    try {
      const result = await this.logicRun(
        source,
        { commandId, input },
        { signal: controller.signal },
      );
      const current = reauthorize();
      if (
        current.directory !== installed.directory ||
        current.manifest.version !== installed.manifest.version ||
        current.digest !== installed.digest
      ) {
        throw new Error("Extension package changed during command.");
      }
      return result;
    } finally {
      this.logicRequests.delete(request);
    }
  }

  listCredentialStatuses(extensionId: string): ReadonlyArray<DesktopExtensionCredentialStatus> {
    const installed = this.requireInstalled(extensionId);
    return this.requireCredentials()
      .list(extensionDataIdentity(installed.id, installed.registryOrigin, installed.source))
      .map(({ profileId, projectId, host }) =>
        projectId === undefined ? { profileId, host } : { profileId, projectId, host },
      );
  }

  setProfileCredential(
    extensionId: string,
    profileId: string,
    host: string,
    value: string | null,
    projectId?: string,
  ): void {
    const installed = this.requireInstalled(extensionId);
    this.assertNotDeleting(extensionId);
    if (value !== null) {
      if (installed.revoked) throw new Error("Revoked extensions cannot receive credentials.");
      if (
        !installed.manifest.capabilities?.includes("credentials") ||
        !installed.manifest.networkHosts?.includes(host)
      ) {
        throw new Error("Extension did not request credentials for this host.");
      }
    }
    if (value !== null) {
      const profile = this.requireProfile(installed, profileId);
      if ((profile.scope === "project") !== (projectId !== undefined)) {
        throw new Error("Credential scope does not match the selected profile.");
      }
    }
    const identity = {
      extensionId: extensionDataIdentity(installed.id, installed.registryOrigin, installed.source),
      profileId,
      ...(projectId ? { projectId } : {}),
      host,
    };
    if (value === null) this.requireCredentials().delete(identity);
    else this.requireCredentials().set(identity, value);
    if (this.active?.extensionId === extensionId) this.hide();
  }

  private requireCredentials(): ExtensionCredentials {
    if (!this.credentials) throw new Error("Extension credential storage is unavailable.");
    return this.credentials;
  }

  list(): DesktopInstalledExtension[] {
    return [...this.installed.values()].map((entry) => this.publicEntry(entry));
  }

  reloadDevelopment(id: string): DesktopInstalledExtension {
    const installed = this.requireInstalled(id);
    if (installed.source !== "development")
      throw new Error("Only development extensions can be reloaded.");
    const manifest = validateTabsExtensionManifest(
      JSON.parse(FS.readFileSync(Path.join(installed.directory, "tabs-extension.json"), "utf8")),
      this.tabsVersion,
    );
    if (!manifest.ok || JSON.stringify(manifest.manifest) !== JSON.stringify(installed.manifest))
      throw new Error(
        "Manifest changed. Re-import the folder and review its identity and permissions.",
      );
    return this.installDevelopment(installed.directory);
  }

  installDevelopment(directory: string): DesktopInstalledExtension {
    if (!this.allowDevelopment)
      throw new Error("Development extensions are disabled in this build.");
    if (!Path.isAbsolute(directory)) throw new Error("Select an absolute extension directory.");
    const root = FS.realpathSync(directory);
    if (!FS.statSync(root).isDirectory()) throw new Error("Extension source is not a directory.");
    inspectDirectory(root);
    const manifestPath = Path.join(root, "tabs-extension.json");
    const raw = FS.readFileSync(manifestPath);
    if (raw.byteLength > 64 * 1024) throw new Error("Extension manifest is too large.");
    const parsed = validateTabsExtensionManifest(
      JSON.parse(raw.toString("utf8")),
      this.tabsVersion,
    );
    if (!parsed.ok) throw new Error(parsed.errors.join("\n"));
    this.assertNotDeleting(parsed.id);
    for (const tool of parsed.manifest.contributes.tools) {
      this.resolveAsset(root, tool.entry);
      if (tool.icon) this.resolveAsset(root, tool.icon);
    }
    if (parsed.manifest.logic) this.resolveAsset(root, parsed.manifest.logic.entry);
    const previous = this.installed.get(parsed.id);
    if (previous && previous.source !== "development") {
      throw new Error("Uninstall the existing extension before changing its source.");
    }
    const retained = this.readRetainedRecord(parsed.id, "development");
    const assignment: TabsExtensionAssignment = previous?.assignment ?? {
      extensionId: parsed.id,
      enabledGlobally: false,
      enabledProjectIds: [],
      disabledProjectIds: [],
      defaultProfileId: "default",
      profileIdByProjectId: {},
    };
    const permissionIncrease = extensionPermissionIncrease(parsed.manifest, previous?.manifest);
    const addedNetworkHosts = permissionIncrease.addedNetworkHosts.length > 0;
    const safeAssignment = {
      ...assignment,
      ...(parsed.manifest.capabilities?.includes("profile-storage") &&
      !previous?.manifest.capabilities?.includes("profile-storage")
        ? { storageGrantedProjectIds: [] }
        : {}),
      ...(parsed.manifest.capabilities?.includes("workspace-read") &&
      !previous?.manifest.capabilities?.includes("workspace-read")
        ? { workspaceReadGrantedProjectIds: [] }
        : {}),
      ...(parsed.manifest.capabilities?.includes("git-status") &&
      !previous?.manifest.capabilities?.includes("git-status")
        ? { gitStatusGrantedProjectIds: [] }
        : {}),
      ...(parsed.manifest.capabilities?.includes("agent-notebook") &&
      !previous?.manifest.capabilities?.includes("agent-notebook")
        ? { agentNotebookGrantedProjectIds: [] }
        : {}),
      ...(parsed.manifest.capabilities?.includes("network") &&
      (!previous?.manifest.capabilities?.includes("network") || addedNetworkHosts)
        ? { networkGrantedProjectIds: [] }
        : {}),
      ...(parsed.manifest.capabilities?.includes("credentials") &&
      (!previous?.manifest.capabilities?.includes("credentials") || addedNetworkHosts)
        ? { credentialGrantedProjectIds: [] }
        : {}),
      ...(parsed.manifest.capabilities?.includes("ai-tools") &&
      permissionIncrease.addedAiTools.length > 0
        ? { aiToolGrantedProjectIds: [] }
        : {}),
    };
    const next: StoredExtension = {
      id: parsed.id,
      manifest: parsed.manifest,
      assignment: safeAssignment,
      profiles: previous?.profiles ?? retained?.profiles ?? [{ id: "default", label: "Default" }],
      ...(previous?.disabled ? { disabled: true } : {}),
      ...this.dataInventoryFields(previous, retained),
      source: "development",
      directory: root,
    };
    this.installed.set(parsed.id, next);
    if (this.active?.extensionId === parsed.id) this.hide();
    this.save();
    return this.publicEntry(next);
  }

  async installLocalPackage(archive: string): Promise<DesktopInstalledExtension> {
    const deletionEpoch = this.deletionEpoch;
    if (this.deleting.size) throw new Error("Extension data deletion is in progress.");
    if (!this.allowDevelopment)
      throw new Error("Local extension packages are disabled in this build.");
    if (!Path.isAbsolute(archive) || !archive.endsWith(".tabsext")) {
      throw new Error("Select an absolute .tabsext archive.");
    }
    const inspected = await inspectTabsext(archive, this.tabsVersion);
    this.assertInstallEpoch(inspected.id, deletionEpoch);
    const packagesRoot = Path.join(Path.dirname(this.statePath), "extension-packages");
    const directory = Path.join(packagesRoot, inspected.id, inspected.digest);
    const previous = this.installed.get(inspected.id);
    if (previous && previous.source !== "local-package") {
      throw new Error("Uninstall the existing extension before changing its source.");
    }
    if (previous && previous.digest !== inspected.digest) {
      if (previous.pendingRollback) {
        throw new Error("Activate or roll back the pending local-package update first.");
      }
      if (compareSemverVersions(inspected.manifest.version, previous.manifest.version) <= 0) {
        throw new Error("A changed local package must increase its version.");
      }
      if ((inspected.manifest.storage?.version ?? 1) < (previous.manifest.storage?.version ?? 1)) {
        throw new Error("Local package update cannot downgrade the extension storage schema.");
      }
    }
    const retained = this.readRetainedRecord(inspected.id, "local-package");
    if (FS.existsSync(directory)) {
      if (previous?.source === "local-package" && previous.digest === inspected.digest) {
        return this.publicEntry(previous);
      }
      throw new Error("This package digest has already been extracted; remove it before retrying.");
    }
    await extractTabsext({
      archive,
      destination: directory,
      expectedDigest: inspected.digest,
      tabsVersion: this.tabsVersion,
    });
    this.assertInstallEpoch(inspected.id, deletionEpoch, directory);
    const assignment = previous?.assignment ?? {
      extensionId: inspected.id,
      enabledGlobally: false,
      enabledProjectIds: [],
      disabledProjectIds: [],
      defaultProfileId: "default",
      profileIdByProjectId: {},
    };
    const permissionIncrease = extensionPermissionIncrease(inspected.manifest, previous?.manifest);
    const addedNetworkHosts = permissionIncrease.addedNetworkHosts.length > 0;
    const next: StoredExtension = {
      id: inspected.id,
      manifest: inspected.manifest,
      assignment: {
        ...assignment,
        ...(inspected.manifest.capabilities?.includes("profile-storage") &&
        !previous?.manifest.capabilities?.includes("profile-storage")
          ? { storageGrantedProjectIds: [] }
          : {}),
        ...(inspected.manifest.capabilities?.includes("workspace-read") &&
        !previous?.manifest.capabilities?.includes("workspace-read")
          ? { workspaceReadGrantedProjectIds: [] }
          : {}),
        ...(inspected.manifest.capabilities?.includes("git-status") &&
        !previous?.manifest.capabilities?.includes("git-status")
          ? { gitStatusGrantedProjectIds: [] }
          : {}),
        ...(inspected.manifest.capabilities?.includes("agent-notebook") &&
        !previous?.manifest.capabilities?.includes("agent-notebook")
          ? { agentNotebookGrantedProjectIds: [] }
          : {}),
        ...(inspected.manifest.capabilities?.includes("network") &&
        (!previous?.manifest.capabilities?.includes("network") || addedNetworkHosts)
          ? { networkGrantedProjectIds: [] }
          : {}),
        ...(inspected.manifest.capabilities?.includes("credentials") &&
        (!previous?.manifest.capabilities?.includes("credentials") || addedNetworkHosts)
          ? { credentialGrantedProjectIds: [] }
          : {}),
        ...(inspected.manifest.capabilities?.includes("ai-tools") &&
        permissionIncrease.addedAiTools.length > 0
          ? { aiToolGrantedProjectIds: [] }
          : {}),
      },
      profiles: previous?.profiles ?? retained?.profiles ?? [{ id: "default", label: "Default" }],
      ...(previous?.disabled ? { disabled: true } : {}),
      ...this.dataInventoryFields(previous, retained),
      source: "local-package",
      digest: inspected.digest,
      directory,
      ...(previous?.digest && previous.digest !== inspected.digest
        ? {
            pendingRollback: {
              manifest: previous.manifest,
              assignment: previous.assignment,
              digest: previous.digest,
              directory: previous.directory,
            },
          }
        : {}),
    };
    if (this.active?.extensionId === inspected.id) this.hide();
    this.installed.set(inspected.id, next);
    try {
      this.save();
    } catch (error) {
      if (previous) this.installed.set(inspected.id, previous);
      else this.installed.delete(inspected.id);
      this.removeFailedExtraction(directory);
      throw error;
    }
    return this.publicEntry(next);
  }

  /** Caller must first resolve and download this exact digest through trusted TUF metadata. */
  async installVerifiedExchangePackage(
    archive: string,
    registryOrigin: string,
    expectedDigest: string,
    options: { readonly silent?: boolean } = {},
  ): Promise<DesktopInstalledExtension> {
    const deletionEpoch = this.deletionEpoch;
    if (this.deleting.size) throw new Error("Extension data deletion is in progress.");
    const origin = new URL(registryOrigin);
    if (origin.origin !== registryOrigin || origin.protocol !== "https:") {
      throw new Error("Invalid trusted Exchange origin.");
    }
    if (!/^[a-f0-9]{64}$/.test(expectedDigest)) {
      throw new Error("Invalid signed package digest.");
    }
    const inspected = await inspectTabsext(archive, this.tabsVersion);
    this.assertInstallEpoch(inspected.id, deletionEpoch);
    if (options.silent && !this.canApplySilentUpdate(inspected.id)) {
      throw new Error("Extension is not at a safe update boundary.");
    }
    if (inspected.digest !== expectedDigest) {
      throw new Error("Package digest differs from signed metadata.");
    }
    const previous = this.installed.get(inspected.id);
    if (previous && previous.source !== "exchange") {
      throw new Error("Uninstall the existing extension before changing its source.");
    }
    if (previous?.registryOrigin && previous.registryOrigin !== registryOrigin) {
      throw new Error("A same-named extension from another registry is already installed.");
    }
    if (previous && !previous.digest) throw new Error("Installed Exchange package lacks a digest.");
    if (previous) {
      const comparison = compareSemverVersions(
        inspected.manifest.version,
        previous.manifest.version,
      );
      if (comparison < 0) throw new Error("Exchange cannot downgrade an installed extension.");
      if (comparison === 0 && previous.digest !== expectedDigest) {
        throw new Error("An installed Exchange version cannot change its package digest.");
      }
      if (previous.pendingRollback && comparison > 0) {
        throw new Error(
          "Activate or roll back the pending Exchange update before installing another.",
        );
      }
      if ((inspected.manifest.storage?.version ?? 1) < (previous.manifest.storage?.version ?? 1)) {
        throw new Error("Exchange update cannot downgrade the extension storage schema.");
      }
      if (
        options.silent &&
        (inspected.manifest.storage?.version ?? 1) > (previous.manifest.storage?.version ?? 1)
      ) {
        throw new Error("Silent updates cannot migrate profile storage.");
      }
    }
    const retained = this.readRetainedRecord(inspected.id, "exchange", registryOrigin);
    const packagesRoot = Path.join(Path.dirname(this.statePath), "extension-packages");
    const directory = Path.join(packagesRoot, inspected.id, inspected.digest);
    if (FS.existsSync(directory)) {
      if (
        previous?.source === "exchange" &&
        previous.digest === inspected.digest &&
        previous.registryOrigin === registryOrigin
      ) {
        if (previous.revoked) throw new Error("This extension version has been revoked.");
        return this.publicEntry(previous);
      }
      throw new Error("This package digest was already extracted; remove it before retrying.");
    }
    await extractTabsext({
      archive,
      destination: directory,
      expectedDigest,
      tabsVersion: this.tabsVersion,
    });
    this.assertInstallEpoch(inspected.id, deletionEpoch, directory);
    if (options.silent && !this.canApplySilentUpdate(inspected.id)) {
      FS.rmSync(directory, { recursive: true, force: true });
      throw new Error("Extension became active during update preparation.");
    }
    const increase = extensionPermissionIncrease(inspected.manifest, previous?.manifest);
    const increased =
      previous?.revoked ||
      increase.addedCapabilities.length > 0 ||
      increase.addedNetworkHosts.length > 0 ||
      increase.addedAiTools.length > 0;
    if (options.silent && increased) {
      FS.rmSync(directory, { recursive: true, force: true });
      throw new Error("Silent updates cannot add permissions, network hosts, or AI tools.");
    }
    const assignment: TabsExtensionAssignment = previous?.assignment ?? {
      extensionId: inspected.id,
      enabledGlobally: false,
      enabledProjectIds: [],
      disabledProjectIds: [],
      defaultProfileId: "default",
      profileIdByProjectId: {},
    };
    const next: StoredExtension = {
      id: inspected.id,
      manifest: inspected.manifest,
      assignment: increased
        ? {
            ...assignment,
            enabledGlobally: false,
            enabledProjectIds: [],
            storageGrantedProjectIds: [],
            workspaceReadGrantedProjectIds: [],
            gitStatusGrantedProjectIds: [],
            networkGrantedProjectIds: [],
            credentialGrantedProjectIds: [],
            aiToolGrantedProjectIds: [],
            agentNotebookGrantedProjectIds: [],
          }
        : assignment,
      profiles: previous?.profiles ?? retained?.profiles ?? [{ id: "default", label: "Default" }],
      ...(previous?.disabled ? { disabled: true } : {}),
      ...(previous?.updatesPinned ? { updatesPinned: true } : {}),
      ...this.dataInventoryFields(previous, retained),
      source: "exchange",
      digest: expectedDigest,
      registryOrigin,
      directory,
      ...(previous && !previous.revoked && previous.digest && previous.digest !== expectedDigest
        ? {
            pendingRollback: {
              manifest: previous.manifest,
              assignment: previous.assignment,
              digest: previous.digest,
              directory: previous.directory,
            },
          }
        : {}),
    };
    if (!options.silent && this.active?.extensionId === inspected.id) this.hide();
    this.installed.set(inspected.id, next);
    try {
      this.save();
    } catch (error) {
      if (previous) this.installed.set(inspected.id, previous);
      else this.installed.delete(inspected.id);
      this.removeFailedExtraction(directory);
      throw error;
    }
    return this.publicEntry(next);
  }

  canApplySilentUpdate(extensionId: string): boolean {
    const current = this.installed.get(extensionId);
    return Boolean(
      current?.source === "exchange" &&
      !this.isDisabled(current) &&
      !current.revoked &&
      !current.updatesPinned &&
      !current.pendingRollback &&
      !this.deleting.has(extensionId) &&
      ![...this.logicRequests].some((request) => request.extensionId === extensionId) &&
      this.active?.extensionId !== extensionId &&
      (current.assignment.enabledGlobally || current.assignment.enabledProjectIds.length > 0),
    );
  }

  /** Only call after a fresh, signed registry check for this exact installed digest. */
  revokeIfCurrent(extensionId: string, registryOrigin: string, digest: string): boolean {
    const current = this.installed.get(extensionId);
    if (
      !current ||
      current.source !== "exchange" ||
      current.registryOrigin !== registryOrigin ||
      current.digest !== digest ||
      current.revoked
    ) {
      return false;
    }
    const next: StoredExtension = { ...current, revoked: true };
    this.installed.set(extensionId, next);
    this.abortLogicRequests(extensionId);
    if (this.active?.extensionId === extensionId) this.hide();
    this.save();
    return true;
  }

  /** Uninstall executable code and assignments; retain profiles and their data. */
  uninstall(extensionId: string): void {
    this.assertNotDeleting(extensionId);
    this.uninstallInternal(extensionId, true);
  }

  /** Explicit deletion is unavailable for older installs with unenumerated legacy data. */
  async uninstallAndDeleteData(extensionId: string): Promise<void> {
    const current = this.requireInstalled(extensionId);
    this.assertNotDeleting(extensionId);
    if (!this.canDeleteData(current)) {
      throw new Error(
        "Data deletion is unavailable because this installation has incomplete or legacy storage inventory.",
      );
    }
    this.assertSafeUninstallPackage(current);
    const retainedPath = this.retainedProfilesPath(
      current.id,
      current.source,
      current.registryOrigin,
    );
    let retainedExists = false;
    try {
      const stat = FS.lstatSync(retainedPath);
      if (!stat.isFile() || stat.isSymbolicLink()) {
        throw new Error("Retained extension profile record is invalid.");
      }
      retainedExists = true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    this.deleting.add(extensionId);
    this.deletionEpoch++;
    try {
      if (this.active?.extensionId === extensionId) this.hide();
      for (const partition of current.usedPartitions ?? []) {
        const extensionSession = session.fromPartition(partition);
        await extensionSession.closeAllConnections();
        await extensionSession.clearData();
        // BrowsingDataRemover (clearData) does not reliably clear storage for
        // tabs-extension:// origins. Clear the isolated StoragePartition too.
        await extensionSession.clearStorageData();
        await extensionSession.clearAuthCache();
        await extensionSession.clearCodeCaches({ urls: [] });
        extensionSession.flushStorageData();
        await extensionSession.cookies.flushStore();
      }
      this.storage.removeNamespace(
        extensionDataIdentity(current.id, current.registryOrigin, current.source),
      );
      this.credentials?.removeNamespace(
        extensionDataIdentity(current.id, current.registryOrigin, current.source),
      );
      if (retainedExists) FS.unlinkSync(retainedPath);
      this.uninstallInternal(extensionId, false);
    } finally {
      this.deleting.delete(extensionId);
    }
  }

  private uninstallInternal(extensionId: string, retainData: boolean): void {
    const current = this.requireInstalled(extensionId);
    this.assertSafeUninstallPackage(current);
    if (retainData) this.writeRetainedProfiles(current);
    this.abortLogicRequests(extensionId);
    if (this.active?.extensionId === extensionId) this.hide();
    const packagesRoot = Path.join(Path.dirname(this.statePath), "extension-packages");
    const packageDirectory = Path.join(packagesRoot, extensionId);
    let movedPackage: string | null = null;
    if (current.source !== "development" && FS.existsSync(packageDirectory)) {
      if (FS.lstatSync(packagesRoot).isSymbolicLink()) {
        throw new Error("Extension packages root is a symbolic link.");
      }
      if (FS.lstatSync(packageDirectory).isSymbolicLink()) {
        throw new Error("Extension package directory is a symbolic link.");
      }
      const expected = Path.join(packageDirectory, current.digest ?? "");
      if (Path.resolve(current.directory) !== expected) {
        throw new Error("Extension package directory identity mismatch.");
      }
      movedPackage = Path.join(
        packagesRoot,
        `.uninstalled-${extensionId}-${Crypto.randomBytes(8).toString("hex")}`,
      );
      if (FS.existsSync(movedPackage)) throw new Error("Extension package staging path exists.");
      FS.renameSync(packageDirectory, movedPackage);
    }
    this.installed.delete(extensionId);
    try {
      this.save();
    } catch (error) {
      this.installed.set(extensionId, current);
      if (movedPackage) FS.renameSync(movedPackage, packageDirectory);
      throw error;
    }
    this.storage.discardAllUpdateSnapshots(
      extensionDataIdentity(current.id, current.registryOrigin, current.source),
    );
    if (movedPackage) {
      try {
        FS.rmSync(movedPackage, { recursive: true, force: true });
      } catch (cause) {
        throw new Error("Extension uninstalled, but its package cache could not be removed.", {
          cause,
        });
      }
    }
  }

  private assertSafeUninstallPackage(current: StoredExtension): void {
    if (current.source === "development") return;
    const packagesRoot = Path.join(Path.dirname(this.statePath), "extension-packages");
    const packageDirectory = Path.join(packagesRoot, current.id);
    if (!FS.existsSync(packageDirectory)) return;
    if (
      FS.lstatSync(packagesRoot).isSymbolicLink() ||
      FS.lstatSync(packageDirectory).isSymbolicLink()
    ) {
      throw new Error("Extension package directory is a symbolic link.");
    }
    if (Path.resolve(current.directory) !== Path.join(packageDirectory, current.digest ?? "")) {
      throw new Error("Extension package directory identity mismatch.");
    }
  }

  setAssignment(extensionId: string, assignment: TabsExtensionAssignment): void {
    this.assertNotDeleting(extensionId);
    const current = this.requireInstalled(extensionId);
    if (current.revoked) throw new Error("This extension version has been revoked.");
    const validated = Schema.decodeUnknownSync(TabsExtensionAssignment)(assignment);
    if (validated.extensionId !== extensionId) throw new Error("Assignment identity mismatch.");
    if (!this.profileExists(current, validated.defaultProfileId)) {
      throw new Error("Default profile does not exist.");
    }
    for (const profileId of Object.values(validated.profileIdByProjectId)) {
      if (!this.profileExists(current, profileId))
        throw new Error("Assigned profile does not exist.");
    }
    this.installed.set(extensionId, { ...current, assignment: validated });
    this.abortLogicRequests(extensionId);
    this.hide();
    this.save();
  }

  setDisabled(extensionId: string, disabled: boolean): void {
    this.assertNotDeleting(extensionId);
    const current = this.requireInstalled(extensionId);
    if (!disabled && current.revoked) throw new Error("A revoked extension cannot be enabled.");
    const compatibilityError = this.compatibilityError(current);
    if (!disabled && compatibilityError) throw new Error(compatibilityError);
    if (Boolean(current.disabled) === disabled) return;
    const { disabled: _disabled, ...enabled } = current;
    const next: StoredExtension = disabled ? { ...current, disabled: true } : enabled;
    this.installed.set(extensionId, next);
    try {
      this.save();
    } catch (error) {
      this.installed.set(extensionId, current);
      throw error;
    }
    if (disabled && this.active?.extensionId === extensionId) this.hide();
    if (disabled) this.abortLogicRequests(extensionId);
  }

  setUpdatesPinned(extensionId: string, pinned: boolean): void {
    this.assertNotDeleting(extensionId);
    const current = this.requireInstalled(extensionId);
    if (current.source !== "exchange") throw new Error("Only Exchange extensions can pin updates.");
    if (Boolean(current.updatesPinned) === pinned) return;
    const { updatesPinned: _updatesPinned, ...unpinned } = current;
    this.installed.set(extensionId, pinned ? { ...current, updatesPinned: true } : unpinned);
    try {
      this.save();
    } catch (error) {
      this.installed.set(extensionId, current);
      throw error;
    }
  }

  addProfile(
    extensionId: string,
    id: string,
    label: string,
    scope: "shared" | "project" = "shared",
  ): void {
    this.assertNotDeleting(extensionId);
    const current = this.requireInstalled(extensionId);
    if (!PROFILE_ID.test(id) || !label.trim() || label.length > 80) {
      throw new Error("Invalid profile name.");
    }
    if (this.profileExists(current, id)) throw new Error("Profile already exists.");
    if (scope !== "shared" && scope !== "project") throw new Error("Invalid profile scope.");
    this.installed.set(extensionId, {
      ...current,
      profiles: [...current.profiles, { id, label: label.trim(), scope }],
    });
    this.save();
  }

  async activate(input: DesktopExtensionViewInput): Promise<void> {
    this.assertNotDeleting(input.extensionId);
    const installed = this.requireInstalled(input.extensionId);
    if (installed.revoked) throw new Error("This extension version has been revoked.");
    if (this.isDisabled(installed)) throw new Error("This extension is disabled.");
    if (!isExtensionEnabledForProject(installed.assignment, input.projectId)) {
      throw new Error("Extension is not enabled for this project.");
    }
    if (extensionProfileForProject(installed.assignment, input.projectId) !== input.profileId) {
      throw new Error("Extension profile assignment mismatch.");
    }
    const profile = this.requireProfile(installed, input.profileId);
    const tool = installed.manifest.contributes.tools.find((item) => item.id === input.toolId);
    if (!tool) throw new Error("Unknown extension tool.");
    const activationId =
      input.activationId && /^[a-zA-Z0-9_-]{1,128}$/.test(input.activationId)
        ? input.activationId
        : Crypto.randomBytes(16).toString("hex");
    const key = [input.projectId, input.extensionId, input.toolId, input.profileId].join(":");
    if (
      this.loadingActivation?.key === key &&
      (!input.activationId || this.loadingActivation.activationId === activationId)
    ) {
      if (this.active?.view) this.coordinator.attachToolView(this.active.view);
      await this.loadingActivation.promise;
      return;
    }
    if (
      this.active?.key === key &&
      this.active.isCommitted &&
      (!input.activationId || this.active.activationId === input.activationId)
    ) {
      this.coordinator.attachToolView(this.active.view);
      return;
    }
    this.loadingActivation?.controller.abort(new SupersededActivationError());
    const controller = new AbortController();
    const activation = this.activateNew(
      installed,
      input,
      profile.scope,
      tool.entry,
      key,
      activationId,
      controller.signal,
    );
    this.loadingActivation = { key, activationId, controller, promise: activation };
    try {
      await activation;
    } finally {
      if (this.loadingActivation?.promise === activation) this.loadingActivation = null;
    }
  }

  private async activateNew(
    installed: StoredExtension,
    input: DesktopExtensionViewInput,
    scope: "shared" | "project" | undefined,
    entry: string,
    key: string,
    activationId: string,
    signal: AbortSignal,
  ): Promise<void> {
    const activationSequence = ++this.activationSequence;
    this.hide();
    const updateIdentity = extensionDataIdentity(
      installed.id,
      installed.registryOrigin,
      installed.source,
    );
    if (installed.pendingRollback && installed.digest) {
      this.storage.snapshotForUpdate(updateIdentity, installed.digest);
    }
    let rollbackApplied = false;
    try {
      if (installed.pendingRollback && installed.digest) {
        this.storage.restoreUpdateSnapshot(updateIdentity, installed.digest);
        this.storage.applyVersionedMigrations(
          updateIdentity,
          installed.pendingRollback.manifest.storage?.version ?? 1,
          installed.manifest.storage?.version ?? 1,
          installed.manifest.storage?.migrations ?? [],
        );
      }
      await this.activateView(installed, input, scope, entry, key, activationId, signal);
      const current = this.installed.get(installed.id);
      if (this.activationSequence !== activationSequence) {
        if (this.active?.activationId === activationId) {
          this.hide({ activationId });
        }
        return;
      }
      if (
        this.active?.key !== key ||
        this.active?.activationId !== activationId ||
        !current ||
        this.isDisabled(current) ||
        current.revoked ||
        !isExtensionEnabledForProject(current.assignment, input.projectId) ||
        extensionProfileForProject(current.assignment, input.projectId) !== input.profileId ||
        (installed.digest && current.digest !== installed.digest)
      ) {
        if (this.active?.activationId === activationId) {
          this.hide({ activationId });
        }
        if (current?.revoked) throw new Error("This extension version has been revoked.");
        if (current && this.isDisabled(current)) throw new Error("This extension is disabled.");
        if (!current) throw new Error("Extension was removed during activation.");
        throw new Error("Extension became unavailable or assignment changed during activation.");
      }
      this.finishPendingUpdate(installed);
      if (this.active?.activationId === activationId) {
        this.active.isCommitted = true;
      }
    } catch (error) {
      const currentActivation = this.activationSequence === activationSequence;
      if (this.active?.activationId === activationId) {
        this.hide({ activationId });
      }
      if (!currentActivation && error instanceof SupersededActivationError) return;
      if (installed.pendingRollback && currentActivation && !rollbackApplied) {
        rollbackApplied = true;
        this.rollbackPendingUpdate(installed);
        throw new Error("Extension update failed to activate and was rolled back.", {
          cause: error,
        });
      }
      throw error;
    }
    if (
      installed.pendingRollback &&
      installed.digest &&
      this.activationSequence === activationSequence
    ) {
      this.cleanupUpdateSnapshots(updateIdentity);
    }
  }

  private async activateView(
    installed: StoredExtension,
    input: DesktopExtensionViewInput,
    scope: "shared" | "project" | undefined,
    entry: string,
    key: string,
    activationId: string,
    signal: AbortSignal,
  ): Promise<void> {
    this.resolveAsset(installed.directory, entry);
    const partition = extensionSessionPartition(
      input.extensionId,
      input.profileId,
      scope,
      input.projectId,
      installed.registryOrigin,
      installed.source,
    );
    if (!installed.usedPartitions?.includes(partition)) {
      const known = installed.usedPartitions ?? [];
      if (known.length >= MAX_PARTITIONS) {
        throw new Error("Extension has used too many browser partitions.");
      }
      this.installed.set(installed.id, {
        ...installed,
        usedPartitions: [...known, partition],
      });
      try {
        this.save();
      } catch (error) {
        this.installed.set(installed.id, installed);
        throw error;
      }
    }
    const extensionSession = session.fromPartition(partition);
    this.configureSession(extensionSession, partition, installed);
    const view = new WebContentsView({
      webPreferences: {
        partition,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webSecurity: true,
        preload: Path.join(__dirname, "extensionPreload.js"),
      },
    });
    view.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    view.webContents.on("will-navigate", (event) => event.preventDefault());
    view.webContents.on("will-redirect", (event) => event.preventDefault());

    const activeEntry: ActiveView = {
      key,
      view,
      projectId: input.projectId,
      extensionId: input.extensionId,
      toolId: input.toolId,
      profileId: input.profileId,
      activationId,
      isCommitted: false,
    };
    this.active = activeEntry;
    this.coordinator.attachToolView(view);

    let rejectCrash: ((error: Error) => void) | null = null;
    const crashPromise = new Promise<never>((_, reject) => {
      rejectCrash = reject;
    });
    let rejectSuperseded!: (error: Error) => void;
    const supersededPromise = new Promise<never>((_, reject) => {
      rejectSuperseded = reject;
    });
    const onSuperseded = () => rejectSuperseded(new SupersededActivationError());
    signal.addEventListener("abort", onSuperseded, { once: true });
    if (signal.aborted) onSuperseded();

    view.webContents.on("render-process-gone", (_event, details) => {
      const reason = details?.reason ?? "crashed";
      if (!activeEntry.isCommitted && rejectCrash) {
        rejectCrash(new Error(`The extension crashed during initial load (${reason}).`));
      }
      this.handleViewCrash(view, input, activationId, reason);
    });

    try {
      await Promise.race([
        view.webContents.loadURL(
          `${SCHEME}://${installed.id}/${entry}?project=${encodeURIComponent(input.projectId)}&profile=${encodeURIComponent(input.profileId)}`,
        ),
        crashPromise,
        supersededPromise,
      ]);
    } catch (loadError) {
      if (this.active?.activationId === activationId) {
        this.hide({ activationId });
      }
      throw loadError;
    } finally {
      signal.removeEventListener("abort", onSuperseded);
    }
  }

  private handleViewCrash(
    view: WebContentsView,
    input: DesktopExtensionViewInput,
    activationId: string,
    reason: string,
  ): void {
    const isCurrentActive = this.active?.view === view && this.active.activationId === activationId;
    const wasCommitted = isCurrentActive && Boolean(this.active?.isCommitted);

    // The host must send a crash event only for the view that was active when it crashed.
    if (!isCurrentActive) {
      this.coordinator.detachToolView(view);
      try {
        if (!view.webContents.isDestroyed()) {
          view.webContents.close();
        }
      } catch {
        // ignore
      }
      return;
    }

    // Clear active BEFORE closing to avoid re-entrant events
    this.active = null;
    this.coordinator.detachToolView(view);
    for (const request of this.networkRequests) {
      if (request.extensionId === input.extensionId) request.controller.abort();
    }
    // A UI-view crash should abort ONLY work owned by that view
    for (const request of this.logicRequests) {
      if (request.extensionId === input.extensionId && request.origin === "view") {
        request.controller.abort();
      }
    }
    try {
      if (typeof view.webContents.isDestroyed !== "function" || !view.webContents.isDestroyed()) {
        view.webContents.close();
      }
    } catch {
      // ignore
    }

    if (wasCommitted) {
      const window = this.getWindow();
      if (window && !window.isDestroyed()) {
        window.webContents.send(EXTENSION_VIEW_ERROR_CHANNEL, {
          projectId: input.projectId,
          extensionId: input.extensionId,
          toolId: input.toolId,
          profileId: input.profileId,
          activationId,
          error: `The extension crashed (${reason}).`,
        });
      }
    }
  }

  private finishPendingUpdate(installed: StoredExtension): void {
    if (!installed.pendingRollback) return;
    const current = this.requireInstalled(installed.id);
    if (current.digest !== installed.digest)
      throw new Error("Extension changed during activation.");
    const { pendingRollback: _pendingRollback, ...stable } = current;
    this.installed.set(installed.id, stable);
    try {
      this.save();
    } catch (error) {
      this.installed.set(installed.id, current);
      throw error;
    }
  }

  private rollbackPendingUpdate(installed: StoredExtension): void {
    const previous = installed.pendingRollback;
    if (!previous) return;
    const current = this.requireInstalled(installed.id);
    if (current.digest !== installed.digest) throw new Error("Extension changed during rollback.");
    const identity = extensionDataIdentity(
      installed.id,
      installed.registryOrigin,
      installed.source,
    );
    try {
      this.storage.restoreUpdateSnapshot(identity, installed.digest!);
    } catch (cause) {
      this.installed.set(installed.id, { ...current, disabled: true });
      this.save();
      throw new Error("Extension storage could not be restored; updated extension was disabled.", {
        cause,
      });
    }
    const packageRoot = FS.realpathSync(
      Path.join(Path.dirname(this.statePath), "extension-packages"),
    );
    if (!this.validPendingRollback(current, packageRoot)) {
      const { pendingRollback: _pendingRollback, ...rest } = current;
      this.installed.set(installed.id, { ...rest, disabled: true });
      try {
        this.save();
      } catch (error) {
        this.installed.set(installed.id, current);
        throw error;
      }
      throw new Error("Previous extension package is unavailable; extension was disabled.");
    }
    const { pendingRollback: _pendingRollback, ...rest } = current;
    const restored: StoredExtension = {
      ...rest,
      manifest: previous.manifest,
      assignment: previous.assignment,
      digest: previous.digest,
      directory: previous.directory,
    };
    this.installed.set(installed.id, restored);
    try {
      this.save();
    } catch (error) {
      this.installed.set(installed.id, current);
      throw error;
    }
    this.cleanupUpdateSnapshots(identity);
    this.retireFailedUpdatePackage(installed);
  }

  private retireFailedUpdatePackage(failed: StoredExtension): void {
    const root = Path.join(Path.dirname(this.statePath), "extension-packages");
    const parent = Path.join(root, failed.id);
    const expected = Path.join(parent, failed.digest!);
    if (
      !failed.digest ||
      !/^[a-f0-9]{64}$/.test(failed.digest) ||
      Path.resolve(failed.directory) !== expected ||
      [root, parent, expected].some((entry) => FS.lstatSync(entry).isSymbolicLink()) ||
      !FS.lstatSync(expected).isDirectory() ||
      FS.realpathSync(expected) !== Path.join(FS.realpathSync(root), failed.id, failed.digest)
    ) {
      throw new Error("Extension rolled back, but the failed package path requires recovery.");
    }
    // Keep the failed bytes for diagnosis, outside the executable digest path.
    // A retry must extract the freshly verified archive rather than reuse them.
    FS.renameSync(expected, Path.join(parent, `failed-${failed.digest}-${Crypto.randomUUID()}`));
  }

  private cleanupUpdateSnapshots(identity: string): void {
    try {
      this.storage.discardAllUpdateSnapshots(identity);
    } catch {
      // The package and profile state are already committed. Retry stale backup cleanup on restart.
      console.warn(
        "[extensions] Could not remove a completed update backup; will retry on restart.",
      );
    }
  }

  setBounds(input: DesktopExtensionBoundsInput): void {
    if (!this.active) return;
    if (!input.activationId || this.active.activationId !== input.activationId) return;
    const key = [input.projectId, input.extensionId, input.toolId, input.profileId].join(":");
    if (this.active?.key !== key) return;
    const { view } = this.active;
    if (!input.visible) {
      this.coordinator.detachToolView(view);
      return;
    }
    if (![input.x, input.y, input.width, input.height].every(Number.isFinite)) return;
    // The renderer reports CSS pixels, but Tabs zooms its own UI with the
    // window's zoom factor, so native bounds are those pixels times that
    // factor (the browser host does the same). Without this, any zoom other
    // than 100% left the extension view offset and the wrong size.
    const zoom = this.windowZoomFactor();
    this.coordinator.attachToolView(view);
    view.setBounds({
      x: Math.max(0, Math.round(input.x * zoom)),
      y: Math.max(0, Math.round(input.y * zoom)),
      width: Math.max(0, Math.round(input.width * zoom)),
      height: Math.max(0, Math.round(input.height * zoom)),
    });
    // Extension content scales with the rest of Tabs.
    const contents = view.webContents;
    if (
      typeof contents?.getZoomFactor === "function" &&
      Math.abs(contents.getZoomFactor() - zoom) > 0.001
    ) {
      contents.setZoomFactor(zoom);
    }
  }

  /**
   * Pixels of the active view for the renderer to show while a menu covers it.
   * Only the current activation may be captured, and only by the main renderer.
   */
  async captureActive(activationId: string): Promise<string | null> {
    const active = this.active;
    if (!active || active.activationId !== activationId) return null;
    const contents = active.view.webContents;
    try {
      if (typeof contents.isDestroyed === "function" && contents.isDestroyed()) return null;
      const image = await contents.capturePage();
      if (this.active?.activationId !== activationId || image.isEmpty()) return null;
      return `data:image/jpeg;base64,${image.toJPEG(82).toString("base64")}`;
    } catch {
      return null;
    }
  }

  private windowZoomFactor(): number {
    try {
      const factor = this.getWindow()?.webContents?.getZoomFactor?.();
      return typeof factor === "number" && Number.isFinite(factor) && factor > 0 ? factor : 1;
    } catch {
      return 1;
    }
  }

  hide(input?: { readonly activationId?: string } | string): void {
    if (!this.active) return;
    const targetActivationId = typeof input === "string" ? input : input?.activationId;
    if (
      input !== undefined &&
      (!targetActivationId || !/^[a-zA-Z0-9_-]{1,128}$/.test(targetActivationId))
    ) {
      return;
    }
    if (targetActivationId && this.active.activationId !== targetActivationId) {
      return;
    }
    const view = this.active.view;
    const extensionId = this.active.extensionId;
    this.active = null;
    this.coordinator.detachToolView(view);
    for (const request of this.networkRequests) {
      if (request.extensionId === extensionId) request.controller.abort();
    }
    for (const request of this.logicRequests) {
      if (request.extensionId === extensionId && request.origin === "view") {
        request.controller.abort();
      }
    }
    try {
      if (typeof view.webContents.isDestroyed !== "function" || !view.webContents.isDestroyed()) {
        view.webContents.close();
      }
    } catch {
      // ignore
    }
  }

  private abortLogicRequests(extensionId: string): void {
    for (const request of this.logicRequests) {
      if (request.extensionId === extensionId) request.controller.abort();
    }
  }

  private configureSession(
    extensionSession: Session,
    partition: string,
    installed: StoredExtension,
  ): void {
    if (this.configuredSessions.has(partition)) return;
    const allowedHost = installed.id;
    extensionSession.setPermissionRequestHandler((_contents, _permission, callback) =>
      callback(false),
    );
    extensionSession.setPermissionCheckHandler(() => false);
    extensionSession.webRequest.onBeforeRequest({ urls: ["<all_urls>"] }, (details, callback) => {
      try {
        const url = new URL(details.url);
        callback({ cancel: url.protocol !== `${SCHEME}:` || url.hostname !== allowedHost });
      } catch {
        callback({ cancel: true });
      }
    });
    extensionSession.webRequest.onHeadersReceived((details, callback) => {
      callback({
        responseHeaders: {
          ...details.responseHeaders,
          "Content-Security-Policy": [EXTENSION_CONTENT_SECURITY_POLICY],
        },
      });
    });
    // `protocol.handle` commits a real Response. The deprecated
    // registerFileProtocol can leave a WebContentsView navigation pending
    // when the handler belongs to a non-default persistent session, which is
    // what every extension partition is.
    if (extensionSession.protocol.isProtocolHandled?.(SCHEME)) {
      extensionSession.protocol.unhandle(SCHEME);
    }
    extensionSession.protocol.handle(SCHEME, async (request) => {
      try {
        const url = new URL(request.url);
        if (url.hostname !== allowedHost) throw new Error("Extension origin mismatch.");
        const current = this.requireInstalled(allowedHost);
        const path = this.resolveAsset(
          current.directory,
          decodeURIComponent(url.pathname.slice(1)),
        );
        return await readProtocolFile(path, EXTENSION_RESPONSE_HEADERS);
      } catch {
        return new Response(null, { status: 404, statusText: "Not Found" });
      }
    });
    this.configuredSessions.add(partition);
  }

  private resolveAsset(root: string, relative: string): string {
    if (
      !relative ||
      relative.startsWith("/") ||
      relative.includes("\\") ||
      relative.includes("\0")
    ) {
      throw new Error("Invalid extension asset path.");
    }
    const pieces = relative.split("/");
    if (pieces.some((piece) => !piece || piece === "." || piece === "..")) {
      throw new Error("Invalid extension asset path.");
    }
    const path = FS.realpathSync(Path.join(root, ...pieces));
    const canonicalRoot = FS.realpathSync(root);
    if (!path.startsWith(`${canonicalRoot}${Path.sep}`) || !FS.statSync(path).isFile()) {
      throw new Error("Extension asset escapes its package.");
    }
    return path;
  }

  private publicEntry(stored: StoredExtension): DesktopInstalledExtension {
    const {
      directory: _directory,
      dataInventoryVersion: _dataInventoryVersion,
      usedPartitions: _usedPartitions,
      pendingRollback: _pendingRollback,
      ...entry
    } = stored;
    const compatibilityError = this.compatibilityError(stored);
    return {
      ...entry,
      ...(compatibilityError ? { disabled: true, compatibilityError } : {}),
      dataDeletionAvailable: this.canDeleteData(stored),
    };
  }

  private compatibilityError(entry: StoredExtension): string | undefined {
    const result = validateTabsExtensionManifest(entry.manifest, this.tabsVersion);
    return result.ok ? undefined : result.errors.join(" ");
  }

  private isDisabled(entry: StoredExtension): boolean {
    return Boolean(entry.disabled || this.compatibilityError(entry));
  }

  private canDeleteData(entry: StoredExtension): boolean {
    return (
      entry.dataInventoryVersion === 1 &&
      !this.storage.hasLegacyFiles() &&
      this.validPartitionInventory(entry, entry.id, entry.source, entry.registryOrigin)
    );
  }

  private assertNotDeleting(extensionId: string): void {
    if (this.deleting.has(extensionId)) throw new Error("Extension data deletion is in progress.");
  }

  private assertInstallEpoch(extensionId: string, expectedEpoch: number, extracted?: string): void {
    if (expectedEpoch === this.deletionEpoch && !this.deleting.has(extensionId)) return;
    if (extracted && FS.existsSync(extracted) && !FS.lstatSync(extracted).isSymbolicLink()) {
      FS.rmSync(extracted, { recursive: true, force: true });
    }
    throw new Error("Extension data changed during package install; retry the install.");
  }

  /** Only remove a newly extracted digest directory after persistence fails. */
  private removeFailedExtraction(directory: string): void {
    const stat = FS.lstatSync(directory);
    if (!stat.isDirectory() || stat.isSymbolicLink()) {
      throw new Error("Failed extension extraction path is no longer a directory.");
    }
    FS.rmSync(directory, { recursive: true });
  }

  private requireInstalled(id: string): StoredExtension {
    const installed = this.installed.get(id);
    if (!installed) throw new Error("Extension is not installed.");
    return installed;
  }

  private dataInventoryFields(
    previous: StoredExtension | undefined,
    retained: RetainedProfiles | null,
  ): Pick<StoredExtension, "dataInventoryVersion" | "usedPartitions"> {
    const existing = previous ?? retained;
    return {
      usedPartitions: existing?.usedPartitions ?? [],
      ...(existing
        ? existing.dataInventoryVersion === 1
          ? { dataInventoryVersion: 1 as const }
          : {}
        : this.storage.hasLegacyFiles()
          ? {}
          : { dataInventoryVersion: 1 as const }),
    };
  }

  private retainedProfilesPath(
    id: string,
    source: DesktopInstalledExtension["source"],
    registryOrigin?: string,
  ): string {
    const hash = Crypto.createHash("sha256")
      .update(retainedProfilesIdentity(id, source, registryOrigin))
      .digest("hex");
    return Path.join(Path.dirname(this.statePath), "retained-extension-profiles", `${hash}.json`);
  }

  private readRetainedRecord(
    id: string,
    source: DesktopInstalledExtension["source"],
    registryOrigin?: string,
  ): RetainedProfiles | null {
    try {
      const path = this.retainedProfilesPath(id, source, registryOrigin);
      const stat = FS.lstatSync(path);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 64 * 1024) return null;
      const value = JSON.parse(FS.readFileSync(path, "utf8")) as RetainedProfiles;
      if (
        value.id !== id ||
        value.source !== source ||
        value.registryOrigin !== registryOrigin ||
        !Array.isArray(value.profiles) ||
        value.profiles.length === 0 ||
        value.profiles.length > 100 ||
        new Set(value.profiles.map((profile) => profile.id)).size !== value.profiles.length ||
        value.profiles.some(
          (profile) =>
            !PROFILE_ID.test(profile.id) ||
            !profile.label.trim() ||
            profile.label.length > 80 ||
            (profile.scope !== undefined &&
              profile.scope !== "shared" &&
              profile.scope !== "project"),
        ) ||
        !this.validPartitionInventory(value, id, source, registryOrigin)
      ) {
        return null;
      }
      return value;
    } catch {
      return null;
    }
  }

  private writeRetainedProfiles(entry: StoredExtension): void {
    const path = this.retainedProfilesPath(entry.id, entry.source, entry.registryOrigin);
    FS.mkdirSync(Path.dirname(path), { recursive: true, mode: 0o700 });
    const temporary = `${path}.${Crypto.randomBytes(8).toString("hex")}.tmp`;
    try {
      FS.writeFileSync(
        temporary,
        JSON.stringify({
          id: entry.id,
          source: entry.source,
          registryOrigin: entry.registryOrigin,
          profiles: entry.profiles,
          dataInventoryVersion: entry.dataInventoryVersion,
          usedPartitions: entry.usedPartitions,
        }),
        { flag: "wx", mode: 0o600 },
      );
      FS.renameSync(temporary, path);
    } finally {
      if (FS.existsSync(temporary)) FS.unlinkSync(temporary);
    }
  }

  private validPartitionInventory(
    value: Pick<StoredExtension, "dataInventoryVersion" | "usedPartitions">,
    id: string,
    source: DesktopInstalledExtension["source"],
    registryOrigin?: string,
  ): boolean {
    if (value.dataInventoryVersion !== undefined && value.dataInventoryVersion !== 1) return false;
    if (value.usedPartitions === undefined) return value.dataInventoryVersion !== 1;
    if (!Array.isArray(value.usedPartitions) || value.usedPartitions.length > MAX_PARTITIONS) {
      return false;
    }
    const prefix = `persist:tabs-extension:${extensionDataIdentity(id, registryOrigin, source)}:`;
    return (
      new Set(value.usedPartitions).size === value.usedPartitions.length &&
      value.usedPartitions.every(
        (partition) =>
          typeof partition === "string" &&
          partition.startsWith(prefix) &&
          partition.length <= prefix.length + 130 &&
          /^[a-z0-9:.-]+$/.test(partition),
      )
    );
  }

  private profileExists(extension: StoredExtension, profileId: string): boolean {
    return extension.profiles.some((profile) => profile.id === profileId);
  }

  private requireProfile(extension: StoredExtension, profileId: string) {
    const profile = extension.profiles.find((item) => item.id === profileId);
    if (!profile) throw new Error("Unknown extension profile.");
    return profile;
  }

  /**
   * Read the registry, falling back to the last good copy. A file that cannot
   * be parsed is moved aside rather than left for the next save to overwrite,
   * which would otherwise silently uninstall everything and drop its grants.
   */
  private readRegistry(): unknown {
    const backup = `${this.statePath}.bak`;
    let primaryError: unknown = null;
    try {
      return JSON.parse(FS.readFileSync(this.statePath, "utf8"));
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code !== "ENOENT") primaryError = error;
    }
    if (primaryError !== null) {
      try {
        FS.renameSync(this.statePath, `${this.statePath}.corrupt-${Date.now()}`);
      } catch {
        // Keep going: a read-only state directory must not block startup.
      }
    }
    try {
      return JSON.parse(FS.readFileSync(backup, "utf8"));
    } catch {
      return null;
    }
  }

  private load(): void {
    try {
      const entries = this.readRegistry() as StoredExtension[] | null;
      if (!Array.isArray(entries)) return;
      for (const entry of entries) {
        try {
          if (!entry || typeof entry.directory !== "string") continue;
          let safeEntry = entry;
          if (
            entry.source !== "exchange" &&
            (!this.allowDevelopment ||
              (entry.source !== "development" && entry.source !== "local-package"))
          )
            continue;
          if (entry.revoked !== undefined && entry.revoked !== true) continue;
          if (entry.disabled !== undefined && entry.disabled !== true) continue;
          if (entry.updatesPinned !== undefined && entry.updatesPinned !== true) continue;
          if (!this.validPartitionInventory(entry, entry.id, entry.source, entry.registryOrigin)) {
            continue;
          }
          const result = validateTabsExtensionManifest(entry.manifest, null, null);
          if (!result.ok || result.id !== entry.id || !Array.isArray(entry.profiles)) continue;
          if (
            entry.profiles.length === 0 ||
            new Set(entry.profiles.map((profile) => profile?.id)).size !== entry.profiles.length ||
            entry.profiles.some(
              (profile) =>
                !profile ||
                typeof profile.id !== "string" ||
                !PROFILE_ID.test(profile.id) ||
                typeof profile.label !== "string" ||
                !profile.label.trim() ||
                profile.label.length > 80 ||
                (profile.scope !== undefined &&
                  profile.scope !== "shared" &&
                  profile.scope !== "project"),
            )
          ) {
            continue;
          }
          if (!FS.existsSync(entry.directory)) continue;
          inspectDirectory(entry.directory);
          const diskManifest = JSON.parse(
            FS.readFileSync(Path.join(entry.directory, "tabs-extension.json"), "utf8"),
          );
          const diskResult = validateTabsExtensionManifest(diskManifest, null, null);
          if (!diskResult.ok || diskResult.id !== entry.id) continue;
          if (JSON.stringify(diskResult.manifest) !== JSON.stringify(entry.manifest)) continue;
          if (entry.source === "local-package" || entry.source === "exchange") {
            if (entry.source === "exchange") {
              if (typeof entry.registryOrigin !== "string") continue;
              const origin = new URL(entry.registryOrigin);
              if (origin.origin !== entry.registryOrigin || origin.protocol !== "https:") continue;
            }
            if (!entry.digest || !/^[a-f0-9]{64}$/.test(entry.digest)) continue;
            const expected = Path.join(
              Path.dirname(this.statePath),
              "extension-packages",
              entry.id,
              entry.digest,
            );
            if (Path.resolve(entry.directory) !== expected) continue;
            if (FS.lstatSync(entry.directory).isSymbolicLink()) continue;
            if (FS.lstatSync(Path.dirname(entry.directory)).isSymbolicLink()) continue;
            const packageRoot = FS.realpathSync(
              Path.join(Path.dirname(this.statePath), "extension-packages"),
            );
            if (!FS.realpathSync(entry.directory).startsWith(`${packageRoot}${Path.sep}`)) {
              continue;
            }
            if (entry.pendingRollback && !this.validPendingRollback(entry, packageRoot)) {
              const { pendingRollback: _pendingRollback, ...withoutRollback } = entry;
              safeEntry = { ...withoutRollback, disabled: true };
            }
          } else if (entry.pendingRollback) {
            continue;
          }
          const assignment = Schema.decodeUnknownSync(TabsExtensionAssignment)(entry.assignment);
          if (
            assignment.extensionId !== entry.id ||
            !this.profileExists(entry, assignment.defaultProfileId)
          )
            continue;
          this.installed.set(entry.id, { ...safeEntry, assignment });
          if (!safeEntry.pendingRollback) {
            this.cleanupUpdateSnapshots(
              extensionDataIdentity(safeEntry.id, safeEntry.registryOrigin, safeEntry.source),
            );
          }
        } catch {
          // A damaged entry must not prevent other development tools from loading.
        }
      }
    } catch {
      // An absent or invalid local development index must not prevent Tabs from starting.
    }
  }

  private validPendingRollback(entry: StoredExtension, packageRoot: string): boolean {
    const previous = entry.pendingRollback;
    if (
      !previous ||
      (entry.source !== "exchange" && entry.source !== "local-package") ||
      !entry.digest
    )
      return false;
    try {
      if (!/^[a-f0-9]{64}$/.test(previous.digest) || previous.digest === entry.digest) return false;
      const parsed = validateTabsExtensionManifest(previous.manifest, null, null);
      if (
        !parsed.ok ||
        parsed.id !== entry.id ||
        compareSemverVersions(previous.manifest.version, entry.manifest.version) >= 0
      )
        return false;
      const expected = Path.join(
        Path.dirname(this.statePath),
        "extension-packages",
        entry.id,
        previous.digest,
      );
      if (
        Path.resolve(previous.directory) !== expected ||
        FS.lstatSync(previous.directory).isSymbolicLink() ||
        FS.lstatSync(Path.dirname(previous.directory)).isSymbolicLink() ||
        !FS.realpathSync(previous.directory).startsWith(`${packageRoot}${Path.sep}`)
      )
        return false;
      inspectDirectory(previous.directory);
      const disk = JSON.parse(
        FS.readFileSync(Path.join(previous.directory, "tabs-extension.json"), "utf8"),
      );
      if (JSON.stringify(disk) !== JSON.stringify(previous.manifest)) return false;
      const assignment = Schema.decodeUnknownSync(TabsExtensionAssignment)(previous.assignment);
      return (
        assignment.extensionId === entry.id &&
        this.profileExists(entry, assignment.defaultProfileId) &&
        Object.values(assignment.profileIdByProjectId).every((id) => this.profileExists(entry, id))
      );
    } catch {
      return false;
    }
  }

  private save(): void {
    FS.mkdirSync(Path.dirname(this.statePath), { recursive: true });
    const serialized = JSON.stringify([...this.installed.values()]);
    const temporary = `${this.statePath}.${Crypto.randomBytes(8).toString("hex")}.tmp`;
    try {
      // Flushed before the rename, so a crash or power loss leaves either the
      // old registry or the new one, never a truncated file.
      const fd = FS.openSync(temporary, "wx", 0o600);
      try {
        FS.writeFileSync(fd, serialized);
        FS.fsyncSync(fd);
      } finally {
        FS.closeSync(fd);
      }
      try {
        FS.copyFileSync(this.statePath, `${this.statePath}.bak`);
      } catch {
        // No previous registry yet.
      }
      FS.renameSync(temporary, this.statePath);
    } catch (error) {
      FS.rmSync(temporary, { force: true });
      throw error;
    }
  }
}
