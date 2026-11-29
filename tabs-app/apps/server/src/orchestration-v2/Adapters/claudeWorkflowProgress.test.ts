import { describe, expect, it } from "vite-plus/test";

import { mergeClaudeWorkflowProgress } from "./claudeWorkflowProgress.ts";

describe("mergeClaudeWorkflowProgress", () => {
  it("projects task_started name and task_progress phase and agent metadata", () => {
    const started = mergeClaudeWorkflowProgress({
      previous: undefined,
      name: "Review",
      message: { type: "system", subtype: "task_started", task_type: "local_workflow" },
    });
    expect(started).toEqual({ name: "Review", phases: [], agents: [] });
    const progress = mergeClaudeWorkflowProgress({
      previous: started,
      message: {
        type: "system",
        subtype: "task_progress",
        workflow_progress: [
          { type: "workflow_phase", index: 1, title: "Inspect" },
          { type: "workflow_agent", index: 1, label: "reviewer", state: "start", startedAt: 120 },
        ],
        usage: { total_tokens: 42, tool_uses: 2, duration_ms: 900 },
      },
    });
    expect(progress).toEqual({
      name: "Review",
      phases: [{ index: 1, title: "Inspect" }],
      agents: [{ index: 1, label: "reviewer", state: "running", startedAt: 120 }],
      totalTokens: 42,
      toolCalls: 2,
      durationMs: 900,
    });
  });

  it("leaves native subagents and legacy workflow-less records without metadata", () => {
    expect(
      mergeClaudeWorkflowProgress({
        previous: undefined,
        message: { subtype: "task_progress", usage: { total_tokens: 3 } },
      }),
    ).toBeUndefined();
    expect(
      mergeClaudeWorkflowProgress({
        previous: { name: "Review", phases: [], agents: [] },
        message: { subtype: "task_progress", workflow_progress: [] },
      }),
    ).toEqual({ name: "Review", phases: [], agents: [] });
  });

  it("recognizes a running workflow before a name or progress is reported", () => {
    expect(
      mergeClaudeWorkflowProgress({
        previous: undefined,
        message: { subtype: "task_started", task_type: "local_workflow" },
      }),
    ).toEqual({ phases: [], agents: [] });
  });
});
