// Update feedback adapted from T3 Code. Copyright (c) 2026 T3 Tools Inc. MIT license.
import {
  PROVIDER_DISPLAY_NAMES,
  type ServerConfig,
  type ServerProviderUpdateStatus,
} from "@tabs/contracts";
import {
  buildProviderUpdateItems,
  type ProviderUpdateItem,
} from "./components/updateEverything.logic";

export interface ProviderUpdateNotice {
  readonly type: "info" | "loading" | "warning" | "error" | "success";
  readonly title: string;
  readonly description: string;
  readonly keys: readonly string[];
}

const inProgress = (status?: ServerProviderUpdateStatus) =>
  status === "queued" || status === "running";

function summary(items: readonly { label: string; machine: string }[]): string {
  const examples = items.slice(0, 2).map((item) => `${item.label} on ${item.machine}`);
  return examples.join(" · ") + (items.length > 2 ? ` · ${items.length - 2} more` : "");
}

// Row IDs include the environment, driver and installation (or unverified account).
export function providerUpdateNotificationKey(item: ProviderUpdateItem): string {
  return releaseKey(item.id, item.to);
}

function releaseKey(owner: string, release: string) {
  return JSON.stringify([owner, release]);
}

/** Keep incompatible releases in the review dialog for context, out of update prompts. */
export function providerOffers(hosts: readonly ServerConfig[]) {
  const blocked = new Map<string, Set<string>>();
  for (const host of hosts) {
    const accounts = new Set<string>();
    for (const provider of host.providers) {
      const compatibility = provider.compatibilityAdvisory?.latestVersionStatus;
      if (
        provider.availability === "unavailable" ||
        compatibility === "unsupported" ||
        compatibility === "broken" ||
        !provider.version ||
        provider.versionAdvisory?.status !== "behind_latest"
      )
        accounts.add(provider.instanceId);
    }
    blocked.set(host.environment.environmentId, accounts);
  }
  return buildProviderUpdateItems(hosts).filter(
    (item) => item.from && !item.instanceIds.some((id) => blocked.get(item.environmentId)?.has(id)),
  );
}

export function providerOfferNotice(
  items: readonly ProviderUpdateItem[],
  dismissed: readonly string[],
  reviewed: ReadonlySet<string>,
  primaryId?: string,
): ProviderUpdateNotice | null {
  // Older Tabs versions persisted one pipe-delimited batch for the primary machine.
  const legacy = new Set(
    dismissed.filter((key) => !key.startsWith("[")).flatMap((key) => key.split("|")),
  );
  const hidden = new Set(dismissed);
  const offers = items
    .filter((item) => {
      const key = providerUpdateNotificationKey(item);
      return (
        !inProgress(item.state?.status) &&
        !hidden.has(key) &&
        !reviewed.has(key) &&
        !(
          item.environmentId === primaryId &&
          item.instanceIds.some((id) => legacy.has(`${id}:${item.to}`))
        )
      );
    })
    .toSorted((a, b) => a.id.localeCompare(b.id));
  const first = offers[0];
  if (!first) return null;
  return {
    type: "info",
    title:
      offers.length === 1
        ? `${first.label} update available`
        : `${offers.length} provider updates available`,
    description:
      offers.length === 1
        ? [
            first.machine,
            `${first.from} → ${first.to}`,
            first.accountCount > 1 ? `${first.accountCount} accounts` : "",
            first.canUpdate ? "" : first.reason,
          ]
            .filter(Boolean)
            .join(" · ")
        : summary(offers),
    keys: offers.map(providerUpdateNotificationKey),
  };
}

interface Observation {
  readonly owner: string;
  readonly activityOfferKey: string | null;
  readonly status: ServerProviderUpdateStatus;
  readonly machine: string;
  readonly label: string;
  readonly version: string | null;
  readonly finishedAt: string | null;
  visible: boolean;
}

/**
 * A successful update usually removes the offer. Track transitions on the
 * underlying accounts instead. Dropping inaccessible hosts also gives each
 * reconnect a clean baseline, without comparing clocks across machines.
 */
export function observeProviderUpdates(
  previous: ReadonlyMap<string, Observation>,
  hosts: readonly ServerConfig[],
  reviewing: boolean,
  target?: { readonly environmentId: string; readonly instanceId: string } | null,
): Map<string, Observation> {
  const next = new Map<string, Observation>();
  const reviewedOwners = new Set<string>();
  const activeOwners = new Set<string>();
  for (const { environment, providers, settings, canManageProviders, managedPolicy } of hosts) {
    if (!canManageProviders || !settings.enableProviderUpdateChecks) continue;
    const allowed = managedPolicy?.limits?.providers?.allowedDrivers;
    for (const provider of providers) {
      if (
        !provider.enabled ||
        !provider.installed ||
        provider.availability === "unavailable" ||
        (allowed && !allowed.includes(provider.driver))
      )
        continue;
      const id = JSON.stringify([
        environment.environmentId,
        provider.driver,
        "account",
        provider.instanceId,
      ]);
      const prior = previous.get(id);
      const status = provider.updateState?.status ?? "idle";
      const finishedAt = provider.updateState?.finishedAt ?? null;
      const active = inProgress(status);
      const samePhase =
        prior &&
        ((prior.status === status && prior.finishedAt === finishedAt) ||
          (active && inProgress(prior.status)));
      const installation = provider.versionAdvisory?.installationId;
      const owner = installation
        ? JSON.stringify([environment.environmentId, provider.driver, "installation", installation])
        : id;
      const release = provider.versionAdvisory?.latestVersion;
      // Keep accounts grouped if the advisory disappears or activation rotates a symlink.
      const trackedOwner =
        prior &&
        status !== "idle" &&
        (samePhase || inProgress(prior.status) || (active && !installation))
          ? prior.owner
          : owner;
      if (
        reviewing &&
        (!target ||
          (target.environmentId === environment.environmentId &&
            target.instanceId === provider.instanceId))
      )
        reviewedOwners.add(trackedOwner);
      if (active) activeOwners.add(trackedOwner);
      const available =
        release && provider.versionAdvisory?.status === "behind_latest"
          ? releaseKey(owner, release)
          : null;
      // A poll can miss a short run, or first report a version when that run fails.
      // Never assume a new release reported alongside success was the attempted one.
      const attempted =
        active || (prior && !samePhase && (status === "failed" || status === "unchanged"));
      next.set(id, {
        owner: trackedOwner,
        activityOfferKey: attempted
          ? inProgress(prior?.status)
            ? (prior?.activityOfferKey ?? available)
            : available
          : null,
        status,
        machine: environment.label,
        label:
          provider.displayName?.trim() ||
          PROVIDER_DISPLAY_NAMES[provider.driver] ||
          provider.driver,
        version: provider.version,
        finishedAt,
        visible: status !== "idle" && (samePhase ? prior.visible : active || !!prior),
      });
    }
  }
  // A targeted review covers every account in its installation. A new run
  // likewise supersedes failures held on another account sharing the updater.
  for (const entry of next.values()) {
    if (
      reviewedOwners.has(entry.owner) ||
      (activeOwners.has(entry.owner) && !inProgress(entry.status))
    )
      entry.visible = false;
  }
  return next;
}

// The toast manager also writes to notification history. Never forward an
// installer message, command or output, which can include paths and secrets.
export function providerActivityNotices(
  observations: ReadonlyMap<string, Observation>,
): ProviderUpdateNotice[] {
  const byOwner = new Map<string, Observation>();
  for (const entry of observations.values()) {
    if (!entry.visible) continue;
    const prior = byOwner.get(entry.owner);
    if (
      !prior ||
      inProgress(entry.status) ||
      (!inProgress(prior.status) && prior.status === "succeeded")
    )
      byOwner.set(entry.owner, entry);
  }
  const distinct = [...byOwner.values()].sort((a, b) => a.owner.localeCompare(b.owner));
  const notices: ProviderUpdateNotice[] = [];
  const running = distinct.filter((entry) => inProgress(entry.status));
  const failures = distinct.filter(
    (entry) => entry.status === "failed" || entry.status === "unchanged",
  );
  const successes = distinct.filter((entry) => entry.status === "succeeded");
  if (running.length) {
    const first = running[0]!;
    notices.push({
      type: "loading",
      title:
        running.length === 1 ? `Updating ${first.label}` : `Updating ${running.length} providers`,
      description:
        running.length === 1
          ? [
              first.machine,
              first.status === "queued" ? "Waiting to start" : "Update in progress",
            ].join(" · ")
          : summary(running),
      keys: running.map((entry) => entry.owner),
    });
  }
  if (failures.length) {
    const failed = failures.some((entry) => entry.status === "failed");
    const first = failures[0]!;
    notices.push({
      type: failed ? "error" : "warning",
      title:
        failures.length > 1
          ? `${failures.length} provider updates need attention`
          : failed
            ? `${first.label} update failed`
            : `${first.label} still needs an update`,
      description:
        failures.length === 1
          ? `Check the installation on ${first.machine} before trying again.`
          : summary(failures),
      keys: failures.map((entry) => entry.owner),
    });
  }
  if (successes.length) {
    const first = successes[0]!;
    notices.push({
      type: "success",
      title:
        successes.length === 1 ? `${first.label} updated` : `${successes.length} providers updated`,
      description:
        successes.length === 1
          ? [first.machine, first.version].filter(Boolean).join(" · ")
          : summary(successes),
      keys: successes.map((entry) => entry.owner),
    });
  }
  return notices;
}
