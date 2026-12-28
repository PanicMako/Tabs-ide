/** A hostname reported by an authority that can prove which environment owns the live tunnel. */
export interface ManagedGuestHostBinding {
  readonly environmentId: string;
  readonly tunnelId: string;
  readonly hostname: string;
  readonly connected: boolean;
}

/**
 * Build a share origin only from a live, environment-matched managed tunnel binding.
 * Tabs currently has no production resolver for this binding, so callers must fail closed when
 * they cannot obtain an authoritative record.
 */
export function guestShareOriginFromBinding(input: {
  readonly expectedEnvironmentId: string;
  readonly expectedTunnelId: string;
  readonly binding: ManagedGuestHostBinding | null;
}): string | null {
  const { binding } = input;
  if (
    binding === null ||
    !binding.connected ||
    binding.environmentId !== input.expectedEnvironmentId ||
    binding.tunnelId !== input.expectedTunnelId
  ) {
    return null;
  }
  const hostname = binding.hostname.toLowerCase();
  const labels = hostname.split(".");
  if (
    hostname.length > 253 ||
    hostname.includes(":") ||
    labels.length < 2 ||
    labels.every((part) => /^\d+$/.test(part)) ||
    labels.some((part) => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(part))
  ) {
    return null;
  }
  return `https://${hostname}`;
}
