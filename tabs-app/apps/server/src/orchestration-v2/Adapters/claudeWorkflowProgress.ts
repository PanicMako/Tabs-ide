import type {
  OrchestrationV2SubagentWorkflow,
  OrchestrationV2WorkflowAgent,
  OrchestrationV2WorkflowPhase,
  OrchestrationV2WorkflowRunHandles,
} from "@tabs/contracts";

const record = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === "object" && value !== null ? (value as Record<string, unknown>) : undefined;
const string = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
const count = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
const optional = <T>(key: string, value: T | undefined): Record<string, T> =>
  value === undefined ? {} : ({ [key]: value } as Record<string, T>);

export const CLAUDE_WORKFLOW_TASK_TYPE = "local_workflow";

export function hasClaudeWorkflowSnapshot(message: unknown): boolean {
  const entries = record(message)?.workflow_progress;
  return Array.isArray(entries) && entries.length > 0;
}

export function mergeClaudeWorkflowProgress(input: {
  readonly previous: OrchestrationV2SubagentWorkflow | undefined;
  readonly name?: string;
  readonly runHandles?: OrchestrationV2WorkflowRunHandles;
  readonly message: unknown;
}): OrchestrationV2SubagentWorkflow | undefined {
  const frame = record(input.message);
  const entries = Array.isArray(frame?.workflow_progress) ? frame.workflow_progress : [];
  const phases = new Map((input.previous?.phases ?? []).map((phase) => [phase.index, phase]));
  const agents = new Map((input.previous?.agents ?? []).map((agent) => [agent.index, agent]));
  for (const raw of entries) {
    const item = record(raw);
    if (!item) continue;
    const index = count(item.index);
    if (index === undefined) continue;
    if (item.type === "workflow_phase") {
      const title = string(item.title);
      if (title) phases.set(index, { index, title } satisfies OrchestrationV2WorkflowPhase);
    }
    if (item.type === "workflow_agent") {
      const label = string(item.label);
      if (!label) continue;
      const reported = string(item.state);
      const state: OrchestrationV2WorkflowAgent["state"] =
        reported === "done"
          ? "completed"
          : reported === "error"
            ? "failed"
            : reported === "queued" || (reported === "start" && count(item.startedAt) === undefined)
              ? "queued"
              : "running";
      agents.set(index, {
        index,
        label,
        state,
        ...optional("agentId", string(item.agentId)),
        ...optional("phaseIndex", count(item.phaseIndex)),
        ...optional("phaseTitle", string(item.phaseTitle)),
        ...optional("model", string(item.model)),
        ...optional("attempt", count(item.attempt)),
        ...optional("totalTokens", count(item.tokens)),
        ...optional("toolCalls", count(item.toolCalls)),
        ...optional("durationMs", count(item.durationMs)),
        ...optional("queuedAt", count(item.queuedAt)),
        ...optional("startedAt", count(item.startedAt)),
        ...optional("completedAt", count(item.lastProgressAt)),
        ...optional("prompt", string(item.promptPreview)),
        ...optional("result", string(item.resultPreview)),
      });
    }
  }
  const usage = record(frame?.usage);
  const previous = input.previous;
  if (
    !previous &&
    !input.name &&
    !input.runHandles &&
    frame?.task_type !== CLAUDE_WORKFLOW_TASK_TYPE &&
    phases.size === 0 &&
    agents.size === 0
  )
    return undefined;
  const runHandles = input.runHandles
    ? { ...previous?.runHandles, ...input.runHandles }
    : previous?.runHandles;
  return {
    ...optional("name", input.name ?? previous?.name),
    ...optional("runHandles", runHandles),
    phases: [...phases.values()].sort((a, b) => a.index - b.index),
    agents: [...agents.values()].sort((a, b) => a.index - b.index),
    ...optional("totalTokens", count(usage?.total_tokens) ?? previous?.totalTokens),
    ...optional("toolCalls", count(usage?.tool_uses) ?? previous?.toolCalls),
    ...optional("durationMs", count(usage?.duration_ms) ?? previous?.durationMs),
  };
}
