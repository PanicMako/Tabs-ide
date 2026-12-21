import { useAtomValue } from "@effect/atom-react";
import type { ServerConfig } from "@tabs/contracts";
import { useState } from "react";
import {
  applyRemoteSettingsFields,
  connectedEnvironmentApi,
  remoteEnvironmentConfigsAtom,
} from "~/connection/environmentApiRegistry";
import { appAtomRegistry } from "~/state/atomRegistry";
import { policyForLockedSetting } from "~/state/managedPolicy";
import { patchServerSettings, serverConfigAtom, useServerConfig } from "~/state/settings";
import { SimpleSelect } from "../ui/simple-select";
import { Switch } from "../ui/switch";
import { SettingsRow } from "./SettingsLayout";
import { bindProviderSetup } from "./providerSetupConnection";

export function useProviderMaintenanceHosts() {
  const primary = useServerConfig();
  const remotes = useAtomValue(remoteEnvironmentConfigsAtom);
  const visible = [...remotes].flatMap(([id, config]) =>
    id !== primary?.environment.environmentId &&
    id === config.environment.environmentId &&
    connectedEnvironmentApi(id)
      ? [config]
      : [],
  );
  return { primary, visible };
}

export function ProviderUpdateSettings() {
  const { primary, visible } = useProviderMaintenanceHosts();
  const [selected, setSelected] = useState("");
  const active = selected ? visible.find((c) => c.environment.environmentId === selected) : primary;
  return (
    <>
      {(visible.length > 0 || selected) && (
        <SettingsRow
          title="Provider update settings"
          description="Choose where Tabs checks for and installs provider updates."
          control={
            <SimpleSelect
              aria-label="Provider update machine"
              className="max-w-48"
              value={selected}
              onValueChange={(value) => setSelected(value ?? "")}
              options={[
                { value: "", label: "This machine" },
                ...visible.map((c) => ({
                  value: c.environment.environmentId,
                  label: c.environment.label,
                })),
                ...(selected && !active
                  ? [{ value: selected, label: "Disconnected", disabled: true }]
                  : []),
              ]}
            />
          }
        />
      )}
      {active ? (
        <HostSettings key={active.environment.environmentId} config={active} />
      ) : selected ? (
        <SettingsRow
          title="Machine unavailable"
          description="Reconnect or choose another machine to change provider updates."
        />
      ) : null}
    </>
  );
}

type UpdateKey = "autoUpdateProviders" | "enableProviderUpdateChecks";
function HostSettings({ config }: { config: ServerConfig }) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { settings, managedPolicy, environment } = config;
  const supportsAuto = environment.capabilities?.autoUpdateProviders === true;
  const readOnly = config.canManageProviders !== true;
  const checks = settings.enableProviderUpdateChecks;
  const auto = settings.autoUpdateProviders;
  async function save(key: UpdateKey, value: boolean) {
    if (saving || readOnly || policyForLockedSetting(managedPolicy, key)) return;
    setError(null);
    setSaving(true);
    try {
      const binding = bindProviderSetup(config);
      if (!binding) throw Error();
      const live = await binding.read();
      if (
        !binding.current() ||
        live.environment.environmentId !== environment.environmentId ||
        !live.canManageProviders ||
        policyForLockedSetting(live.managedPolicy, key) ||
        live.settings[key] !== settings[key] ||
        (key === "autoUpdateProviders" &&
          (!live.environment.capabilities.autoUpdateProviders ||
            (value && !live.settings.enableProviderUpdateChecks)))
      )
        throw Error();
      const patch = { [key]: value };
      const saved = await binding.server().updateSettings(patch);
      if (!binding.current() || saved[key] !== value) throw Error();
      if (!binding.primary) applyRemoteSettingsFields(binding.id, settings, patch);
      else if (appAtomRegistry.get(serverConfigAtom)?.environment.environmentId === binding.id)
        patchServerSettings(patch, (current) =>
          current[key] === settings[key] ? { ...current, ...patch } : current,
        );
    } catch {
      setError("Couldn’t confirm this change. Check the connection and try again.");
    } finally {
      setSaving(false);
    }
  }
  const row = (key: UpdateKey, title: string, description: string, disabled = false) => {
    const policy = policyForLockedSetting(managedPolicy, key);
    return (
      <SettingsRow
        title={title}
        managedPolicy={policy}
        description={
          readOnly ? "You have read-only access to provider settings on this machine." : description
        }
        control={
          <Switch
            aria-label={title}
            checked={settings[key]}
            disabled={disabled || readOnly || saving || Boolean(policy)}
            onCheckedChange={(checked) => void save(key, Boolean(checked))}
          />
        }
      />
    );
  };
  return (
    <>
      {row(
        "enableProviderUpdateChecks",
        "Check for provider updates",
        "Look for newer versions of your provider tools in the background.",
      )}
      {supportsAuto &&
        row(
          "autoUpdateProviders",
          "Automatically update providers",
          checks
            ? "Install supported package updates after a day, while agents are idle. Custom installations stay manual."
            : auto
              ? "Automatic updates are paused while checks are off."
              : "Turn on update checks to allow automatic updates.",
          !checks && !auto,
        )}
      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
    </>
  );
}
