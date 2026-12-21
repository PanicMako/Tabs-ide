import {
  ProviderDriverKind,
  ProviderInstanceId,
  providerAccountSchema,
  type ProviderAccountPatch,
  type ProviderInstanceConfig,
  type ProviderInstanceMutation,
  type ServerConfig,
  type ProviderSettingsFormAnnotation,
  isSecretReference,
  acceptsSecretReference,
  providerCredentialDestination,
  providerCredentialFields,
  PROVIDER_SECRET_REDACTED,
} from "@tabs/contracts";
import { builtInSecretProviderDefinitions } from "@tabs/shared/secretProviders/registry";
import * as Schema from "effect/Schema";
import { accountFolderError, accountFolderFieldFor } from "./addProvider.logic";

export type AccountConfig = Readonly<Record<string, unknown>>;
export interface EditableAccount {
  readonly instanceId: ProviderInstanceId;
  readonly driver: ProviderDriverKind;
  readonly target: "instance" | "default";
  readonly version: string;
  readonly instance: ProviderInstanceConfig;
  readonly config: AccountConfig;
}

/** Seed from a single fresh snapshot. Never substitute an identically named
 * default after an explicit account disappears. */
export function editableAccount(
  snapshot: ServerConfig,
  id: string,
  driver: string,
): EditableAccount | null {
  const instanceId = ProviderInstanceId.make(id);
  const version = snapshot.providerAccountVersions?.[instanceId];
  if (snapshot.canManageProviders !== true || typeof version !== "string" || !version) return null;
  const { providers, providerInstances } = snapshot.settings;
  const explicit = Object.hasOwn(providerInstances, id);
  const builtin =
    !explicit && driver === id && Object.hasOwn(providers, driver)
      ? providers[driver as keyof typeof providers]
      : undefined;
  const instance = explicit
    ? providerInstances[instanceId]
    : builtin
      ? { driver: ProviderDriverKind.make(driver), enabled: builtin.enabled, config: builtin }
      : null;
  if (!instance || instance.driver !== driver) return null;
  const config = instance.config ?? {};
  if (typeof config !== "object" || Array.isArray(config)) return null;
  return {
    instanceId,
    driver: instance.driver,
    target: explicit ? "instance" : "default",
    version,
    instance,
    config: config as AccountConfig,
  };
}

export function editAccount(
  account: EditableAccount,
  changes: ProviderAccountPatch,
): ProviderInstanceMutation {
  const { instanceId, driver, target, version } = account;
  return { operation: "edit", instanceId, driver, version, target, changes };
}

export interface AccountField extends ProviderSettingsFormAnnotation {
  readonly key: string;
  readonly title: string;
  readonly description?: string | undefined;
  readonly references: boolean;
  readonly schema: Schema.Top;
}

export function accountFields(driver: string, config: AccountConfig): AccountField[] {
  const schema = providerAccountSchema(driver);
  if (!schema) return [];
  const order = Schema.resolveAnnotations(schema)?.providerSettingsFormSchema?.order ?? [];
  return order.flatMap((key): AccountField[] => {
    const field = schema.fields[key];
    if (!field) return [];
    const annotation = Schema.resolveAnnotationsKey(field);
    const form = annotation?.providerSettingsForm;
    if (form?.hidden) return [];
    if (driver === "codex" && config.setupMode === "managed") return [];
    if (driver === "acpRegistry" && (key === "source" || key === "agentId")) return [];
    if (driver === "antigravity" && !config[key]) {
      const method = config.authMethod ?? "oauth-personal";
      if (key === "apiKey" && method !== "gemini-api-key" && method !== "agent-platform") return [];
      if (
        (key === "gcpProject" || key === "gcpLocation") &&
        method !== "oauth-business" &&
        method !== "agent-platform"
      )
        return [];
    }
    return [
      {
        ...form,
        key,
        schema: field,
        title: annotation?.title ?? (key === "binaryPath" ? "Binary path" : key),
        description: annotation?.description,
        references: acceptsSecretReference(field),
      },
    ];
  });
}

export function clearedCredentials(driver: string, before: AccountConfig, after: AccountConfig) {
  return (providerCredentialFields.get(driver) ?? []).filter(
    (field) =>
      !!before[field.key] &&
      before[field.key] === after[field.key] &&
      providerCredentialDestination(field, before) !== providerCredentialDestination(field, after),
  );
}

export function accountConfigError(
  snapshot: ServerConfig,
  account: EditableAccount,
  patch: AccountConfig,
) {
  const { driver, instanceId, target } = account;
  const config = { ...account.config, ...patch };
  const fields = accountFields(driver, config);
  for (const field of fields) {
    const value = patch[field.key];
    if (value == null) continue;
    if (isSecretReference(value)) {
      const source = snapshot.settings.secretProviders[value.provider];
      if (
        !source ||
        !builtInSecretProviderDefinitions.find(source.kind)?.isReference(value.reference)
      )
        return "Check the selected vault and enter a valid secret reference.";
    }
    if (value === PROVIDER_SECRET_REDACTED || !Schema.is(field.schema)(value))
      return field.key === "autoCompactWindow"
        ? "Enter 100,000 to 1,000,000 tokens without commas."
        : "Check " + field.title + ".";
  }
  if (
    driver === "antigravity" &&
    ["authMethod", "apiKey", "gcpProject", "gcpLocation"].some((key) => key in patch)
  ) {
    const project = config.gcpProject && config.gcpLocation;
    if (config.authMethod === "oauth-business" && !project)
      return "Gemini Enterprise needs a GCP project and location.";
    if (config.authMethod === "gemini-api-key" && !config.apiKey) return "Enter a Gemini API key.";
    if (config.authMethod === "agent-platform" && !config.apiKey && !project)
      return "Enter an API key or both a GCP project and location.";
  }
  if (driver === "acpRegistry" && config.source === "local" && !config.commandPath)
    return "Enter the local command to start this agent.";
  const folder = accountFolderFieldFor(driver);
  if (
    folder &&
    (folder.configKey in patch || "homePath" in patch) &&
    target === "instance" &&
    String(instanceId) !== String(driver)
  ) {
    const { [instanceId]: _current, ...others } = snapshot.settings.providerInstances;
    const path = String(config[folder.configKey] ?? "");
    if (driver === "codex" && path && config.homePath === path)
      return "Choose a login folder separate from the shared Codex home.";
    if (path || folder.configKey in patch) return accountFolderError(folder, path, others);
  }
  return null;
}
