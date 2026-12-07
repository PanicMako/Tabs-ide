import { ActivityIcon, MonitorIcon, FolderIcon } from "lucide-react";
import { useMemo } from "react";
import type {
  CommandPaletteActionItem,
  CommandPaletteGroup,
  CommandPaletteSubmenuItem,
} from "../../CommandPalette.logic";
import { mentionNames } from "./routing";
import {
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
export function useAgentsPaletteGroups(): CommandPaletteGroup[] {
  const { machines } = useFleet();
  const open = useOpenThread();
  const start = useStartConversation();
  return useMemo(() => {
    const byEnv = new Map(machines.map((machine) => [machine.environmentId, machine]));
    const names = mentionNames(machines);
    const machineItems = machines.map(
      (machine): CommandPaletteSubmenuItem => ({
        kind: "submenu",
        value: `agents:machine:${machine.environmentId}`,
        searchTerms: [
          machine.label,
          `@${names.get(machine.environmentId) ?? ""}`,
          "machine",
          "computer",
          "remote",
        ],
        title: machine.label,
        description: `${STATUS_WORD[machine.status]} · ${count(machine.projects.length, "project", "projects")} · ${count(machine.threads.length, "conversation", "conversations")}`,
        icon: <MonitorIcon className={ICON} />,
        addonIcon: <MonitorIcon className={ICON} />,
        groups: [
          {
            value: "projects",
            label:
              machine.status === "connected"
                ? "Start a conversation here"
                : `Start a conversation here (${STATUS_WORD[machine.status].toLowerCase()})`,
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
          {
            value: "threads",
            label: "Conversations",
            items: machine.threads.slice(0, 30).map(
              (thread): CommandPaletteActionItem => ({
                kind: "action",
                value: `agents:thread:${machine.environmentId}:${thread.id}`,
                searchTerms: [thread.title],
                title: thread.title || "New conversation",
                icon: <ActivityIcon className={ICON} />,
                run: async () => open(thread),
              }),
            ),
          },
        ].filter((group) => group.items.length > 0),
      }),
    );
    const running = machines.flatMap((machine) =>
      machine.threads.filter(threadIsWorking).map(
        (thread): CommandPaletteActionItem => ({
          kind: "action",
          value: `agents:running:${machine.environmentId}:${thread.id}`,
          searchTerms: [thread.title, machine.label, "running", "working", "live"],
          title: thread.title || "New conversation",
          description: `Working on ${machine.label}${threadNeedsAttention(thread) ? " · Needs you" : ""}`,
          icon: <ActivityIcon className={ICON} />,
          run: async () => open(thread),
        }),
      ),
    );
    const single = groupProjects(machines)
      .filter((group) => group.instances.length === 1 && machines.length > 1)
      .map((group): CommandPaletteActionItem => {
        const { machine, project } = group.instances[0]!;
        return {
          kind: "action",
          value: `agents:only:${machine.environmentId}:${project.id}`,
          searchTerms: [project.name, machine.label, "only on"],
          title: project.name,
          description: `Only on ${byEnv.get(machine.environmentId)?.label ?? machine.label}`,
          icon: <FolderIcon className={ICON} />,
          run: async () => start(project),
        };
      });
    const groups: CommandPaletteGroup[] = [];
    if (running.length)
      groups.push({ value: "agents-running", label: "Running now", items: running });
    if (machineItems.length)
      groups.push({ value: "agents-machines", label: "Machines", items: machineItems });
    if (single.length)
      groups.push({ value: "agents-only", label: "Projects on one machine", items: single });
    return groups;
  }, [machines, open, start]);
}
