import { useAtomValue } from "@effect/atom-react";
import { useState, type ComponentProps } from "react";
import { type ServerConfig, ProviderDriverKind } from "@tabs/contracts";
import {
  applyRemoteSettingsFields,
  connectedEnvironmentApi,
  remoteEnvironmentConfigsAtom,
} from "~/connection/environmentApiRegistry";
import { SimpleSelect } from "../ui/simple-select";
import { CustomAgentProviders } from "./CustomAgentProviders";
import { SettingsRow, SettingsSection } from "./SettingsLayout";
import { getDriverOption } from "./providerDriverMeta";
import { ProviderAccountEditButton } from "./ProviderAccountEditor";
import { ProviderInstallButton } from "./ProviderInstallDialog";
import { ProviderSignInButton, supportsProviderSignIn } from "./ProviderAccountDialog";

/** Remotes are optional. Never fall back to local actions while a selected
 * machine is disconnected or hidden by a customer profile. */
export function ProviderAccountsByMachine(props: ComponentProps<typeof CustomAgentProviders>) {
  const remotes = useAtomValue(remoteEnvironmentConfigsAtom);
  const [selected, setSelected] = useState<string | null>(null);
  const primary = props.serverConfig?.environment.environmentId;
  const machines = [...remotes].filter(
    ([id, config]) =>
      id !== primary && id === config.environment.environmentId && connectedEnvironmentApi(id),
  );
  if (!machines.length && selected === null) return <CustomAgentProviders {...props} />;
  const remote = selected ? machines.find(([id]) => id === selected)?.[1] : undefined;
  const machine = (
    <SimpleSelect
      aria-label="Provider machine"
      value={selected ?? ""}
      className="max-w-48"
      options={[
        { value: "", label: "This machine" },
        ...machines.map(([id, config]) => ({ value: id, label: config.environment.label })),
        ...(selected && !remote
          ? [{ value: selected, label: "Disconnected", disabled: true }]
          : []),
      ]}
      onValueChange={(value) => setSelected(value || null)}
    />
  );
  if (!selected) return <CustomAgentProviders {...props} machinePicker={machine} />;
  if (!remote)
    return (
      <SettingsSection
        title="Accounts and agents"
        searchId="provider-accounts"
        headerAction={machine}
      >
        <SettingsRow
          title="Machine unavailable"
          description="Reconnect or choose another machine to manage accounts."
        />
      </SettingsSection>
    );
  const publish = (next: ServerConfig) => {
    if (next.environment.environmentId !== selected || !connectedEnvironmentApi(selected)) return;
    applyRemoteSettingsFields(selected, remote.settings, {
      providers: next.settings.providers,
      providerInstances: next.settings.providerInstances,
    });
  };
  return (
    <CustomAgentProviders
      key={selected}
      serverConfig={remote}
      machinePicker={machine}
      onConfig={publish}
      instances={remote.settings.providerInstances}
      serverProviders={remote.providers}
      managedPolicy={remote.managedPolicy}
      machine={remote.environment.label}
    >
      <RemoteDefaults key={selected} config={remote} onConfig={publish} />
    </CustomAgentProviders>
  );
}

function RemoteDefaults({
  config,
  onConfig,
}: {
  config: ServerConfig;
  onConfig: (next: ServerConfig) => void;
}) {
  const [selected, setSelected] = useState("");
  const allowed = config.managedPolicy?.limits?.providers?.allowedDrivers;
  const options = Object.keys(config.settings.providers).flatMap((id) => {
    const driver = ProviderDriverKind.make(id);
    if (
      Object.hasOwn(config.settings.providerInstances, id) ||
      (allowed && !allowed.includes(driver))
    )
      return [];
    return [{ value: id, label: getDriverOption(driver)?.label ?? id }];
  });
  const account = options.find((option) => option.value === selected) ?? options[0];
  if (!account) return null;
  const live = config.providers.find(
    (p) => p.instanceId === account.value && p.driver === account.value,
  );
  return (
    <SettingsRow
      title="Built-in account"
      description={live?.message ?? "Choose an account on this machine."}
      control={
        <div className="flex flex-wrap items-center gap-2">
          <SimpleSelect
            aria-label="Built-in account"
            options={options}
            value={account.value}
            onValueChange={setSelected}
          />
          {live && (
            <ProviderInstallButton
              key={"install-" + account.value}
              provider={live}
              config={config}
            />
          )}
          {live && supportsProviderSignIn(live) && (
            <ProviderSignInButton
              key={account.value}
              config={config}
              name={account.label}
              provider={live}
              onConfig={onConfig}
            />
          )}
          <ProviderAccountEditButton
            key={"edit-" + account.value}
            config={config}
            driver={account.value}
            id={account.value}
            name={account.label}
            onConfig={onConfig}
            compact
          />
        </div>
      }
    />
  );
}
