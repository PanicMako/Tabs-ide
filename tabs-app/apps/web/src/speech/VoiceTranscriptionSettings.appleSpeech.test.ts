import { EnvironmentId } from "@tabs/contracts";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  excluded: false,
  settings: {
    voiceTranscriptionProvider: "local" as "local" | "openai" | "xai" | "openrouter",
    voiceAppleSpeechEnabled: false,
    speechLanguage: "auto",
    voiceCloudModel: null as string | null,
  },
  appleSpeechStatus: {
    supported: false,
    available: false,
    reason: "unsupported-platform" as
      | "ready"
      | "unsupported-platform"
      | "unsupported-os-version"
      | "helper-missing"
      | "unavailable",
    platform: "web",
    macosSupported: false,
    helperPresent: false,
    microphonePermission: "unsupported" as
      | "granted"
      | "denied"
      | "restricted"
      | "not-determined"
      | "unsupported"
      | "unknown",
    locales: [] as string[],
  },
  updateSettings: vi.fn(),
  confirm: vi.fn(async () => false),
}));

vi.mock("@effect/atom-react", () => ({
  useAtomValue: () => new Map(),
}));
vi.mock("../connection/environmentApiRegistry", () => ({
  connectedEnvironmentApi: () => undefined,
  remoteEnvironmentConfigsAtom: {},
}));
vi.mock("../connection/manualConnections", () => ({
  invalidateManualConnectionHttpAccess: vi.fn(),
  listManualConnections: vi.fn(async () => []),
  resolveManualPreparedHttpConnection: vi.fn(),
}));
vi.mock("../hooks/useConfirm", () => ({
  useConfirm: () => ({ confirm: state.confirm, confirmDialog: null }),
}));
vi.mock("../hooks/useSettings", () => ({
  useSettings: (selector: (s: typeof state.settings) => unknown) => selector(state.settings),
  useUpdateSettings: () => ({ updateSettings: state.updateSettings }),
}));
vi.mock("../hooks/useGsapSurface", () => ({
  useGsapSurface: () => undefined,
}));
vi.mock("../state/settings", () => ({
  useClientSettings: () => state.settings,
  useServerSettings: () => ({
    cloudSpeechCredentials: {},
    secretProviders: {},
  }),
}));
vi.mock("./browserVoiceInput", () => ({
  runSpeech: vi.fn(),
}));
vi.mock("./primaryVoiceConnection", () => ({
  primaryVoiceConnection: vi.fn(async () => ({
    environmentId: EnvironmentId.make("primary"),
  })),
}));
vi.mock("./remoteVoiceDestination", () => ({
  chooseRemoteVoiceDestination: vi.fn(),
  useRemoteVoiceDestinationState: () => ({ destination: null, excluded: state.excluded }),
}));
vi.mock("./appleSpeech", () => ({
  useAppleSpeechStatus: () => state.appleSpeechStatus,
  requestAppleSpeechMicrophonePermission: vi.fn(async () => true),
  supportsAppleSpeechLocale: (available: readonly string[], locale: string) =>
    available.some(
      (c) => c.toLowerCase().split(/[-_]/)[0] === locale.toLowerCase().split(/[-_]/)[0],
    ),
}));

import { VoiceTranscriptionSettings } from "../components/settings/VoiceTranscriptionSettings";

describe("VoiceTranscriptionSettings Apple Speech integration", () => {
  afterEach(() => {
    state.excluded = false;
    vi.clearAllMocks();
  });

  it("offers a new destination instead of switching to another provider without permission", () => {
    state.excluded = true;
    const html = renderToStaticMarkup(createElement(VoiceTranscriptionSettings));
    expect(html).toContain("Dictation is paused");
    expect(html).toContain("Choose a destination");
    expect(html).not.toContain("Transcribe with");
  });

  it("hides Apple Speech on unsupported non-mac hosts when disabled", () => {
    state.settings = {
      voiceTranscriptionProvider: "local",
      voiceAppleSpeechEnabled: false,
      speechLanguage: "auto",
      voiceCloudModel: null,
    };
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
    const html = renderToStaticMarkup(createElement(VoiceTranscriptionSettings));
    expect(html).toContain("On this device");
    expect(html).not.toContain("Apple Speech");
  });

  it("renders Apple Speech permission button and unsupported-language warning when enabled", () => {
    state.settings = {
      voiceTranscriptionProvider: "openai",
      voiceAppleSpeechEnabled: true,
      speechLanguage: "xx",
      voiceCloudModel: null,
    };
    state.appleSpeechStatus = {
      supported: true,
      available: true,
      reason: "ready",
      platform: "darwin",
      macosSupported: true,
      helperPresent: true,
      microphonePermission: "not-determined",
      locales: ["en-US", "fr-FR"],
    };
    const html = renderToStaticMarkup(createElement(VoiceTranscriptionSettings));
    expect(html).toContain("Apple Speech");
    expect(html).toContain("Allow microphone");
    expect(html).toContain("Apple Speech does not support the selected language (xx) on this Mac.");
  });

  it("renders denied microphone guidance clearly when permission is denied", () => {
    state.settings = {
      voiceTranscriptionProvider: "local",
      voiceAppleSpeechEnabled: true,
      speechLanguage: "en",
      voiceCloudModel: null,
    };
    state.appleSpeechStatus = {
      supported: true,
      available: true,
      reason: "ready",
      platform: "darwin",
      macosSupported: true,
      helperPresent: true,
      microphonePermission: "denied",
      locales: ["en-US"],
    };
    const html = renderToStaticMarkup(createElement(VoiceTranscriptionSettings));
    expect(html).toContain("Microphone access is denied");
  });
});
