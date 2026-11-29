import type { ProjectId, RelayItem, RelayItemId } from "@tabs/contracts";
import { beforeEach, describe, expect, it, vi } from "vitest";

const add = vi.hoisted(() => vi.fn(() => "toast-1"));
vi.mock("~/components/ui/toast", () => ({ toastManager: { add, close: vi.fn() } }));

import { submitRelayMessage } from "./relayFeedback";
import type { RelayNotebookApi } from "./relayCommands";

const PROJECT = "p1" as ProjectId;

const saved = (title: string): RelayItem =>
  ({
    id: "i1" as RelayItemId,
    projectId: PROJECT,
    kind: "todo",
    title,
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
  }) as RelayItem;

const okApi = (): RelayNotebookApi => ({
  list: async () => ({ items: [], fired: [] }),
  apply: async ({ ops }) => ({
    applied: ops.map((op) => ({
      op: "created" as const,
      item: saved(op.op === "create" ? op.title : "x"),
      previous: null,
    })),
  }),
});

const toastDescription = () => {
  const [options] = add.mock.calls.at(-1) as unknown as [{ description?: unknown }];
  return options.description;
};

const findChoice = (node: unknown, label: string): { run: () => void } | null => {
  if (!node || typeof node !== "object") return null;
  const props = (node as { props?: Record<string, unknown> }).props ?? {};
  const choices = props.choices as Array<{ label: string; run: () => void }> | undefined;
  const hit = choices?.find((choice) => choice.label === label);
  if (hit) return hit;
  const children = props.children;
  for (const child of Array.isArray(children) ? children : [children]) {
    const found = findChoice(child, label);
    if (found) return found;
  }
  return null;
};

describe("submitRelayMessage from Quick Actions", () => {
  beforeEach(() => add.mockClear());

  it("toasts a saved to-do with an Open in Relay action that opens the Relay tool", async () => {
    const openRelay = vi.fn();
    await submitRelayMessage(
      "@relay add deployment today",
      { api: okApi(), projectId: PROJECT },
      async () => {},
      { openRelay, destinationLabel: "Infrastructure" },
    );
    expect(add).toHaveBeenCalledWith(expect.objectContaining({ title: "To-do saved" }));
    expect(JSON.stringify(toastDescription())).toContain("Infrastructure");
    findChoice(toastDescription(), "Open in Relay")?.run();
    expect(openRelay).toHaveBeenCalledTimes(1);
  });

  it("throws, with an error toast, when the notebook cannot be reached", async () => {
    const api: RelayNotebookApi = {
      list: async () => ({ items: [], fired: [] }),
      apply: async () => {
        throw new Error("offline");
      },
    };
    await expect(
      submitRelayMessage(
        "@relay add deployment today",
        { api, projectId: PROJECT },
        async () => {},
      ),
    ).rejects.toThrow();
    expect(add).toHaveBeenCalledWith(expect.objectContaining({ type: "error" }));
  });
});
