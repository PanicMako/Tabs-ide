import {
  UsageLimitSourceId,
  type ServerConfig,
  type UsageLimitSourceConfig,
  type UsageLimitSourceSnapshot,
} from "@tabs/contracts";
import { CircleCheckIcon, CircleAlertIcon, PlusIcon, Trash2Icon } from "lucide-react";
import { useState } from "react";
import { policyForLockedSetting } from "~/state/managedPolicy";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Button } from "../ui/button";
import { SimpleSelect } from "../ui/simple-select";
import { Switch } from "../ui/switch";
import { AddUsageLimitSourceDialog, type SourceEditor } from "./AddUsageLimitSourceDialog";
import { useProviderMaintenanceHosts } from "./ProviderUpdateSettings";
import { SettingsRow, SettingsSection } from "./SettingsLayout";
import { bindProviderSetup, type ProviderSetupBinding } from "./providerSetupConnection";
import {
  canEditSource,
  saveUsageSource,
  sourceEndpoint,
  sourceLabel,
  type SourceKind,
} from "./usageSourceSetup";

/** The chart, refresh and credentials all point at the same selected machine.
 * A disconnected target stays selected without falling back to the primary host. */
export function useQuotaMachine() {
  const { primary, visible } = useProviderMaintenanceHosts();
  const [selected, setSelected] = useState("");
  const active = selected
    ? visible.find((config) => config.environment.environmentId === selected)
    : primary;
  return { active, selected, setSelected, visible };
}

export function ProviderUsageConnections() {
  const machine = useQuotaMachine();
  return <UsageProviderSettings machine={machine} />;
}

export function UsageProviderSettings({
  machine,
}: {
  machine: ReturnType<typeof useQuotaMachine>;
}) {
  const { active, visible, selected, setSelected } = machine;
  return (
    <SettingsSection
      title="Usage connections"
      searchId="usage-providers"
      headerAction={
        visible.length || selected ? (
          <SimpleSelect
            aria-label="Quota machine"
            value={selected}
            onValueChange={(value) => setSelected(value ?? "")}
            className="max-w-48"
            options={[
              { value: "", label: "This machine" },
              ...visible.map(({ environment }) => ({
                value: environment.environmentId,
                label: environment.label,
              })),
              ...(selected && !active
                ? [{ value: selected, label: "Disconnected", disabled: true }]
                : []),
            ]}
          />
        ) : null
      }
    >
      {active ? (
        <SourceRows key={active.environment.environmentId} config={active} />
      ) : (
        <SettingsRow
          title={selected ? "Machine unavailable" : "Connecting…"}
          description={
            selected
              ? "Reconnect or choose another machine to see its quotas."
              : "Waiting for provider settings."
          }
        />
      )}
    </SettingsSection>
  );
}

function SourceStatus({
  source,
  reading,
}: {
  source: UsageLimitSourceConfig;
  reading: UsageLimitSourceSnapshot | undefined;
}) {
  if (!source.enabled) return <>Paused</>;
  if (!reading || reading.kind !== source.kind) return <span role="status">Checking limits…</span>;
  if (reading.error)
    return (
      <span role="status" className="inline-flex items-center gap-1.5 text-warning">
        <CircleAlertIcon className="size-3.5 shrink-0" aria-hidden />
        {reading.error}
      </span>
    );
  const accounts = reading.kind === "http" ? (reading.quotaAccounts ?? []) : reading.accounts;
  const count = accounts.length;
  const unread = reading.unreadProviders?.join(", ");
  const failed = reading.accounts.filter(
    (account) => account.usageLimits.unavailable?.reason === "probeFailed",
  ).length;
  return (
    <span role="status" className="inline-flex flex-wrap items-center gap-1.5">
      {failed || unread ? (
        <CircleAlertIcon className="size-3.5 text-warning" aria-hidden />
      ) : (
        <CircleCheckIcon className="size-3.5 text-success" aria-hidden />
      )}
      {count
        ? count + (count === 1 ? " account" : " accounts")
        : unread
          ? "Connected"
          : "Connected · No accounts reported"}
      {failed ? " · " + failed + " unavailable" : ""}
      {unread ? " · Couldn’t read " + unread : ""}
    </span>
  );
}

type Removing = {
  owner: ProviderSetupBinding;
  config: ServerConfig;
  id: UsageLimitSourceId;
  label: string;
};

function SourceRows({ config }: { config: ServerConfig }) {
  const [editing, setEditing] = useState<SourceEditor | null>(null);
  const [removing, setRemoving] = useState<Removing | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const writable = canEditSource(config);
  const entries = Object.entries(config.settings.usageLimitSources);
  const bind = () => {
    const owner = bindProviderSetup(config);
    setError(owner ? null : "Reconnect to this machine to manage usage connections.");
    return owner;
  };
  const edit = (kind: SourceKind, id?: UsageLimitSourceId) => {
    const owner = bind();
    if (owner) setEditing({ owner, config, kind, ...(id ? { id } : {}) });
  };
  const update = async (
    owner: ProviderSetupBinding,
    before: ServerConfig,
    id: UsageLimitSourceId,
    next: UsageLimitSourceConfig | null,
  ) => {
    setBusy(true);
    setError(null);
    try {
      await saveUsageSource(owner, before, id, next);
      setRemoving(null);
    } catch {
      setError("Couldn’t confirm this change. Check the connection and current settings.");
    } finally {
      setBusy(false);
    }
  };
  const supportsSources = config.environment.capabilities?.httpUsageLimitSources === true;
  const readOnly = supportsSources
    ? "You have read-only access to usage connections."
    : "Update Tabs on this machine to manage CLIProxyAPI and HTTP quotas.";
  return (
    <>
      <SettingsRow
        title="Quota sources"
        description={
          writable ? "Track pooled accounts and custom limits in Usage & Limits." : readOnly
        }
        managedPolicy={policyForLockedSetting(config.managedPolicy, "usageLimitSources")}
        status={
          error && !removing ? (
            <span role="alert" className="text-destructive">
              {error}
            </span>
          ) : null
        }
        control={
          writable && (
            <>
              <Button size="sm" variant="outline" disabled={busy} onClick={() => edit("cliproxy")}>
                <PlusIcon className="size-3.5" aria-hidden />
                Connect CLIProxyAPI
              </Button>
              <Button size="sm" variant="ghost" disabled={busy} onClick={() => edit("http")}>
                Add HTTP source
              </Button>
            </>
          )
        }
      />
      {entries.map(([rawId, source]) => {
        const id = UsageLimitSourceId.make(rawId);
        const label = sourceLabel(source);
        const address = sourceEndpoint(source.kind, source.url);
        const location = address ? new URL(address) : null;
        const kind = source.kind === "http" ? "HTTP quota" : "CLIProxyAPI";
        const reading = config.usageLimitSources?.find((entry) => entry.id === id);
        return (
          <SettingsRow
            key={id}
            title={label}
            description={
              location
                ? kind + " · " + location.origin + location.pathname
                : kind + " · Invalid address"
            }
            status={<SourceStatus source={source} reading={reading} />}
            control={
              canEditSource(config, id) && (
                <>
                  <Switch
                    aria-label={"Enable " + label}
                    checked={source.enabled}
                    disabled={busy}
                    onCheckedChange={(enabled) => {
                      const owner = bind();
                      if (owner) void update(owner, config, id, { ...source, enabled: !!enabled });
                    }}
                  />
                  <Button
                    size="xs"
                    variant="outline"
                    aria-label={"Edit " + label}
                    disabled={busy}
                    onClick={() => edit(source.kind, id)}
                  >
                    Edit
                  </Button>
                  <Button
                    size="icon-xs"
                    variant="ghost"
                    aria-label={"Remove " + label}
                    disabled={busy}
                    onClick={() => {
                      const owner = bind();
                      if (owner) setRemoving({ config, owner, id, label });
                    }}
                  >
                    <Trash2Icon className="size-3.5" aria-hidden />
                  </Button>
                </>
              )
            }
          />
        );
      })}
      {editing && canEditSource(config, editing.id) && (
        <AddUsageLimitSourceDialog {...editing} onClose={() => setEditing(null)} />
      )}
      {removing && canEditSource(config, removing.id) && (
        <AlertDialog
          open
          onOpenChange={(open) => {
            if (!open && !busy) setRemoving(null);
          }}
        >
          <AlertDialogPopup>
            <AlertDialogHeader>
              <AlertDialogTitle>Remove {removing.label}?</AlertDialogTitle>
              <AlertDialogDescription>
                Remove the connection and any locally saved key from{" "}
                {removing.owner.primary ? "this machine" : config.environment.label}. Accounts on
                the server and secrets in external vaults stay unchanged.
              </AlertDialogDescription>
            </AlertDialogHeader>
            {error && (
              <p role="alert" className="text-xs text-destructive">
                {error}
              </p>
            )}
            <AlertDialogFooter>
              <AlertDialogClose render={<Button variant="outline" disabled={busy} />}>
                Cancel
              </AlertDialogClose>
              <Button
                variant="destructive"
                disabled={busy}
                onClick={() => void update(removing.owner, removing.config, removing.id, null)}
              >
                Remove connection
              </Button>
            </AlertDialogFooter>
          </AlertDialogPopup>
        </AlertDialog>
      )}
    </>
  );
}
