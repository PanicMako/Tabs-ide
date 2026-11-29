import {
  APPLE_SPEECH_MAX_LOCALE_LENGTH,
  APPLE_SPEECH_MAX_PCM_BYTES,
  APPLE_SPEECH_MAX_REQUEST_ID_LENGTH,
  APPLE_SPEECH_SAMPLE_RATE,
  type DesktopAppleSpeechPermissionStatus,
  type DesktopAppleSpeechResult,
  type DesktopAppleSpeechStatus,
} from "@tabs/contracts";
import * as ChildProcess from "node:child_process";
import * as FS from "node:fs";
import * as OS from "node:os";
import * as Path from "node:path";

export const APPLE_SPEECH_HELPER_NAME = "tabs-apple-speech";
// macOS 26 (Tahoe) corresponds to Darwin 25, the helper's minimum deployment target.
export const APPLE_SPEECH_DARWIN_MIN_KERNEL_MAJOR = 25;
export const APPLE_SPEECH_MAX_OUTPUT_BYTES = 256 * 1024;
export const APPLE_SPEECH_MAX_QUEUED_TRANSCRIPTIONS = 4;

const AVAILABLE_TIMEOUT_MS = 10_000;
// Preparing a language for the first time downloads Apple's speech model.
const PREPARE_TIMEOUT_MS = 10 * 60_000;
const TRANSCRIBE_TIMEOUT_MS = 5 * 60_000;
const KILL_GRACE_MS = 500;
const LOCALE_PATTERN = /^[a-zA-Z0-9_-]+$/;
const REQUEST_ID_PATTERN = /^[a-zA-Z0-9._:-]+$/;

const UNAVAILABLE_RESULT: DesktopAppleSpeechResult = { ok: false, code: "unavailable" };
const UNSUPPORTED_LOCALE_RESULT: DesktopAppleSpeechResult = {
  ok: false,
  code: "unsupported-locale",
};
const PERMISSION_DENIED_RESULT: DesktopAppleSpeechResult = {
  ok: false,
  code: "permission-denied",
};
const CANCELLED_RESULT: DesktopAppleSpeechResult = { ok: false, code: "cancelled" };
const FAILED_RESULT: DesktopAppleSpeechResult = { ok: false, code: "failed" };

export interface AppleSpeechSpawnHandle {
  readonly stdout: NodeJS.ReadableStream | null;
  readonly stderr: NodeJS.ReadableStream | null;
  readonly killed?: boolean;
  kill: (signal?: NodeJS.Signals | number) => boolean;
  once: {
    (event: "error", listener: (error: Error) => void): unknown;
    (
      event: "close",
      listener: (code: number | null, signal: NodeJS.Signals | null) => void,
    ): unknown;
  };
}

export interface AppleSpeechManagerDeps {
  readonly platform?: NodeJS.Platform;
  readonly arch?: string;
  readonly kernelRelease?: string;
  readonly isPackaged?: boolean;
  readonly resourcesPath?: string;
  readonly rootDir?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly tmpDir?: string;
  readonly availableTimeoutMs?: number;
  readonly prepareTimeoutMs?: number;
  readonly transcribeTimeoutMs?: number;
  readonly killGraceMs?: number;
  readonly existsSync?: (filePath: string) => boolean;
  readonly mkdtemp?: (prefix: string) => Promise<string>;
  readonly writeFile?: (filePath: string, data: Uint8Array) => Promise<void>;
  readonly rm?: (
    targetPath: string,
    options: { recursive: boolean; force: boolean },
  ) => Promise<void>;
  readonly spawn?: (
    command: string,
    args: readonly string[],
    options: { stdio: ["ignore", "pipe", "pipe"]; env: NodeJS.ProcessEnv },
  ) => AppleSpeechSpawnHandle;
  readonly getMicrophonePermissionStatus?: () => DesktopAppleSpeechPermissionStatus;
  readonly requestMicrophonePermission?: () => Promise<boolean>;
  readonly logWarning?: (message: string, details?: unknown) => void;
}

export function parseDarwinKernelMajor(kernelRelease: string): number {
  const major = Number.parseInt(kernelRelease.trim(), 10);
  return Number.isFinite(major) && major > 0 ? major : 0;
}

export function isSupportedAppleSpeechMacOS(
  platform: NodeJS.Platform,
  kernelRelease: string,
): boolean {
  return (
    platform === "darwin" &&
    parseDarwinKernelMajor(kernelRelease) >= APPLE_SPEECH_DARWIN_MIN_KERNEL_MAJOR
  );
}

export function resolveAppleSpeechHelperPath(input: {
  readonly isPackaged: boolean;
  readonly resourcesPath: string;
  readonly rootDir: string;
  readonly arch: string;
}): string {
  return input.isPackaged
    ? Path.join(input.resourcesPath, "apple-speech", APPLE_SPEECH_HELPER_NAME)
    : Path.join(
        input.rootDir,
        "native",
        "apple-speech",
        "build",
        input.arch,
        APPLE_SPEECH_HELPER_NAME,
      );
}

export function normalizeAppleSpeechLocale(locale: unknown): string | null {
  if (typeof locale !== "string") return null;
  const trimmed = locale.trim();
  if (
    trimmed.length === 0 ||
    trimmed.length > APPLE_SPEECH_MAX_LOCALE_LENGTH ||
    !LOCALE_PATTERN.test(trimmed)
  ) {
    return null;
  }
  return trimmed;
}

export function normalizeAppleSpeechRequestId(requestId: unknown): string | null {
  if (typeof requestId !== "string") return null;
  const trimmed = requestId.trim();
  if (
    trimmed.length === 0 ||
    trimmed.length > APPLE_SPEECH_MAX_REQUEST_ID_LENGTH ||
    !REQUEST_ID_PATTERN.test(trimmed)
  ) {
    return null;
  }
  return trimmed;
}

/** Encodes 16 kHz mono Float32 PCM into a 16-bit PCM WAV buffer readable by AVAudioFile. */
export function encodeSpeechWav(pcmBytes: Uint8Array): Uint8Array {
  // Float32Array requires a 4-byte-aligned offset; copy slices such as Buffer.subarray when unaligned.
  const aligned =
    pcmBytes.byteOffset % Float32Array.BYTES_PER_ELEMENT === 0
      ? pcmBytes
      : new Uint8Array(pcmBytes);
  const sampleCount = Math.floor(aligned.byteLength / Float32Array.BYTES_PER_ELEMENT);
  const samples = new Float32Array(aligned.buffer, aligned.byteOffset, sampleCount);
  const dataBytes = sampleCount * 2;
  const wav = new Uint8Array(44 + dataBytes);
  const view = new DataView(wav.buffer);
  const writeAscii = (offset: number, value: string) => {
    for (let index = 0; index < value.length; index++) {
      view.setUint8(offset + index, value.charCodeAt(index));
    }
  };
  writeAscii(0, "RIFF");
  view.setUint32(4, 36 + dataBytes, true);
  writeAscii(8, "WAVE");
  writeAscii(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, APPLE_SPEECH_SAMPLE_RATE, true);
  view.setUint32(28, APPLE_SPEECH_SAMPLE_RATE * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeAscii(36, "data");
  view.setUint32(40, dataBytes, true);
  for (let index = 0; index < sampleCount; index++) {
    const sample = samples[index]!;
    const clamped = Number.isFinite(sample) ? Math.max(-1, Math.min(1, sample)) : 0;
    view.setInt16(44 + index * 2, Math.round(clamped * 0x7fff), true);
  }
  return wav;
}

function normalizePermissionStatus(raw: unknown): DesktopAppleSpeechPermissionStatus {
  switch (raw) {
    case "granted":
    case "denied":
    case "restricted":
    case "not-determined":
      return raw;
    default:
      return "unknown";
  }
}

function parseHelperValue(stdout: string): string | null {
  try {
    const parsed = JSON.parse(stdout) as { value?: unknown };
    return typeof parsed?.value === "string" ? parsed.value : null;
  } catch {
    return null;
  }
}

interface PendingPrepare {
  readonly promise: Promise<DesktopAppleSpeechResult>;
  readonly controller: AbortController;
  readonly waiters: Map<
    string,
    {
      readonly senderId: number | undefined;
      readonly resolve: (result: DesktopAppleSpeechResult) => void;
    }
  >;
}

interface QueuedTranscription {
  readonly requestId: string;
  readonly senderId: number | undefined;
  readonly run: () => void;
  readonly cancel: () => void;
}

export class AppleSpeechManager {
  private readonly platform: NodeJS.Platform;
  private readonly arch: string;
  private readonly kernelRelease: string;
  private readonly isPackaged: boolean;
  private readonly resourcesPath: string;
  private readonly rootDir: string;
  private readonly env: NodeJS.ProcessEnv;
  private readonly tmpDir: string;
  private readonly availableTimeoutMs: number;
  private readonly prepareTimeoutMs: number;
  private readonly transcribeTimeoutMs: number;
  private readonly killGraceMs: number;
  private readonly existsSync: (filePath: string) => boolean;
  private readonly mkdtemp: (prefix: string) => Promise<string>;
  private readonly writeFile: (filePath: string, data: Uint8Array) => Promise<void>;
  private readonly rm: (
    targetPath: string,
    options: { recursive: boolean; force: boolean },
  ) => Promise<void>;
  private readonly spawn: (
    command: string,
    args: readonly string[],
    options: { stdio: ["ignore", "pipe", "pipe"]; env: NodeJS.ProcessEnv },
  ) => AppleSpeechSpawnHandle;
  private readonly readMicPermission: () => DesktopAppleSpeechPermissionStatus;
  private readonly askMicPermission: () => Promise<boolean>;
  private readonly logWarning: (message: string, details?: unknown) => void;

  private cachedLocales: readonly string[] | undefined;
  private localesProbe: Promise<readonly string[]> | undefined;
  private readonly pendingPrepares = new Map<string, PendingPrepare>();
  private readonly activeRequests = new Map<
    string,
    { readonly senderId: number | undefined; readonly cancel: () => void }
  >();
  private readonly transcriptionQueue: QueuedTranscription[] = [];
  private activeTranscriptionCount = 0;
  private nextRequestCounter = 0;
  private disposed = false;

  constructor(deps: AppleSpeechManagerDeps = {}) {
    this.platform = deps.platform ?? process.platform;
    this.arch = deps.arch ?? process.arch;
    this.kernelRelease = deps.kernelRelease ?? OS.release();
    this.isPackaged = deps.isPackaged ?? false;
    this.resourcesPath = deps.resourcesPath ?? process.resourcesPath ?? "";
    this.rootDir = deps.rootDir ?? Path.resolve(__dirname, "../../..");
    this.env = deps.env ?? process.env;
    this.tmpDir = deps.tmpDir ?? OS.tmpdir();
    this.availableTimeoutMs = deps.availableTimeoutMs ?? AVAILABLE_TIMEOUT_MS;
    this.prepareTimeoutMs = deps.prepareTimeoutMs ?? PREPARE_TIMEOUT_MS;
    this.transcribeTimeoutMs = deps.transcribeTimeoutMs ?? TRANSCRIBE_TIMEOUT_MS;
    this.killGraceMs = deps.killGraceMs ?? KILL_GRACE_MS;
    this.existsSync = deps.existsSync ?? FS.existsSync;
    this.mkdtemp = deps.mkdtemp ?? ((prefix) => FS.promises.mkdtemp(prefix));
    this.writeFile = deps.writeFile ?? ((filePath, data) => FS.promises.writeFile(filePath, data));
    this.rm = deps.rm ?? ((targetPath, options) => FS.promises.rm(targetPath, options));
    this.spawn =
      deps.spawn ?? ((command, args, options) => ChildProcess.spawn(command, args, options));
    this.readMicPermission = deps.getMicrophonePermissionStatus ?? (() => "unknown");
    this.askMicPermission = deps.requestMicrophonePermission ?? (async () => false);
    this.logWarning =
      deps.logWarning ?? ((message, details) => console.warn(`[apple-speech] ${message}`, details));
  }

  private get macosSupported(): boolean {
    return isSupportedAppleSpeechMacOS(this.platform, this.kernelRelease);
  }

  private resolveHelperIfPresent(): string | null {
    if (!this.macosSupported) return null;
    const candidate = resolveAppleSpeechHelperPath({
      isPackaged: this.isPackaged,
      resourcesPath: this.resourcesPath,
      rootDir: this.rootDir,
      arch: this.arch,
    });
    return this.existsSync(candidate) ? candidate : null;
  }

  private nextInternalRequestId(prefix: string): string {
    this.nextRequestCounter += 1;
    return `${prefix}-${this.nextRequestCounter}`;
  }

  async getStatus(): Promise<DesktopAppleSpeechStatus> {
    if (this.platform !== "darwin") {
      return {
        supported: false,
        available: false,
        reason: "unsupported-platform",
        platform: this.platform,
        macosSupported: false,
        helperPresent: false,
        microphonePermission: "unsupported",
        locales: [],
      };
    }

    if (!this.macosSupported) {
      const candidate = resolveAppleSpeechHelperPath({
        isPackaged: this.isPackaged,
        resourcesPath: this.resourcesPath,
        rootDir: this.rootDir,
        arch: this.arch,
      });
      return {
        supported: false,
        available: false,
        reason: "unsupported-os-version",
        platform: this.platform,
        macosSupported: false,
        helperPresent: this.existsSync(candidate),
        microphonePermission: "unsupported",
        locales: [],
      };
    }

    const microphonePermission = normalizePermissionStatus(this.readMicPermission());
    const helper = this.resolveHelperIfPresent();
    if (!helper) {
      return {
        supported: false,
        available: false,
        reason: "helper-missing",
        platform: this.platform,
        macosSupported: true,
        helperPresent: false,
        microphonePermission,
        locales: [],
      };
    }

    const locales = await this.supportedLocales();
    return {
      supported: true,
      available: locales.length > 0,
      reason: locales.length > 0 ? "ready" : "unavailable",
      platform: this.platform,
      macosSupported: true,
      helperPresent: true,
      microphonePermission,
      locales: [...locales],
    };
  }

  async requestMicrophonePermission(): Promise<boolean> {
    if (!this.macosSupported) return false;
    const current = normalizePermissionStatus(this.readMicPermission());
    if (current === "granted") return true;
    if (current === "denied" || current === "restricted") return false;
    try {
      return await this.askMicPermission();
    } catch (error) {
      this.logWarning("Microphone permission request failed", error);
      return false;
    }
  }

  async supportedLocales(): Promise<readonly string[]> {
    if (this.disposed || !this.macosSupported) return [];
    if (this.cachedLocales !== undefined) return this.cachedLocales;
    if (this.localesProbe) return this.localesProbe;

    const controller = new AbortController();
    const probe = this.runHelper(["available"], this.availableTimeoutMs, controller.signal)
      .then((result) => {
        if (result.ok) {
          this.cachedLocales = result.value.split(",").filter(Boolean);
          return this.cachedLocales;
        }
        if (result.code === "unavailable") {
          this.cachedLocales = [];
          return this.cachedLocales;
        }
        return [] as readonly string[];
      })
      .finally(() => {
        if (this.localesProbe === probe) {
          this.localesProbe = undefined;
        }
      });

    this.localesProbe = probe;
    return probe;
  }

  prepare(
    localeInput: string,
    options?: { readonly requestId?: string; readonly senderId?: number },
  ): Promise<DesktopAppleSpeechResult> {
    if (this.disposed) return Promise.resolve(CANCELLED_RESULT);
    if (!this.resolveHelperIfPresent()) return Promise.resolve(UNAVAILABLE_RESULT);
    const locale = normalizeAppleSpeechLocale(localeInput);
    if (!locale) return Promise.resolve(UNSUPPORTED_LOCALE_RESULT);

    const requestId =
      options?.requestId !== undefined
        ? normalizeAppleSpeechRequestId(options.requestId)
        : this.nextInternalRequestId("prepare");
    if (!requestId || this.activeRequests.has(requestId)) return Promise.resolve(FAILED_RESULT);

    let entry = this.pendingPrepares.get(locale);
    if (!entry) {
      const controller = new AbortController();
      const waiters = new Map<
        string,
        {
          readonly senderId: number | undefined;
          readonly resolve: (result: DesktopAppleSpeechResult) => void;
        }
      >();
      const promise = this.runHelper(["prepare", locale], this.prepareTimeoutMs, controller.signal)
        .then((result) => {
          if (this.pendingPrepares.get(locale)?.controller === controller) {
            this.pendingPrepares.delete(locale);
          }
          for (const [id, waiter] of waiters) {
            waiters.delete(id);
            this.activeRequests.delete(id);
            waiter.resolve(result);
          }
          return result;
        })
        .catch(() => {
          if (this.pendingPrepares.get(locale)?.controller === controller) {
            this.pendingPrepares.delete(locale);
          }
          for (const [id, waiter] of waiters) {
            waiters.delete(id);
            this.activeRequests.delete(id);
            waiter.resolve(FAILED_RESULT);
          }
          return FAILED_RESULT;
        });
      entry = { promise, controller, waiters };
      this.pendingPrepares.set(locale, entry);
    }

    return new Promise<DesktopAppleSpeechResult>((resolve) => {
      const cancelWaiter = () => {
        const current = this.pendingPrepares.get(locale);
        const waiter = current?.waiters.get(requestId);
        if (!current || !waiter) return;
        current.waiters.delete(requestId);
        this.activeRequests.delete(requestId);
        waiter.resolve(CANCELLED_RESULT);
        if (current.waiters.size === 0) {
          this.pendingPrepares.delete(locale);
          current.controller.abort();
        }
      };

      entry.waiters.set(requestId, { senderId: options?.senderId, resolve });
      this.activeRequests.set(requestId, {
        senderId: options?.senderId,
        cancel: cancelWaiter,
      });
    });
  }

  transcribe(input: {
    readonly locale: string;
    readonly pcm: Uint8Array;
    readonly requestId?: string;
    readonly senderId?: number;
  }): Promise<DesktopAppleSpeechResult> {
    if (this.disposed) return Promise.resolve(CANCELLED_RESULT);
    if (!this.resolveHelperIfPresent()) return Promise.resolve(UNAVAILABLE_RESULT);
    const locale = normalizeAppleSpeechLocale(input.locale);
    if (!locale) return Promise.resolve(UNSUPPORTED_LOCALE_RESULT);

    if (
      !(input.pcm instanceof Uint8Array) ||
      input.pcm.byteLength === 0 ||
      input.pcm.byteLength > APPLE_SPEECH_MAX_PCM_BYTES ||
      input.pcm.byteLength % Float32Array.BYTES_PER_ELEMENT !== 0
    ) {
      return Promise.resolve(FAILED_RESULT);
    }

    const permission = normalizePermissionStatus(this.readMicPermission());
    if (permission === "denied" || permission === "restricted") {
      return Promise.resolve(PERMISSION_DENIED_RESULT);
    }

    const requestId =
      input.requestId !== undefined
        ? normalizeAppleSpeechRequestId(input.requestId)
        : this.nextInternalRequestId("transcribe");
    if (!requestId) return Promise.resolve(FAILED_RESULT);

    if (this.activeRequests.has(requestId)) {
      return Promise.resolve(FAILED_RESULT);
    }

    if (
      this.activeTranscriptionCount >= 1 &&
      this.transcriptionQueue.length >= APPLE_SPEECH_MAX_QUEUED_TRANSCRIPTIONS
    ) {
      return Promise.resolve(FAILED_RESULT);
    }

    return new Promise<DesktopAppleSpeechResult>((resolve) => {
      let settled = false;
      const finish = (result: DesktopAppleSpeechResult) => {
        if (settled) return;
        settled = true;
        this.activeRequests.delete(requestId);
        resolve(result);
      };

      const controller = new AbortController();

      const execute = async () => {
        if (controller.signal.aborted || this.disposed) {
          finish(CANCELLED_RESULT);
          this.pumpTranscriptionQueue();
          return;
        }
        this.activeTranscriptionCount += 1;
        let tempDir: string | null = null;
        try {
          tempDir = await this.mkdtemp(Path.join(this.tmpDir, "tabs-apple-speech-"));
          if (controller.signal.aborted || this.disposed) {
            finish(CANCELLED_RESULT);
            return;
          }
          const wavPath = Path.join(tempDir, "recording.wav");
          await this.writeFile(wavPath, encodeSpeechWav(input.pcm));
          if (controller.signal.aborted || this.disposed) {
            finish(CANCELLED_RESULT);
            return;
          }
          const result = await this.runHelper(
            ["transcribe", locale, wavPath],
            this.transcribeTimeoutMs,
            controller.signal,
          );
          finish(result);
        } catch (error) {
          this.logWarning("Apple Speech transcription failed", error);
          finish(controller.signal.aborted ? CANCELLED_RESULT : FAILED_RESULT);
        } finally {
          if (tempDir) {
            await this.rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
          }
          this.activeTranscriptionCount = Math.max(0, this.activeTranscriptionCount - 1);
          this.pumpTranscriptionQueue();
        }
      };

      const cancel = () => {
        const queuedIndex = this.transcriptionQueue.findIndex(
          (item) => item.requestId === requestId,
        );
        if (queuedIndex >= 0) {
          this.transcriptionQueue.splice(queuedIndex, 1);
        }
        controller.abort();
        finish(CANCELLED_RESULT);
      };

      this.activeRequests.set(requestId, {
        senderId: input.senderId,
        cancel,
      });

      if (this.activeTranscriptionCount === 0) {
        void execute();
      } else {
        this.transcriptionQueue.push({
          requestId,
          senderId: input.senderId,
          run: () => void execute(),
          cancel,
        });
      }
    });
  }

  private pumpTranscriptionQueue(): void {
    if (this.disposed || this.activeTranscriptionCount > 0) return;
    const next = this.transcriptionQueue.shift();
    if (next) next.run();
  }

  cancel(requestIdInput: string, senderId: number): boolean {
    const requestId = normalizeAppleSpeechRequestId(requestIdInput);
    if (!requestId) return false;
    const active = this.activeRequests.get(requestId);
    if (!active || active.senderId !== senderId) return false;
    active.cancel();
    return true;
  }

  cancelBySender(senderId: number): number {
    let count = 0;
    for (const [requestId, entry] of Array.from(this.activeRequests.entries())) {
      if (entry.senderId === senderId) {
        entry.cancel();
        this.activeRequests.delete(requestId);
        count += 1;
      }
    }
    return count;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const entry of Array.from(this.activeRequests.values())) {
      entry.cancel();
    }
    this.activeRequests.clear();
    this.pendingPrepares.clear();
    this.transcriptionQueue.length = 0;
    this.cachedLocales = undefined;
    this.localesProbe = undefined;
  }

  private runHelper(
    args: readonly string[],
    timeoutMs: number,
    signal: AbortSignal,
  ): Promise<DesktopAppleSpeechResult> {
    const helper = this.resolveHelperIfPresent();
    if (!helper) return Promise.resolve(UNAVAILABLE_RESULT);
    if (signal.aborted || this.disposed) return Promise.resolve(CANCELLED_RESULT);

    return new Promise<DesktopAppleSpeechResult>((resolve) => {
      let settled = false;
      let stdoutBytes = 0;
      let stderrBytes = 0;
      let outputExceeded = false;
      const stdoutChunks: Buffer[] = [];
      const stderrChunks: Buffer[] = [];
      let child: AppleSpeechSpawnHandle;
      let timeoutTimer: ReturnType<typeof setTimeout> | undefined;
      let killTimer: ReturnType<typeof setTimeout> | undefined;
      let timedOut = false;

      const terminateChild = () => {
        try {
          child.kill("SIGTERM");
        } catch {
          return;
        }
        killTimer = setTimeout(() => {
          try {
            if (!child.killed) child.kill("SIGKILL");
          } catch {
            // Process already exited.
          }
        }, this.killGraceMs);
        killTimer.unref?.();
      };

      const finish = (result: DesktopAppleSpeechResult) => {
        if (settled) return;
        settled = true;
        if (timeoutTimer) clearTimeout(timeoutTimer);
        if (killTimer) clearTimeout(killTimer);
        signal.removeEventListener("abort", onAbort);
        resolve(result);
      };

      const onAbort = () => {
        terminateChild();
        finish(CANCELLED_RESULT);
      };

      try {
        child = this.spawn(helper, args, {
          stdio: ["ignore", "pipe", "pipe"],
          env: this.env,
        });
      } catch (error) {
        this.logWarning("Apple Speech helper failed to spawn", error);
        finish(FAILED_RESULT);
        return;
      }

      signal.addEventListener("abort", onAbort, { once: true });

      timeoutTimer = setTimeout(() => {
        timedOut = true;
        terminateChild();
        finish(FAILED_RESULT);
      }, timeoutMs);
      timeoutTimer.unref?.();

      const appendChunk = (
        chunk: Buffer | string,
        chunks: Buffer[],
        currentBytes: number,
      ): number => {
        const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        const nextBytes = currentBytes + buffer.byteLength;
        if (nextBytes > APPLE_SPEECH_MAX_OUTPUT_BYTES) {
          outputExceeded = true;
          terminateChild();
          return nextBytes;
        }
        chunks.push(buffer);
        return nextBytes;
      };

      child.stdout?.on("data", (chunk: Buffer | string) => {
        stdoutBytes = appendChunk(chunk, stdoutChunks, stdoutBytes);
      });
      child.stderr?.on("data", (chunk: Buffer | string) => {
        stderrBytes = appendChunk(chunk, stderrChunks, stderrBytes);
      });

      child.once("error", (error) => {
        this.logWarning("Apple Speech helper did not run", error);
        finish(signal.aborted ? CANCELLED_RESULT : FAILED_RESULT);
      });

      child.once("close", (code) => {
        if (signal.aborted) {
          finish(CANCELLED_RESULT);
          return;
        }
        if (timedOut || outputExceeded) {
          finish(FAILED_RESULT);
          return;
        }
        const stdout = Buffer.concat(stdoutChunks).toString("utf8");
        const stderr = Buffer.concat(stderrChunks).toString("utf8").trim();
        switch (code) {
          case 0: {
            const value = parseHelperValue(stdout);
            finish(value === null ? FAILED_RESULT : { ok: true, value });
            return;
          }
          case 2:
            finish(UNSUPPORTED_LOCALE_RESULT);
            return;
          case 3:
            finish(UNAVAILABLE_RESULT);
            return;
          default:
            this.logWarning("Apple Speech helper failed", { code, stderr });
            finish(FAILED_RESULT);
            return;
        }
      });
    });
  }
}
