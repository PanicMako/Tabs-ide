import { projectScopeAtom, useMachineQueryKey } from "~/state/customerProfiles";
import { useAtomValue } from "@effect/atom-react";
import { repositoryGroupingKeyOf } from "@tabs/contracts";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  connectedEnvironmentIds,
  environmentConfig,
  getPrimaryEnvironmentId,
  onEnvironmentApiRegistryEvent,
  remoteEnvironmentConnectionErrorsAtom,
} from "~/connection/environmentApiRegistry";
import { environmentKind } from "~/connection/environmentKind";
import { listManualConnections } from "~/connection/manualConnections";
import { projectsAtom, threadsAtom } from "~/state/threads";
import { tagVisibleThreadsAtom } from "~/state/threadVisibility";
import type { Project, Thread } from "~/types";
import { useHandleNewThread } from "~/hooks/useHandleNewThread";
import { toastManager } from "~/components/ui/toast";

export type FleetMachineStatus = "connected" | "offline" | "error";

export interface FleetMachine {
  readonly environmentId: string;
  readonly label: string;
  readonly primary: boolean;
  readonly kind: "tabs" | "t3";
  /** How it was added; null for this machine. */
  readonly via: "remote" | "ssh" | "relay" | "t3" | null;
  readonly status: FleetMachineStatus;
  readonly error: string | null;
  readonly version: string | null;
  readonly platform: string | null;
  readonly projects: readonly Project[];
  readonly threads: readonly Thread[];
  readonly working: readonly Thread[];
  readonly attention: readonly Thread[];
}

export function threadIsWorking(thread: Thread): boolean {
  return thread.sidebarWork?.running === true || thread.session?.status === "running";
}

export function threadNeedsAttention(thread: Thread): boolean {
  return thread.sidebarWork?.needsAttention === true;
}

/** Real threads that people see in lists: no hidden side chats, sub-agents or archived. */
function listedThreads(threads: readonly Thread[]): Thread[] {
  return threads.filter(
    (thread) =>
      thread.archivedAt === null && !thread.isSideChat && !thread.isTeammate && !thread.isSubagent,
  );
}

function threadTime(thread: Thread | undefined): number {
  if (!thread) return 0;
  return new Date(thread.updatedAt ?? thread.createdAt).getTime() || 0;
}

/** Every machine this app knows about, with the projects and threads it owns. */
export function useFleet(): {
  readonly machines: readonly FleetMachine[];
  readonly threads: readonly Thread[];
  readonly projects: readonly Project[];
  readonly loaded: boolean;
} {
  const projects = useAtomValue(projectsAtom);
  const scope = useAtomValue(projectScopeAtom);
  const allThreads = useAtomValue(threadsAtom);
  const visibleThreads = useAtomValue(tagVisibleThreadsAtom);
  const errors = useAtomValue(remoteEnvironmentConnectionErrorsAtom);
  const [revision, setRevision] = useState(0);
  useEffect(() => onEnvironmentApiRegistryEvent(() => setRevision((value) => value + 1)), []);
  const saved = useQuery({
    queryKey: useMachineQueryKey(["manualConnections"]),
    queryFn: () => listManualConnections(),
  });

  return useMemo(() => {
    void revision;
    const connected = new Set(connectedEnvironmentIds());
    const primaryId = getPrimaryEnvironmentId();
    const threads = listedThreads(visibleThreads);
    // Keep load estimates accurate without listing the titles of hidden conversations.
    const working = listedThreads(allThreads).filter(threadIsWorking);
    const build = (
      environmentId: string,
      label: string,
      via: FleetMachine["via"],
      primary: boolean,
    ): FleetMachine => {
      const config = environmentConfig(environmentId);
      const error = errors.get(environmentId) ?? null;
      const own = threads
        .filter((thread) => thread.environmentId === environmentId)
        .toSorted((a, b) => threadTime(b) - threadTime(a));
      return {
        environmentId,
        label: config?.environment.label ?? label,
        primary,
        kind: environmentKind(environmentId),
        via,
        status: connected.has(environmentId) ? "connected" : error ? "error" : "offline",
        error,
        version: config?.environment.serverVersion ?? null,
        platform: config?.environment.platform?.os ?? null,
        projects: projects.filter((project) => project.environmentId === environmentId),
        threads: own,
        working: working.filter((thread) => thread.environmentId === environmentId),
        attention: own.filter(threadNeedsAttention),
      };
    };
    const machines: FleetMachine[] = [];
    if (primaryId) machines.push(build(primaryId, "This Mac", null, true));
    for (const connection of saved.data ?? []) {
      if (connection.environmentId === primaryId) continue;
      machines.push(build(connection.environmentId, connection.label, connection.kind, false));
    }
    // A connected machine that is not in the saved list (for example a linked peer) still counts.
    for (const id of connected) {
      if (!scope.allowsEnvironment(id)) continue;
      if (machines.some((machine) => machine.environmentId === id)) continue;
      machines.push(build(id, "Machine", null, false));
    }
    return { machines, threads, projects, loaded: true };
  }, [allThreads, visibleThreads, projects, errors, revision, saved.data, scope]);
}

export interface ProjectAcrossMachines {
  readonly key: string;
  readonly name: string;
  readonly instances: ReadonlyArray<{ readonly machine: FleetMachine; readonly project: Project }>;
  /** Connected machines that do not have this project yet. */
  readonly missingOn: readonly FleetMachine[];
  readonly threads: readonly Thread[];
}

/** Projects merged across machines by repository, so one repo shows once with where it lives. */
export function groupProjects(machines: readonly FleetMachine[]): ProjectAcrossMachines[] {
  const groups = new Map<string, Array<{ machine: FleetMachine; project: Project }>>();
  for (const machine of machines) {
    for (const project of machine.projects) {
      const key = project.repositoryIdentity
        ? `repo:${repositoryGroupingKeyOf(project.repositoryIdentity)}`
        : `path:${machine.environmentId}:${project.id}`;
      const list = groups.get(key) ?? [];
      list.push({ machine, project });
      groups.set(key, list);
    }
  }
  return [...groups.entries()]
    .map(([key, instances]) => {
      const threads = instances
        .flatMap(({ machine, project }) =>
          machine.threads.filter((thread) => thread.projectId === project.id),
        )
        .toSorted((a, b) => threadTime(b) - threadTime(a));
      const have = new Set(instances.map(({ machine }) => machine.environmentId));
      return {
        key,
        name: instances[0]!.project.name,
        instances,
        missingOn: key.startsWith("repo:")
          ? machines.filter(
              (machine) => machine.status === "connected" && !have.has(machine.environmentId),
            )
          : [],
        threads,
      };
    })
    .toSorted((a, b) => threadTime(b.threads[0]) - threadTime(a.threads[0]));
}

export function useOpenThread() {
  const navigate = useNavigate();
  return useCallback(
    (thread: Pick<Thread, "id" | "environmentId">) => {
      if (!thread.environmentId) return;
      void navigate({
        to: "/$environmentId/$threadId",
        params: { environmentId: thread.environmentId, threadId: thread.id },
      });
    },
    [navigate],
  );
}

/** Starts a new conversation for a project on its own machine. */
export function useStartConversation() {
  const { handleNewThread } = useHandleNewThread();
  return useCallback(
    (project: Project) => {
      void handleNewThread(project.id, { environmentId: project.environmentId }).catch(
        (error: unknown) =>
          toastManager.add({
            type: "error",
            title: "Could not start a conversation",
            description: error instanceof Error ? error.message : String(error),
          }),
      );
    },
    [handleNewThread],
  );
}
