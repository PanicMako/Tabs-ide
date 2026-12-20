import type { EnvironmentId, ServerProvider } from "@tabs/contracts";

/** A default instance ID such as "codex" may refer to a different account on every machine. */
export async function confirmProviderBilling(
  environmentId: EnvironmentId | undefined,
  provider: ServerProvider,
  confirm: (message: string) => Promise<boolean>,
): Promise<boolean> {
  const source = provider.auth.credentialSource;
  if (!source || !["api_key", "byok", "cloud_credential"].includes(source)) return true;
  const key =
    "tabs.billing-confirmed.v2." + JSON.stringify([environmentId, provider.instanceId, source]);
  try {
    if (environmentId && window.localStorage.getItem(key) === "true") return true;
  } catch {
    // A blocked storage area requires confirmation for each send.
  }
  const name = provider.displayName?.trim() || provider.instanceId;
  const billing = provider.auth.billingLabel ?? provider.auth.label ?? "usage-based credentials";
  const accepted = await confirm(
    `${name} uses ${billing}. Requests may be billed separately from your subscription. ` +
      "Continue and remember this choice for this account on this machine?",
  );
  if (!accepted) return false;
  try {
    if (environmentId) window.localStorage.setItem(key, "true");
  } catch {
    // The user still approved this send.
  }
  return true;
}
