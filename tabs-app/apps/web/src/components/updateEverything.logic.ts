// Machine-scoped provider review adapted from T3 Code. Copyright (c) 2026 T3 Tools Inc. MIT license.
import {
  PROVIDER_DISPLAY_NAMES,
  type DesktopBridge,
  type DesktopUpdateState,
  type EnvironmentId,
  type ProviderDriverKind,
  type ProviderInstanceId,
  type ServerConfig,
  type ServerProvider,
  type ServerProviderUpdateState,
} from "@tabs/contracts";
import { resolveDesktopUpdateButtonAction } from "./desktopUpdate.logic";

export interface ProviderUpdateItem {
  readonly kind: "provider";
  /** Stable for display and dismissal only. Never route a command with this key. */
  readonly id: string;
  readonly environmentId: EnvironmentId;
  readonly machine: string;
  readonly instanceId: ProviderInstanceId;
  readonly instanceIds: readonly ProviderInstanceId[];
  readonly accountCount: number;
  readonly driver: ProviderDriverKind;
  readonly label: string;
  readonly accountNames: readonly string[];
  readonly from: string | null;
  readonly to: string;
  readonly canUpdate: boolean;
  readonly reason?: string;
  readonly state?: ServerProviderUpdateState;
  readonly installationId?: string;
  readonly accountVersion?: string;
  readonly accountVersions?: Readonly<Record<ProviderInstanceId, string>>;
}
type AppUpdateItem = {
  readonly kind: "app";
  readonly id: "app";
  readonly label: string;
  readonly from: string | null;
  readonly to: string;
  readonly needsDownload: boolean;
};
export type UpdateItem = ProviderUpdateItem | AppUpdateItem;
export type UpdateItemStatus = "pending" | "running" | "done" | "failed" | "skipped";
export interface UpdateItemResult {
  readonly status: UpdateItemStatus;
  readonly message?: string;
}

function nameOf(p: ServerProvider) {
  return p.displayName?.trim() || PROVIDER_DISPLAY_NAMES[p.driver] || p.driver;
}
function isBusy(p: ServerProvider) {
  return p.updateState?.status === "queued" || p.updateState?.status === "running";
}

/** Snapshot only the accounts sharing this installation, including the one used for dispatch. */
function installationVersions(
  accounts: readonly ServerProvider[],
  versions: ServerConfig["providerAccountVersions"],
) {
  const reviewed: Record<ProviderInstanceId, string> = {};
  for (const { instanceId } of accounts) {
    const version = versions?.[instanceId];
    if (typeof version !== "string" || !version) return;
    reviewed[instanceId] = version;
  }
  return reviewed;
}

/** Keep accounts in a single row only when the server proves they share the same installation. */
export function buildProviderUpdateItems(
  hosts: readonly ServerConfig[],
): readonly ProviderUpdateItem[] {
  const items: ProviderUpdateItem[] = [];
  const seen = new Set<EnvironmentId>();
  for (const host of hosts) {
    const { environment, settings, canManageProviders, providerAccountVersions: versions } = host;
    const { environmentId } = environment;
    if (seen.has(environmentId) || !settings.enableProviderUpdateChecks || !canManageProviders)
      continue;
    seen.add(environmentId);
    const allowed = host.managedPolicy?.limits?.providers?.allowedDrivers;
    const groups = new Map<string, ServerProvider[]>();
    for (const p of host.providers) {
      if (!p.enabled || !p.installed || (allowed && !allowed.includes(p.driver))) continue;
      const owner = p.versionAdvisory?.installationId;
      const key = JSON.stringify([
        environmentId,
        p.driver,
        owner ? "installation" : "account",
        owner ?? p.instanceId,
      ]);
      const group = groups.get(key);
      if (group) group.push(p);
      else groups.set(key, [p]);
    }
    const rows: ProviderUpdateItem[] = [];
    for (const [id, accounts] of groups) {
      accounts.sort((a, b) => a.instanceId.localeCompare(b.instanceId));
      const offered = accounts.find(
        (p) => p.versionAdvisory?.status === "behind_latest" && p.versionAdvisory.latestVersion,
      );
      const advisory = offered?.versionAdvisory;
      if (!offered || !advisory?.latestVersion) continue;
      const { driver, instanceId } = offered;
      const { installationId, currentVersion: from, latestVersion: to } = advisory;
      const accountVersions = installationVersions(accounts, versions);
      const accountVersion = accountVersions?.[instanceId];
      const shared = accounts.length > 1;
      const busy = accounts.find(isBusy);
      const state = busy?.updateState ?? offered.updateState;
      const incompatible = accounts.some(
        (p) =>
          p.compatibilityAdvisory?.latestVersionStatus === "broken" ||
          p.compatibilityAdvisory?.latestVersionStatus === "unsupported",
      );
      const stale = accounts.some(
        (p) =>
          p.availability === "unavailable" ||
          !p.version ||
          p.versionAdvisory?.currentVersion !== from ||
          p.versionAdvisory.latestVersion !== to ||
          p.versionAdvisory.status !== "behind_latest",
      );
      const reason = busy
        ? busy.updateState?.status === "running"
          ? "Updating on this machine…"
          : "Queued on this machine…"
        : incompatible
          ? "This release is incompatible with this version of Tabs."
          : stale || !from || new Set(accounts.map((p) => p.instanceId)).size !== accounts.length
            ? "Check for updates again to verify these accounts."
            : !environment.capabilities.verifiedProviderUpdates ||
                (shared && !environment.capabilities.verifiedSharedProviderUpdates)
              ? "Update this machine’s Tabs server to enable verified updates."
              : !installationId ||
                  !accountVersion ||
                  accounts.some((p) => !p.versionAdvisory?.canUpdate)
                ? "Update manually"
                : undefined;
      rows.push({
        kind: "provider",
        id,
        environmentId,
        machine: environment.label,
        instanceId,
        driver,
        instanceIds: accounts.map((p) => p.instanceId),
        accountNames: accounts.map(nameOf),
        accountCount: accounts.length,
        label: shared ? (PROVIDER_DISPLAY_NAMES[driver] ?? driver) : nameOf(offered),
        from,
        to,
        canUpdate: !reason,
        ...(reason ? { reason } : {}),
        ...(state ? { state } : {}),
        ...(installationId ? { installationId } : {}),
        ...(accountVersion ? { accountVersion } : {}),
        ...(shared && accountVersions ? { accountVersions } : {}),
      });
    }
    items.push(...rows.sort((a, b) => a.instanceId.localeCompare(b.instanceId)));
  }
  return items;
}

function appOffer(desktop: DesktopUpdateState | null): AppUpdateItem | null {
  if (!desktop?.enabled) return null;
  const action = resolveDesktopUpdateButtonAction(desktop);
  const to = action === "install" ? desktop.downloadedVersion : desktop.availableVersion;
  if (action === "none" || !to) return null;
  return {
    kind: "app",
    id: "app",
    label: "Tabs",
    from: desktop.currentVersion,
    to,
    needsDownload: action === "download",
  };
}
export function buildUpdateEverythingItems(
  desktop: DesktopUpdateState | null,
  hosts: readonly ServerConfig[],
): readonly UpdateItem[] {
  const app = appOffer(desktop);
  const providers = buildProviderUpdateItems(hosts);
  return app ? [...providers, app] : providers;
}

export async function runReviewedAppUpdate(
  item: AppUpdateItem,
  bridge: Pick<DesktopBridge, "getUpdateState" | "downloadUpdate" | "installUpdate"> | undefined,
) {
  if (!bridge) throw new Error("App updates are only available in the desktop app.");
  const current = appOffer(await bridge.getUpdateState());
  if (!current || current.from !== item.from || current.to !== item.to)
    throw new Error("The app update changed. Review updates again.");
  if (current.needsDownload) {
    if (!item.needsDownload)
      throw new Error("The download is no longer available. Review updates again.");
    const downloaded = await bridge.downloadUpdate();
    if (
      !downloaded.accepted ||
      !downloaded.completed ||
      downloaded.state.downloadedVersion !== item.to
    ) {
      throw new Error("Tabs could not confirm the download. Check for updates again.");
    }
  }
  const ready = appOffer(await bridge.getUpdateState());
  if (!ready || ready.needsDownload || ready.to !== item.to || ready.from !== item.from)
    throw new Error("The app update changed. Review updates again.");
  const installed = await bridge.installUpdate();
  if (!installed.accepted || !installed.completed)
    throw new Error("Tabs could not start the restart. Try again from About.");
}

export interface UpdateEverythingRunners {
  readonly updateProvider: (item: ProviderUpdateItem) => Promise<void>;
  readonly updateApp: (item: AppUpdateItem) => Promise<void>;
}

/** Serialize shared package managers on each host. Other machines need not wait for its installers. */
export async function runUpdateEverything(
  items: readonly UpdateItem[],
  runners: UpdateEverythingRunners,
  onStatus: (id: string, result: UpdateItemResult) => void,
): Promise<ReadonlyMap<string, UpdateItemResult>> {
  const results = new Map<string, UpdateItemResult>();
  const set = (id: string, result: UpdateItemResult) => {
    results.set(id, result);
    onStatus(id, result);
  };
  const queues = new Map<EnvironmentId, ProviderUpdateItem[]>();
  let app: AppUpdateItem | undefined;
  for (const item of items) {
    if (item.kind === "provider" && !item.canUpdate) continue;
    if (results.has(item.id)) continue;
    set(item.id, { status: "pending" });
    if (item.kind === "app") {
      app = item;
      continue;
    }
    const queue = queues.get(item.environmentId);
    if (queue) queue.push(item);
    else queues.set(item.environmentId, [item]);
  }
  const perform = async (item: UpdateItem) => {
    set(item.id, { status: "running" });
    try {
      if (item.kind === "provider") await runners.updateProvider(item);
      else await runners.updateApp(item);
      set(item.id, { status: "done" });
    } catch (error) {
      set(item.id, {
        status: "failed",
        message:
          error instanceof Error && error.message ? error.message : "The update did not finish.",
      });
    }
  };
  const pending = queues.values();
  const worker = async () => {
    for (const queue of pending) for (const item of queue) await perform(item);
  };
  await Promise.all(Array.from({ length: Math.min(4, queues.size) }, worker));
  if (app) {
    if ([...results.values()].some((r) => r.status === "failed"))
      set(app.id, {
        status: "skipped",
        message: "Restart postponed. Review the failed provider update first.",
      });
    else await perform(app);
  }
  return results;
}
export function describeUpdateItem(item: UpdateItem) {
  return item.from ? item.from + " → " + item.to : item.to;
}
