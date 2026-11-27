import type { ServerProvider } from "@tabs/contracts";
import { createModelSelection } from "@tabs/shared/model";
import { getCustomModelOptionsByInstance } from "../../modelSelection";
import { useTextGenerationTargets } from "../../textGenerators";
import { useServerConfig } from "../../state/settings";
import { SettingsProviderModelPicker } from "../chat/SettingsProviderModelPicker";
import {
  downloadEnvironmentSpeechModel,
  getEnvironmentSpeechModels,
  getEnvironmentSpeechStatus,
  removeEnvironmentSpeechModel,
  selectEnvironmentSpeechModel,
  updateEnvironmentSpeechModelUnloadTimeout,
} from "@tabs/client-runtime/voice-input";
import type {
  EnvironmentSpeechFoundModel,
  EnvironmentSpeechModel,
  EnvironmentSpeechStatus,
  SpeechModelUnloadTimeout,
  VoiceShortcutMode,
} from "@tabs/contracts";
import { ArrowLeftIcon } from "lucide-react";
import { useCallback, useEffect, useState } from "react";

import { useSettings, useUpdateSettings } from "../../hooks/useSettings";
import { runSpeech } from "../../speech/browserVoiceInput";
import { listBrowserMicrophones, type BrowserMicrophone } from "../../speech/browserMicrophones";
import { primaryVoiceConnection } from "../../speech/primaryVoiceConnection";
import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger } from "../ui/select";
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toast";
import { SettingsRow, SettingsSection, SettingsSectionHeader } from "./SettingsLayout";
import { MicrophoneTest } from "./MicrophoneTest";
import { SpeechModelPicker } from "./SpeechModelPicker";
import { CustomWordsField } from "./CustomWordsField";
import { FoundOnThisMac } from "./FoundOnThisMac";
import { VoiceTranscriptionSettings } from "./VoiceTranscriptionSettings";

const SHORTCUT_MODES: ReadonlyArray<{ value: VoiceShortcutMode; label: string }> = [
  { value: "auto", label: "Tap or hold" },
  { value: "hold", label: "Hold to talk" },
  { value: "toggle", label: "Tap to toggle" },
];

const EMPTY_PROVIDERS: ReadonlyArray<ServerProvider> = [];

const UNLOAD_TIMEOUTS: ReadonlyArray<{ value: SpeechModelUnloadTimeout; label: string }> = [
  { value: "immediately", label: "Right away" },
  { value: "min_2", label: "After 2 min" },
  { value: "min_5", label: "After 5 min" },
  { value: "min_10", label: "After 10 min" },
  { value: "min_15", label: "After 15 min" },
  { value: "hour_1", label: "After 1 hour" },
  { value: "never", label: "Never" },
];

function useSpeechCatalog() {
  const [status, setStatus] = useState<EnvironmentSpeechStatus | null>(null);
  const [models, setModels] = useState<ReadonlyArray<EnvironmentSpeechModel>>([]);
  const [foundElsewhere, setFoundElsewhere] = useState<ReadonlyArray<EnvironmentSpeechFoundModel>>(
    [],
  );
  const [busyModelId, setBusyModelId] = useState<string | null>(null);
  const refresh = useCallback(async () => {
    const prepared = await primaryVoiceConnection();
    const [nextStatus, catalog] = await Promise.all([
      runSpeech(getEnvironmentSpeechStatus(prepared)),
      runSpeech(getEnvironmentSpeechModels(prepared)),
    ]);
    setStatus(nextStatus);
    setModels(catalog.models);
    setFoundElsewhere(catalog.foundElsewhere ?? []);
  }, []);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads the environment's speech status and model catalog when the page opens
  useEffect(() => {
    void refresh().catch(() => undefined);
  }, [refresh]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- polls the catalog only while a model is downloading so progress stays current
  useEffect(() => {
    if (!models.some((model) => model.state === "downloading")) return;
    const timer = window.setInterval(() => void refresh().catch(() => undefined), 1_000);
    return () => window.clearInterval(timer);
  }, [models, refresh]);

  const run = useCallback(
    async (modelId: string, action: "download" | "select" | "remove") => {
      setBusyModelId(modelId);
      try {
        const prepared = await primaryVoiceConnection();
        const request =
          action === "download"
            ? downloadEnvironmentSpeechModel(prepared, modelId)
            : action === "select"
              ? selectEnvironmentSpeechModel(prepared, modelId)
              : removeEnvironmentSpeechModel(prepared, modelId);
        // Downloads block until finished, so refresh alongside to show progress.
        const pending = runSpeech(request);
        if (action === "download") void refresh().catch(() => undefined);
        await pending;
        await refresh();
      } catch (error) {
        toastManager.add({
          type: "error",
          title: "Voice model",
          description: error instanceof Error ? error.message : String(error),
        });
      } finally {
        setBusyModelId(null);
      }
    },
    [refresh],
  );

  return { status, models, foundElsewhere, busyModelId, run, refresh };
}

export default function VoiceSettings({ onBack }: { onBack?: () => void } = {}) {
  const settings = useSettings();
  const { updateSettings } = useUpdateSettings();
  const catalog = useSpeechCatalog();
  const serverProviders = useServerConfig()?.providers ?? EMPTY_PROVIDERS;
  const cleanupSelection =
    settings.speechPostProcessingModelSelection ?? settings.textGenerationModelSelection;
  const targets = useTextGenerationTargets({
    settings,
    providers: serverProviders,
    selections: [cleanupSelection],
  });
  const modelOptionsByInstance = getCustomModelOptionsByInstance(
    settings,
    targets.providers,
    cleanupSelection?.instanceId ?? null,
    cleanupSelection?.model ?? null,
  );
  const [microphones, setMicrophones] = useState<ReadonlyArray<BrowserMicrophone>>([]);
  const refreshMicrophones = useCallback(async () => {
    if (!navigator.mediaDevices?.enumerateDevices) return;
    try {
      setMicrophones(await listBrowserMicrophones());
    } catch {
      setMicrophones([]);
    }
  }, []);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- refreshes device labels when the settings page opens
  useEffect(() => {
    void refreshMicrophones();
    const mediaDevices = navigator.mediaDevices;
    if (!mediaDevices?.addEventListener) return;
    const onChange = () => void refreshMicrophones();
    mediaDevices.addEventListener("devicechange", onChange);
    return () => mediaDevices.removeEventListener("devicechange", onChange);
  }, [refreshMicrophones]);

  const preferredMicrophone = settings.voiceMicrophones[0];
  const microphoneValue =
    preferredMicrophone?.kind === "device" ? preferredMicrophone.deviceId : "default";
  const status = catalog.status;
  const canStream =
    settings.voiceTranscriptionProvider === "local" &&
    status?.supported === true &&
    status.supportsStreaming === true;

  return (
    <div className="flex flex-col gap-7">
      <SettingsSectionHeader
        title="Voice input"
        description="Dictate into the composer. Speech is transcribed on this device unless you choose a cloud provider below."
        preTitle={
          onBack ? (
            <Button
              variant="outline"
              size="icon-sm"
              onClick={onBack}
              aria-label="Back to Labs"
              className="size-8 shrink-0 rounded-full"
            >
              <ArrowLeftIcon className="size-4" aria-hidden="true" />
            </Button>
          ) : undefined
        }
      />
      <VoiceTranscriptionSettings />
      <SettingsSection title="Dictation">
        <SettingsRow
          title="Microphone in the composer"
          description="Shows a microphone next to Attach images. The shortcut also starts dictation."
          control={
            <Switch
              aria-label="Voice input"
              checked={settings.voiceInputEnabled}
              onCheckedChange={(checked) => void updateSettings({ voiceInputEnabled: checked })}
            />
          }
        />
        <SettingsRow
          title="Shortcut"
          description="How the dictation shortcut behaves."
          control={
            <Select
              value={settings.voiceShortcutMode}
              onValueChange={(value) => {
                if (value) void updateSettings({ voiceShortcutMode: value as VoiceShortcutMode });
              }}
            >
              <SelectTrigger size="sm" aria-label="Shortcut mode" className="min-w-36">
                {SHORTCUT_MODES.find((mode) => mode.value === settings.voiceShortcutMode)?.label}
              </SelectTrigger>
              <SelectPopup align="end">
                {SHORTCUT_MODES.map((mode) => (
                  <SelectItem key={mode.value} value={mode.value}>
                    {mode.label}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          }
        />
        <SettingsRow
          title="Microphone"
          description="Labels appear after you allow microphone access once."
          control={
            <div className="flex items-center gap-2">
              <Button variant="outline" size="sm" onClick={() => void refreshMicrophones()}>
                Refresh
              </Button>
              <Select
                value={microphoneValue}
                onValueChange={(value) => {
                  if (!value) return;
                  const device = microphones.find((entry) => entry.deviceId === value);
                  void updateSettings({
                    voiceMicrophones:
                      value === "default" || !device
                        ? [{ kind: "default" }]
                        : [
                            { kind: "device", deviceId: device.deviceId, label: device.label },
                            { kind: "default" },
                          ],
                  });
                }}
              >
                <SelectTrigger size="sm" aria-label="Microphone" className="min-w-44 max-w-64">
                  <span className="min-w-0 truncate">
                    {microphoneValue === "default"
                      ? "System default"
                      : (microphones.find((entry) => entry.deviceId === microphoneValue)?.label ??
                        (preferredMicrophone?.kind === "device" ? preferredMicrophone.label : "") ??
                        "Saved microphone")}
                  </span>
                </SelectTrigger>
                <SelectPopup align="end">
                  <SelectItem value="default">System default</SelectItem>
                  {microphones
                    .filter((entry) => entry.deviceId && entry.deviceId !== "default")
                    .map((entry) => (
                      <SelectItem key={entry.deviceId} value={entry.deviceId}>
                        {entry.label}
                      </SelectItem>
                    ))}
                </SelectPopup>
              </Select>
            </div>
          }
        />
        <SettingsRow
          title="Test your microphone"
          description="Records five seconds and plays them back. Nothing leaves this device."
          control={
            <MicrophoneTest
              microphoneId={microphoneValue}
              onMicrophoneAccess={() => void refreshMicrophones()}
            />
          }
        />
        <SettingsRow
          title="Clean up with AI"
          description="Your writing model fixes punctuation and recognition errors using the nearby draft. Sends the transcript and surrounding text to that model."
          control={
            <Switch
              aria-label="Clean up with AI"
              checked={settings.speechCleanupEnabled}
              onCheckedChange={(checked) => void updateSettings({ speechCleanupEnabled: checked })}
            />
          }
        />
        <SettingsRow
          title="Cleanup model"
          description="Use a faster or cheaper model for transcript cleanup. By default, cleanup uses your writing model."
          control={
            <div className="flex items-center gap-2">
              {settings.speechPostProcessingModelSelection && cleanupSelection ? (
                <SettingsProviderModelPicker
                  activeInstanceId={cleanupSelection.instanceId}
                  model={cleanupSelection.model}
                  instanceEntries={targets.entries}
                  modelOptionsByInstance={modelOptionsByInstance}
                  triggerVariant="outline"
                  triggerAriaLabel="Cleanup model"
                  onInstanceModelChange={(instanceId, model) =>
                    void updateSettings({
                      speechPostProcessingModelSelection: createModelSelection(instanceId, model),
                    })
                  }
                />
              ) : null}
              <Switch
                aria-label="Use a separate cleanup model"
                checked={settings.speechPostProcessingModelSelection !== null}
                disabled={settings.textGenerationModelSelection === null}
                onCheckedChange={(checked) =>
                  void updateSettings({
                    speechPostProcessingModelSelection: checked
                      ? settings.textGenerationModelSelection
                      : null,
                  })
                }
              />
            </div>
          }
        />
        <SettingsRow
          title="Remove filler words"
          description="Drops um, uh and similar from transcripts."
          control={
            <Switch
              aria-label="Remove filler words"
              checked={settings.speechRemoveFillerWords}
              onCheckedChange={(checked) =>
                void updateSettings({ speechRemoveFillerWords: checked })
              }
            />
          }
        />
        <SettingsRow
          title="Streaming transcription"
          description={
            canStream
              ? "Transcribe while recording, or turn this off to transcribe after stopping."
              : "Available for local transcription models that support live results."
          }
          control={
            <Switch
              aria-label="Streaming transcription"
              disabled={!canStream}
              checked={settings.speechStreaming}
              onCheckedChange={(checked) => void updateSettings({ speechStreaming: checked })}
            />
          }
        />
        <SettingsRow
          title="Skip silence"
          description="Trims pauses before transcribing, which is faster on long recordings."
          control={
            <Switch
              aria-label="Skip silence"
              checked={settings.speechSilenceFiltering}
              onCheckedChange={(checked) =>
                void updateSettings({ speechSilenceFiltering: checked })
              }
            />
          }
        />
        <SettingsRow
          title="Custom words"
          description="Names and terms dictation should spell right. Press Enter after each one."
        >
          <div className="px-3 pb-3">
            <CustomWordsField
              words={settings.speechCustomWords.map((entry) => entry.term)}
              onChange={(words) =>
                void updateSettings({
                  // Keep the aliases a term already has; new terms start without any.
                  speechCustomWords: words.map((term) => ({
                    term,
                    aliases:
                      settings.speechCustomWords.find((entry) => entry.term === term)?.aliases ??
                      [],
                  })),
                })
              }
            />
          </div>
        </SettingsRow>
      </SettingsSection>
      <SettingsSection title="Speech model">
        {status && !status.supported ? (
          <SettingsRow title="Not available" description={status.reason} />
        ) : (
          <>
            <FoundOnThisMac
              found={catalog.foundElsewhere}
              models={catalog.models}
              busyModelId={catalog.busyModelId}
              onAction={(modelId, action) => void catalog.run(modelId, action)}
            />
            <SpeechModelPicker
              models={catalog.models}
              language={settings.speechLanguage}
              busyModelId={catalog.busyModelId}
              onAction={(modelId, action) => void catalog.run(modelId, action)}
            />
            {status?.supported && (
              <SettingsRow
                title="Free memory"
                description="Unload the model when dictation has been idle for a while."
                control={
                  <Select
                    value={status.modelUnloadTimeout}
                    onValueChange={(value) => {
                      if (!value) return;
                      void primaryVoiceConnection()
                        .then((prepared) =>
                          runSpeech(
                            updateEnvironmentSpeechModelUnloadTimeout(
                              prepared,
                              value as SpeechModelUnloadTimeout,
                            ),
                          ),
                        )
                        .then(() => catalog.refresh())
                        .catch(() => undefined);
                    }}
                  >
                    <SelectTrigger size="sm" aria-label="Unload model" className="min-w-32">
                      {UNLOAD_TIMEOUTS.find((entry) => entry.value === status.modelUnloadTimeout)
                        ?.label ?? "After 15 min"}
                    </SelectTrigger>
                    <SelectPopup align="end">
                      {UNLOAD_TIMEOUTS.map((entry) => (
                        <SelectItem key={entry.value} value={entry.value}>
                          {entry.label}
                        </SelectItem>
                      ))}
                    </SelectPopup>
                  </Select>
                }
              />
            )}
          </>
        )}
      </SettingsSection>
    </div>
  );
}
