import type { RelayItem, RelayOp, ServerProvider } from "@tabs/contracts";
import { describe, expect, it } from "vitest";

import {
  agentNotebookAllowed,
  curateExtensionModels,
  relayDelegateTitle,
  relayOpsScopeViolation,
  scopeRelaySnapshot,
} from "./extensionNotebook.ts";

const item = (id: string, projectId: string | null) => ({ id, projectId }) as unknown as RelayItem;
const items = [item("mine", "p1"), item("personal", null), item("theirs", "p2")];

describe("scopeRelaySnapshot", () => {
  it("keeps the active project's and personal items, and only their fired ids", () => {
    const scoped = scopeRelaySnapshot({ items, fired: ["mine", "theirs"] } as never, "p1");
    expect(scoped.items.map((entry) => entry.id)).toEqual(["mine", "personal"]);
    expect(scoped.fired).toEqual(["mine"]);
  });
});

describe("relayOpsScopeViolation", () => {
  const check = (ops: unknown[]) => relayOpsScopeViolation(ops as RelayOp[], items, "p1");
  const create = { op: "create", kind: "todo", title: "T" };

  it("allows work in the active project and on personal items", () => {
    expect(
      check([create, { ...create, projectId: null }, { ...create, projectId: "p1" }]),
    ).toBeNull();
    expect(
      check([
        { op: "update", id: "mine" },
        { op: "delete", id: "personal" },
      ]),
    ).toBeNull();
  });

  it("rejects creating into, or touching, another project", () => {
    expect(check([{ ...create, projectId: "p2" }])).toMatch(/only be created in this project/);
    expect(check([{ op: "update", id: "theirs" }])).toMatch(/not available/);
    expect(check([{ op: "delete", id: "theirs" }])).toMatch(/not available/);
    expect(check([{ op: "delete", id: "unknown" }])).toMatch(/not available/);
    expect(check([{ op: "restore", item: item("x", "p2") }])).toMatch(/only be created/);
    expect(check([{ op: "restore", item: item("theirs", "p1") }])).toMatch(/not available/);
    expect(check([{ op: "restore", item: item("mine", "p1") }])).toBeNull();
  });

  it("rejects more than 100 ops", () => {
    expect(check(Array.from({ length: 101 }, () => create))).toMatch(/At most 100/);
  });
});

describe("relayDelegateTitle", () => {
  it("uses the first words", () => {
    expect(relayDelegateTitle("  fix the flaky   login test now please and then some  ")).toBe(
      "Relay: fix the flaky login test now please and…",
    );
    expect(relayDelegateTitle("short")).toBe("Relay: short");
  });
});

describe("curateExtensionModels", () => {
  const model = (slug: string, name: string, extra: object = {}) => ({
    slug,
    name,
    isCustom: false,
    capabilities: null,
    ...extra,
  });
  const provider = (instanceId: string, models: unknown[], extra: object = {}) =>
    ({
      instanceId,
      driver: instanceId,
      displayName: instanceId === "claude" ? "Claude" : "Codex",
      enabled: true,
      installed: true,
      status: "ready",
      auth: { status: "authenticated" },
      models,
      ...extra,
    }) as unknown as ServerProvider;

  it("returns the short {id, label, group, selection} shape", () => {
    const result = curateExtensionModels(
      [
        provider("claude", [
          model("opus-5", "Opus 5"),
          model("opus-4", "Opus 4", { isLegacy: true }),
        ]),
      ],
      null,
    );
    expect(result).toEqual([
      {
        id: "claude:opus-5",
        label: "Opus 5",
        group: "Claude",
        selection: { instanceId: "claude", model: "opus-5" },
      },
    ]);
  });

  it("skips unusable providers and keeps the list short", () => {
    const many = Array.from({ length: 12 }, (_, index) => model(`m${index}`, `Family${index} 1`));
    const result = curateExtensionModels(
      [
        provider("claude", many),
        provider("codex", [model("a", "A")], { enabled: false }),
        provider("grok", [model("b", "B")], { auth: { status: "unauthenticated" } }),
      ],
      { instanceId: "claude" as never, model: "m11" },
    );
    expect(result.every((entry) => entry.group === "Claude")).toBe(true);
    expect(result.length).toBeLessThanOrEqual(6);
    expect(result.map((entry) => entry.id)).toContain("claude:m11");
  });
});

describe("agentNotebookAllowed", () => {
  it("is on for first-party Relay unless denied, and needs a grant for others", () => {
    expect(agentNotebookAllowed("panicmako.relay", {}, "p")).toBe(true);
    expect(
      agentNotebookAllowed("panicmako.relay", { agentNotebookDeniedProjectIds: ["p"] }, "p"),
    ).toBe(false);
    expect(agentNotebookAllowed("other.ext", {}, "p")).toBe(false);
    expect(agentNotebookAllowed("other.ext", { agentNotebookGrantedProjectIds: ["p"] }, "p")).toBe(
      true,
    );
  });
});
