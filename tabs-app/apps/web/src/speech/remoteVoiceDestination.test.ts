import {
  BearerConnectionTarget,
  PrimaryConnectionTarget,
  type PreparedConnection,
} from "@tabs/client-runtime/connection";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  EnvironmentId,
  FIXED_CLOUD_SPEECH_MODELS,
} from "@tabs/contracts";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import {
  createCustomerProfile,
  deleteCustomerProfile,
  PERSONAL_PROFILE_ID,
  ProfileMachineError,
  switchCustomerProfile,
} from "../connection/customerProfiles";
import { createBrowserVoiceInputPlatform } from "./browserVoiceInput";
import {
  chooseRemoteVoiceDestination,
  prepareRemoteVoiceApproval,
  readRemoteVoiceDestination,
  readVoiceDestinationRevision,
  type RemoteVoiceModel,
} from "./remoteVoiceDestination";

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
const label = "Transcription server";
const remoteUrl = "https://voice.example.test";
const primaryUrl = "https://primary.example.test";
const audioUrl = "blob:recording";
const remote: PreparedConnection = {
  environmentId,
  label,
  httpBaseUrl: remoteUrl,
  socketUrl: "wss://voice.example.test",
  httpAuthorization: { _tag: "Bearer", token: "mock-bearer" },
  target: new BearerConnectionTarget({ environmentId, label, connectionId: "bearer:voice" }),
};
const primaryId = EnvironmentId.make("voice-primary");
const primary: PreparedConnection = {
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

const onDisconnect = new Set<() => void>();
let connected: boolean;
let fetchMock: ReturnType<typeof vi.fn<typeof globalThis.fetch>>;
const localModel = "installed-voice-model";
const openRouterModel = { provider: "openrouter", model: "author/model" } as const;

function grant(model: RemoteVoiceModel = openRouterModel) {
  chooseRemoteVoiceDestination({ environmentId, label, model });
}

const prepare = (signal: AbortSignal, onDestinationInvalidated?: () => void) =>
  createBrowserVoiceInputPlatform({
    prepared: primary,
    getCloudProvider: () => ({ provider: "xai", model: null }),
    getStreamingEnabled: () => true,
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
    ...(onDestinationInvalidated ? { onDestinationInvalidated } : {}),
  }).transcriber.prepare({ signal });

function session(scopes: readonly string[]) {
  return Response.json({
    authenticated: true,
    scopes,
    auth: {
      policy: "remote-reachable",
      sessionCookieName: "test_session",
      bootstrapMethods: ["one-time-token"],
      sessionMethods: ["bearer-access-token"],
    },
  });
}

function descriptor(id = environmentId, voiceTranscriptionModelPinning = true) {
  return Response.json({
    environmentId: id,
    label,
    platform: { os: "darwin", arch: "arm64" },
    serverVersion: "0.0.1",
    capabilities: { repositoryIdentity: true, voiceTranscriptionModelPinning },
  });
}

async function reply(input: RequestInfo | URL, init?: RequestInit) {
  const request = new Request(input, init);
  switch (new URL(request.url).pathname) {
    case "/.well-known/t3/environment":
      return descriptor();
    case "/api/auth/session":
      return session([AuthOrchestrationOperateScope]);
    case "/api/voice/cloud/keys":
      return Response.json({ openai: true, xai: true, openrouter: true });
    case "/api/voice/status":
      return Response.json({
        supported: true,
        state: "ready",
        modelId: localModel,
        model: "Test speech model",
        size: 200,
        supportsStreaming: true,
        supportsTranslation: false,
        acceleration: "cpu",
        modelUnloadTimeout: "never",
        gpuDevices: [],
      });
    case "/api/voice/cloud/openrouter/transcribe":
    case "/api/voice/transcribe":
      return Response.json({ text: "transcript" });
    default:
      if (request.url === audioUrl) return new Response(Uint8Array.of(1, 2, 3, 4));
      throw new Error(`Unexpected request ${request.url}`);
  }
}

const requests = () => fetchMock.mock.calls.map(([input, init]) => new Request(input, init));
const audioRequest = () => requests().find((request) => request.method === "POST");

beforeEach(() => {
  const storage = new Map<string, string>();
  const localStorage = {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
  };
  vi.stubGlobal("window", Object.assign(new EventTarget(), { localStorage }));
  connected = true;
  mocks.bind.mockImplementation(() =>
    connected
      ? {
          isCurrent: () => connected,
          onDisconnect: (listener: () => void) => {
            onDisconnect.add(listener);
            return () => onDisconnect.delete(listener);
          },
        }
      : null,
  );
  mocks.prepare.mockResolvedValue(remote);
  fetchMock = vi.fn<typeof globalThis.fetch>(reply);
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  onDisconnect.clear();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

it("keeps an excluded grant private without changing or rerouting microphone access", async () => {
  const profile = createCustomerProfile({ name: "Client", machineIds: [], localProjectIds: [] });
  const controller = new AbortController();
  try {
    grant();
    const approval = prepareRemoteVoiceApproval({ environmentId, label, model: openRouterModel });
    switchCustomerProfile(profile.id);
    expect(readRemoteVoiceDestination()).toBeNull();
    expect(readVoiceDestinationRevision()).not.toContain(label);
    expect(() => grant()).toThrow(ProfileMachineError);
    await expect(prepare(controller.signal)).rejects.toMatchObject({ code: "unavailable" });
    expect(mocks.bind).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
    switchCustomerProfile(PERSONAL_PROFILE_ID);
    expect(approval()).toBe(false);
    expect(readRemoteVoiceDestination()).toMatchObject({ environmentId, label });
  } finally {
    controller.abort();
    deleteCustomerProfile(profile.id);
  }
});

it("invalidates captured audio and retries even after switching back to the original profile", async () => {
  const profile = createCustomerProfile({ name: "Client", machineIds: [], localProjectIds: [] });
  const controller = new AbortController();
  const cancel = vi.fn();
  try {
    grant();
    const transcription = await prepare(controller.signal, cancel);
    switchCustomerProfile(profile.id);
    switchCustomerProfile(PERSONAL_PROFILE_ID);
    expect(cancel).toHaveBeenCalledOnce();
    expect(transcription.canRetry?.()).toBe(false);
    await expect(transcription.transcribe(audioUrl, controller)).rejects.toMatchObject({
      code: "cancelled",
    });
    expect(audioRequest()).toBeUndefined();
  } finally {
    controller.abort();
    deleteCustomerProfile(profile.id);
  }
});

it("sends audio only to the chosen environment and its exact OpenRouter model", async () => {
  grant();
  const controller = new AbortController();
  const transcription = await prepare(controller.signal);
  expect(audioRequest()).toBeUndefined();
  await expect(transcription.transcribe(audioUrl, controller)).resolves.toBe("transcript");
  const sent = audioRequest()!;
  const url = new URL(sent.url);
  expect(url.origin).toBe(remoteUrl);
  expect(url.pathname).toBe("/api/voice/cloud/openrouter/transcribe");
  expect(url.searchParams.get("model")).toBe(openRouterModel.model);
  expect(url.searchParams.get("expectedModel")).toBe(openRouterModel.model);
  expect(sent.headers.get("authorization")).toBe("Bearer mock-bearer");
  expect(sent.redirect).toBe("error");
  expect(sent.credentials).toBe("omit");
  expect(requests().some((request) => request.url.startsWith(primaryUrl))).toBe(false);
  controller.abort();
});

it("uses the pinned batch endpoint for a remote environment's installed model", async () => {
  grant({ provider: "local", model: localModel });
  const controller = new AbortController();
  const transcription = await prepare(controller.signal);
  expect(transcription.streaming).toBeUndefined();
  await expect(transcription.transcribe(audioUrl, controller)).resolves.toBe("transcript");
  expect(audioRequest()?.url).toBe(`${remoteUrl}/api/voice/transcribe?modelId=${localModel}`);
  controller.abort();
});

it("keeps audio on the device if the environment changes models during capture", async () => {
  grant({ provider: "local", model: localModel });
  const controller = new AbortController();
  const transcription = await prepare(controller.signal);
  fetchMock.mockImplementation(async (input, init) => {
    const response = await reply(input, init);
    if (new URL(new Request(input, init).url).pathname !== "/api/voice/status") return response;
    return Response.json({ ...(await response.json()), modelId: "different-model" });
  });
  await expect(transcription.transcribe(audioUrl, controller)).rejects.toMatchObject({
    code: "unavailable",
  });
  expect(transcription.canRetry?.()).toBe(false);
  expect(audioRequest()).toBeUndefined();
  controller.abort();
});

it("invalidates existing audio and its retry when a different provider is allowed", async () => {
  grant();
  const controller = new AbortController();
  const cancel = vi.fn();
  const transcription = await prepare(controller.signal, cancel);
  grant({ provider: "openai", model: FIXED_CLOUD_SPEECH_MODELS.openai });
  expect(cancel).toHaveBeenCalledOnce();
  expect(transcription.canRetry?.()).toBe(false);
  await expect(transcription.transcribe(audioUrl, controller)).rejects.toMatchObject({
    code: "cancelled",
  });
  expect(audioRequest()).toBeUndefined();
  controller.abort();
});

it("aborts an in-flight audio upload when the verified connection drops", async () => {
  grant();
  const controller = new AbortController();
  const cancel = vi.fn();
  let onUpload!: (signal: AbortSignal) => void;
  const uploading = new Promise<AbortSignal>((resolve) => {
    onUpload = resolve;
  });
  fetchMock.mockImplementation((input, init) => {
    const request = new Request(input, init);
    if (request.method !== "POST") return reply(input, init);
    return new Promise<Response>((_resolve, reject) => {
      request.signal.addEventListener("abort", () => reject(request.signal.reason), { once: true });
      onUpload(request.signal);
    });
  });
  const transcription = await prepare(controller.signal, cancel);
  const result = transcription.transcribe(audioUrl, controller);
  const rejected = expect(result).rejects.toMatchObject({ code: "cancelled" });
  const signal = await uploading;
  connected = false;
  for (const disconnect of onDisconnect) disconnect();
  expect(signal.aborted).toBe(true);
  expect(cancel).toHaveBeenCalledOnce();
  await rejected;
  controller.abort();
});

it.each([
  ["scope", "/api/auth/session", () => session([AuthOrchestrationReadScope])],
  ["host identity", "/.well-known/t3/environment", () => descriptor(primaryId)],
  ["pin support", "/.well-known/t3/environment", () => descriptor(environmentId, false)],
] as const)("blocks remote audio when verification fails for %s", async (_, path, response) => {
  grant();
  const controller = new AbortController();
  fetchMock.mockImplementation((input, init) =>
    new URL(new Request(input, init).url).pathname === path
      ? Promise.resolve(response())
      : reply(input, init),
  );
  await expect(prepare(controller.signal)).rejects.toMatchObject({ code: "unavailable" });
  expect(audioRequest()).toBeUndefined();
  controller.abort();
});
