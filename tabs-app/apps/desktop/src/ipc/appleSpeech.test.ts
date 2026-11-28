import { APPLE_SPEECH_MAX_PCM_BYTES } from "@tabs/contracts";
import { EventEmitter } from "node:events";
import type { IpcMainInvokeEvent } from "electron";
import { describe, expect, it, vi } from "vitest";
import { AppleSpeechManager } from "../speech/AppleSpeech";
import { registerAppleSpeechIpcHandlers } from "./appleSpeech";
import {
  APPLE_SPEECH_AVAILABLE_CHANNEL,
  APPLE_SPEECH_CANCEL_CHANNEL,
  APPLE_SPEECH_PREPARE_CHANNEL,
  APPLE_SPEECH_REQUEST_MIC_PERMISSION_CHANNEL,
  APPLE_SPEECH_STATUS_CHANNEL,
  APPLE_SPEECH_TRANSCRIBE_CHANNEL,
} from "./appleSpeechChannels";

function makeSender(id: number) {
  const emitter = new EventEmitter();
  return Object.assign(emitter, { id });
}

function setupIpc() {
  const handlers = new Map<string, (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown>();
  const removeHandler = vi.fn((channel: string) => {
    handlers.delete(channel);
  });
  const handleTabsIpc = vi.fn(
    (channel: string, listener: (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown) => {
      handlers.set(channel, listener);
    },
  );
  const manager = new AppleSpeechManager({
    platform: "linux",
    kernelRelease: "6.8.0",
    existsSync: () => false,
  });
  registerAppleSpeechIpcHandlers({
    ipcMain: { removeHandler },
    handleTabsIpc,
    manager,
  });
  return { handlers, removeHandler, manager };
}

describe("registerAppleSpeechIpcHandlers", () => {
  it("registers all bounded Apple Speech channels and reports non-mac status", async () => {
    const { handlers, removeHandler } = setupIpc();
    expect(removeHandler).toHaveBeenCalledTimes(6);
    expect([...handlers.keys()]).toEqual([
      APPLE_SPEECH_STATUS_CHANNEL,
      APPLE_SPEECH_REQUEST_MIC_PERMISSION_CHANNEL,
      APPLE_SPEECH_AVAILABLE_CHANNEL,
      APPLE_SPEECH_PREPARE_CHANNEL,
      APPLE_SPEECH_TRANSCRIBE_CHANNEL,
      APPLE_SPEECH_CANCEL_CHANNEL,
    ]);

    const sender = makeSender(7);
    const event = { sender } as unknown as IpcMainInvokeEvent;
    const status = await handlers.get(APPLE_SPEECH_STATUS_CHANNEL)!(event);
    expect(status).toMatchObject({
      supported: false,
      available: false,
      reason: "unsupported-platform",
    });
    expect(await handlers.get(APPLE_SPEECH_AVAILABLE_CHANNEL)!(event)).toEqual([]);
    expect(await handlers.get(APPLE_SPEECH_REQUEST_MIC_PERMISSION_CHANNEL)!(event)).toBe(false);
    expect(await handlers.get(APPLE_SPEECH_PREPARE_CHANNEL)!(event, "en-US")).toEqual({
      ok: false,
      code: "unavailable",
    });
    expect(await handlers.get(APPLE_SPEECH_CANCEL_CHANNEL)!(event, "req-1")).toBe(false);
  });

  it("rejects malformed or oversized IPC payloads", async () => {
    const { handlers } = setupIpc();
    const event = { sender: makeSender(9) } as unknown as IpcMainInvokeEvent;

    await expect(handlers.get(APPLE_SPEECH_PREPARE_CHANNEL)!(event, "")).rejects.toThrow(
      /Invalid Apple Speech locale/,
    );
    await expect(
      handlers.get(APPLE_SPEECH_PREPARE_CHANNEL)!(event, { locale: "x".repeat(65) }),
    ).rejects.toThrow(/Invalid Apple Speech locale/);
    await expect(
      handlers.get(APPLE_SPEECH_PREPARE_CHANNEL)!(event, {
        locale: "en-US",
        requestId: "r".repeat(129),
      }),
    ).rejects.toThrow(/Invalid Apple Speech requestId/);

    await expect(
      handlers.get(APPLE_SPEECH_TRANSCRIBE_CHANNEL)!(event, {
        locale: "en-US",
        pcm: "not-bytes",
      }),
    ).rejects.toThrow(/Invalid Apple Speech PCM buffer/);
    await expect(
      handlers.get(APPLE_SPEECH_TRANSCRIBE_CHANNEL)!(event, {
        locale: "en-US",
        pcm: new Uint8Array(0),
      }),
    ).rejects.toThrow(/empty, misaligned, or exceeds 5 minutes/);
    await expect(
      handlers.get(APPLE_SPEECH_TRANSCRIBE_CHANNEL)!(event, {
        locale: "en-US",
        pcm: new Uint8Array(6),
      }),
    ).rejects.toThrow(/empty, misaligned, or exceeds 5 minutes/);

    const oversized = new Uint8Array(0);
    Object.defineProperty(oversized, "byteLength", { value: APPLE_SPEECH_MAX_PCM_BYTES + 4 });
    await expect(
      handlers.get(APPLE_SPEECH_TRANSCRIBE_CHANNEL)!(event, {
        locale: "en-US",
        pcm: oversized,
      }),
    ).rejects.toThrow(/empty, misaligned, or exceeds 5 minutes/);

    await expect(handlers.get(APPLE_SPEECH_CANCEL_CHANNEL)!(event, "")).rejects.toThrow(
      /Invalid Apple Speech requestId/,
    );
  });

  it("cancels sender requests when the sender WebContents navigates or is destroyed", async () => {
    const { handlers, manager } = setupIpc();
    const cancelSpy = vi.spyOn(manager, "cancelBySender");
    const sender = makeSender(42);
    const event = { sender } as unknown as IpcMainInvokeEvent;

    await handlers.get(APPLE_SPEECH_PREPARE_CHANNEL)!(event, {
      locale: "en-US",
      requestId: "req-nav",
    });

    sender.emit("did-start-navigation", { isMainFrame: false, isSameDocument: false });
    sender.emit("did-start-navigation", { isMainFrame: true, isSameDocument: true });
    expect(cancelSpy).not.toHaveBeenCalled();

    sender.emit("did-start-navigation", { isMainFrame: true, isSameDocument: false });
    expect(cancelSpy).toHaveBeenCalledWith(42);

    sender.emit("destroyed");
    expect(cancelSpy).toHaveBeenCalledTimes(2);
  });
});
