import { createHmac, randomBytes } from "node:crypto";
import {
  DEFAULT_SERVER_SETTINGS,
  PROVIDER_SECRET_REDACTED,
  providerAccountSchema,
  type ProviderAccountPatch,
  type ProviderInstanceConfig,
  type ProviderInstanceId,
  type ProviderInstanceMutation,
  type ServerSettings,
  type ServerSettingsPatch,
} from "@tabs/contracts";
import { stableStringify } from "@tabs/shared/relaySigning";
import * as Schema from "effect/Schema";

type Checked = Extract<ProviderInstanceMutation, { operation: "edit" | "removeIfUnchanged" }>;
type Config = Readonly<Record<string, unknown>>;
type DefaultDriver = keyof ServerSettings["providers"];

export const checkedAccountMutation = (change: ProviderInstanceMutation): change is Checked =>
  change.operation === "edit" || change.operation === "removeIfUnchanged";

// Compare the effective account, including values never revealed to clients.
// A per-process key prevents offline guesses and invalidates drafts on restart.
const generation = randomBytes(32);
const revision = (target: string, id: string, value: unknown) =>
  createHmac("sha256", generation)
    .update(stableStringify([target, id, value]))
    .digest("base64url");

export function providerAccountVersions(settings: ServerSettings) {
  const versions: Record<string, string> = {};
  for (const [driver, config] of Object.entries(settings.providers)) {
    versions[driver] = revision("default", driver, config);
  }
  for (const [id, account] of Object.entries(settings.providerInstances)) {
    versions[id] = revision("instance", id, account);
  }
  return versions as Readonly<Record<ProviderInstanceId, string>>;
}

function isConfig(value: unknown): value is Config {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function mergeConfig(driver: string, previous: Config, patch: Config, defaults?: Config) {
  const schema = providerAccountSchema(driver);
  if (!schema) return;
  const config = { ...previous };
  for (const [key, value] of Object.entries(patch)) {
    if (!Object.hasOwn(schema.fields, key) || key === "enabled" || value === undefined) return;
    const field = schema.fields[key]!;
    if (value === null) {
      if (defaults && Object.hasOwn(defaults, key)) config[key] = defaults[key];
      else delete config[key];
    } else {
      if (!Schema.is(field)(value) || value === PROVIDER_SECRET_REDACTED) return;
      config[key] = value;
    }
  }
  return config;
}

/** Keep policy choice tracking and explicit credential clears on the normal settings path. */
export function defaultAccountPatch(mutation: ProviderInstanceMutation): ServerSettingsPatch {
  if (mutation.operation !== "edit" || mutation.target !== "default") return {};
  const { driver, changes } = mutation;
  const defaults = DEFAULT_SERVER_SETTINGS.providers[driver as DefaultDriver] as Config | undefined;
  if (!defaults || !Object.hasOwn(DEFAULT_SERVER_SETTINGS.providers, driver)) return {};
  const patch: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(changes.config ?? {})) {
    if (Object.hasOwn(defaults, key)) patch[key] = value === null ? defaults[key] : value;
  }
  if (changes.enabled !== undefined) patch.enabled = changes.enabled;
  return { providers: { [driver]: patch } };
}

function changeInstance(
  stored: ProviderInstanceConfig,
  changes: ProviderAccountPatch,
): ProviderInstanceConfig | undefined {
  const next = { ...stored };
  for (const key of ["displayName", "accentColor"] as const) {
    const value = changes[key];
    if (value === null) delete next[key];
    else if (value !== undefined) next[key] = value;
  }
  if (changes.environment !== undefined) {
    const seen = new Set<string>();
    for (const variable of changes.environment) {
      if (seen.has(variable.name)) return;
      seen.add(variable.name);
      // Saving a blank, masked row can only keep the original hidden slot.
      if (
        variable.valueRedacted &&
        (!variable.sensitive ||
          variable.value !== "" ||
          !stored.environment?.some(
            (v) =>
              v.name === variable.name &&
              v.sensitive &&
              typeof v.value === "string" &&
              (v.valueRedacted || v.value),
          ))
      )
        return;
    }
    if (changes.environment.length === 0) delete next.environment;
    else next.environment = changes.environment;
  }
  if (changes.config) {
    if (stored.config !== undefined && !isConfig(stored.config)) return;
    const merged = mergeConfig(stored.driver, stored.config ?? {}, changes.config);
    if (!merged) return;
    next.config = merged;
  }
  if (changes.enabled !== undefined) {
    next.enabled = changes.enabled;
    // Old clients stored a second switch inside config. Migrate it only
    // when this user explicitly changes the switch.
    if (isConfig(next.config) && Object.hasOwn(next.config, "enabled")) {
      const { enabled: _flag, ...rest } = next.config;
      next.config = rest;
    }
  }
  return next;
}

/** Call under the settings semaphore. Validate against the effective account,
 * then patch the stored one so masked and policy-owned values stay on the server. */
export function applyCheckedAccountChange(
  stored: ServerSettings,
  effective: ServerSettings,
  change: Checked,
): ServerSettings | undefined {
  const { driver, instanceId: id, version } = change;
  const explicit = Object.hasOwn(stored.providerInstances, id);
  if (change.operation === "edit" && change.target === "default") {
    const { changes } = change;
    if (
      explicit ||
      String(id) !== String(driver) ||
      !Object.hasOwn(stored.providers, driver) ||
      Object.hasOwn(effective.providerInstances, id) ||
      changes.displayName !== undefined ||
      changes.accentColor !== undefined ||
      changes.environment !== undefined
    )
      return;
    const key = driver as DefaultDriver;
    if (revision("default", id, effective.providers[key]) !== version) return;
    const config = mergeConfig(
      driver,
      stored.providers[key],
      changes.config ?? {},
      DEFAULT_SERVER_SETTINGS.providers[key],
    );
    if (!config) return;
    if (changes.enabled !== undefined) config.enabled = changes.enabled;
    return { ...stored, providers: { ...stored.providers, [key]: config } };
  }
  const previous = stored.providerInstances[id];
  const account = effective.providerInstances[id];
  if (
    !explicit ||
    !previous ||
    previous.driver !== driver ||
    !account ||
    account.driver !== driver ||
    revision("instance", id, account) !== version
  )
    return;
  const entries = { ...stored.providerInstances };
  if (change.operation === "removeIfUnchanged") {
    // Removing an overlay would silently reactivate the old default account.
    if (Object.hasOwn(stored.providers, id)) return;
    delete entries[id];
  } else {
    const next = changeInstance(previous, change.changes);
    if (!next) return;
    entries[id] = next;
  }
  return { ...stored, providerInstances: entries };
}
