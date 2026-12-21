import type { ServerProvider } from "@tabs/contracts";

/** A transient probe error need not prevent a retry with an installed, signed-in CLI. */
export function modelAccountBlock(provider: ServerProvider | undefined): string | null {
  if (!provider) return "Account unavailable on this machine";
  if (!provider.enabled || provider.status === "disabled") return "Disabled in Settings";
  if (provider.availability === "unavailable") return provider.unavailableReason ?? "Unavailable";
  if (provider.capabilities?.agentSessions === "unsupported")
    return "Text generation only. Interactive agent messages are unavailable.";
  if (!provider.installed) return provider.message || "Not installed";
  if (provider.auth.status === "unauthenticated") return "Sign in";
  if (provider.auth.status === "authenticated_unentitled")
    return provider.message || "This account needs an active subscription.";
  return null;
}

export function modelAccountNotice(provider: ServerProvider | undefined): string | null {
  const blocked = modelAccountBlock(provider);
  if (blocked) return blocked;
  if (provider?.status === "warning")
    return provider.message || "This account has limited availability.";
  if (provider?.status === "error")
    return provider.message || "Status check failed. You can retry this account.";
  return null;
}

export function visibleAccountModels<T extends { slug: string; isCustom?: boolean }>(
  catalog: ReadonlyArray<T>,
  hiddenModels: ReadonlyArray<string> | undefined,
  selectedSlug: string | undefined,
): T[] {
  const hidden = new Set(hiddenModels);
  const seen = new Set<string>();
  return catalog.filter(({ slug, isCustom }) => {
    if (seen.has(slug) || (hidden.has(slug) && slug !== selectedSlug && !isCustom)) return false;
    seen.add(slug);
    return true;
  });
}
