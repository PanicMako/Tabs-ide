import { describe, expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";

import { OrchestrationV2Command, OrchestrationV2ThreadShell } from "./orchestrationV2.ts";

const decodeCommand = Schema.decodeUnknownSync(OrchestrationV2Command);
const decodeShell = Schema.decodeUnknownSync(OrchestrationV2ThreadShell);

describe("thread tag contracts", () => {
  it("validates bounded tag commands and decodes historical shells without tags", () => {
    const command = decodeCommand({
      type: "thread.tag.set",
      commandId: "command-tag",
      threadId: "thread-tag",
      tag: "release candidate",
      tagged: true,
    });
    expect(command).toMatchObject({
      type: "thread.tag.set",
      tag: "release candidate",
      tagged: true,
    });
    expect(() =>
      decodeCommand({
        type: "thread.tag.set",
        commandId: "command-tag-invalid",
        threadId: "thread-tag",
        tag: "x".repeat(65),
        tagged: true,
      }),
    ).toThrow();
    expect(() =>
      decodeCommand({
        type: "thread.tag.set",
        commandId: "command-tag-invalid-control",
        threadId: "thread-tag",
        tag: "invalid\ntag",
        tagged: true,
      }),
    ).toThrow();

    const oldShell = decodeShell({
      createdBy: "user",
      creationSource: "web",
      id: "thread-tag",
      projectId: "project-tag",
      title: "Historical thread",
      providerInstanceId: "claudeAgent",
      modelSelection: { instanceId: "claudeAgent", model: "claude-sonnet" },
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: "thread-tag" },
      forkedFrom: null,
      activeProviderThreadId: null,
      latestRunId: null,
      activeRunId: null,
      status: "idle",
      pendingRuntimeRequest: null,
      latestVisibleMessage: null,
      latestUserMessageAt: null,
      hasActionableProposedPlan: false,
      itemCount: 0,
      visibleItemCount: 0,
      createdAt: DateTime.makeUnsafe("2026-01-01T00:00:00.000Z"),
      updatedAt: DateTime.makeUnsafe("2026-01-01T00:00:00.000Z"),
      archivedAt: null,
      settledOverride: null,
      settledAt: null,
      deletedAt: null,
    });
    expect(oldShell).not.toHaveProperty("tags");
    expect(oldShell).not.toHaveProperty("delegatedFrom");
    const delegatedFrom = { environmentId: "other-environment", threadId: "thread-source" };
    expect(decodeShell({ ...oldShell, delegatedFrom }).delegatedFrom).toEqual(delegatedFrom);
  });
});
