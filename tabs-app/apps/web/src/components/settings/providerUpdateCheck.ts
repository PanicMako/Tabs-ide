import type { NativeApi, ServerConfig } from "@tabs/contracts";
import type { ProviderSetupBinding } from "./providerSetupConnection";

type CheckBinding = Pick<ProviderSetupBinding, "id" | "current" | "read" | "onDisconnect"> & {
  server(): Pick<NativeApi["server"], "refreshProviders">;
};

export function providerCheckBlocker(config: ServerConfig) {
  if (config.canManageProviders !== true) return "read-only" as const;
  if (config.settings.enableProviderUpdateChecks !== true) return "disabled" as const;
  if (config.environment.capabilities?.providerUpdateChecks !== true) return "unsupported" as const;
  return null;
}

export type ProviderCheckStatus =
  | NonNullable<ReturnType<typeof providerCheckBlocker>>
  | "checking"
  | "disconnected"
  | "failed"
  | "empty"
  | "available"
  | "unknown"
  | "checked";

/** Check the same connection the user saw. Never fall back to model discovery on older hosts. */
export async function checkProviderUpdates(
  config: ServerConfig,
  bind: (config: ServerConfig) => CheckBinding | null,
): Promise<ProviderCheckStatus> {
  const blocked = providerCheckBlocker(config);
  if (blocked) return blocked;
  let unsubscribe: (() => void) | undefined;
  try {
    const binding = bind(config);
    if (!binding || binding.id !== config.environment.environmentId || !binding.current()) {
      return "disconnected";
    }
    let disconnected = false;
    const closed = new Promise<"disconnected">((resolve) => {
      unsubscribe = binding.onDisconnect?.(() => {
        disconnected = true;
        resolve("disconnected");
      });
    });
    const check = async (): Promise<ProviderCheckStatus> => {
      const live = await binding.read();
      if (disconnected || !binding.current() || live.environment.environmentId !== binding.id) {
        return "disconnected";
      }
      const reason = providerCheckBlocker(live);
      if (reason) return reason;
      const { providers } = await binding.server().refreshProviders({ checkForUpdates: true });
      if (disconnected || !binding.current()) return "disconnected";
      const installed = providers.filter((p) => p.enabled && p.installed);
      if (!installed.length) return "empty";
      if (installed.some((p) => p.versionAdvisory?.status === "behind_latest")) return "available";
      if (installed.some((p) => p.versionAdvisory?.status !== "current")) return "unknown";
      return "checked";
    };
    return await Promise.race([closed, check()]);
  } catch {
    // RPC failures can include private paths or credentials from a remote package manager.
    return "failed";
  } finally {
    unsubscribe?.();
  }
}
