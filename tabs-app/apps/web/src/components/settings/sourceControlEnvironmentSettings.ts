import type { NativeApi, SecretProviderId, ServerConfig, ServerSettings } from "@tabs/contracts";
import { builtInSecretProviderDefinitions } from "@tabs/shared/secretProviders/registry";
import { encodeStoredReference } from "@tabs/shared/secretProviders/storedReference";

export interface SourceControlEnvironmentOption {
  readonly environmentId: string;
  readonly label: string;
  readonly config: ServerConfig;
  readonly isPrimary: boolean;
}

/**
 * Builds the ordered list of connected server environments whose source-control
 * settings can be viewed or updated from Settings.
 */
export function resolveSourceControlEnvironments(
  primary: ServerConfig | null,
  remotes: ReadonlyMap<string, ServerConfig>,
): ReadonlyArray<SourceControlEnvironmentOption> {
  const options: Array<SourceControlEnvironmentOption> = [];
  const seen = new Set<string>();

  if (primary) {
    seen.add(primary.environment.environmentId);
    options.push({
      environmentId: primary.environment.environmentId,
      label: primary.environment.label,
      config: primary,
      isPrimary: true,
    });
  }

  for (const [environmentId, config] of remotes) {
    if (seen.has(environmentId) || config.environment.environmentId !== environmentId) continue;
    seen.add(environmentId);
    options.push({
      environmentId: config.environment.environmentId,
      label: config.environment.label,
      config,
      isPrimary: false,
    });
  }

  return options;
}

export function resolveSelectedSourceControlEnvironment(
  environments: ReadonlyArray<SourceControlEnvironmentOption>,
  selectedEnvironmentId: string | null,
): SourceControlEnvironmentOption | null {
  if (environments.length === 0) return null;
  if (selectedEnvironmentId !== null) {
    return environments.find((entry) => entry.environmentId === selectedEnvironmentId) ?? null;
  }
  return environments[0] ?? null;
}

/**
 * Encodes a pasted token or secret-provider reference (such as `op://...`) against
 * the owning environment's configured secret providers so references stay scoped
 * to the server that resolves them.
 */
export function encodeSourceControlTokenForEnvironment(
  typed: string,
  secretProviders: ServerSettings["secretProviders"] | undefined,
): string {
  const trimmed = typed.trim();
  if (trimmed.length === 0 || !secretProviders) return trimmed;
  const owner = Object.entries(secretProviders).find(
    ([, config]) =>
      builtInSecretProviderDefinitions.find(config.kind)?.isReference(trimmed) === true,
  );
  return owner
    ? encodeStoredReference({ provider: owner[0] as SecretProviderId, reference: trimmed })
    : trimmed;
}

export async function readPinnedSourceControlConfig(
  api: Pick<NativeApi["server"], "getConfig">,
  environmentId: string,
  isCurrentConnection: () => boolean,
): Promise<ServerConfig | null> {
  const owner = await api.getConfig();
  return owner.environment.environmentId === environmentId && isCurrentConnection() ? owner : null;
}

/** Prevent a known reference format from being saved as a literal token. */
export function prepareSourceControlTokenForEnvironment(
  draft: string,
  secretProviders: ServerSettings["secretProviders"],
): string | null {
  const trimmed = draft.trim();
  const token = encodeSourceControlTokenForEnvironment(trimmed, secretProviders);
  return token === trimmed &&
    builtInSecretProviderDefinitions.definitions.some((definition) =>
      definition.isReference(trimmed),
    )
    ? null
    : token;
}
