import {
  EnvironmentId,
  type DesktopPreviewTunnelTarget,
  type DiscoveredLocalServer,
  type ProjectId,
  type ThreadId,
} from "@tabs/contracts";
import { NetworkIcon, ServerIcon, SquareIcon } from "lucide-react";
import { useState } from "react";

import { supportsRemotePreviewCompanions } from "../../browser/browserTargetResolver";
import { useT } from "../../i18n/I18nProvider";
import { useThreadDiscoveredPorts } from "../../portDiscoveryState";
import { showCustomConfirm } from "../../lib/customConfirm";
import { workspaceShellActions } from "../../state/workspaceShell";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import {
  Dialog,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogPopup,
  DialogTitle,
  DialogTrigger,
} from "../ui/dialog";
import { toastManager } from "../ui/toast";

type CompanionPorts = NonNullable<DesktopPreviewTunnelTarget["companionPorts"]>;

const companionPortsFor = (
  ports: ReadonlyArray<DiscoveredLocalServer>,
  server: DiscoveredLocalServer,
): CompanionPorts => {
  const owner = server.terminal;
  if (!owner || server.pid === null || server.pid <= 1) return [];
  const choices = new Map<number, CompanionPorts[number]>();
  for (const other of ports) {
    if (
      other.port !== server.port &&
      other.pid !== null &&
      other.pid > 1 &&
      other.terminal?.threadId === owner.threadId &&
      other.terminal.terminalId === owner.terminalId
    ) {
      choices.set(other.port, { port: other.port, pid: other.pid });
    }
  }
  return [...choices.values()];
};

function CompanionPortPicker({
  server,
  choices,
  onOpen,
}: {
  readonly server: DiscoveredLocalServer;
  readonly choices: CompanionPorts;
  readonly onOpen: (ports: CompanionPorts) => void;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState<CompanionPorts>([]);
  const label = t("Open port {port} with companion ports", { port: server.port });
  const checked = ({ port, pid }: CompanionPorts[number]) =>
    selected.some((entry) => entry.port === port && entry.pid === pid);
  const approved = choices.filter(checked);
  return (
    <Dialog
      open={open}
      onOpenChange={(open) => {
        setSelected([]);
        setOpen(open);
      }}
    >
      <DialogTrigger
        render={<Button size="icon-xs" variant="ghost" type="button" />}
        aria-label={label}
        title={label}
      >
        <NetworkIcon aria-hidden="true" />
      </DialogTrigger>
      <DialogPopup>
        <div className="space-y-3 px-5 py-4">
          <DialogTitle>{label}</DialogTitle>
          <DialogDescription>
            {t("Choose other running servers from this terminal that the Browser can reach.")}
          </DialogDescription>
          <fieldset className="max-h-52 space-y-2 overflow-y-auto">
            <legend className="sr-only">{t("Companion ports")}</legend>
            {choices.map((choice) => (
              <label key={choice.port} className="flex items-center gap-2 text-sm">
                <Checkbox
                  aria-label={t("Port {port}", { port: choice.port })}
                  checked={checked(choice)}
                  onCheckedChange={(value) =>
                    setSelected((previous) =>
                      value
                        ? [...previous.filter((entry) => entry.port !== choice.port), choice]
                        : previous.filter((entry) => entry.port !== choice.port),
                    )
                  }
                />
                {t("Port {port}", { port: choice.port })}
              </label>
            ))}
          </fieldset>
        </div>
        <DialogFooter>
          <DialogClose render={<Button type="button" variant="ghost" />}>{t("Cancel")}</DialogClose>
          <Button
            type="button"
            disabled={approved.length === 0}
            onClick={() => {
              onOpen(approved);
              setSelected([]);
              setOpen(false);
            }}
          >
            {t("Open in Browser")}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

interface WorkspaceServersProps {
  readonly threadId: ThreadId;
  readonly environmentId?: string | undefined;
  readonly projectId?: ProjectId | null | undefined;
}

export function WorkspaceServers({ environmentId, threadId, projectId }: WorkspaceServersProps) {
  const { servers, remotePreview, canOpenInBrowser, stopServer } = useThreadDiscoveredPorts({
    environmentId: environmentId ?? null,
    threadId,
  });
  const [stopping, setStopping] = useState(false);
  const t = useT();

  const confirmStopServer = async (server: DiscoveredLocalServer) => {
    if (!stopServer || stopping) return;
    setStopping(true);
    try {
      if (await showCustomConfirm(t("Stop server on port {port}?", { port: server.port }))) {
        await stopServer(server);
      }
    } catch (cause) {
      toastManager.add({
        type: "error",
        title: t("Could not stop the server on port {port}", { port: server.port }),
        description: cause instanceof Error ? cause.message : String(cause),
      });
    } finally {
      setStopping(false);
    }
  };

  const openServer = (server: DiscoveredLocalServer, companions?: CompanionPorts) => {
    if (!projectId) return;
    if (remotePreview && environmentId && server.terminal) {
      workspaceShellActions.setBrowserRemoteTarget?.(projectId, {
        environmentId: EnvironmentId.make(environmentId),
        threadId,
        port: server.port,
        terminalId: server.terminal.terminalId,
        ...(companions?.length && server.pid !== null
          ? { pid: server.pid, companionPorts: companions }
          : {}),
      });
    }
    workspaceShellActions.setBrowserCurrentUrl(projectId, server.url);
    workspaceShellActions.setActiveTool(projectId, "browser");
  };

  if (!servers.length) return null;

  const canOpenCompanions =
    canOpenInBrowser &&
    Boolean(projectId) &&
    remotePreview &&
    supportsRemotePreviewCompanions(environmentId);

  return (
    <section aria-label={t("Servers")} className="space-y-1 px-2 py-1">
      <h3 className="px-2 text-[11px] font-medium text-muted-foreground">{t("Servers")}</h3>
      <ul className="space-y-1">
        {servers.map((server) => {
          const label = server.processName
            ? t("{process} on port {port}", { process: server.processName, port: server.port })
            : t("Port {port}", { port: server.port });
          const companions = canOpenCompanions ? companionPortsFor(servers, server) : [];
          return (
            <li key={server.url} className="flex items-center gap-1">
              {canOpenInBrowser &&
              projectId &&
              (!remotePreview || (server.terminal && server.pid)) ? (
                <button
                  type="button"
                  className="surface-control flex h-8 w-full min-w-0 items-center gap-2 px-2 text-left text-xs focus-visible:outline-2 focus-visible:outline-ring"
                  aria-label={t("Open {server} in Browser", { server: label })}
                  onClick={() => openServer(server)}
                >
                  <ServerIcon aria-hidden="true" className="size-3 shrink-0" />
                  <span className="truncate">{label}</span>
                </button>
              ) : (
                <span className="flex min-w-0 flex-1 items-center gap-2 px-2 py-1 text-xs">
                  <ServerIcon aria-hidden="true" className="size-3 shrink-0" />
                  <span className="truncate">{label}</span>
                </span>
              )}
              {companions.length > 0 ? (
                <CompanionPortPicker
                  key={JSON.stringify([
                    environmentId,
                    threadId,
                    server.terminal?.terminalId,
                    server.pid,
                  ])}
                  server={server}
                  choices={companions}
                  onOpen={(selected) => openServer(server, selected)}
                />
              ) : null}
              {stopServer && server.canStop && server.pid !== null ? (
                <button
                  type="button"
                  className="surface-control flex size-8 shrink-0 items-center justify-center focus-visible:outline-2 focus-visible:outline-ring"
                  aria-label={t("Stop server on port {port}", { port: server.port })}
                  title={t("Stop server on port {port}", { port: server.port })}
                  disabled={stopping}
                  onClick={() => void confirmStopServer(server)}
                >
                  <SquareIcon aria-hidden="true" className="size-3" />
                </button>
              ) : null}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
