import { useAtomValue } from "@effect/atom-react";
import type { ProjectId, ThreadId } from "@tabs/contracts";
import { ServerIcon } from "lucide-react";

import { useT } from "../../i18n/I18nProvider";
import { useThreadDiscoveredPorts } from "../../portDiscoveryState";
import { serverConfigAtom } from "../../state/settings";
import { workspaceShellActions } from "../../state/workspaceShell";

interface WorkspaceServersProps {
  readonly threadId: ThreadId;
  readonly environmentId?: string | undefined;
  readonly projectId?: ProjectId | null | undefined;
}

export function WorkspaceServers({ environmentId, ...props }: WorkspaceServersProps) {
  // The desktop port subscription is scoped to the primary environment.
  const primaryEnvironmentId = useAtomValue(
    serverConfigAtom,
    (config) => config?.environment?.environmentId,
  );
  if (environmentId && environmentId !== "primary" && environmentId !== primaryEnvironmentId) {
    return null;
  }
  return <WorkspaceServerList {...props} />;
}

function WorkspaceServerList({
  threadId,
  projectId,
}: Omit<WorkspaceServersProps, "environmentId">) {
  const servers = useThreadDiscoveredPorts({ environmentId: null, threadId });
  const t = useT();

  if (!servers.length) return null;

  return (
    <section aria-label={t("Servers")} className="space-y-1 px-2 py-1">
      <h3 className="px-2 text-[11px] font-medium text-muted-foreground">{t("Servers")}</h3>
      <ul className="space-y-1">
        {servers.map((server) => {
          const label = server.processName
            ? t("{process} on port {port}", { process: server.processName, port: server.port })
            : t("Port {port}", { port: server.port });
          return (
            <li key={server.url}>
              {projectId ? (
                <button
                  type="button"
                  className="surface-control flex h-8 w-full min-w-0 items-center gap-2 px-2 text-left text-xs focus-visible:outline-2 focus-visible:outline-ring"
                  aria-label={t("Open {server} in Browser", { server: label })}
                  onClick={() => {
                    workspaceShellActions.setBrowserCurrentUrl(projectId, server.url);
                    workspaceShellActions.setActiveTool(projectId, "browser");
                  }}
                >
                  <ServerIcon aria-hidden="true" className="size-3 shrink-0" />
                  <span className="truncate">{label}</span>
                </button>
              ) : (
                <span className="block truncate px-2 py-1 text-xs">{label}</span>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
