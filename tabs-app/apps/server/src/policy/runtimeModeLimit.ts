import {
  DEFAULT_SERVER_SETTINGS,
  type ManagedPolicySummary,
  type RuntimeMode,
  type ServerSettings,
} from "@tabs/contracts";
import { runtimeModeExceeds } from "@tabs/shared/serverSettings";
import { disallowedDriverReason } from "./managedProviders.ts";

export function runtimeModeLimitReason(
  policy: ManagedPolicySummary | undefined,
  mode: RuntimeMode,
): string | undefined {
  const ceiling = policy?.limits?.maxRuntimeMode;
  if (!policy || !runtimeModeExceeds(mode, ceiling)) return undefined;
  return `${policy.organization} limits agent access to ${ceiling}. Lower this thread's access to continue.`;
}

function hasRestrictedRuntimeMode(policy: ManagedPolicySummary | undefined): boolean {
  return runtimeModeExceeds("full-access", policy?.limits?.maxRuntimeMode);
}

/**
 * Only adapters whose native permission controls have been verified for a
 * managed launch can run with a ceiling below Full access.
 */
function supportsRestrictedRuntimeMode(driver: string): boolean {
  return driver === "codex" || driver === "claudeAgent";
}

export function providerRuntimeModeLimitReason(
  policy: ManagedPolicySummary | undefined,
  driver: string,
  runtime: {
    readonly runtimeMode: RuntimeMode;
    readonly approvalPolicy?: unknown;
    readonly sandboxPolicy?: unknown;
  },
): string | undefined {
  const denied = disallowedDriverReason(policy, driver);
  if (denied !== undefined || !hasRestrictedRuntimeMode(policy)) return denied;
  return (
    runtimeModeLimitReason(policy, runtime.runtimeMode) ??
    (!supportsRestrictedRuntimeMode(driver)
      ? `Provider ${driver} cannot enforce this environment's managed access limit.`
      : runtime.approvalPolicy !== undefined || runtime.sandboxPolicy !== undefined
        ? "Custom approval and sandbox policies are unavailable under managed access."
        : undefined)
  );
}

/**
 * The registry hydrates from both settings shapes. Keep user choices on disk
 * and start verified providers with built-in launch config and no instance
 * environment. Disabled drivers still retain their identities and labels.
 */
export function applyManagedProviderLaunchSettings(
  settings: ServerSettings,
  policy: ManagedPolicySummary | undefined,
): ServerSettings {
  if (!hasRestrictedRuntimeMode(policy)) return settings;
  const providers = { ...DEFAULT_SERVER_SETTINGS.providers };
  function preserveLegacyChoices<K extends keyof ServerSettings["providers"]>(driver: K) {
    const current = settings.providers[driver];
    providers[driver] = {
      ...providers[driver],
      enabled: supportsRestrictedRuntimeMode(driver) && current.enabled,
      customModels: current.customModels,
    };
  }
  for (const driver of Object.keys(providers) as Array<keyof typeof providers>) {
    preserveLegacyChoices(driver);
  }
  const providerInstances = Object.fromEntries(
    Object.entries(settings.providerInstances).map(([id, instance]) => {
      const { config, environment: _environment, ...metadata } = instance;
      const choices =
        config !== null && typeof config === "object" && "customModels" in config
          ? { customModels: config.customModels }
          : {};
      const enabled = supportsRestrictedRuntimeMode(instance.driver) ? instance.enabled : false;
      return [
        id,
        {
          ...metadata,
          ...(enabled === undefined ? {} : { enabled }),
          config: choices,
        },
      ];
    }),
  );
  return { ...settings, providers, providerInstances };
}
