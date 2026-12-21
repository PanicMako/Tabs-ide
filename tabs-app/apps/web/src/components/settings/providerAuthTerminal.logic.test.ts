import { describe, expect, it, vi } from "vitest";
import {
  authOutput,
  authTerminalWriter,
  type AuthTerminalPacket,
} from "./providerAuthTerminal.logic";

describe("sign-in terminal transport", () => {
  it("appends only new output and resets after a gap or rewind", () => {
    expect(authOutput(0, "start")).toEqual({ data: "start", offset: 5, reset: false });
    expect(authOutput(5, "start", 5).data).toBe("");
    expect(authOutput(5, "arted", 7)).toEqual({ data: "ed", offset: 7, reset: false });
    expect(authOutput(7, "next", 500)).toEqual({ data: "next", offset: 500, reset: true });
    expect(authOutput(500, "new", 3)).toEqual({ data: "new", offset: 3, reset: true });
  });
  it("orders size, paste, and binary input without dividing a surrogate pair", async () => {
    const packets: AuthTerminalPacket[] = [];
    let unblock!: () => void;
    const waiting = new Promise<void>((done) => {
      unblock = done;
    });
    const writer = authTerminalWriter(async (input) => {
      packets.push(input);
      await waiting;
      return true;
    }, vi.fn());
    const data = "a".repeat(4095) + "🎼" + "b".repeat(3600);
    writer.write({ type: "terminal", data: "", size: { cols: 120, rows: 20 } });
    writer.write({ type: "terminal", data });
    writer.write({ type: "terminal", data: "\x80", binary: true });
    expect(packets).toHaveLength(1);
    unblock();
    await vi.waitFor(() => expect(packets).toHaveLength(4));
    expect(packets[1]?.data).toHaveLength(4095);
    expect(packets[2]?.data.startsWith("🎼")).toBe(true);
    expect(
      packets
        .slice(1, 3)
        .map((p) => p.data)
        .join(""),
    ).toBe(data);
    expect(packets[3]).toMatchObject({ binary: true, data: "\x80" });
  });
  it.each(["close", "error", "stale", "overflow"])("discards queued input on %s", async (mode) => {
    const fail = vi.fn();
    const send = vi.fn(async () => {
      if (mode === "error") throw new Error("closed");
      return mode !== "stale";
    });
    const writer = authTerminalWriter(send, fail);
    writer.write({ type: "terminal", data: "first" });
    writer.write({ type: "terminal", data: "later" });
    if (mode === "close") writer.close();
    if (mode === "overflow") writer.write({ type: "terminal", data: "x".repeat(65537) });
    await Promise.resolve();
    writer.write({ type: "terminal", data: "after" });
    expect(send).toHaveBeenCalledTimes(1);
    expect(fail).toHaveBeenCalledTimes(mode === "error" || mode === "overflow" ? 1 : 0);
  });
});
