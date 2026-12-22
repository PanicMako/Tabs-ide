import { isPersonalProfile, machineAllowed, subscribeCustomerProfiles } from "./customerProfiles";

export interface LegacySocketTarget {
  readonly environmentId: string | null;
  readonly url: string | null;
}

let blocked = false;
const listeners = new Set<() => void>();

export function subscribeLegacySocketBlocked(listener: () => void): () => void {
  let previous = isLegacySocketBlocked();
  const update = () => {
    const next = isLegacySocketBlocked();
    if (previous === next) return;
    previous = next;
    listener();
  };
  // A blocked startup has no transport to publish later changes to the profile.
  const unsubscribe = subscribeCustomerProfiles(update);
  listeners.add(update);
  return () => {
    unsubscribe();
    listeners.delete(update);
  };
}

export function isLegacySocketBlocked(): boolean {
  if (blocked) return true;
  // The root route can check startup access before it creates the primary API.
  const target = legacySocketTarget();
  return target?.url === null && (!target.environmentId || !machineAllowed(target.environmentId));
}

/** Keep an invalidated primary hidden until the user starts a new primary session. */
export function setLegacySocketBlocked(next: boolean) {
  if (blocked === next) return;
  blocked = next;
  for (const listener of listeners) listener();
}

export function legacySocketTarget(): LegacySocketTarget | null {
  if (typeof window === "undefined") return null;
  const params = new URLSearchParams(window.location?.search ?? "");
  const candidate = params.get("tabsWsUrl")?.trim();
  if (!candidate) return null;
  // A link's claimed ID cannot authenticate its URL. In a customer profile,
  // connect only through the saved target for that ID, including the first open.
  return {
    environmentId: params.get("tabsEnvironmentId")?.trim() || null,
    url: isPersonalProfile() ? candidate : null,
  };
}

let connected: { readonly environmentId: string; readonly origin: string } | null = null;

/** Retain only the origin of the catalog-backed legacy transport, never its ticket. */
export function bindLegacySocketOrigin(environmentId: string, socketUrl: string) {
  const origin = new URL(socketUrl).origin.replace(/^ws/, "http");
  const current = { environmentId, origin };
  connected = current;
  return () => {
    if (connected === current) connected = null;
  };
}

/** Undefined selects the normal local origin. Null withholds an unverified preview. */
export function legacySocketOrigin(environmentId?: string): string | null | undefined {
  if (blocked) return null;
  if (connected) {
    if (environmentId !== undefined && environmentId !== connected.environmentId) return null;
    return machineAllowed(connected.environmentId) ? connected.origin : null;
  }
  const target = legacySocketTarget();
  if (!target) return undefined;
  if (!target.url) return null;
  try {
    return new URL(target.url).origin.replace(/^ws/, "http");
  } catch {
    return null;
  }
}
