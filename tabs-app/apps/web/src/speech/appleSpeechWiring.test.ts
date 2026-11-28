import {
  BearerConnectionTarget,
  PrimaryConnectionTarget,
  type PreparedConnection,
} from "@tabs/client-runtime/connection";
import {
  AuthOrchestrationOperateScope,
  ClientSettingsPatch,
  ClientSettingsSchema,
  EnvironmentId,
} from "@tabs/contracts";
import * as Schema from "effect/Schema";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { appAtomRegistry } from "../state/atomRegistry";
import { clientSettingsAtom } from "../state/settings";
import { resetAppleSpeechStoreForTests } from "./appleSpeech";
import { createBrowserVoiceInputPlatform } from "./browserVoiceInput";
import { chooseRemoteVoiceDestination } from "./remoteVoiceDestination";

const mocks = vi.hoisted(() => ({
  bind: vi.fn(),
  prepare: vi.fn(),
}));

vi.mock("../connection/environmentApiRegistry", () => ({
  bindConnectedRemoteEnvironment: mocks.bind,
}));
vi.mock("../connection/manualConnections", () => ({
  invalidateManualConnectionHttpAccess: vi.fn(),
  resolveManualPreparedHttpConnection: mocks.prepare,
}));
vi.mock("./browserPcmCapture", () => ({
  createBrowserPcmCapture: (_input: unknown, prepare: unknown) => ({
    transcriber: { prepare },
  }),
}));

const environmentId = EnvironmentId.make("voice-remote");
const primaryId = EnvironmentId.make("voice-primary");
const remoteUrl = "https://voice.example.test";
const primaryUrl = "https://primary.example.test";

const remoteConnection: PreparedConnection = {
  environmentId,
  label: "Remote Mac",
  httpBaseUrl: remoteUrl,
  socketUrl: "wss://voice.example.test",
  httpAuthorization: { _tag: "Bearer", token: "remote-token" },
  target: new BearerConnectionTarget({
    environmentId,
    label: "Remote Mac",
    connectionId: "bearer:voice",
  }),
};

const primaryConnection: PreparedConnection = {
  environmentId: primaryId,
  label: "Primary",
  httpBaseUrl: primaryUrl,
  socketUrl: "wss://primary.example.test",
  httpAuthorization: null,
  target: new PrimaryConnectionTarget({
    environmentId: primaryId,
    label: "Primary",
    httpBaseUrl: primaryUrl,
    wsBaseUrl: "wss://primary.example.test",
  }),
};

function createLocalStorageMock() {
  const store = new Map<string, string>();
  return {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => void store.set(key, value),
    removeItem: (key: string) => void store.delete(key),
    clear: () => store.clear(),
  };
}

describe("Apple Speech settings and browserVoiceInput wiring", () => {
  beforeEach(() => {
    const storage = createLocalStorageMock();
    vi.stubGlobal("localStorage", storage);
    vi.stubGlobal("window", {
      localStorage: storage,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    });
    mocks.bind.mockReturnValue({
      isCurrent: () => true,
      onDisconnect: () => () => {},
    });
    mocks.prepare.mockResolvedValue(remoteConnection);
    appAtomRegistry.set(clientSettingsAtom, Schema.decodeUnknownSync(ClientSettingsSchema)({}));
  });

  afterEach(() => {
    resetAppleSpeechStoreForTests();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it("keeps ClientSettings backward-compatible with voiceAppleSpeechEnabled defaulting to false", () => {
    const decoded = Schema.decodeUnknownSync(ClientSettingsSchema)({
      voiceTranscriptionProvider: "openai",
    });
    expect(decoded.voiceTranscriptionProvider).toBe("openai");
    expect(decoded.voiceAppleSpeechEnabled).toBe(false);

    const patch = Schema.decodeUnknownSync(ClientSettingsPatch)({
      voiceAppleSpeechEnabled: true,
    });
    expect(patch).toEqual({ voiceAppleSpeechEnabled: true });
  });

  it("lets approved remote destination take precedence over voiceAppleSpeechEnabled", async () => {
    const appleSpeech = {
      getStatus: vi.fn(),
      requestMicrophonePermission: vi.fn(),
      supportedLocales: vi.fn(),
      prepare: vi.fn(),
      transcribe: vi.fn(),
      cancel: vi.fn(),
    };
    vi.stubGlobal("window", {
      localStorage,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      desktopBridge: { appleSpeech, getPreferredSystemLanguages: () => ["en-US"] },
    });

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
      if (url.pathname === "/.well-known/t3/environment") {
        return Response.json({
          environmentId,
          label: "Remote Mac",
          platform: { os: "darwin", arch: "arm64" },
          serverVersion: "1.0.0",
          capabilities: { repositoryIdentity: true, voiceTranscriptionModelPinning: true },
        });
      }
      if (url.pathname === "/api/auth/session") {
        return Response.json({
          authenticated: true,
          scopes: [AuthOrchestrationOperateScope],
          auth: {
            policy: "remote-reachable",
            sessionCookieName: "test",
            bootstrapMethods: ["one-time-token"],
            sessionMethods: ["bearer-access-token"],
          },
        });
      }
      if (url.pathname === "/api/voice/cloud/keys") {
        return Response.json({ openai: false, xai: false, openrouter: true });
      }
      if (url.pathname === "/api/voice/cloud/openrouter/transcribe") {
        return Response.json({ text: "remote transcript" });
      }
      if (url.toString() === "blob:audio") {
        return new Response(new Float32Array([0, 0.1]).buffer);
      }
      throw new Error(`Unexpected fetch: ${url.toString()}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    appAtomRegistry.set(clientSettingsAtom, {
      ...appAtomRegistry.get(clientSettingsAtom),
      voiceAppleSpeechEnabled: true,
    });
    chooseRemoteVoiceDestination({
      environmentId,
      label: "Remote Mac",
      model: { provider: "openrouter", model: "author/exact-model" },
    });

    const platform = createBrowserVoiceInputPlatform({
      prepared: primaryConnection,
      getCloudProvider: () => ({ provider: "openai", model: null }),
      getStreamingEnabled: () => false,
      getTranscriptionOptions: () => ({
        speechLanguage: "en",
        speechTranslateToEnglish: false,
        speechCustomWords: [],
        speechRemoveFillerWords: false,
        speechSilenceFiltering: false,
      }),
      getMicrophoneId: () => "",
      onLevel: vi.fn(),
      onDurationLimit: vi.fn(),
      onText: vi.fn(),
      onError: vi.fn(),
    });

    const prepared = await platform.transcriber.prepare({ signal: new AbortController().signal });
    const text = await prepared.transcribe("blob:audio", {
      signal: new AbortController().signal,
    });
    expect(text).toBe("remote transcript");
    expect(appleSpeech.getStatus).not.toHaveBeenCalled();
    expect(appleSpeech.prepare).not.toHaveBeenCalled();
    expect(appleSpeech.transcribe).not.toHaveBeenCalled();
  });

  it("lets explicit Apple Speech take precedence over primary cloud selection and never falls back to cloud", async () => {
    const prepare = vi.fn(async () => ({ ok: true as const, value: "en-US" }));
    const transcribe = vi.fn(async () => ({ ok: true as const, value: "local apple transcript" }));
    const cancel = vi.fn(async () => true);
    const getStatus = vi.fn(async () => ({
      supported: true,
      available: true,
      reason: "ready" as const,
      platform: "darwin",
      macosSupported: true,
      helperPresent: true,
      microphonePermission: "granted" as const,
      locales: ["en-US", "fr-FR"],
    }));

    vi.stubGlobal("window", {
      localStorage,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      desktopBridge: {
        getPreferredSystemLanguages: () => ["en-US"],
        appleSpeech: {
          getStatus,
          requestMicrophonePermission: vi.fn(async () => true),
          supportedLocales: vi.fn(async () => ["en-US", "fr-FR"]),
          prepare,
          transcribe,
          cancel,
        },
      },
    });
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input) === "blob:audio") {
        return new Response(new Float32Array([0, 0.25, -0.25]).buffer);
      }
      throw new Error(`Cloud/server endpoint must not be called: ${String(input)}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    appAtomRegistry.set(clientSettingsAtom, {
      ...appAtomRegistry.get(clientSettingsAtom),
      voiceTranscriptionProvider: "openai",
      voiceAppleSpeechEnabled: true,
    });

    const platform = createBrowserVoiceInputPlatform({
      prepared: primaryConnection,
      getCloudProvider: () => ({ provider: "openai", model: null }),
      getStreamingEnabled: () => true,
      getTranscriptionOptions: () => ({
        speechLanguage: "auto",
        speechTranslateToEnglish: false,
        speechCustomWords: [],
        speechRemoveFillerWords: false,
        speechSilenceFiltering: false,
      }),
      getMicrophoneId: () => "",
      onLevel: vi.fn(),
      onDurationLimit: vi.fn(),
      onText: vi.fn(),
      onError: vi.fn(),
    });

    const prepared = await platform.transcriber.prepare({ signal: new AbortController().signal });
    expect(prepared.locale).toBe("en-US");
    expect(await prepared.transcribe("blob:audio", { signal: new AbortController().signal })).toBe(
      "local apple transcript",
    );
    expect(prepare).toHaveBeenCalledTimes(1);
    expect(transcribe).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("uses primary cloud provider when voiceAppleSpeechEnabled is false even if Apple Speech is available", async () => {
    const getStatus = vi.fn();
    vi.stubGlobal("window", {
      localStorage,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      desktopBridge: {
        appleSpeech: {
          getStatus,
          requestMicrophonePermission: vi.fn(),
          supportedLocales: vi.fn(),
          prepare: vi.fn(),
          transcribe: vi.fn(),
          cancel: vi.fn(),
        },
      },
    });
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
      if (url.pathname === "/api/voice/cloud/keys") {
        return Response.json({ openai: true, xai: false, openrouter: false });
      }
      throw new Error(`Unexpected fetch: ${url.toString()}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    appAtomRegistry.set(clientSettingsAtom, {
      ...appAtomRegistry.get(clientSettingsAtom),
      voiceTranscriptionProvider: "openai",
      voiceAppleSpeechEnabled: false,
    });

    const platform = createBrowserVoiceInputPlatform({
      prepared: primaryConnection,
      getCloudProvider: () => ({ provider: "openai", model: null }),
      getStreamingEnabled: () => false,
      getTranscriptionOptions: () => ({
        speechLanguage: "en",
        speechTranslateToEnglish: false,
        speechCustomWords: [],
        speechRemoveFillerWords: false,
        speechSilenceFiltering: false,
      }),
      getMicrophoneId: () => "",
      onLevel: vi.fn(),
      onDurationLimit: vi.fn(),
      onText: vi.fn(),
      onError: vi.fn(),
    });

    await platform.transcriber.prepare({ signal: new AbortController().signal });
    expect(getStatus).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("fails clearly on unavailable permission or locale without dispatching to cloud", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const makePlatform = (speechLanguage: string) =>
      createBrowserVoiceInputPlatform({
        prepared: primaryConnection,
        getCloudProvider: () => ({ provider: "openai", model: null }),
        getAppleSpeechEnabled: () => true,
        getStreamingEnabled: () => false,
        getTranscriptionOptions: () => ({
          speechLanguage,
          speechTranslateToEnglish: false,
          speechCustomWords: [],
          speechRemoveFillerWords: false,
          speechSilenceFiltering: false,
        }),
        getMicrophoneId: () => "",
        onLevel: vi.fn(),
        onDurationLimit: vi.fn(),
        onText: vi.fn(),
        onError: vi.fn(),
      });

    // Denied microphone permission fails clearly.
    vi.stubGlobal("window", {
      localStorage,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      desktopBridge: {
        appleSpeech: {
          getStatus: vi.fn(async () => ({
            supported: true,
            available: true,
            reason: "ready" as const,
            platform: "darwin",
            macosSupported: true,
            helperPresent: true,
            microphonePermission: "denied" as const,
            locales: ["en-US"],
          })),
          requestMicrophonePermission: vi.fn(async () => false),
          supportedLocales: vi.fn(async () => ["en-US"]),
          prepare: vi.fn(),
          transcribe: vi.fn(),
          cancel: vi.fn(),
        },
      },
    });
    await expect(
      makePlatform("en").transcriber.prepare({ signal: new AbortController().signal }),
    ).rejects.toMatchObject({
      name: "VoiceTranscriptionError",
      code: "unavailable",
    });

    // Unsupported explicit locale fails clearly with unsupported-locale.
    vi.stubGlobal("window", {
      localStorage,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      desktopBridge: {
        appleSpeech: {
          getStatus: vi.fn(async () => ({
            supported: true,
            available: true,
            reason: "ready" as const,
            platform: "darwin",
            macosSupported: true,
            helperPresent: true,
            microphonePermission: "granted" as const,
            locales: ["en-US"],
          })),
          requestMicrophonePermission: vi.fn(async () => true),
          supportedLocales: vi.fn(async () => ["en-US"]),
          prepare: vi.fn(),
          transcribe: vi.fn(),
          cancel: vi.fn(),
        },
      },
    });
    await expect(
      makePlatform("xx").transcriber.prepare({ signal: new AbortController().signal }),
    ).rejects.toMatchObject({
      name: "VoiceTranscriptionError",
      code: "unsupported-locale",
    });

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("cancels in-flight Apple Speech transcription if a remote destination is approved mid-recording", async () => {
    const cancel = vi.fn(async () => true);
    const transcribe = vi.fn(
      (_input: { locale: string; pcm: Uint8Array; requestId?: string }) =>
        new Promise<{ ok: true; value: string }>(() => {
          // Stay pending until destination change aborts it.
        }),
    );

    vi.stubGlobal("window", {
      localStorage,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      desktopBridge: {
        getPreferredSystemLanguages: () => ["en-US"],
        appleSpeech: {
          getStatus: vi.fn(async () => ({
            supported: true,
            available: true,
            reason: "ready" as const,
            platform: "darwin",
            macosSupported: true,
            helperPresent: true,
            microphonePermission: "granted" as const,
            locales: ["en-US"],
          })),
          requestMicrophonePermission: vi.fn(async () => true),
          supportedLocales: vi.fn(async () => ["en-US"]),
          prepare: vi.fn(async () => ({ ok: true as const, value: "en-US" })),
          transcribe,
          cancel,
        },
      },
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        if (String(input) === "blob:audio") {
          return new Response(new Float32Array([0, 0.25]).buffer);
        }
        throw new Error(`Unexpected fetch: ${String(input)}`);
      }),
    );

    const platform = createBrowserVoiceInputPlatform({
      prepared: primaryConnection,
      getAppleSpeechEnabled: () => true,
      getStreamingEnabled: () => false,
      getTranscriptionOptions: () => ({
        speechLanguage: "en",
        speechTranslateToEnglish: false,
        speechCustomWords: [],
        speechRemoveFillerWords: false,
        speechSilenceFiltering: false,
      }),
      getMicrophoneId: () => "",
      onLevel: vi.fn(),
      onDurationLimit: vi.fn(),
      onText: vi.fn(),
      onError: vi.fn(),
    });

    const prepared = await platform.transcriber.prepare({ signal: new AbortController().signal });
    const pending = prepared.transcribe("blob:audio", { signal: new AbortController().signal });
    await vi.waitFor(() => expect(transcribe).toHaveBeenCalledTimes(1));
    const requestId = transcribe.mock.calls[0]?.[0]?.requestId;
    expect(requestId).toBeDefined();

    chooseRemoteVoiceDestination({
      environmentId,
      label: "Remote Mac",
      model: { provider: "openrouter", model: "author/exact-model" },
    });

    await expect(pending).rejects.toMatchObject({
      name: "VoiceTranscriptionError",
      code: "cancelled",
    });
    expect(cancel).toHaveBeenCalledWith(requestId!);
  });
});
