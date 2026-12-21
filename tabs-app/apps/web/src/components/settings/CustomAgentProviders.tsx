import {
  resolveProviderInstanceEnabled,
  ProviderDriverKind,
  ProviderInstanceId,
  type ProviderInstanceConfig,
  type ServerProvider,
  type ServerConfig,
} from "@tabs/contracts";
import { PlusIcon, TerminalSquareIcon, Trash2Icon } from "lucide-react";
import { useEffect, useRef, useState, type ComponentType, type ReactNode } from "react";

import { setServerConfig } from "~/state/settings";
import { FxIcon, KiroIcon } from "../Icons";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toast";
import { AddProviderDialog } from "./AddProviderDialog";
import { ProviderAccountEditButton } from "./ProviderAccountEditor";
import { ProviderInstallButton } from "./ProviderInstallDialog";
import { editableAccount, editAccount, type EditableAccount } from "./providerAccountEdit";
import { instanceLoginCommand, providerSetupAccounts } from "./addProvider.logic";
import type { ProviderSettingsKey } from "./providerSettings.shared";
import { ProviderSignInButton, supportsProviderSignIn } from "./ProviderAccountDialog";
import { CodexAccountDialog } from "./CodexAccountDialog";
import { managedCodexConfig } from "./codexSetup.logic";
import { bindProviderSetup, type ProviderSetupBinding } from "./providerSetupConnection";
import { getDriverOption } from "./providerDriverMeta";
import { managedProviderFields, managedProviderFieldLabels } from "./providerSettings.shared";
import { SettingsRow, SettingsSection } from "./SettingsLayout";

const ACP_DRIVER = ProviderDriverKind.make("acpRegistry");

type Preset = {
  readonly id: string;
  readonly name: string;
  readonly icon: ComponentType<{ className?: string }>;
  readonly description: string;
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  readonly badge?: string;
  readonly install?: string;
};

/** Agents that speak ACP over stdio; each becomes a local-command ACP instance. */
export const ACP_AGENT_PRESETS: ReadonlyArray<Preset> = [
  {
    id: "kiro",
    name: "Kiro",
    icon: KiroIcon,
    description: "Kiro's coding agent. Sign in with kiro-cli login first.",
    // V3 engine; --auth-method=cli keeps access tokens inside Kiro.
    command: "kiro-cli",
    args: ["acp", "--agent-engine=v3", "--auth-method=cli"],
    badge: "Early Access",
  },
  {
    id: "fx",
    name: "fx",
    icon: FxIcon,
    description: "The fx agent. Every fx instance on this machine shares its fx login.",
    command: "fx",
    args: ["acp"],
  },
];

type AcpConfig = {
  readonly source?: string;
  readonly commandPath?: string;
  readonly commandArgs?: ReadonlyArray<string>;
};

function acpConfig(instance: ProviderInstanceConfig): AcpConfig {
  return (instance.config ?? {}) as AcpConfig;
}

function presetFor(instance: ProviderInstanceConfig): Preset | undefined {
  const config = acpConfig(instance);
  return ACP_AGENT_PRESETS.find((preset) => preset.command === config.commandPath);
}

/** Lowercase, dash-separated, and unique among existing instance ids. */
export function nextAgentInstanceId(name: string, taken: ReadonlySet<string>): string {
  const base =
    name
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "agent";
  let candidate = base;
  for (let suffix = 2; taken.has(candidate); suffix += 1) candidate = `${base}-${suffix}`;
  return candidate;
}

/** Splits a command line on whitespace, keeping quoted segments together. */
export function splitCommandArgs(value: string): string[] {
  return [...value.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)].map(
    (match) => match[1] ?? match[2] ?? match[3] ?? "",
  );
}

export function CustomAgentProviders(props: {
  readonly serverConfig: ServerConfig | null;
  readonly machine?: string;
  readonly onConfig?: (next: ServerConfig) => void;
  readonly children?: ReactNode;
  readonly machinePicker?: ReactNode;
  readonly managedPolicy?: import("@tabs/contracts").ManagedPolicySummary | undefined;
  readonly instances: Readonly<Record<string, ProviderInstanceConfig>>;
  readonly serverProviders: ReadonlyArray<ServerProvider>;
  /** Runs a sign-in command in a terminal, as the provider cards do. */
  readonly startProviderAction?: (action: {
    provider: ProviderSettingsKey;
    providerInstanceId?: ProviderInstanceId;
    providerName: string;
    command: string;
    kind: "login";
  }) => void;
}) {
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const [adding, setAdding] = useState<ProviderSetupBinding | null>(null);
  const [managed, setManaged] = useState<{
    connection: ProviderSetupBinding;
    instanceId: ProviderInstanceId;
    name: string;
  } | null>(null);
  const openSetup = (instanceId?: string, name?: string) => {
    const binding = props.serverConfig && bindProviderSetup(props.serverConfig);
    if (!binding?.current() || (!binding.primary && !props.onConfig)) {
      toastManager.add({ type: "error", title: "Reconnect to this machine to manage providers." });
      return;
    }
    if (instanceId)
      setManaged({
        connection: binding,
        instanceId: ProviderInstanceId.make(instanceId),
        name: name ?? instanceId,
      });
    else setAdding(binding);
  };
  const [removing, setRemoving] = useState<{
    owner: ProviderSetupBinding;
    account: EditableAccount;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const publish = props.onConfig ?? setServerConfig;
  const agents = Object.entries(props.instances);
  const manage = async (
    id: string,
    instance: ProviderInstanceConfig,
    operation: boolean | "remove",
  ) => {
    if (busy) return;
    const owner = props.serverConfig && bindProviderSetup(props.serverConfig);
    setBusy(true);
    try {
      if (!owner) throw new Error();
      const snapshot = await owner.read();
      if (!mounted.current || !owner.current()) return;
      const account = editableAccount(snapshot, id, instance.driver);
      if (
        account?.target !== "instance" ||
        account.instance.displayName !== instance.displayName ||
        resolveProviderInstanceEnabled(account.instance) !==
          resolveProviderInstanceEnabled(instance)
      )
        throw new Error();
      if (operation === "remove") {
        setRemoving({ owner, account });
        return;
      }
      await owner.server().mutateProviderInstance(editAccount(account, { enabled: operation }));
      if (mounted.current && owner.current()) {
        const fresh = await owner.read();
        if (mounted.current && owner.current()) publish(fresh);
      }
    } catch {
      if (mounted.current)
        toastManager.add({
          type: "error",
          title: "Could not update this account",
          description: "Check the connection and reopen the account.",
        });
    } finally {
      if (mounted.current) setBusy(false);
    }
  };
  const remove = async () => {
    if (!removing || busy) return;
    const { owner, account } = removing;
    const { driver, instanceId, version } = account;
    setBusy(true);
    try {
      await owner
        .server()
        .mutateProviderInstance({ operation: "removeIfUnchanged", driver, instanceId, version });
      if (mounted.current && owner.current()) {
        const next = await owner.read();
        if (mounted.current && owner.current()) publish(next);
      }
    } catch {
      if (mounted.current)
        toastManager.add({
          type: "error",
          title: "Could not remove the account",
          description: "Check the connection and current settings before trying again.",
        });
    } finally {
      if (mounted.current) {
        setRemoving(null);
        setBusy(false);
      }
    }
  };

  return (
    <>
      <SettingsSection
        title="Accounts and agents"
        searchId="provider-accounts"
        headerAction={
          <div className="flex flex-wrap items-center gap-1.5">
            {props.machinePicker}
            <Button
              size="sm"
              variant="outline"
              disabled={!props.serverConfig?.canManageProviders}
              onClick={() => openSetup()}
            >
              <PlusIcon className="mr-1.5 size-3.5" />
              Add provider
            </Button>
          </div>
        }
      >
        {props.children}
        {agents.length === 0 ? (
          <SettingsRow
            title="No custom agents yet"
            description="Add another Codex or Claude account, a provider, or any agent from the ACP registry."
          />
        ) : (
          agents.map(([instanceId, instance]) => {
            const preset = presetFor(instance);
            const Icon =
              preset?.icon ?? getDriverOption(instance.driver)?.icon ?? TerminalSquareIcon;
            const live = props.serverProviders.find(
              (provider) => provider.instanceId === instanceId,
            );
            const config = acpConfig(instance);
            const allowed = props.managedPolicy?.limits?.providers?.allowedDrivers;
            const denied = allowed !== undefined && !allowed.includes(instance.driver);
            const enabled =
              !denied &&
              (instance.driver === ACP_DRIVER && instance.enabled === undefined
                ? (live?.enabled ?? true)
                : resolveProviderInstanceEnabled(instance));
            const fields = managedProviderFields(props.managedPolicy, instance.driver);
            const isChatGpt = instance.driver === "codex" && managedCodexConfig(instance.config);
            const baseLogin = live?.lifecycleActions?.find((action) => action.kind === "login");
            const loginCommand =
              isChatGpt ||
              supportsProviderSignIn(live) ||
              !enabled ||
              instance.driver === "antigravity" ||
              instance.driver === ACP_DRIVER
                ? null
                : instance.driver === "codex" && live?.installed
                  ? "codex login"
                  : baseLogin?.command
                    ? instanceLoginCommand(instance.driver, instance.config, baseLogin.command)
                    : null;
            return (
              <SettingsRow
                key={instanceId}
                title={instance.displayName ?? preset?.name ?? instanceId}
                description={
                  (denied
                    ? `${props.managedPolicy?.organization} has disabled this provider driver.`
                    : live?.message) ??
                  [config.commandPath, ...(config.commandArgs ?? [])].filter(Boolean).join(" ")
                }
                status={
                  <span className="inline-flex items-center gap-1.5 text-[11px] text-muted-foreground">
                    <Icon className="size-3.5" />
                    {!enabled
                      ? "Disabled"
                      : isChatGpt && live?.installed && live.auth.status === "unauthenticated"
                        ? "Sign-in needed"
                        : live?.status === "ready"
                          ? "Ready"
                          : live?.installed === false
                            ? "Not installed"
                            : (live?.status ?? "Checking…")}
                    {preset?.badge ? (
                      <span className="text-[11px] text-muted-foreground/80">· {preset.badge}</span>
                    ) : null}
                  </span>
                }
                control={
                  <div className="flex flex-wrap items-center gap-2">
                    {instance.accentColor && /^#[0-9a-f]{6}$/i.test(instance.accentColor) && (
                      <span
                        className="size-2.5 rounded-full"
                        aria-hidden
                        style={{ backgroundColor: instance.accentColor }}
                      />
                    )}
                    {isChatGpt && enabled && (
                      <Button
                        size="xs"
                        variant="outline"
                        disabled={!props.serverConfig?.canManageProviders}
                        onClick={() => openSetup(instanceId, instance.displayName)}
                      >
                        {live?.auth.status === "authenticated"
                          ? "Manage ChatGPT"
                          : "Connect ChatGPT"}
                      </Button>
                    )}
                    {!denied && !isChatGpt && live && (
                      <ProviderInstallButton config={props.serverConfig} provider={live} />
                    )}
                    {enabled && live && supportsProviderSignIn(live) && (
                      <ProviderSignInButton
                        config={props.serverConfig}
                        onConfig={publish}
                        provider={live}
                        name={instance.displayName ?? instanceId}
                      />
                    )}
                    {loginCommand && props.startProviderAction ? (
                      <Button
                        size="xs"
                        variant="outline"
                        disabled={!props.serverConfig?.canManageProviders}
                        onClick={() =>
                          props.startProviderAction?.({
                            provider: instance.driver as ProviderSettingsKey,
                            providerInstanceId: ProviderInstanceId.make(instanceId),
                            providerName: instance.displayName ?? instanceId,
                            command: loginCommand,
                            kind: "login",
                          })
                        }
                      >
                        {live?.auth.status === "authenticated" ? "Switch account" : "Sign in"}
                      </Button>
                    ) : null}
                    <ProviderAccountEditButton
                      config={props.serverConfig}
                      id={instanceId}
                      driver={instance.driver}
                      name={instance.displayName ?? instanceId}
                      onConfig={publish}
                      compact
                    />
                    {!Object.hasOwn(props.serverConfig?.settings.providers ?? {}, instanceId) && (
                      <Button
                        size="icon-sm"
                        variant="ghost"
                        disabled={busy || !props.serverConfig?.canManageProviders}
                        aria-label={`Remove ${instance.displayName ?? instanceId}`}
                        onClick={() => void manage(instanceId, instance, "remove")}
                      >
                        <Trash2Icon className="size-3.5" />
                      </Button>
                    )}
                    <Switch
                      aria-label={`Enable ${instance.displayName ?? instanceId}`}
                      checked={enabled}
                      disabled={busy || denied || !props.serverConfig?.canManageProviders}
                      onCheckedChange={(checked) => void manage(instanceId, instance, checked)}
                    />
                  </div>
                }
              >
                {fields.length > 0 ? (
                  <p className="mt-2 text-xs text-muted-foreground">
                    Managed by {props.managedPolicy?.organization}.{" "}
                    {managedProviderFieldLabels(fields)}.
                  </p>
                ) : null}
              </SettingsRow>
            );
          })
        )}
      </SettingsSection>
      {adding ? (
        <AddProviderDialog
          open
          getRegistry={adding.server}
          canConnectChatGpt={!!adding.setup}
          managedPolicy={props.managedPolicy}
          onOpenChange={(open) => {
            if (!open) setAdding(null);
          }}
          {...providerSetupAccounts(props.instances, props.serverProviders)}
          onCreate={async (id, instance) => {
            const instanceId = ProviderInstanceId.make(id);
            await adding.read();
            if (!mounted.current) return false;
            await adding
              .server()
              .mutateProviderInstance({ operation: "create", instanceId, instance });
            if (!mounted.current || !adding.current()) return false;
            setAdding(null);
            if (instance.driver === "codex" && managedCodexConfig(instance.config)) {
              setManaged({ connection: adding, instanceId, name: instance.displayName ?? id });
            } else {
              const saved = await adding.read();
              if (mounted.current && adding.current()) publish(saved);
            }
            return true;
          }}
        />
      ) : null}
      {managed &&
        props.serverConfig?.canManageProviders &&
        props.serverConfig.environment.environmentId === managed.connection.id && (
          <CodexAccountDialog
            key={managed.instanceId}
            {...managed}
            machine={props.machine ?? "This machine"}
            onConfig={publish}
            onClose={() => setManaged(null)}
          />
        )}
      <Dialog open={removing !== null} onOpenChange={(open) => !open && !busy && setRemoving(null)}>
        <DialogPopup className="max-w-sm">
          <DialogHeader>
            <DialogTitle>
              Remove {removing?.account.instance.displayName ?? removing?.account.instanceId}?
            </DialogTitle>
            <DialogDescription>
              This removes the account from {props.machine ?? "this machine"}. Threads that used it
              keep their history but can no longer send messages to it.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" disabled={busy} onClick={() => setRemoving(null)}>
              Cancel
            </Button>
            <Button variant="destructive" disabled={busy} onClick={() => void remove()}>
              Remove
            </Button>
          </DialogFooter>
        </DialogPopup>
      </Dialog>
    </>
  );
}
