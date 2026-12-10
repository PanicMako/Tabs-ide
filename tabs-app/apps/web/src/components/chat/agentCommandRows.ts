import {
  isOrchestrationV2WorkActive,
  type EnvironmentId,
  type OrchestrationV2PendingBackgroundTask,
  type OrchestrationV2TurnItem,
  type OrchestrationV2TurnItemStatus,
  type ProjectId,
  type ThreadId,
  type TurnItemId,
} from "@tabs/contracts";
import type { Thread } from "~/types";

export type AgentCommandItem = Extract<OrchestrationV2TurnItem, { type: "command_execution" }>;
type CommandThread = Pick<
  Thread,
  | "id"
  | "projectId"
  | "environmentId"
  | "archivedAt"
  | "activeRunId"
  | "sidebarWork"
  | "pendingBackgroundTasks"
  | "updatedAt"
  | "createdAt"
>;

export interface AgentCommandRow {
  key: string;
  command: string | undefined;
  title: string | undefined;
  status: OrchestrationV2TurnItemStatus;
  output: string | undefined;
  target: { threadId: ThreadId; itemId: TurnItemId } | undefined;
}

export function projectCommandThreads<T extends CommandThread>(
  threads: readonly T[],
  projectId: ProjectId,
  environmentId: EnvironmentId | undefined,
): T[] {
  const isRunning = (thread: T) =>
    Boolean(thread.sidebarWork?.running || thread.activeRunId) ||
    Boolean(thread.pendingBackgroundTasks?.some((task) => task.kind === "command"));
  return threads
    .filter(
      (thread) =>
        thread.projectId === projectId &&
        thread.environmentId === environmentId &&
        thread.archivedAt === null,
    )
    .sort(
      (a, b) =>
        Number(isRunning(b)) - Number(isRunning(a)) ||
        (b.updatedAt ?? b.createdAt).localeCompare(a.updatedAt ?? a.createdAt),
    );
}

const MAX_RECENT_COMMANDS = 20;

export function retainAgentCommands(
  threadId: ThreadId,
  items: readonly OrchestrationV2TurnItem[],
): AgentCommandItem[] {
  const commands = items
    .filter(
      (item): item is AgentCommandItem =>
        item.type === "command_execution" && item.threadId === threadId,
    )
    .sort((a, b) => b.ordinal - a.ordinal);
  let recent = 0;
  return commands.filter(
    (item) => isOrchestrationV2WorkActive(item.status) || ++recent <= MAX_RECENT_COMMANDS,
  );
}

/** Some providers report background commands separately from foreground execution items. */
export function agentCommandRows(
  threadId: ThreadId,
  items: readonly AgentCommandItem[],
  background: readonly OrchestrationV2PendingBackgroundTask[] | undefined,
): AgentCommandRow[] {
  const rows = new Map<string, AgentCommandRow>();
  for (const item of items) {
    const key = JSON.stringify([item.threadId, item.id]);
    rows.set(key, {
      key,
      command: item.input,
      title: item.title ?? undefined,
      status: item.exitCode != null && item.exitCode !== 0 ? "failed" : item.status,
      output: item.output,
      target: { threadId: item.threadId, itemId: item.id },
    });
  }

  for (const task of background ?? []) {
    if (task.kind !== "command") continue;
    const match = items.filter(
      (item) =>
        item.threadId === (task.sourceThreadId ?? threadId) &&
        (task.itemId
          ? item.id === task.itemId
          : isOrchestrationV2WorkActive(item.status) &&
            (item.nativeItemRef?.nativeId || item.id) === task.taskId),
    );
    const itemId = task.itemId ?? (match.length === 1 ? match[0]?.id : undefined);
    const owner = task.sourceThreadId ?? threadId;
    const key = itemId ? JSON.stringify([owner, itemId]) : `background:${task.taskId}`;
    const previous = rows.get(key);
    rows.set(key, {
      key,
      command: task.command ?? previous?.command,
      title: task.description ?? previous?.title,
      status: "running",
      output: previous?.output,
      target: itemId ? { threadId: owner, itemId } : undefined,
    });
  }

  return [...rows.values()].sort(
    (a, b) =>
      Number(isOrchestrationV2WorkActive(b.status)) - Number(isOrchestrationV2WorkActive(a.status)),
  );
}
