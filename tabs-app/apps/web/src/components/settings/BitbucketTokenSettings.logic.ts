import type {
  SecretProviderId,
  ServerConfig,
  ServerSettings,
  ServerSettingsPatch,
} from "@tabs/contracts";
import { builtInSecretProviderDefinitions } from "@tabs/shared/secretProviders/registry";
import { encodeStoredReference } from "@tabs/shared/secretProviders/storedReference";
import { validateBitbucketAccountEmail } from "@tabs/shared/sourceControl";

export interface BitbucketEnvironmentOption {
  readonly environmentId: string;
  readonly label: string;
  readonly config: ServerConfig;
  readonly isPrimary: boolean;
}

/**
 * Builds the ordered list of connected server environments whose Bitbucket host
 * settings can be viewed or updated from Settings.
 */
export function resolveBitbucketEnvironments(
  primary: ServerConfig | null,
  remotes: ReadonlyMap<string, ServerConfig>,
): ReadonlyArray<BitbucketEnvironmentOption> {
  const options: Array<BitbucketEnvironmentOption> = [];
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

export function resolveSelectedBitbucketEnvironment(
  environments: ReadonlyArray<BitbucketEnvironmentOption>,
  selectedEnvironmentId: string | null,
): BitbucketEnvironmentOption | null {
  if (environments.length === 0) return null;
  if (selectedEnvironmentId !== null) {
    return environments.find((entry) => entry.environmentId === selectedEnvironmentId) ?? null;
  }
  return environments[0] ?? null;
}

/**
 * Encodes a pasted token or secret-provider reference (such as `op://...`) against
 * the owning environment's configured secret providers so references stay scoped
 * to that environment rather than leaking across hosts.
 */
export function encodeBitbucketTokenForEnvironment(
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

export type BitbucketEmailSavePlan =
  | { readonly ok: false; readonly error: string }
  | {
      readonly ok: true;
      readonly normalized: string;
      readonly changed: boolean;
      readonly patch: ServerSettingsPatch;
    };

/**
 * Plans a standalone update for the non-secret `bitbucket.email` option without
 * modifying stored secret tokens.
 */
export function planBitbucketEmailSave(draft: string, savedEmail: string): BitbucketEmailSavePlan {
  const validation = validateBitbucketAccountEmail(draft);
  if (!validation.valid) {
    return {
      ok: false,
      error: validation.error ?? "Enter a valid Atlassian account email address.",
    };
  }
  return {
    ok: true,
    normalized: validation.normalized,
    changed: validation.normalized !== savedEmail,
    patch: { bitbucket: { email: validation.normalized } },
  };
}
