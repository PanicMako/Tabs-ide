import { PrimaryConnectionTarget } from "@tabs/client-runtime/connection";
import { EnvironmentId } from "@tabs/contracts";
import { vi } from "vitest";
import { createBrowserVoiceInputPlatform } from "../speech/browserVoiceInput";
import { cancelComposerDictation } from "../speech/composerDictationSession";
import { primaryVoiceConnection } from "../speech/primaryVoiceConnection";
import { appAtomRegistry } from "../state/atomRegistry";
import { clientSettingsAtom, updateClientSettings } from "../state/settings";

export function mockFieldDictation() {
  const previous = appAtomRegistry.get(clientSettingsAtom);
  updateClientSettings((settings) => ({
    ...settings,
    voiceInputEnabled: true,
    voiceTranscriptionProvider: "openai",
  }));

  const environmentId = EnvironmentId.make("voice-fixture");
  const label = "Voice fixture";
  const httpBaseUrl = window.location.origin;
  const socketUrl = "ws://localhost";
  vi.mocked(primaryVoiceConnection).mockResolvedValue({
    environmentId,
    label,
    httpBaseUrl,
    socketUrl,
    httpAuthorization: null,
    target: new PrimaryConnectionTarget({
      environmentId,
      label,
      httpBaseUrl,
      wsBaseUrl: socketUrl,
    }),
  });

  let finish!: (text: string) => void;
  const transcribe = vi.fn(
    () =>
      new Promise<string>((resolve) => {
        finish = resolve;
      }),
  );
  vi.mocked(createBrowserVoiceInputPlatform).mockReturnValue({
    recorder: {
      uri: "blob:field-dictation",
      prepareToRecordAsync: async () => {},
      record: () => {},
      stop: async () => {},
    },
    transcriber: { prepare: async () => ({ locale: "en-US", transcribe }) },
    cancelRecording: () => {},
    deleteRecording: () => {},
  });

  return {
    transcribe,
    finish: (text: string) => finish(text),
    restore: () => {
      cancelComposerDictation();
      finish?.("");
      vi.mocked(primaryVoiceConnection).mockRestore();
      vi.mocked(createBrowserVoiceInputPlatform).mockRestore();
      updateClientSettings(() => previous);
    },
  };
}
