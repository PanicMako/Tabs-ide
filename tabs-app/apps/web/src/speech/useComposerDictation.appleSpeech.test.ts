import { EnvironmentId } from "@tabs/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  clientSettings: {
    voiceInputEnabled: true,
    voiceTranscriptionProvider: "local" as "local" | "openai" | "xai" | "openrouter",
    voiceAppleSpeechEnabled: true,
    speechLanguage: "auto",
  },
  remoteDestination: null as { environmentId: string; label: string } | null,
  appleSpeechStatus: {
    supported: true,
    available: true,
    reason: "ready" as
      | "ready"
      | "unsupported-platform"
      | "unsupported-os-version"
      | "helper-missing"
      | "unavailable",
    platform: "darwin",
    macosSupported: true,
    helperPresent: true,
    microphonePermission: "granted" as
      | "granted"
      | "denied"
      | "restricted"
      | "not-determined"
      | "unsupported"
      | "unknown",
    locales: ["en-US", "fr-FR"],
  },
  startComposerDictation: vi.fn(async () => undefined),
  cancelComposerDictation: vi.fn(),
  toastAdd: vi.fn(),
  getEnvironmentSpeechStatus: vi.fn(),
  preparedConnection: {
    environmentId: "primary" as EnvironmentId,
    label: "This device",
    httpBaseUrl: "https://primary.example.test",
    socketUrl: "wss://primary.example.test",
    httpAuthorization: null,
  },
}));

vi.mock("react", () => {
  const states: unknown[] = [];
  const refs: Array<{ current: unknown }> = [];
  let stateIndex = 0;
  let refIndex = 0;
  return {
    resetMockHooks: () => {
      stateIndex = 0;
      refIndex = 0;
    },
    useState: (initial: unknown) => {
      const idx = stateIndex++;
      if (!(idx in states)) {
        states[idx] = typeof initial === "function" ? (initial as () => unknown)() : initial;
      }
      const setState = (next: unknown) => {
        states[idx] =
          typeof next === "function" ? (next as (prev: unknown) => unknown)(states[idx]) : next;
      };
      return [states[idx], setState];
    },
    useRef: (initial: unknown) => {
      const idx = refIndex++;
      if (!(idx in refs)) refs[idx] = { current: initial };
      return refs[idx];
    },
    useCallback: <T extends (...args: never[]) => unknown>(fn: T) => fn,
    useMemo: <T>(fn: () => T) => fn(),
    useEffect: (effect: () => void) => {
      effect();
    },
    useLayoutEffect: (effect: () => void) => {
      effect();
    },
  };
});

vi.mock("@tabs/client-runtime/voice-input", () => ({
  cancelEnvironmentSpeechModelDownload: vi.fn(),
  downloadEnvironmentSpeechModel: vi.fn(),
  getEnvironmentSpeechModels: vi.fn(),
  getEnvironmentSpeechStatus: state.getEnvironmentSpeechStatus,
  selectEnvironmentSpeechModel: vi.fn(),
  voiceInputBlocksSubmission: () => false,
}));
vi.mock("../components/ui/toast", () => ({
  toastManager: { add: state.toastAdd },
}));
vi.mock("../state/settings", () => ({
  useClientSettings: () => state.clientSettings,
  useServerSettings: () => ({ speechProjectCustomWords: [] }),
}));
vi.mock("./browserVoiceInput", () => ({
  runSpeech: (value: unknown) => value,
}));
vi.mock("./primaryVoiceConnection", () => ({
  primaryVoiceConnection: async () => state.preparedConnection,
}));
vi.mock("./remoteVoiceDestination", () => ({
  readRemoteVoiceDestination: () => state.remoteDestination,
  readVoiceDestinationRevision: () => JSON.stringify(state.remoteDestination),
  useRemoteVoiceDestination: () => state.remoteDestination,
}));
vi.mock("./composerDictationSession", () => ({
  IDLE_DICTATION: { phase: "idle", error: null, errorAction: null },
  cancelComposerDictation: state.cancelComposerDictation,
  skipComposerDictationCleanup: vi.fn(),
  startComposerDictation: state.startComposerDictation,
  stopComposerDictation: vi.fn(async () => undefined),
  useComposerDictationSession: (
    selector: (s: {
      ownerKey: string | null;
      state: { phase: "idle"; error: null; errorAction: null };
      level: number;
      preview: null;
    }) => unknown,
  ) =>
    selector({
      ownerKey: null,
      state: { phase: "idle", error: null, errorAction: null },
      level: 0,
      preview: null,
    }),
  usePresentComposerDictationTarget: vi.fn(),
}));
vi.mock("./appleSpeech", () => ({
  readAppleSpeechStatus: () => state.appleSpeechStatus,
  refreshAppleSpeechStatus: async () => undefined,
  requestAppleSpeechMicrophonePermission: async () =>
    state.appleSpeechStatus.microphonePermission === "granted",
  supportsAppleSpeechLocale: (available: readonly string[], locale: string) =>
    available.some(
      (c) => c.toLowerCase().split(/[-_]/)[0] === locale.toLowerCase().split(/[-_]/)[0],
    ),
  useAppleSpeechStatus: () => state.appleSpeechStatus,
}));

import * as React from "react";
import { useComposerDictation } from "./useComposerDictation";

async function renderHook() {
  (React as unknown as { resetMockHooks: () => void }).resetMockHooks();
  let result = useComposerDictation({
    ownerKey: "composer-1",
    label: "Composer",
    readDraft: () => ({ text: "", selection: { start: 0, end: 0 } }),
    commitDraft: vi.fn(),
  });
  await Promise.resolve();
  await Promise.resolve();
  (React as unknown as { resetMockHooks: () => void }).resetMockHooks();
  result = useComposerDictation({
    ownerKey: "composer-1",
    label: "Composer",
    readDraft: () => ({ text: "", selection: { start: 0, end: 0 } }),
    commitDraft: vi.fn(),
  });
  return result;
}

describe("useComposerDictation Apple Speech wiring", () => {
  beforeEach(() => {
    vi.stubGlobal("navigator", {
      mediaDevices: { getUserMedia: vi.fn() },
    });
    vi.stubGlobal("AudioWorkletNode", function AudioWorkletNode() {});
    state.getEnvironmentSpeechStatus.mockResolvedValue({
      supported: false,
      reason: "No server model",
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it("offers dictation and starts without probing primary server models when Apple Speech is enabled", async () => {
    state.remoteDestination = null;
    state.clientSettings.voiceAppleSpeechEnabled = true;
    state.appleSpeechStatus = {
      supported: true,
      available: true,
      reason: "ready",
      platform: "darwin",
      macosSupported: true,
      helperPresent: true,
      microphonePermission: "granted",
      locales: ["en-US"],
    };

    const hook = await renderHook();
    expect(hook.available).toBe(true);
    await hook.start();
    expect(state.startComposerDictation).toHaveBeenCalledTimes(1);
    expect(state.toastAdd).not.toHaveBeenCalled();
  });

  it("fails clearly with toast when microphone permission is denied or locale is unsupported", async () => {
    state.remoteDestination = null;
    state.clientSettings.voiceAppleSpeechEnabled = true;
    state.appleSpeechStatus.microphonePermission = "denied";

    const hookDenied = await renderHook();
    await hookDenied.start();
    expect(state.startComposerDictation).not.toHaveBeenCalled();
    expect(state.toastAdd).toHaveBeenCalledWith(
      expect.objectContaining({ type: "error", title: "Microphone access denied" }),
    );

    vi.clearAllMocks();
    state.appleSpeechStatus.microphonePermission = "granted";
    state.clientSettings.speechLanguage = "xx";
    const hookLocale = await renderHook();
    await hookLocale.start();
    expect(state.startComposerDictation).not.toHaveBeenCalled();
    expect(state.toastAdd).toHaveBeenCalledWith(
      expect.objectContaining({ type: "error", title: "Unsupported Apple Speech language" }),
    );
  });

  it("lets approved remote destination take precedence even if Apple Speech is unavailable", async () => {
    state.remoteDestination = { environmentId: "remote-1", label: "Remote Mac" };
    state.clientSettings.voiceAppleSpeechEnabled = true;
    state.clientSettings.speechLanguage = "xx";
    state.appleSpeechStatus = {
      supported: false,
      available: false,
      reason: "unsupported-platform",
      platform: "linux",
      macosSupported: false,
      helperPresent: false,
      microphonePermission: "unsupported",
      locales: [],
    };

    const hook = await renderHook();
    expect(hook.available).toBe(true);
    await hook.start();
    expect(state.startComposerDictation).toHaveBeenCalledTimes(1);
    expect(state.toastAdd).not.toHaveBeenCalled();
  });
});
