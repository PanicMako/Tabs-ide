import type { NativeApi, ServerConfig } from "@tabs/contracts";
import {
  bindConnectedRemoteEnvironment,
  connectedEnvironmentApi,
  getPrimaryEnvironmentId,
} from "~/connection/environmentApiRegistry";

export type ProviderRegistryServer = Pick<
  NativeApi["server"],
  "searchAcpRegistry" | "prepareAcpRegistryAgent"
>;

/** Bind a setup session once. A reconnect, profile change or replacement of a
 * machine with the same label must never redirect an unfinished setup. */
export function bindProviderSetup(config: ServerConfig) {
  const id = config.environment.environmentId;
  if (config.canManageProviders !== true) return null;
  const api = connectedEnvironmentApi(id);
  if (!api) return null;
  const setup = api.server.providerSetup?.();
  const primary = getPrimaryEnvironmentId() === id;
  const binding = primary ? null : bindConnectedRemoteEnvironment(id);
  if (!primary && !binding) return null;
  const current = () =>
    setup?.current() !== false &&
    connectedEnvironmentApi(id) === api &&
    (primary ? getPrimaryEnvironmentId() === id : binding?.isCurrent() === true);
  const server = () => {
    if (!current())
      throw new Error("This connection changed. Reopen account setup on the machine you want.");
    return api.server;
  };
  return {
    id,
    primary,
    setup,
    current,
    server,
    onDisconnect: binding?.onDisconnect,
    async read() {
      const live = await server().getConfig();
      if (!current() || !canSetUpProvider(live, id)) {
        throw new Error("Account setup is no longer available on this machine.");
      }
      return live;
    },
  };
}

export type ProviderSetupBinding = NonNullable<ReturnType<typeof bindProviderSetup>>;

export function canSetUpProvider(config: ServerConfig | undefined, environmentId?: string) {
  return (
    config?.canManageProviders === true &&
    config.environment.environmentId === (environmentId ?? getPrimaryEnvironmentId())
  );
}
