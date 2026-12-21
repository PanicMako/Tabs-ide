import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, ServerConfig, ServerSettingsPatch } from "@tabs/contracts";
import { useState } from "react";
import {
  applyRemoteSettingsFields,
  connectedEnvironmentApi,
  remoteEnvironmentConfigsAtom,
} from "../../connection/environmentApiRegistry";
import { appAtomRegistry } from "../../state/atomRegistry";
import { patchServerSettings, serverConfigAtom, useServerConfig } from "../../state/settings";
import { bindProviderSetup } from "../settings/providerSetupConnection";
import type { UsagePriceTarget } from "./usagePriceTargets";

/** Keep the dialog on the verified connections that were open when editing began.
 * In particular, never add a newly connected host to an "all" selection. */
export function useUsagePriceTargets() {
  const primary = useServerConfig();
  const remotes = useAtomValue(remoteEnvironmentConfigsAtom);
  const [machines] = useState(() => {
    const visible = [...remotes].flatMap(([id, config]) =>
      id !== primary?.environment.environmentId &&
      id === config.environment.environmentId &&
      connectedEnvironmentApi(id)
        ? [config]
        : [],
    );
    return (primary ? [primary, ...visible] : visible).map((config) => ({
      id: config.environment.environmentId,
      primary: config === primary,
      binding: bindProviderSetup(config),
    }));
  });
  const configs = new Map<EnvironmentId, ServerConfig>();
  const targets: UsagePriceTarget[] = machines.map(({ id, primary: local, binding }) => {
    const config = local ? primary : remotes.get(id);
    const same = config?.environment.environmentId === id;
    const unavailable = !same
      ? "Disconnected"
      : config.canManageProviders !== true
        ? "Read-only access"
        : !binding?.current()
          ? "Connection changed. Reopen Prices."
          : config.environment.capabilities.usagePriceOverrides !== true
            ? "Update the server to edit prices."
            : null;
    if (same && unavailable === null) configs.set(id, config);
    return {
      environmentId: id,
      label: same ? config.environment.label : "Disconnected machine",
      unavailable,
      prices: same ? config.settings.usagePriceOverrides : null,
      aliases:
        same && config.environment.capabilities.usageModelAliases === true
          ? config.settings.usageModelAliases
          : null,
    };
  });
  const write = async ({
    environmentId: id,
    input: { patch },
  }: {
    environmentId: EnvironmentId;
    input: { patch: ServerSettingsPatch };
  }) => {
    const binding = machines.find((machine) => machine.id === id)?.binding;
    const config = configs.get(id);
    const denied = { _tag: "Failure" } as const;
    if (!config || !binding?.current()) return denied;
    const latest = await binding.read();
    if (
      !binding.current() ||
      latest.environment.capabilities.usagePriceOverrides !== true ||
      (patch.usageModelAliases && latest.environment.capabilities.usageModelAliases !== true)
    )
      return denied;
    const before = config.settings;
    // A remote edit can change both a target price and the graph used for cycle checks.
    if (
      JSON.stringify([latest.settings.usageModelAliases, latest.settings.usagePriceOverrides]) !==
      JSON.stringify([before.usageModelAliases, before.usagePriceOverrides])
    ) {
      return {
        _tag: "Failure",
        error: "Prices changed on this machine. Reopen Prices to review them.",
      } as const;
    }
    const saved = await binding.server().updateSettings(patch);
    if (!binding.current()) return denied;
    const values = {
      usagePriceOverrides: saved.usagePriceOverrides,
      usageModelAliases: saved.usageModelAliases,
    };
    if (!binding.primary) applyRemoteSettingsFields(id, before, values);
    else if (appAtomRegistry.get(serverConfigAtom)?.environment.environmentId === id)
      patchServerSettings(patch, (current) =>
        current.usagePriceOverrides === before.usagePriceOverrides &&
        current.usageModelAliases === before.usageModelAliases
          ? { ...current, ...values }
          : current,
      );
    return { _tag: "Success" } as const;
  };
  return { targets, write, primaryId: machines.find((machine) => machine.primary)?.id };
}
