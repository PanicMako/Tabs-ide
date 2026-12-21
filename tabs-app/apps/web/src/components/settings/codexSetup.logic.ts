import type {
  ProviderAuthState,
  ProviderInstallState,
  ProviderInstanceId,
  ServerConfig,
} from "@tabs/contracts";
import { codexAuthorizationRequest } from "@tabs/shared/codexAuthHandoff";
import { accountFolderError, accountFolderFieldFor } from "./addProvider.logic";
import { managedProviderFields } from "./providerSettings.shared";

export function managedCodexConfig(
  value: unknown,
): value is Record<string, unknown> & { setupMode: "managed" } {
  return (
    !!value && typeof value === "object" && "setupMode" in value && value.setupMode === "managed"
  );
}

export function managedCodexProvider(config: ServerConfig, id: ProviderInstanceId) {
  const instance = config.settings.providerInstances[id];
  if (instance && (instance.driver !== "codex" || instance.enabled === false)) return;
  const settings = instance
    ? instance.config
    : id === "codex"
      ? config.settings.providers.codex
      : null;
  if (!managedCodexConfig(settings)) return;
  return config.providers.find(
    (entry) =>
      entry.instanceId === id &&
      entry.enabled &&
      entry.driver === "codex" &&
      entry.setup?.canAuthenticate,
  );
}

/** Never let a managed secondary account fall back to the machine's default CLI login. */
export function existingCodexConfiguration(config: ServerConfig, id: ProviderInstanceId) {
  const provider = managedCodexProvider(config, id);
  const locked = managedProviderFields(config.managedPolicy, "codex");
  if (!provider || locked.includes("config.setupMode")) return;
  const instances = config.settings.providerInstances;
  const instance = instances[id];
  if (!instance) return { kind: "default" } as const;
  const previous = instance.config;
  if (!managedCodexConfig(previous)) return;
  const next = { ...previous, setupMode: "existing" } as Record<string, unknown>;
  if (id !== "codex") {
    const field = accountFolderFieldFor("codex")!;
    const folder = typeof previous.shadowHomePath === "string" && previous.shadowHomePath.trim();
    if (!folder && locked.includes("config.shadowHomePath")) return;
    const path = folder || field.suggest(id);
    const { [id]: _selected, ...others } = instances;
    if (accountFolderError(field, path, others)) return;
    if (typeof previous.homePath === "string" && previous.homePath.trim() === path) return;
    next.shadowHomePath = path;
  }
  return { kind: "instance", instance: { ...instance, config: next } } as const;
}

// Adapted from T3 Code's CodexSetupSection.logic. Copyright (c) 2026 T3 Tools Inc. MIT license.
export function installingCodex(state: ProviderInstallState | null) {
  return (
    state?.phase === "downloading" || state?.phase === "extracting" || state?.phase === "verifying"
  );
}

/** A local runtime may be reused immediately, without an operation ID. */
export function matchingInstall(
  started: ProviderInstallState,
  current: ProviderInstallState | null,
) {
  if (started.driver !== "codex") return null;
  if (!installingCodex(started)) return started;
  return started.operationId &&
    current?.driver === started.driver &&
    current.operationId === started.operationId
    ? current
    : started;
}

export function codexSignInRequest(auth: ProviderAuthState | null, flowId: string | null) {
  if (!flowId || auth?.flowId !== flowId || auth.phase !== "waiting") return;
  const interaction = auth.interaction;
  if (
    interaction &&
    (interaction.type !== "browser" ||
      interaction.requiresConsent ||
      interaction.callbackKind === "code" ||
      interaction.acceptsCallback === false)
  )
    return;
  const url = interaction?.url ?? auth.authorizationUrl;
  if (!url) return;
  try {
    return codexAuthorizationRequest(url);
  } catch {
    return;
  }
}
