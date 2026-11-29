import type { ProjectId, RelayItem, RelayItemId, RelayOp } from "@tabs/contracts";
import { RELAY_AGENT_NOTE } from "@tabs/shared/relayCommand";
import { describe, expect, it } from "vitest";

import {
  delegateRelayText,
  findCompleteMatch,
  outgoingRelayText,
  relayTimeChoices,
  runRelayText,
  withRelayAgentNote,
  type RelayNotebookApi,
} from "./relayCommands";

const PROJECT = "p1" as ProjectId;
const NOW = new Date(2026, 5, 10, 10, 0, 0).getTime();

function item(
  overrides: Partial<Omit<RelayItem, "id">> & { id: string; title: string },
): RelayItem {
  return {
    projectId: PROJECT,
    kind: "todo",
    body: "",
    status: "open",
    pinned: false,
    tags: [],
    dueAt: null,
    firedAt: null,
    externalKey: null,
    url: null,
    author: "user",
    threadId: null,
    createdAt: "2026-06-01T00:00:00.000Z",
    updatedAt: "2026-06-01T00:00:00.000Z",
    completedAt: null,
    ...overrides,
    id: overrides.id as RelayItemId,
  } as RelayItem;
}

function fakeApi(items: RelayItem[] = []) {
  const ops: RelayOp[] = [];
  const api: RelayNotebookApi = {
    list: async () => ({ items, fired: [] }),
    apply: async ({ ops: incoming }) => {
      ops.push(...incoming);
      return {
        applied: incoming.map((op) => {
          if (op.op === "create") {
            return {
              op: "created" as const,
              item: item({ id: "new", title: op.title, kind: op.kind, dueAt: op.dueAt ?? null }),
              previous: null,
            };
          }
          const existing = items.find((entry) => "id" in op && entry.id === op.id) ?? items[0]!;
          return {
            op: "updated" as const,
            item: { ...existing, status: "done" as const },
            previous: existing,
          };
        }),
      };
    },
  };
  return { api, ops };
}

describe("runRelayText", () => {
  it("saves a reminder through apply with project, due time and tags", async () => {
    const { api, ops } = fakeApi();
    const result = await runRelayText("@relay remind me to call Sam tomorrow at 4 #work", {
      api,
      projectId: PROJECT,
      now: NOW,
    });
    expect(result.type).toBe("created");
    expect(ops).toHaveLength(1);
    const op = ops[0]!;
    expect(op).toMatchObject({
      op: "create",
      projectId: PROJECT,
      kind: "reminder",
      title: "Call Sam",
      tags: ["work"],
    });
    expect(new Date((op as { dueAt: string }).dueAt).getHours()).toBe(16);
  });

  it("undoes a created item by deleting it", async () => {
    const { api, ops } = fakeApi();
    const result = await runRelayText("@relay todo fix the sidebar", {
      api,
      projectId: PROJECT,
      now: NOW,
    });
    if (result.type !== "created") throw new Error("expected created");
    await result.undo();
    expect(ops.at(-1)).toEqual({ op: "delete", id: "new" });
  });

  it("reschedules a created reminder with an update op", async () => {
    const { api, ops } = fakeApi();
    const result = await runRelayText("@relay remind me to stretch", {
      api,
      projectId: PROJECT,
      now: NOW,
    });
    if (result.type !== "created") throw new Error("expected created");
    expect(result.guessedTime).toBe(true);
    await result.reschedule(NOW + 3_600_000);
    expect(ops.at(-1)).toEqual({
      op: "update",
      id: "new",
      dueAt: new Date(NOW + 3_600_000).toISOString(),
    });
  });

  it("completes the best open match and undoes with a restore of the previous item", async () => {
    const target = item({ id: "a", title: "Fix the sidebar" });
    const { api, ops } = fakeApi([
      item({ id: "b", title: "Write release notes" }),
      target,
      item({ id: "c", title: "Fix the sidebar", status: "done" }),
    ]);
    const result = await runRelayText("@relay done fix sidebar", {
      api,
      projectId: PROJECT,
      now: NOW,
    });
    if (result.type !== "completed") throw new Error("expected completed");
    expect(ops[0]).toEqual({ op: "update", id: "a", status: "done" });
    await result.undo();
    expect(ops.at(-1)).toEqual({ op: "restore", item: target });
  });

  it("reports no match without writing", async () => {
    const { api, ops } = fakeApi([item({ id: "a", title: "Water plants" })]);
    const result = await runRelayText("@relay done deploy to prod", {
      api,
      projectId: PROJECT,
      now: NOW,
    });
    expect(result).toEqual({ type: "no-match", query: "deploy to prod" });
    expect(ops).toHaveLength(0);
  });

  it("hands agent work back with the note and does not touch the notebook", async () => {
    const { api, ops } = fakeApi();
    const result = await runRelayText("@relay fetch the latest GitHub issues into my to-dos", {
      api,
      projectId: PROJECT,
    });
    expect(result.type).toBe("agent");
    if (result.type === "agent") {
      expect(result.text.endsWith(`\n\n${RELAY_AGENT_NOTE}`)).toBe(true);
    }
    expect(ops).toHaveLength(0);
  });

  it("does nothing for an empty message", async () => {
    const { api, ops } = fakeApi();
    expect(await runRelayText("@relay ", { api, projectId: PROJECT })).toEqual({ type: "empty" });
    expect(ops).toHaveLength(0);
  });
});

describe("findCompleteMatch", () => {
  it("ignores other projects, done items and notes, and prefers exact titles", () => {
    const items = [
      item({ id: "other", title: "Fix sidebar", projectId: "p2" as ProjectId }),
      item({ id: "note", title: "Fix sidebar", kind: "note" }),
      item({ id: "loose", title: "Fix the sidebar and header" }),
      item({ id: "exact", title: "Fix sidebar" }),
      item({ id: "personal", title: "Fix sidebar later", projectId: null }),
    ];
    expect(findCompleteMatch(items, "fix sidebar", PROJECT)?.id).toBe("exact");
    expect(findCompleteMatch(items, "unrelated thing", PROJECT)).toBeNull();
  });
});

describe("agent note", () => {
  it("is appended once, on its own paragraph, and only for relay messages", () => {
    expect(withRelayAgentNote("@relay sync")).toBe(`@relay sync\n\n${RELAY_AGENT_NOTE}`);
    expect(withRelayAgentNote(withRelayAgentNote("@relay sync"))).toBe(
      `@relay sync\n\n${RELAY_AGENT_NOTE}`,
    );
    expect(outgoingRelayText("hello there")).toBe("hello there");
    expect(outgoingRelayText("@relay sync")).toContain(RELAY_AGENT_NOTE);
  });
});

describe("relayTimeChoices", () => {
  it("offers future times only", () => {
    const choices = relayTimeChoices(NOW);
    expect(choices.length).toBeGreaterThanOrEqual(3);
    for (const choice of choices) expect(choice.due).toBeGreaterThan(NOW);
  });
});

describe("delegateRelayText", () => {
  it("sends the trimmed text to the project and returns the new thread id", async () => {
    const calls: unknown[] = [];
    const threadId = await delegateRelayText(
      {
        delegate: async (input) => {
          calls.push(input);
          return { threadId: "t1" as never };
        },
      },
      PROJECT,
      "  @relay fix the build  ",
    );
    expect(threadId).toBe("t1");
    expect(calls).toEqual([{ projectId: PROJECT, text: "@relay fix the build" }]);
  });

  it("lets a failure reach the caller", async () => {
    await expect(
      delegateRelayText({ delegate: async () => Promise.reject(new Error("no")) }, PROJECT, "x"),
    ).rejects.toThrow("no");
  });
});
