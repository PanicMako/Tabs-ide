import type { ManagedPolicySummary, ProviderInstanceId, ServerSettings } from "@tabs/contracts";

export function disallowedDriverReason(
  policy: ManagedPolicySummary | undefined,
  driver: string,
): string | undefined {
  const allowed = policy?.limits?.providers?.allowedDrivers;
  if (!policy || allowed === undefined || allowed.some((candidate) => candidate === driver))
    return undefined;
  return `${policy.organization} does not allow the ${driver} provider driver in this environment.`;
}

export function disallowedSelectionReason(
  policy: ManagedPolicySummary | undefined,
  settings: ServerSettings,
  instanceId: ProviderInstanceId,
): string | undefined {
  return disallowedDriverReason(
    policy,
    settings.providerInstances[instanceId]?.driver ?? instanceId,
  );
}
