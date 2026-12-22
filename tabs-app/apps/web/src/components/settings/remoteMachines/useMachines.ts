import { useMachineQueryKey } from "~/state/customerProfiles";
import { useAtomValue } from "@effect/atom-react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { PeerLinkSummary } from "@tabs/contracts";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { toastManager } from "~/components/ui/toast";
import {
  connectEnvironmentApi,
  connectedEnvironmentApi,
  connectedEnvironmentIds,
  disconnectEnvironmentApi,
  environmentApi,
  environmentConfig,
  environmentKind,
  getPrimaryEnvironmentId,
  onEnvironmentApiRegistryEvent,
  remoteEnvironmentConfigsAtom,
  remoteEnvironmentConnectionErrorsAtom,
} from "~/connection/environmentApiRegistry";
import {
  listManualConnections,
  removeManualConnection,
  type SavedManualConnection,
} from "~/connection/manualConnections";
import { listPeerLinks } from "~/connection/peerLinks";
import { deviceToolUpdatePolicy, deviceToolVersionLabels } from "~/device/deviceToolVersions";
import { useConfirm } from "~/hooks/useConfirm";
import { serverConfigAtom } from "~/state/settings";
import { projectsAtom, threadsAtom } from "~/state/threads";
import { resolveVersionMismatch, type VersionMismatch } from "~/versionSkew";
import type { MachineState } from "./connectionState";
import { HOST_POLL_MS, HOST_QUERY_KEYS, HOST_STALE_MS } from "./useHostAccess";

export type MachineKind = "this" | "remote" | "ssh" | "t3" | "relay" | "linked";

export interface Machine {
  readonly id: string;
  readonly label: string;
  readonly kind: MachineKind;
  readonly state: MachineState;
  readonly connected: boolean;
  readonly isThisMac: boolean;
  readonly error: string | null;
  readonly version: string | null;
  readonly platform: string | null;
  /** Set when the connected Tabs server is older than this app. */
  readonly mismatch: VersionMismatch | null;
  readonly saved: SavedManualConnection | null;
  readonly linkStatus: PeerLinkSummary["status"] | null;
}

export interface VersionCheck {
  readonly at: number;
  readonly state: "checking" | "done" | "error";
  readonly lines: readonly string[];
  readonly policy: string | null;
  readonly error: string | null;
}

export const KIND_LABEL: Record<MachineKind, string> = {
  this: "This Mac",
  remote: "Paired",
  ssh: "SSH",
  t3: "SSH · T3 Code",
  relay: "Relay",
  linked: "Linked",
};

export const KIND_EXPLAINER: Record<MachineKind, string> = {
  this: "The computer you are using right now. Agents already run here.",
  remote: "Another computer running Tabs, paired with a pairing code.",
  ssh: "A computer you reach with SSH. Tabs starts its agent server for you.",
  t3: "A computer you reach with SSH that runs T3 Code.",
  relay: "A machine reached through the Tabs relay.",
  linked: "A machine another Tabs host linked to this one.",
};

/** The id of this Mac before the server has reported its environment id. */
const THIS_MAC_ID = "this-mac";
const SAVED_KEY = ["manualConnections"] as const;
const NO_SAVED: readonly SavedManualConnection[] = [];
const NO_PEERS: readonly PeerLinkSummary[] = [];

function platformLabel(os: string | undefined, arch: string | undefined): string | null {
  if (!os || os === "unknown") return null;
  const name =
    os === "darwin" ? "macOS" : os === "linux" ? "Linux" : os === "windows" ? "Windows" : os;
  return arch && arch !== "other" ? `${name} · ${arch}` : name;
}

function errorText(error: unknown, fallback: string) {
  return error instanceof Error ? error.message : fallback;
}

/** The ids the registry has verified, kept current as machines connect and drop. */
function useConnectedIds(): ReadonlySet<string> {
  const [ids, setIds] = useState<ReadonlySet<string>>(() => new Set(connectedEnvironmentIds()));
  useEffect(
    () => onEnvironmentApiRegistryEvent(() => setIds(new Set(connectedEnvironmentIds()))),
    [],
  );
  return ids;
}

/** The saved machines. One shared query, so the add flow and the overview never disagree. */
function useSavedConnections() {
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: useMachineQueryKey(SAVED_KEY),
    queryFn: () => listManualConnections(),
    staleTime: 30_000,
    retry: false,
  });
  const reload = useCallback(async () => {
    await queryClient.invalidateQueries({ queryKey: SAVED_KEY });
    await queryClient.refetchQueries({ queryKey: SAVED_KEY });
  }, [queryClient]);
  return {
    saved: query.data ?? NO_SAVED,
    loading: query.isPending,
    reload,
  };
}

/**
 * Every machine the page talks about, built once: this Mac, the saved machines with their live
 * connection, error and version state, and machines other Tabs hosts linked. The overview, the
 * add flow and the status board all read this, so a state change shows the same everywhere.
 */
export function useMachines() {
  const isDesktop = typeof window !== "undefined" && !!window.desktopBridge;
  const { confirm, confirmDialog } = useConfirm();
  const primary = useAtomValue(serverConfigAtom);
  const configs = useAtomValue(remoteEnvironmentConfigsAtom);
  const errors = useAtomValue(remoteEnvironmentConnectionErrorsAtom);
  const connectedIds = useConnectedIds();
  const { saved, loading, reload } = useSavedConnections();
  const peersQuery = useQuery({
    queryKey: useMachineQueryKey(HOST_QUERY_KEYS.peerLinks),
    queryFn: () => listPeerLinks(),
    select: (result): readonly PeerLinkSummary[] => result.links,
    enabled: isDesktop,
    staleTime: HOST_STALE_MS,
    refetchInterval: HOST_POLL_MS,
    refetchIntervalInBackground: false,
    retry: false,
  });
  const peers = peersQuery.data ?? NO_PEERS;
  const [busy, setBusy] = useState<Readonly<Record<string, "connecting" | "removing">>>({});
  const [checks, setChecks] = useState<Readonly<Record<string, VersionCheck>>>({});
  const pending = useRef(new Set<string>());
  const machinesRef = useRef<readonly Machine[]>([]);

  const primaryId = primary?.environment.environmentId ?? getPrimaryEnvironmentId();

  const machines = useMemo<readonly Machine[]>(() => {
    const versionOf = (id: string) =>
      (configs.get(id) ?? environmentConfig(id))?.environment ?? null;
    const list: Machine[] = [
      {
        id: primaryId ?? THIS_MAC_ID,
        label: "This Mac",
        kind: "this",
        state: "connected",
        connected: true,
        isThisMac: true,
        error: null,
        version: primary?.environment.serverVersion ?? null,
        platform: platformLabel(
          primary?.environment.platform.os,
          primary?.environment.platform.arch,
        ),
        mismatch: null,
        saved: null,
        linkStatus: null,
      },
    ];
    for (const connection of saved) {
      const id = connection.environmentId;
      if (id === list[0]!.id) continue;
      const environment = versionOf(id);
      const connected = connectedIds.has(id);
      const error = errors.get(id) ?? null;
      const version = environment?.serverVersion ?? null;
      const mismatch =
        connected && environmentKind(id) === "tabs" ? resolveVersionMismatch(version) : null;
      list.push({
        id,
        label: connection.label,
        kind: connection.kind,
        state:
          busy[id] === "connecting"
            ? "connecting"
            : connected
              ? mismatch
                ? "update"
                : "connected"
              : error
                ? "problem"
                : "offline",
        connected,
        isThisMac: false,
        error,
        version,
        platform: platformLabel(environment?.platform.os, environment?.platform.arch),
        mismatch,
        saved: connection,
        linkStatus: null,
      });
    }
    for (const peer of peers) {
      if (list.some((entry) => entry.id === peer.environmentId)) continue;
      const reachable = peer.status === "reachable";
      list.push({
        id: peer.environmentId,
        label: peer.label,
        kind: "linked",
        state: reachable ? "connected" : "problem",
        connected: reachable,
        isThisMac: false,
        error: reachable
          ? null
          : "Tabs cannot reach this linked machine right now. Check that it is on and online.",
        version: null,
        platform: null,
        mismatch: null,
        saved: null,
        linkStatus: peer.status,
      });
    }
    return list;
  }, [busy, configs, connectedIds, errors, peers, primary, primaryId, saved]);

  machinesRef.current = machines;
  const remotes = useMemo(() => machines.filter((machine) => !machine.isThisMac), [machines]);

  const connect = useCallback(async (id: string) => {
    if (pending.current.has(id)) return;
    pending.current.add(id);
    setBusy((current) => ({ ...current, [id]: "connecting" }));
    const label = machinesRef.current.find((entry) => entry.id === id)?.label ?? "The machine";
    try {
      await connectEnvironmentApi(id);
      toastManager.add({ type: "success", title: `${label} is connected` });
    } catch (error) {
      toastManager.add({
        type: "error",
        title: "Could not connect",
        description: errorText(error, "Connection failed."),
      });
    } finally {
      pending.current.delete(id);
      setBusy((current) => {
        const { [id]: _removed, ...rest } = current;
        return rest;
      });
    }
  }, []);

  const disconnect = useCallback(
    async (id: string, runningConversations = 0) => {
      if (runningConversations > 0) {
        const ok = await confirm(
          `Disconnect now? ${runningConversations === 1 ? "1 conversation is" : `${runningConversations} conversations are`} still running on this machine and will stop updating here.`,
        );
        if (!ok) return;
      }
      disconnectEnvironmentApi(id);
    },
    [confirm],
  );

  const remove = useCallback(
    async (machine: Machine, projectCount = 0) => {
      if (!machine.saved || pending.current.has(machine.id)) return;
      const projectNote = projectCount
        ? ` Its ${projectCount} project${projectCount === 1 ? "" : "s"} stay on that machine; they just disappear from this list.`
        : "";
      const ok = await confirm(
        `Remove ${machine.label}? Tabs forgets how to reach it. You can add it again later.${projectNote}`,
      );
      if (!ok) return;
      const id = machine.id;
      pending.current.add(id);
      setBusy((current) => ({ ...current, [id]: "removing" }));
      try {
        await removeManualConnection(id);
        await reload();
        toastManager.add({ type: "success", title: `Removed ${machine.label}` });
      } catch (error) {
        toastManager.add({
          type: "error",
          title: "Could not remove machine",
          description: errorText(error, "Try again in a moment."),
        });
      } finally {
        pending.current.delete(id);
        setBusy((current) => {
          const { [id]: _removed, ...rest } = current;
          return rest;
        });
      }
    },
    [confirm, reload],
  );

  /** Reads installed tool versions on a machine without installing or starting anything. */
  const checkVersions = useCallback(async (machine: Machine) => {
    const id = machine.id;
    setChecks((current) => ({
      ...current,
      [id]: { at: Date.now(), state: "checking", lines: [], policy: null, error: null },
    }));
    try {
      const native = machine.isThisMac
        ? await environmentApi(null)
        : (connectedEnvironmentApi(id) ??
          (() => {
            throw new Error("Connect to this machine first.");
          })());
      if (!native.device) throw new Error("This machine does not report tool versions.");
      const result = await native.device.list({ inspectOnly: true });
      const hosts = result.hosts.filter(
        (host) => host.kind === "local" || result.hosts.length === 1,
      );
      const lines = (hosts.length ? hosts : result.hosts).map(
        (host) => host.toolInspectionError ?? deviceToolVersionLabels(host.tools).join(" "),
      );
      setChecks((current) => ({
        ...current,
        [id]: {
          at: Date.now(),
          state: "done",
          lines,
          policy: deviceToolUpdatePolicy(result.hosts[0]?.tools),
          error: null,
        },
      }));
    } catch (error) {
      setChecks((current) => ({
        ...current,
        [id]: {
          at: Date.now(),
          state: "error",
          lines: [],
          policy: null,
          error: errorText(error, "Could not check versions."),
        },
      }));
    }
  }, []);

  return {
    isDesktop,
    loading,
    machines,
    remotes,
    saved,
    busy,
    checks,
    confirmDialog,
    connect,
    disconnect,
    remove,
    checkVersions,
    reload,
  };
}

export type MachinesController = ReturnType<typeof useMachines>;

/** The projects and conversations on each machine. Kept out of `useMachines` so a busy thread list only re-renders the overview. */
export function useMachineWork() {
  const primary = useAtomValue(serverConfigAtom);
  const projects = useAtomValue(projectsAtom);
  const threads = useAtomValue(threadsAtom);
  const primaryId = primary?.environment.environmentId ?? getPrimaryEnvironmentId();
  return useMemo(() => {
    const work = new Map<string, { projects: MachineProject[]; threads: MachineThread[] }>();
    const entry = (id: string) => {
      let value = work.get(id);
      if (!value) {
        value = { projects: [], threads: [] };
        work.set(id, value);
      }
      return value;
    };
    for (const project of projects) {
      const id = String(project.environmentId ?? primaryId ?? THIS_MAC_ID);
      entry(id).projects.push({
        id: String(project.id),
        name: project.title ?? project.name,
        cwd: project.cwd,
      });
    }
    for (const thread of threads) {
      if (thread.archivedAt || thread.isSubagent || thread.isSideChat || thread.isTeammate)
        continue;
      entry(String(thread.environmentId ?? primaryId ?? THIS_MAC_ID)).threads.push({
        id: String(thread.id),
        running: thread.sidebarWork?.running ?? false,
      });
    }
    return work;
  }, [primaryId, projects, threads]);
}

export interface MachineProject {
  readonly id: string;
  readonly name: string;
  readonly cwd: string;
}

export interface MachineThread {
  readonly id: string;
  readonly running: boolean;
}
