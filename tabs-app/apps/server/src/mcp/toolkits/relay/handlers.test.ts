import { describe, expect, it } from "vitest";

import { toRelayOp } from "./handlers.ts";

describe("toRelayOp", () => {
  it("maps a create, defaulting the kind and normalising dueAt", () => {
    const op = toRelayOp(
      { op: "create", title: "Ship", dueAt: "2026-11-28T09:00:00+05:30" } as never,
      0,
    );
    expect(op).toMatchObject({ op: "create", kind: "todo", title: "Ship" });
    expect((op as { dueAt: string }).dueAt).toBe("2026-11-28T03:30:00.000Z");
  });

  it("makes personal items project-less", () => {
    const op = toRelayOp({ op: "create", title: "Me", personal: true } as never, 0);
    expect(op).toMatchObject({ projectId: null });
  });

  it("explains what to fix instead of throwing", () => {
    expect(toRelayOp({ op: "create", kind: "reminder", title: "x" } as never, 2)).toContain(
      "ops[2] (create): a reminder needs dueAt",
    );
    expect(toRelayOp({ op: "create", title: "x", dueAt: "soon" } as never, 0)).toContain(
      "ISO-8601",
    );
    expect(toRelayOp({ op: "create", title: "" } as never, 0)).toContain("non-empty title");
    expect(toRelayOp({ op: "delete" } as never, 1)).toContain("needs an id");
  });

  it("maps updates and deletes", () => {
    expect(toRelayOp({ op: "update", id: "relay_1", status: "done" } as never, 0)).toEqual({
      op: "update",
      id: "relay_1",
      status: "done",
    });
    expect(toRelayOp({ op: "delete", id: "relay_1" } as never, 0)).toEqual({
      op: "delete",
      id: "relay_1",
    });
  });
});
