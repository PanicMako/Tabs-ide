import type { DesktopUpdateState } from "@tabs/contracts";
import { PROVIDER_DISPLAY_NAMES } from "@tabs/contracts";
import { CheckIcon, CircleAlertIcon, LoaderIcon, MonitorIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { ProviderInstanceIcon } from "./chat/ProviderInstanceIcon";
import { Checkbox } from "./ui/checkbox";
import { useProviderMaintenanceHosts } from "./settings/ProviderUpdateSettings";
import { bindProviderSetup } from "./settings/providerSetupConnection";
import { runReviewedProviderUpdate } from "./reviewedProviderUpdate";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { Button } from "~/components/ui/button";
import {
  buildUpdateEverythingItems,
  describeUpdateItem,
  runReviewedAppUpdate,
  runUpdateEverything,
  type UpdateItem,
  type UpdateItemResult,
} from "./updateEverything.logic";
import { useUpdateEverythingStore } from "./updateEverythingStore";

function useDesktopUpdateState(): DesktopUpdateState | null {
  const [state, setState] = useState<DesktopUpdateState | null>(null);
  useEffect(() => {
    const bridge = window.desktopBridge;
    if (!bridge || typeof bridge.getUpdateState !== "function") return;
    let disposed = false;
    const unsubscribe = bridge.onUpdateState?.((next) => {
      if (!disposed) setState(next);
    });
    void bridge
      .getUpdateState()
      .then((next) => {
        if (!disposed) setState((current) => current ?? next);
      })
      .catch(() => undefined);
    return () => {
      disposed = true;
      unsubscribe?.();
    };
  }, []);
  return state;
}

function StatusMark({ result }: { result: UpdateItemResult | undefined }) {
  if (result?.status === "running")
    return <LoaderIcon aria-label="Updating" className="size-4 motion-safe:animate-spin" />;
  if (result?.status === "done") return <CheckIcon aria-label="Updated" className="size-4" />;
  if (result?.status === "failed" || result?.status === "skipped")
    return <CircleAlertIcon aria-label="Not updated" className="size-4 text-muted-foreground" />;
  return null;
}

function canInstall(item: UpdateItem) {
  return item.kind === "app" || item.canUpdate;
}

function detail(item: UpdateItem) {
  if (item.kind === "app")
    return item.needsDownload ? "Download and restart" : "Restart to install";
  const driver = PROVIDER_DISPLAY_NAMES[item.driver] ?? item.driver;
  return [
    item.machine,
    ...(item.accountCount > 1
      ? [item.accountCount + " accounts", item.accountNames.join(", ")]
      : driver === item.label
        ? []
        : [driver]),
  ].join(" · ");
}

export function UpdateEverythingDialog() {
  const open = useUpdateEverythingStore((state) => state.open);
  // Start a new review every time, including fresh machine and app snapshots.
  return open ? <UpdateReview /> : null;
}

function UpdateReview() {
  const { primary, visible } = useProviderMaintenanceHosts();
  const target = useUpdateEverythingStore((state) => state.target);
  const hosts = primary ? [primary, ...visible] : visible;
  const desktop = useDesktopUpdateState();
  const items = buildUpdateEverythingItems(desktop, hosts).filter(
    (item) =>
      !target ||
      (item.kind === "provider" &&
        item.environmentId === target.environmentId &&
        item.instanceIds.includes(target.instanceId)),
  );
  const [results, setResults] = useState<ReadonlyMap<string, UpdateItemResult>>(new Map());
  const [excluded, setExcluded] = useState<ReadonlySet<string>>(new Set());
  const [listed, setListed] = useState<readonly UpdateItem[] | null>(null);
  const active = useRef(false);
  const [running, setRunning] = useState(false);
  const shown = listed ?? items;
  const selected = shown.filter((item) => canInstall(item) && !excluded.has(item.id));
  const hasApp = selected.some((item) => item.kind === "app");
  const finished = !!listed && !running;
  const close = () => {
    if (!active.current) useUpdateEverythingStore.getState().setOpen(false);
  };

  const start = async () => {
    if (active.current || listed || !selected.length) return;
    active.current = true;
    // Bind all sockets before doing the first asynchronous read. An update
    // waiting in its machine queue must never follow a reconnect or profile change.
    const bindings = new Map(
      hosts.map((config) => [config.environment.environmentId, bindProviderSetup(config)]),
    );
    setRunning(true);
    setListed(shown);
    try {
      await runUpdateEverything(
        selected,
        {
          updateProvider: (item) =>
            runReviewedProviderUpdate(item, bindings.get(item.environmentId) ?? null),
          updateApp: (item) => runReviewedAppUpdate(item, window.desktopBridge),
        },
        (id, result) => setResults((current) => new Map(current).set(id, result)),
      );
    } finally {
      active.current = false;
      setRunning(false);
    }
  };

  const failed = [...results.values()].filter((r) => r.status === "failed").length;
  const done = [...results.values()].filter((r) => r.status === "done").length;
  const hasAction = shown.some(canInstall);
  const title = !shown.length
    ? "No updates available"
    : target
      ? "Review update"
      : "Update everything";
  const description = !shown.length
    ? target
      ? "This offer is no longer available. Check this account’s connection and update settings."
      : "No updates are listed for this app or connected machines with checks enabled."
    : finished
      ? failed
        ? "Some updates couldn’t finish. Check the details below."
        : done === 1
          ? "One update completed."
          : done + " updates completed."
      : running
        ? "Updating " +
          selected.length +
          " selected " +
          (selected.length === 1 ? "item" : "items") +
          "…"
        : !hasAction
          ? "Review each installation on its machine."
          : hasApp
            ? "Save your work first. Tabs will restart after the selected providers finish."
            : target
              ? "Review the machine and the accounts that share this installation."
              : "Choose which installations to update. Accounts that share a tool update together.";
  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next) close();
      }}
    >
      <DialogPopup className="max-w-lg" showCloseButton={!running}>
        <DialogHeader className="shrink-0">
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription aria-live="polite">{description}</DialogDescription>
        </DialogHeader>
        {shown.length > 0 && (
          <ul
            aria-label="Available updates"
            className="@container/update-list m-0 min-h-0 min-w-0 list-none overflow-y-auto overscroll-contain px-5 pb-2"
          >
            {shown.map((item) => {
              const result = results.get(item.id);
              const live =
                item.kind === "provider"
                  ? items.find((candidate) => candidate.id === item.id)
                  : undefined;
              const manual = item.kind === "provider" && !item.canUpdate ? item.reason : undefined;
              const pending = result?.status === "pending";
              const runningHere = result?.status === "running";
              const message =
                result?.message ??
                (pending
                  ? "Waiting for the previous update…"
                  : runningHere
                    ? live?.kind === "provider" && live.state?.status === "queued"
                      ? "Waiting for this machine…"
                      : "Updating…"
                    : result?.status === "done"
                      ? "Updated"
                      : (manual ?? (listed && excluded.has(item.id) ? "Not selected" : null)));
              return (
                <li
                  key={item.id}
                  className="grid min-w-0 grid-cols-[minmax(0,1fr)_1.25rem] items-start gap-x-3 gap-y-1 border-t border-border/70 py-3 @min-[22rem]/update-list:grid-cols-[minmax(0,1fr)_minmax(0,auto)_1.25rem]"
                >
                  <div className="col-start-1 row-start-1 flex min-w-0 items-start gap-3">
                    <span className="mt-0.5 flex size-5 shrink-0 items-center justify-center text-foreground">
                      {item.kind === "app" ? (
                        <MonitorIcon className="size-4" aria-hidden />
                      ) : (
                        <ProviderInstanceIcon
                          driverKind={item.driver}
                          displayName={item.label}
                          iconClassName="size-4"
                        />
                      )}
                    </span>
                    <div className="min-w-0">
                      <div className="wrap-anywhere text-sm font-medium">{item.label}</div>
                      <div className="mt-0.5 wrap-anywhere text-xs leading-relaxed text-muted-foreground">
                        {detail(item)}
                      </div>
                    </div>
                  </div>
                  <span className="col-start-1 row-start-2 min-w-0 max-w-48 self-center pl-8 font-mono text-xs wrap-anywhere text-muted-foreground @min-[22rem]/update-list:col-start-2 @min-[22rem]/update-list:row-start-1 @min-[22rem]/update-list:pl-0">
                    {describeUpdateItem(item)}
                  </span>
                  <span className="col-start-2 row-start-1 flex size-5 items-center justify-center self-center @min-[22rem]/update-list:col-start-3">
                    {!listed && canInstall(item) ? (
                      <Checkbox
                        aria-label={
                          item.kind === "app"
                            ? "Update Tabs and restart"
                            : "Update " + item.label + " on " + item.machine
                        }
                        checked={!excluded.has(item.id)}
                        onCheckedChange={(checked) =>
                          setExcluded((previous) => {
                            const next = new Set(previous);
                            if (checked) next.delete(item.id);
                            else next.add(item.id);
                            return next;
                          })
                        }
                      />
                    ) : (
                      <StatusMark result={result} />
                    )}
                  </span>
                  {message && (
                    <span
                      role="status"
                      className="col-span-full min-w-0 pl-8 text-xs leading-relaxed wrap-anywhere text-muted-foreground"
                    >
                      {message}
                    </span>
                  )}
                </li>
              );
            })}
          </ul>
        )}
        <DialogFooter className="shrink-0">
          <Button variant="ghost" disabled={running} onClick={close}>
            {finished || (!hasAction && shown.length > 0) ? "Close" : "Not now"}
          </Button>
          {hasAction && !finished && (
            <Button disabled={running || !selected.length} onClick={() => void start()}>
              {running
                ? "Updating…"
                : hasApp
                  ? "Update and restart"
                  : selected.length > 1
                    ? "Update " + selected.length
                    : "Update now"}
            </Button>
          )}
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
