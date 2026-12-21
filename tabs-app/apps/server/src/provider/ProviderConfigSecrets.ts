// Adapted from T3 Code's settingsSecrets.ts. Copyright (c) 2026 T3 Tools Inc. MIT license.
import { createHash } from "node:crypto";
import {
  PROVIDER_SECRET_REDACTED as marker,
  isSecretReference,
  providerCredentialDestination,
  providerCredentialFields,
  type ServerSettings,
  type ServerSettingsPatch,
  type SettingsSecretValue,
} from "@tabs/contracts";
import type { ProviderSecretName } from "./ProviderSecretStore.ts";

type Config = Readonly<Record<string, unknown>>;

const oldKeychainNames = new Map<string, ProviderSecretName>([
  ["droid.apiKey", "droid.api-key"],
  ["openrouter.apiKey", "openrouter.api-key"],
  ["kilo.serverPassword", "kilo.server-password"],
  ["opencode.serverPassword", "opencode.server-password"],
  ["copilot.token", "copilot.github-token"],
  ["copilot.byokApiKey", "copilot.byok-api-key"],
]);

interface Slot {
  id: string;
  driver: string;
  field: string;
  value: SettingsSecretValue;
  destination: string;
  secretName: string;
  legacyKey?: ProviderSecretName;
  legacyDestination: boolean;
  defaultSlot: boolean;
}

function mapCredentials(
  settings: ServerSettings,
  visit: (slot: Slot) => SettingsSecretValue,
): ServerSettings {
  const mapConfig = (driver: string, instanceId: string | null, config: Config) => {
    let next: Record<string, unknown> | undefined;
    for (const field of providerCredentialFields.get(driver) ?? []) {
      if (!Object.hasOwn(config, field.key)) continue;
      const raw = config[field.key];
      // Generic account configs arrive as unknown JSON. Never echo extra data
      // bundled into a reference or an ill-formed credential object.
      const value =
        typeof raw === "string"
          ? raw
          : isSecretReference(raw)
            ? { provider: raw.provider, reference: raw.reference }
            : "";
      // Separate default settings from an explicit account with the same name.
      const id = JSON.stringify([driver, instanceId, field.key]);
      const destination = providerCredentialDestination(field, config);
      const legacyDestination =
        instanceId === null &&
        destination === providerCredentialDestination(field, {}) &&
        oldKeychainNames.has(driver + "." + field.key);
      const legacyKey =
        legacyDestination &&
        config.enabled === true &&
        !Object.hasOwn(settings.providerInstances, driver)
          ? oldKeychainNames.get(driver + "." + field.key)
          : undefined;
      // Include the destination in the store name so even a hand-edited address cannot reuse a key.
      const secretName =
        "provider-config-" +
        createHash("sha256")
          .update(JSON.stringify([id, destination]))
          .digest("hex");
      const replacement = visit({
        id,
        driver,
        field: field.key,
        value,
        destination,
        secretName,
        legacyDestination,
        defaultSlot: instanceId === null,
        ...(legacyKey ? { legacyKey } : {}),
      });
      if (replacement !== raw) (next ??= { ...config })[field.key] = replacement;
    }
    return next ?? config;
  };
  const providers = Object.fromEntries(
    Object.entries(settings.providers).map(([driver, config]) => [
      driver,
      mapConfig(driver, null, config),
    ]),
  ) as ServerSettings["providers"];
  const providerInstances = Object.fromEntries(
    Object.entries(settings.providerInstances).map(([id, entry]) => {
      const { config } = entry;
      if (!config || typeof config !== "object" || Array.isArray(config)) return [id, entry];
      const mapped = mapConfig(entry.driver, id, config as Config);
      return [id, mapped === config ? entry : { ...entry, config: mapped }];
    }),
  ) as ServerSettings["providerInstances"];
  return { ...settings, providers, providerInstances };
}

export function redactProviderConfig(settings: ServerSettings) {
  return mapCredentials(settings, ({ value }) =>
    typeof value === "string" && value ? marker : value,
  );
}

export function credentialReads(settings: ServerSettings) {
  const reads: Slot[] = [];
  mapCredentials(settings, (slot) => {
    if (slot.value === marker || (!slot.value && slot.legacyKey)) reads.push(slot);
    return slot.value;
  });
  return reads;
}

export function withProviderCredentials(
  settings: ServerSettings,
  values: ReadonlyMap<string, string>,
) {
  return mapCredentials(settings, (slot) => values.get(slot.secretName) ?? slot.value);
}

type Change = { secretName: string } & (
  | { kind: "write"; value: Uint8Array }
  | { kind: "remove"; operation: "remove-stale-secret" }
);
const encoder = new TextEncoder();

/** Plan changes before touching the store so provider keys participate in the
 * same rollback as the settings file and sensitive environment variables. */
export function planProviderCredentials(
  current: ServerSettings,
  next: ServerSettings,
  patch: ServerSettingsPatch = {},
) {
  const previous = new Map<string, Slot>();
  mapCredentials(current, (slot) => {
    previous.set(slot.id, slot);
    return slot.value;
  });
  const changes: Change[] = [];
  const remove = (slot: Slot) => {
    // A cleared default must never revive the pre-instance Keychain credential.
    if (slot.legacyDestination)
      changes.push({ kind: "write", secretName: slot.secretName, value: new Uint8Array() });
    else if (slot.value === marker)
      changes.push({
        kind: "remove",
        operation: "remove-stale-secret",
        secretName: slot.secretName,
      });
  };
  const settings = mapCredentials(next, (slot) => {
    const old = previous.get(slot.id);
    previous.delete(slot.id);
    let value = slot.value;
    const moved = old && old.destination !== slot.destination;
    if (moved) {
      remove(old);
      if (
        value === old.value ||
        value === marker ||
        (isSecretReference(value) &&
          isSecretReference(old.value) &&
          value.provider === old.value.provider &&
          value.reference === old.value.reference)
      )
        value = "";
    }
    if (moved && !value && slot.legacyDestination) remove(slot);
    if (value === marker) value = old?.value ?? "";
    if (typeof value === "string" && value) {
      if (value !== marker)
        changes.push({ kind: "write", secretName: slot.secretName, value: encoder.encode(value) });
      return marker;
    }
    const request = patch.providers?.[slot.driver as keyof ServerSettings["providers"]];
    if (
      !moved &&
      old &&
      (old.value === marker ||
        (slot.defaultSlot && request && Object.hasOwn(request, slot.field) && slot.value === ""))
    )
      remove(old);
    return value;
  });
  for (const old of previous.values()) remove(old);
  return { settings, changes };
}
