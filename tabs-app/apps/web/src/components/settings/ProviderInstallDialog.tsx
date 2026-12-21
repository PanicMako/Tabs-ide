import type { ProviderInstallState, ServerConfig, ServerProvider } from "@tabs/contracts";
import {
  CheckIcon,
  CopyIcon,
  DownloadIcon,
  LoaderCircleIcon,
  TerminalSquareIcon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { toastManager } from "../ui/toast";
import { getDriverOption } from "./providerDriverMeta";
import { bindProviderSetup, type ProviderSetupBinding } from "./providerSetupConnection";
import {
  installing,
  providerInstallPlan,
  sameInstallPlan,
  vendorDriver,
  type InstallPlan,
} from "./providerInstallPlan";
import { isProviderDetectionPending } from "./providerNextAction";

type Selected = Pick<ServerProvider, "driver" | "instanceId">;
type Target = {
  connection: ProviderSetupBinding;
  selected: Selected;
};
const changed = "This account or connection changed. Reopen setup on the machine you want.";
const unavailable = "Install progress is unavailable. Refresh providers to check the result.";

export function useProviderInstaller(config: ServerConfig | null | undefined) {
  const [target, setTarget] = useState<Target | null>(null);
  const open = (selected: Selected) => {
    const connection = config && bindProviderSetup(config);
    if (!connection?.current()) {
      toastManager.add({
        type: "error",
        title: "Reconnect to this machine to install a provider.",
      });
      return;
    }
    setTarget({ connection, selected });
  };
  return {
    open,
    dialog:
      target &&
      config?.canManageProviders &&
      config.environment.environmentId === target.connection.id ? (
        <ProviderInstallDialog {...target} onClose={() => setTarget(null)} />
      ) : null,
  };
}

export function ProviderInstallButton({
  config,
  provider,
}: {
  config: ServerConfig | null | undefined;
  provider: ServerProvider;
}) {
  const { open, dialog } = useProviderInstaller(config);
  return (
    <>
      {vendorDriver(provider.driver) &&
        !provider.installed &&
        !isProviderDetectionPending(provider) && (
          <Button
            size="xs"
            variant="outline"
            disabled={!config?.canManageProviders}
            onClick={() => open(provider)}
          >
            Install
          </Button>
        )}
      {dialog}
    </>
  );
}

/** The connection and the initiating operation remain pinned even if the machine list changes. */
export function ProviderInstallDialog({
  connection,
  selected,
  onClose,
}: Target & { onClose: () => void }) {
  const { instanceId, driver } = selected;
  const setup = connection.setup;
  const [plan, setPlan] = useState<InstallPlan | null>(null);
  const [state, setState] = useState<ProviderInstallState | null>(null);
  const [busy, setBusy] = useState(false);
  const [lost, setLost] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mounted = useRef(false);
  const active = installing(state);
  const operationId = state?.operationId;
  const success = state?.phase === "succeeded";
  const Icon = getDriverOption(driver)?.icon ?? TerminalSquareIcon;
  const current = () => mounted.current && connection.current();

  useEffect(() => {
    mounted.current = true;
    let disposed = false;
    const fail = () => {
      if (!disposed) setLost(true);
    };
    const stop = connection.onDisconnect?.(fail);
    void connection
      .read()
      .then((next) => {
        if (disposed) return;
        const plan = providerInstallPlan(next, { driver, instanceId });
        if (!connection.current() || !plan || next.environment.environmentId !== connection.id)
          fail();
        else setPlan(plan);
      })
      .catch(fail);
    return () => {
      disposed = true;
      mounted.current = false;
      stop?.();
    };
  }, [connection, driver, instanceId]);

  useEffect(() => {
    if (!active || !operationId || !setup || lost) return;
    let disposed = false;
    const fail = () => {
      if (!disposed) setLost(true);
    };
    // Subscribe after acknowledgement. The first emission includes a result that arrived early.
    const stop = setup.subscribeInstall(
      { instanceId },
      (next) => {
        if (disposed) return;
        if (!connection.current() || next.driver !== driver || next.operationId !== operationId) {
          fail();
          return;
        }
        setState((previous) => (installing(previous) ? next : previous));
      },
      fail,
    );
    return () => {
      disposed = true;
      stop();
    };
  }, [active, operationId, setup, lost, instanceId, driver, connection]);

  useEffect(() => {
    if (success && connection.current()) {
      void connection
        .server()
        .refreshProviders({ instanceId })
        .catch(() => {
          if (mounted.current) setError("Refresh providers to check the installed version.");
        });
    }
  }, [success, connection, instanceId]);

  async function run(cancel: boolean) {
    if (!setup || busy || !plan?.request || lost) return;
    if (!current()) {
      setLost(true);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const live = await connection.read();
      if (
        !current() ||
        live.environment.environmentId !== connection.id ||
        !sameInstallPlan(plan, providerInstallPlan(live, selected))
      ) {
        if (mounted.current) setLost(true);
        return;
      }
      if (cancel && (!active || !operationId)) return;
      const next = cancel
        ? await setup.cancelInstall({ instanceId, operationId: operationId! })
        : await setup.install(plan.request);
      if (
        !current() ||
        next.driver !== driver ||
        !next.operationId ||
        (cancel && next.operationId !== operationId)
      ) {
        if (mounted.current) setLost(true);
        return;
      }
      setState(next);
    } catch {
      if (!current()) {
        if (mounted.current) setLost(true);
      } else {
        setError(
          cancel
            ? "Could not cancel this installation. Check its progress on the machine."
            : "Could not start the installer. Check the account settings and try again.",
        );
      }
    } finally {
      if (mounted.current) setBusy(false);
    }
  }

  const ready = !!plan?.request && !!setup && !lost;
  const confirmed = state && state.phase !== "idle";
  const bytes = state?.totalBytes;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogPopup className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Icon className="size-4 shrink-0" aria-hidden />
            {success ? `${plan?.name} installed` : `Install ${plan?.name ?? "provider"}`}
          </DialogTitle>
          <DialogDescription>
            {plan && (
              <>
                <bdi>{plan.account}</bdi> ·{" "}
                <bdi className="font-medium text-foreground">
                  {connection.primary ? "This machine" : plan.machine}
                </bdi>
              </>
            )}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel className="space-y-3 text-sm">
          {lost ? (
            <p role="alert">{operationId ? unavailable : changed}</p>
          ) : !plan ? (
            <p role="status">Checking this machine…</p>
          ) : confirmed ? (
            <div className="space-y-2" role={state.phase === "failed" ? "alert" : "status"}>
              <p className="flex items-center gap-2">
                {active && (
                  <LoaderCircleIcon
                    className="size-3.5 animate-spin motion-reduce:animate-none"
                    aria-hidden
                  />
                )}
                {success
                  ? (state.source === "managed" ? "Managed by Tabs" : "Verified on this machine") +
                    (state.installedVersion ? " · " + state.installedVersion : "")
                  : (state.message ??
                    (state.phase === "cancelled"
                      ? "Installation cancelled."
                      : state.phase === "failed"
                        ? "Installation failed."
                        : "Installing…"))}
              </p>
              {active && bytes ? (
                <progress
                  aria-label="Installation progress"
                  className="h-1 w-full"
                  max={bytes}
                  value={Math.min(bytes, state.downloadedBytes)}
                />
              ) : null}
              {active && (
                <p className="text-xs text-muted-foreground">
                  You can close this window. Setup will keep running on the machine.
                </p>
              )}
            </div>
          ) : plan.reason || !setup ? (
            <p>{plan.reason ?? "Install the CLI manually, then refresh providers."}</p>
          ) : (
            <>
              <p>
                {plan.managed
                  ? "Tabs will download and verify a private copy of Codex for managed accounts on this machine."
                  : `Tabs will check for ${plan.name} and run ${plan.publisher}’s official installer if needed. Other accounts on this machine may use the same CLI.`}
              </p>
              {plan.request?.installer === "vendorWithFallback" && (
                <p className="text-xs text-muted-foreground">
                  If Google’s installer cannot provide a compatible CLI, Tabs will download a
                  private Antigravity runtime instead.
                </p>
              )}
            </>
          )}
          {!lost && !active && !success && plan?.command && (
            <InstallerCommand command={plan.command} />
          )}
          {error && !lost && (
            <p role="alert" className="text-xs text-destructive">
              {error}
            </p>
          )}
        </DialogPanel>
        <DialogFooter>
          {active && ready && (
            <Button variant="outline" disabled={busy} onClick={() => void run(true)}>
              Cancel installation
            </Button>
          )}
          <Button variant={success ? "default" : "ghost"} onClick={onClose}>
            {success ? "Done" : active || lost || !ready ? "Close" : "Cancel"}
          </Button>
          {!active && !success && ready && (
            <Button disabled={busy} onClick={() => void run(false)}>
              {busy ? (
                <LoaderCircleIcon className="size-3.5 animate-spin" aria-hidden />
              ) : (
                <DownloadIcon className="size-3.5" aria-hidden />
              )}
              {state || error ? "Try again" : "Install"}
            </Button>
          )}
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

function InstallerCommand({ command }: { command: string }) {
  const { copyToClipboard, isCopied: copied } = useCopyToClipboard({
    onError: () =>
      toastManager.add({ type: "error", title: "Could not copy the installer command." }),
  });
  return (
    <details className="text-xs text-muted-foreground">
      <summary className="w-fit cursor-pointer hover:text-foreground">Installer command</summary>
      <div className="mt-2 flex items-start gap-2 rounded-tile border border-border/60 bg-muted/20 p-2.5">
        <code className="min-w-0 flex-1 select-text whitespace-pre-wrap break-all text-foreground">
          {command}
        </code>
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label={copied ? "Copied" : "Copy command"}
          onClick={() => copyToClipboard(command)}
        >
          {copied ? <CheckIcon /> : <CopyIcon />}
        </Button>
      </div>
    </details>
  );
}
