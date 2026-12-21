import {
  defaultInstanceIdForDriver,
  ProviderDriverKind,
  ProviderInstanceId,
  type ProviderInstanceConfig,
  type ServerProvider,
  type ServerConfig,
} from "@tabs/contracts";
import { PlusIcon, TerminalSquareIcon, Trash2Icon } from "lucide-react";
import { useEffect, useRef, useState, type ComponentType } from "react";

import { ensureNativeApi } from "~/nativeApi";
import { refreshServerConfig, setServerConfig } from "~/state/settings";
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
import { ProviderAccentPicker } from "./ProviderAccentPicker";
import { withProviderAccent } from "./providerAccent";
import { instanceLoginCommand, providerSetupAccounts } from "./addProvider.logic";
import type { ProviderSettingsKey } from "./providerSettings.shared";
import { AntigravityAccount } from "./AntigravityAccount";
import { CodexAccountDialog } from "./CodexAccountDialog";
import { managedCodexConfig } from "./codexSetup.logic";
import { bindProviderSetup, type ProviderSetupBinding } from "./providerSetupConnection";
import { getDriverOption } from "./providerDriverMeta";
import { managedProviderFields, managedProviderFieldLabels } from "./providerSettings.shared";
import { ProviderEnvironmentDialog } from "./ProviderEnvironmentDialog";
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

async function mutate(
  mutation: Parameters<ReturnType<typeof ensureNativeApi>["server"]["mutateProviderInstance"]>[0],
) {
  await ensureNativeApi().server.mutateProviderInstance(mutation);
  await refreshServerConfig();
}

export function CustomAgentProviders(props: {
  readonly serverConfig: ServerConfig | null;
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
    if (!binding?.primary || !binding.current()) {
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
  const [removing, setRemoving] = useState<string | null>(null);
  const [editingEnvironment, setEditingEnvironment] = useState<string | null>(null);
  // Everything beyond each provider's built-in default: extra accounts and ACP agents.
  const agents = Object.entries(props.instances).filter(
    ([instanceId, instance]) =>
      instance.driver === ACP_DRIVER || instanceId !== defaultInstanceIdForDriver(instance.driver),
  );
  const run = (action: () => Promise<void>, failure: string) =>
    action().catch((error) =>
      toastManager.add({
        type: "error",
        title: failure,
        description: error instanceof Error ? error.message : String(error),
      }),
    );

  return (
    <>
      <SettingsSection
        title="Accounts and agents"
        searchId="provider-accounts"
        headerAction={
          <Button
            size="sm"
            variant="outline"
            disabled={!props.serverConfig?.canManageProviders}
            onClick={() => openSetup()}
          >
            <PlusIcon className="mr-1.5 size-3.5" />
            Add provider
          </Button>
        }
      >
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
            const enabled = !denied && instance.enabled !== false;
            const fields = managedProviderFields(props.managedPolicy, instance.driver);
            const isChatGpt = instance.driver === "codex" && managedCodexConfig(instance.config);
            const baseLogin = live?.lifecycleActions?.find((action) => action.kind === "login");
            const loginCommand =
              isChatGpt ||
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
                    <ProviderAccentPicker
                      name={instance.displayName ?? instanceId}
                      value={instance.accentColor}
                      onChange={(accent) =>
                        void run(
                          () =>
                            mutate({
                              operation: "upsert",
                              instanceId: ProviderInstanceId.make(instanceId),
                              instance: withProviderAccent(instance, accent),
                            }),
                          "Could not change the colour",
                        )
                      }
                    />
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
                    <Button
                      size="xs"
                      variant="ghost"
                      onClick={() => setEditingEnvironment(instanceId)}
                    >
                      Variables
                    </Button>
                    <Button
                      size="icon-sm"
                      variant="ghost"
                      aria-label={`Remove ${instance.displayName ?? instanceId}`}
                      onClick={() => setRemoving(instanceId)}
                    >
                      <Trash2Icon className="size-3.5" />
                    </Button>
                    <Switch
                      aria-label={`Enable ${instance.displayName ?? instanceId}`}
                      checked={enabled}
                      disabled={denied}
                      onCheckedChange={(checked) =>
                        void run(
                          () =>
                            mutate({
                              operation: "upsert",
                              instanceId: ProviderInstanceId.make(instanceId),
                              instance: { ...instance, enabled: checked },
                            }),
                          "Could not update agent",
                        )
                      }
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
                {instance.driver === "antigravity" && enabled && live?.installed ? (
                  <div className="-mx-4 mt-3 sm:-mx-5">
                    <AntigravityAccount
                      instanceId={ProviderInstanceId.make(instanceId)}
                      authenticated={live.auth.status === "authenticated"}
                      onComplete={() => void refreshServerConfig()}
                    />
                  </div>
                ) : null}
              </SettingsRow>
            );
          })
        )}
      </SettingsSection>
      {editingEnvironment !== null && props.instances[editingEnvironment] ? (
        <ProviderEnvironmentDialog
          instanceId={editingEnvironment}
          instance={props.instances[editingEnvironment]}
          managedPolicy={props.managedPolicy}
          onClose={() => setEditingEnvironment(null)}
        />
      ) : null}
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
              await refreshServerConfig();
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
            machine="This machine"
            onConfig={setServerConfig}
            onClose={() => setManaged(null)}
          />
        )}
      <Dialog open={removing !== null} onOpenChange={(open) => !open && setRemoving(null)}>
        <DialogPopup className="max-w-sm">
          <DialogHeader>
            <DialogTitle>Remove this agent?</DialogTitle>
            <DialogDescription>
              Threads that used it keep their history but can no longer send messages to it.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setRemoving(null)}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              onClick={() => {
                const instanceId = removing;
                setRemoving(null);
                if (instanceId)
                  void run(
                    () =>
                      mutate({
                        operation: "remove",
                        instanceId: ProviderInstanceId.make(instanceId),
                      }),
                    "Could not remove agent",
                  );
              }}
            >
              Remove
            </Button>
          </DialogFooter>
        </DialogPopup>
      </Dialog>
    </>
  );
}
