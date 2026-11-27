import type { ManagedPolicySummary } from "@tabs/contracts";

export function policyForLockedSetting(
  policy: ManagedPolicySummary | undefined,
  path: string,
): ManagedPolicySummary | undefined {
  return policy?.lockedSettings.some((key) => path === key || path.startsWith(`${key}.`))
    ? policy
    : undefined;
}

export function managedPolicySupportUrl(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const url = URL.parse(value);
  if (!url || (url.protocol !== "https:" && url.protocol !== "http:")) return undefined;
  if (url.username || url.password) return undefined;
  return url.href;
}
