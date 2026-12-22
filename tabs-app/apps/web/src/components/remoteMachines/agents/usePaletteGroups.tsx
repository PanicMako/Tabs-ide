import { ActivityIcon, MonitorIcon, FolderIcon } from "lucide-react";
import { useMemo } from "react";
import type {
  CommandPaletteActionItem,
  CommandPaletteGroup,
  CommandPaletteSubmenuItem,
} from "../../CommandPalette.logic";
import { mentionNames } from "./routing";
import { groupMachineThreads } from "./projectThreads";
import {
  type FleetMachine,
  groupProjects,
  threadIsWorking,
  threadNeedsAttention,
  useFleet,
  useOpenThread,
  useStartConversation,
} from "./fleet";

const ICON = "size-4 text-muted-foreground/80";

const STATUS_WORD = {
  connected: "Connected",
  offline: "Offline",
  error: "Needs attention",
} as const;
const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/**
 * Extra groups for the command palette: machines open into their projects and conversations, and
 * running work and projects that live on one machine are one keystroke away. The palette dialog
 * mounts only while it is open, so the fleet is read only then.
 */
export function useAgentsPaletteGroups(
  scope?: { includes: (environmentId: string) => boolean },
  labels?: ReadonlyMap<string, { readonly label: string }>,
): CommandPaletteGroup[] {
  const { machines } = useFleet();
  const open = useOpenThread();
  const start = useStartConversation();
  return useMemo(() => {
    const label = (machine: FleetMachine) =>
      labels?.get(machine.environmentId)?.label ?? machine.label;
    const inScope = (machine: FleetMachine) =>
      machine.status === "connected" && (!scope || scope.includes(machine.environmentId));
    const names = mentionNames(machines);
    const machineItems = machines.map(
      (machine): CommandPaletteSubmenuItem => ({
        kind: "submenu",
        value: `agents:machine:${machine.environmentId}`,
        disabled: machine.status !== "connected",
        searchTerms: [
          label(machine),
          machine.label,
          `@${names.get(machine.environmentId) ?? ""}`,
          "machine",
          "computer",
          "remote",
        ],
        title: label(machine),
        description:
          machine.status === "connected"
            ? `${STATUS_WORD[machine.status]} · ${count(machine.projects.length, "project", "projects")} · ${count(machine.threads.length, "conversation", "conversations")}`
            : STATUS_WORD[machine.status],
        icon: <MonitorIcon className={ICON} />,
        addonIcon: <MonitorIcon className={ICON} />,
        groups: [
          {
            value: "projects",
            label: "Start a conversation here",
            items: machine.projects.map(
              (project): CommandPaletteActionItem => ({
                kind: "action",
                value: `agents:new:${machine.environmentId}:${project.id}`,
                searchTerms: [project.name, project.cwd],
                title: project.name,
                description: project.cwd,
                icon: <FolderIcon className={ICON} />,
                run: async () => start(project),
              }),
            ),
          },
          ...Array.from(groupMachineThreads(machine.threads.slice(0, 30)), ([projectId, rows]) => {
            const project = machine.projects.find((entry) => entry.id === projectId);
            return {
              value: `threads:${machine.environmentId}:${projectId}`,
              label: project
                ? machine.projects.some(
                    (entry) => entry.id !== projectId && entry.name === project.name,
                  )
                  ? `${project.name} · ${project.cwd}`
                  : project.name
                : "Conversations",
              items: rows.map(
                (thread): CommandPaletteActionItem => ({
                  kind: "action",
                  value: `agents:thread:${machine.environmentId}:${thread.id}`,
                  searchTerms: [thread.title, project?.name ?? "", project?.cwd ?? ""],
                  title: thread.title || "New conversation",
                  icon: <ActivityIcon className={ICON} />,
                  run: async () => open(thread),
                }),
              ),
            };
          }),
        ].filter((group) => group.items.length > 0),
      }),
    );
    const running = machines.filter(inScope).flatMap((machine) =>
      machine.threads.filter(threadIsWorking).map(
        (thread): CommandPaletteActionItem => ({
          kind: "action",
          value: `agents:running:${machine.environmentId}:${thread.id}`,
          searchResultValue: `thread:${machine.environmentId}:${thread.id}`,
          searchTerms: [thread.title, label(machine), "running", "working", "live"],
          title: thread.title || "New conversation",
          description: `Working on ${label(machine)}${threadNeedsAttention(thread) ? " · Needs you" : ""}`,
          icon: <ActivityIcon className={ICON} />,
          run: async () => open(thread),
        }),
      ),
    );
    const single = (machines.length > 1 ? groupProjects(machines) : [])
      .filter((group) => group.instances.length === 1 && inScope(group.instances[0]!.machine))
      .map((group): CommandPaletteActionItem => {
        const { machine, project } = group.instances[0]!;
        return {
          kind: "action",
          value: `agents:only:${machine.environmentId}:${project.id}`,
          searchResultValue: `project:${machine.environmentId}:${project.id}`,
          searchTerms: [project.name, label(machine), "only on"],
          title: project.name,
          description: `Only on ${label(machine)}`,
          icon: <FolderIcon className={ICON} />,
          run: async () => start(project),
        };
      });
    const groups: CommandPaletteGroup[] = [];
    if (running.length)
      groups.push({ value: "agents-running", label: "Running now", items: running });
    if (machineItems.length > 1)
      groups.push({ value: "agents-machines", label: "Machines", items: machineItems });
    if (single.length)
      groups.push({ value: "agents-only", label: "Projects on one machine", items: single });
    return groups;
  }, [machines, open, start, scope, labels]);
}
