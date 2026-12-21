import {
  PROVIDER_SECRET_REDACTED,
  type ServerConfig,
  type ServerSettings,
  type SettingsSecretValue,
  type UsageLimitSourceConfig,
  UsageLimitSourceId,
} from "@tabs/contracts";
import { builtInSecretProviderDefinitions } from "@tabs/shared/secretProviders/registry";
import { normalizeHttpQuotaEndpoint, normalizeHubEndpoint } from "@tabs/shared/usageLimits";
import * as Equal from "effect/Equal";
import { applyRemoteSettingsFields } from "~/connection/environmentApiRegistry";
import { appAtomRegistry } from "~/state/atomRegistry";
import { policyForLockedSetting } from "~/state/managedPolicy";
import { patchServerSettings, serverConfigAtom } from "~/state/settings";
import type { ProviderSetupBinding } from "./providerSetupConnection";

export type SourceKind = UsageLimitSourceConfig["kind"];
type Sources = ServerSettings["usageLimitSources"];

export const sourceEndpoint = (kind: SourceKind, raw: string) =>
  kind === "http" ? normalizeHttpQuotaEndpoint(raw) : normalizeHubEndpoint(raw);

// Adapted from T3 Code's AddUsageLimitSourceDialog.logic. Copyright (c) 2026 T3 Tools Inc. MIT.
export function sourceIdFromUrl(url: string, sources: Sources, kind: SourceKind) {
  const existing = Object.entries(sources).find(
    ([, source]) => source.kind === kind && sourceEndpoint(kind, source.url) === url,
  );
  if (existing) return UsageLimitSourceId.make(existing[0]);
  const host = new URL(url).host
    .toLowerCase()
    .replace(/[^a-z0-9.-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  const base = kind + "-" + (host || "source");
  let id = base;
  for (let i = 2; Object.hasOwn(sources, id); i++) id = base + "-" + i;
  return UsageLimitSourceId.make(id);
}

export function canEditSource(config: ServerConfig, id?: UsageLimitSourceId) {
  return (
    config.canManageProviders === true &&
    config.environment.capabilities?.httpUsageLimitSources === true &&
    !policyForLockedSetting(
      config.managedPolicy,
      id ? "usageLimitSources." + id : "usageLimitSources",
    )
  );
}

export function validSourceKey(
  key: SettingsSecretValue,
  vaults: ServerSettings["secretProviders"],
) {
  if (typeof key === "string") return !/[\r\n]/.test(key);
  const vault = vaults[key.provider];
  return (
    !!vault &&
    builtInSecretProviderDefinitions.find(vault.kind)?.isReference(key.reference) === true
  );
}

function redactedSource(source: UsageLimitSourceConfig) {
  const key = source.managementKey;
  return typeof key === "string" && key
    ? { ...source, managementKey: PROVIDER_SECRET_REDACTED }
    : source;
}

export function sourceLabel(source: UsageLimitSourceConfig) {
  const url = sourceEndpoint(source.kind, source.url);
  return (
    source.label ||
    (url ? new URL(url).host : source.kind === "http" ? "HTTP quota" : "CLIProxyAPI")
  );
}

/** Read again immediately before writing. Never move a saved credential to a new endpoint,
 * recreate a removed source, or let a reconnect silently switch the destination. */
export async function saveUsageSource(
  owner: ProviderSetupBinding,
  opened: ServerConfig,
  id: UsageLimitSourceId,
  next: UsageLimitSourceConfig | null,
) {
  const before = opened.settings.usageLimitSources[id];
  const live = await owner.read();
  if (
    !owner.current() ||
    owner.id !== opened.environment.environmentId ||
    live.environment.environmentId !== owner.id ||
    !canEditSource(live, id) ||
    !Equal.equals(before, live.settings.usageLimitSources[id]) ||
    (!before && !next)
  )
    throw Error();
  if (next) {
    const url = sourceEndpoint(next.kind, next.url);
    const key = next.managementKey;
    if (
      !url ||
      (before && (before.kind !== next.kind || before.url !== next.url)) ||
      (!before && sourceIdFromUrl(url, live.settings.usageLimitSources, next.kind) !== id) ||
      (next.kind === "cliproxy" && next.enabled && !key) ||
      (key === PROVIDER_SECRET_REDACTED && before?.managementKey !== key) ||
      (next.enabled && !validSourceKey(key, live.settings.secretProviders)) ||
      (typeof key !== "string" &&
        !Equal.equals(
          opened.settings.secretProviders[key.provider],
          live.settings.secretProviders[key.provider],
        ))
    )
      throw Error();
  }
  const saved = await owner.server().updateSettings({ usageLimitSources: { [id]: next } });
  const confirmed = saved.usageLimitSources[id];
  if (!owner.current() || !Equal.equals(confirmed, next ? redactedSource(next) : undefined))
    throw Error();
  // Only the verified, redacted entry is ever merged into the client cache.
  const merge = (current: Sources) => {
    const entries = { ...current };
    if (confirmed) entries[id] = confirmed;
    else delete entries[id];
    return entries;
  };
  if (!owner.primary) {
    applyRemoteSettingsFields(owner.id, opened.settings, {
      usageLimitSources: merge(opened.settings.usageLimitSources),
    });
  } else if (appAtomRegistry.get(serverConfigAtom)?.environment.environmentId === owner.id) {
    patchServerSettings({ usageLimitSources: { [id]: confirmed ?? null } }, (current) =>
      Equal.equals(current.usageLimitSources[id], before)
        ? { ...current, usageLimitSources: merge(current.usageLimitSources) }
        : current,
    );
  }
}
