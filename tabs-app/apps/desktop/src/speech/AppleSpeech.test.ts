import { APPLE_SPEECH_MAX_PCM_BYTES } from "@tabs/contracts";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import {
  AppleSpeechManager,
  type AppleSpeechSpawnHandle,
  encodeSpeechWav,
  isSupportedAppleSpeechMacOS,
  resolveAppleSpeechHelperPath,
} from "./AppleSpeech";

class FakeChildProcess extends EventEmitter implements AppleSpeechSpawnHandle {
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  killed = false;
  readonly signals: Array<NodeJS.Signals | number | undefined> = [];

  kill = vi.fn((signal?: NodeJS.Signals | number) => {
    this.killed = true;
    this.signals.push(signal);
    queueMicrotask(() => {
      this.emit("close", null, typeof signal === "string" ? signal : "SIGTERM");
    });
    return true;
  });

  finish(exitCode: number, stdout = "", stderr = "") {
    if (stdout) this.stdout.end(stdout);
    else this.stdout.end();
    if (stderr) this.stderr.end(stderr);
    else this.stderr.end();
    this.emit("close", exitCode, null);
  }
}

function createHarness(
  options: {
    platform?: NodeJS.Platform;
    arch?: string;
    kernelRelease?: string;
    isPackaged?: boolean;
    helperExists?: boolean;
    micPermission?: "granted" | "denied" | "restricted" | "not-determined" | "unknown";
    askMicPermission?: () => Promise<boolean>;
    availableTimeoutMs?: number;
    transcribeTimeoutMs?: number;
    autoFinish?: (child: FakeChildProcess, args: readonly string[], callIndex: number) => void;
  } = {},
) {
  const spawns: Array<{ command: string; args: readonly string[]; child: FakeChildProcess }> = [];
  const writtenFiles = new Map<string, Uint8Array>();
  const removedPaths: string[] = [];

  const manager = new AppleSpeechManager({
    platform: options.platform ?? "darwin",
    arch: options.arch ?? "arm64",
    kernelRelease: options.kernelRelease ?? "25.0.0",
    isPackaged: options.isPackaged ?? true,
    resourcesPath: "/app/Resources",
    rootDir: "/repo",
    availableTimeoutMs: options.availableTimeoutMs ?? 5_000,
    transcribeTimeoutMs: options.transcribeTimeoutMs ?? 5_000,
    killGraceMs: 20,
    existsSync: () => options.helperExists ?? true,
    mkdtemp: async (prefix) => `${prefix}mock`,
    writeFile: async (filePath, data) => {
      writtenFiles.set(filePath, data);
    },
    rm: async (targetPath) => {
      removedPaths.push(targetPath);
    },
    getMicrophonePermissionStatus: () => options.micPermission ?? "granted",
    requestMicrophonePermission: options.askMicPermission ?? (async () => true),
    logWarning: () => undefined,
    spawn: (command, args) => {
      const child = new FakeChildProcess();
      const index = spawns.length;
      spawns.push({ command, args, child });
      if (options.autoFinish) {
        queueMicrotask(() => options.autoFinish!(child, args, index));
      }
      return child;
    },
  });

  return { manager, spawns, writtenFiles, removedPaths };
}

describe("AppleSpeechManager", () => {
  it("resolves helper path for dev and packaged builds and gates macOS >= 26", () => {
    expect(isSupportedAppleSpeechMacOS("darwin", "25.0.0")).toBe(true);
    expect(isSupportedAppleSpeechMacOS("darwin", "26.1.0")).toBe(true);
    expect(isSupportedAppleSpeechMacOS("darwin", "24.6.0")).toBe(false);
    expect(isSupportedAppleSpeechMacOS("linux", "25.0.0")).toBe(false);
    expect(isSupportedAppleSpeechMacOS("win32", "25.0.0")).toBe(false);

    expect(
      resolveAppleSpeechHelperPath({
        isPackaged: true,
        resourcesPath: "/app/Contents/Resources",
        rootDir: "/repo",
        arch: "arm64",
      }),
    ).toBe("/app/Contents/Resources/apple-speech/tabs-apple-speech");

    expect(
      resolveAppleSpeechHelperPath({
        isPackaged: false,
        resourcesPath: "/app/Contents/Resources",
        rootDir: "/repo",
        arch: "arm64",
      }),
    ).toBe("/repo/native/apple-speech/build/arm64/tabs-apple-speech");
  });

  it("reports non-macOS and pre-macOS-26 status gracefully without spawning", async () => {
    const linux = createHarness({ platform: "linux", kernelRelease: "6.8.0" });
    expect(await linux.manager.getStatus()).toEqual({
      supported: false,
      available: false,
      reason: "unsupported-platform",
      platform: "linux",
      macosSupported: false,
      helperPresent: false,
      microphonePermission: "unsupported",
      locales: [],
    });
    expect(await linux.manager.supportedLocales()).toEqual([]);
    expect(await linux.manager.prepare("en-US")).toEqual({ ok: false, code: "unavailable" });
    expect(await linux.manager.requestMicrophonePermission()).toBe(false);
    expect(linux.spawns).toHaveLength(0);

    const oldMac = createHarness({ platform: "darwin", kernelRelease: "24.6.0" });
    expect(await oldMac.manager.getStatus()).toMatchObject({
      supported: false,
      available: false,
      reason: "unsupported-os-version",
      macosSupported: false,
      microphonePermission: "unsupported",
    });
    expect(oldMac.spawns).toHaveLength(0);

    const missingHelper = createHarness({ helperExists: false, micPermission: "not-determined" });
    expect(await missingHelper.manager.getStatus()).toEqual({
      supported: false,
      available: false,
      reason: "helper-missing",
      platform: "darwin",
      macosSupported: true,
      helperPresent: false,
      microphonePermission: "not-determined",
      locales: [],
    });
    expect(missingHelper.spawns).toHaveLength(0);
  });

  it("reports capability, permission status, and requests microphone access when not-determined", async () => {
    const askMicPermission = vi.fn(async () => true);
    const { manager, spawns } = createHarness({
      micPermission: "not-determined",
      askMicPermission,
      autoFinish: (child) => child.finish(0, '{"value":"en-US,fr-FR"}'),
    });

    const status = await manager.getStatus();
    expect(status).toEqual({
      supported: true,
      available: true,
      reason: "ready",
      platform: "darwin",
      macosSupported: true,
      helperPresent: true,
      microphonePermission: "not-determined",
      locales: ["en-US", "fr-FR"],
    });
    expect(spawns).toHaveLength(1);

    // Cached on subsequent call.
    expect(await manager.supportedLocales()).toEqual(["en-US", "fr-FR"]);
    expect(spawns).toHaveLength(1);

    expect(await manager.requestMicrophonePermission()).toBe(true);
    expect(askMicPermission).toHaveBeenCalledTimes(1);

    const denied = createHarness({
      micPermission: "denied",
      askMicPermission,
    });
    expect(await denied.manager.requestMicrophonePermission()).toBe(false);
    expect(askMicPermission).toHaveBeenCalledTimes(1);
  });

  it("maps helper exit codes and caches unavailable vs retries failed locale probes", async () => {
    const unavailable = createHarness({
      autoFinish: (child) => child.finish(3),
    });
    expect(await unavailable.manager.supportedLocales()).toEqual([]);
    expect(await unavailable.manager.supportedLocales()).toEqual([]);
    expect(unavailable.spawns).toHaveLength(1);

    const transient = createHarness({
      autoFinish: (child, _args, idx) => {
        if (idx === 0) child.finish(1, "", "temporary failure");
        else child.finish(0, '{"value":"en-US"}');
      },
    });
    expect(await transient.manager.supportedLocales()).toEqual([]);
    expect(await transient.manager.supportedLocales()).toEqual(["en-US"]);
    expect(transient.spawns).toHaveLength(2);

    const unsupported = createHarness({
      autoFinish: (child) => child.finish(2, "", "Locale not supported: xx\n"),
    });
    expect(await unsupported.manager.prepare("xx")).toEqual({
      ok: false,
      code: "unsupported-locale",
    });
  });

  it("coalesces concurrent prepare calls and only kills helper when all waiters cancel", async () => {
    const { manager, spawns } = createHarness();
    const first = manager.prepare("en-US", { requestId: "req-1", senderId: 10 });
    const second = manager.prepare("en-US", { requestId: "req-2", senderId: 10 });

    expect(spawns).toHaveLength(1);
    expect(spawns[0]!.args).toEqual(["prepare", "en-US"]);

    expect(manager.cancel("req-1", 11)).toBe(false);
    expect(manager.cancel("req-1", 10)).toBe(true);
    expect(await first).toEqual({ ok: false, code: "cancelled" });
    expect(spawns[0]!.child.kill).not.toHaveBeenCalled();

    spawns[0]!.child.finish(0, '{"value":"en-US"}');
    expect(await second).toEqual({ ok: true, value: "en-US" });

    // Cancelling the only waiter terminates the helper process.
    const solo = manager.prepare("fr-FR", { requestId: "req-3", senderId: 10 });
    expect(spawns).toHaveLength(2);
    expect(manager.cancel("req-3", 10)).toBe(true);
    expect(await solo).toEqual({ ok: false, code: "cancelled" });
    expect(spawns[1]!.child.kill).toHaveBeenCalledWith("SIGTERM");
  });

  it("encodes unaligned Float32 PCM to 16-bit WAV and cleans up temp files", async () => {
    const { manager, spawns, writtenFiles, removedPaths } = createHarness({
      autoFinish: (child) => child.finish(0, '{"value":"hello world"}'),
    });

    const raw = new Uint8Array(21);
    const view = new DataView(raw.buffer);
    view.setFloat32(1, 0, true);
    view.setFloat32(5, 1, true);
    view.setFloat32(9, -1, true);
    view.setFloat32(13, 2, true);
    view.setFloat32(17, Number.NaN, true);

    const pcm = Buffer.from(raw.buffer).subarray(1);
    const result = await manager.transcribe({ locale: "en-US", pcm, requestId: "tx-1" });
    expect(result).toEqual({ ok: true, value: "hello world" });
    expect(spawns[0]!.args).toEqual([
      "transcribe",
      "en-US",
      expect.stringContaining("tabs-apple-speech-mock/recording.wav"),
    ]);

    const wavBytes = [...writtenFiles.values()][0]!;
    const wav = new DataView(wavBytes.buffer, wavBytes.byteOffset, wavBytes.byteLength);
    expect(new TextDecoder().decode(wavBytes.subarray(0, 4))).toBe("RIFF");
    expect(wav.getUint16(20, true)).toBe(1);
    expect(wav.getUint32(24, true)).toBe(16_000);
    expect(wav.getUint16(34, true)).toBe(16);
    expect(wav.getUint32(40, true)).toBe(10);
    expect([0, 1, 2, 3, 4].map((index) => wav.getInt16(44 + index * 2, true))).toEqual([
      0, 32767, -32767, 32767, 0,
    ]);
    expect(removedPaths).toHaveLength(1);

    const directWav = encodeSpeechWav(pcm);
    expect(directWav.byteLength).toBe(44 + 10);
  });

  it("rejects invalid/oversized PCM, permission-denied, and bounds stdout", async () => {
    const { manager, spawns } = createHarness({
      autoFinish: (child) => child.finish(0, `{"value":"${"x".repeat(300 * 1024)}"}`),
    });

    expect(await manager.transcribe({ locale: "en-US", pcm: new Uint8Array(0) })).toEqual({
      ok: false,
      code: "failed",
    });
    expect(await manager.transcribe({ locale: "en-US", pcm: new Uint8Array(3) })).toEqual({
      ok: false,
      code: "failed",
    });
    const oversized = {
      byteLength: APPLE_SPEECH_MAX_PCM_BYTES + 4,
    } as unknown as Uint8Array;
    expect(await manager.transcribe({ locale: "en-US", pcm: oversized })).toEqual({
      ok: false,
      code: "failed",
    });
    expect(await manager.transcribe({ locale: "bad locale/..", pcm: new Uint8Array(8) })).toEqual({
      ok: false,
      code: "unsupported-locale",
    });
    expect(spawns).toHaveLength(0);

    // Output exceeding 256 KiB is aborted and mapped to failed.
    expect(await manager.transcribe({ locale: "en-US", pcm: new Uint8Array(8) })).toEqual({
      ok: false,
      code: "failed",
    });

    const denied = createHarness({ micPermission: "denied" });
    expect(await denied.manager.transcribe({ locale: "en-US", pcm: new Uint8Array(8) })).toEqual({
      ok: false,
      code: "permission-denied",
    });
    expect(denied.spawns).toHaveLength(0);
  });

  it("cancels active and queued transcriptions and cleans up on sender close and dispose", async () => {
    const { manager, spawns, removedPaths } = createHarness();
    const pcm = new Uint8Array(16);

    const active = manager.transcribe({
      locale: "en-US",
      pcm,
      requestId: "tx-active",
      senderId: 1,
    });
    await vi.waitFor(() => expect(spawns).toHaveLength(1));

    const queued = manager.transcribe({
      locale: "en-US",
      pcm,
      requestId: "tx-queued",
      senderId: 1,
    });
    // Queued request does not spawn a second helper yet.
    expect(spawns).toHaveLength(1);

    // Cancelling the queued request settles immediately without ever spawning.
    expect(manager.cancel("tx-queued", 1)).toBe(true);
    expect(await queued).toEqual({ ok: false, code: "cancelled" });
    expect(spawns).toHaveLength(1);

    // Cancel by sender terminates the active child and removes temp dir.
    expect(manager.cancelBySender(1)).toBe(1);
    expect(await active).toEqual({ ok: false, code: "cancelled" });
    expect(spawns[0]!.child.kill).toHaveBeenCalledWith("SIGTERM");
    await vi.waitFor(() => expect(removedPaths).toHaveLength(1));

    // Dispose cancels remaining work cleanly.
    const next = manager.transcribe({ locale: "en-US", pcm, requestId: "tx-dispose", senderId: 2 });
    await vi.waitFor(() => expect(spawns).toHaveLength(2));
    manager.dispose();
    expect(await next).toEqual({ ok: false, code: "cancelled" });
  });
});
