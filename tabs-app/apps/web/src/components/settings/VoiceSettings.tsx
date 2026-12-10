import type { ServerProvider } from "@tabs/contracts";
import { createModelSelection } from "@tabs/shared/model";
import { cloudSpeechLanguages } from "@tabs/shared/speech";
import { getCustomModelOptionsByInstance } from "../../modelSelection";
import { useTextGenerationTargets } from "../../textGenerators";
import { useServerConfig } from "../../state/settings";
import { useRemoteVoiceDestination } from "../../speech/remoteVoiceDestination";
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
import { useT } from "../../i18n/I18nProvider";
import { useAppleSpeechLocales } from "../../speech/appleSpeech";
import { runSpeech } from "../../speech/browserVoiceInput";
import {
  listAudioInputs,
  updateMicrophoneOrder,
  type BrowserMicrophone,
} from "../../speech/browserMicrophones";
import {
  microphoneOrder,
  preferredMicrophoneId,
  rememberMicrophones,
} from "../../speech/microphoneOrder";
import { primaryVoiceConnection } from "../../speech/primaryVoiceConnection";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger } from "../ui/select";
import { Switch } from "../ui/switch";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";
import { SettingsRow, SettingsSection, SettingsSectionHeader } from "./SettingsLayout";
import { MicrophoneTest } from "./MicrophoneTest";
import { MicrophoneOrderList } from "./MicrophoneOrderList";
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
  const t = useT();
  const settings = useSettings();
  const { updateSettings } = useUpdateSettings();
  const catalog = useSpeechCatalog();
  const remoteDestination = useRemoteVoiceDestination();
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
      const devices = await listAudioInputs();
      updateMicrophoneOrder((order) => rememberMicrophones(order, devices));
      setMicrophones(devices);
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

  const order = microphoneOrder(settings);
  const microphoneId = preferredMicrophoneId(order, microphones);
  const status = catalog.status;
  const usesAppleSpeech = remoteDestination === null && settings.voiceAppleSpeechEnabled;
  const appleLocales = useAppleSpeechLocales();
  const usesOpenAi =
    (remoteDestination?.model.provider ?? settings.voiceTranscriptionProvider) === "openai" &&
    !usesAppleSpeech;
  const usesPrimaryLocal =
    remoteDestination === null &&
    !usesAppleSpeech &&
    settings.voiceTranscriptionProvider === "local";
  const voiceLanguages = usesAppleSpeech
    ? appleLocales.map((locale) => locale.replaceAll("_", "-"))
    : usesPrimaryLocal && status?.supported && status.languages?.length
      ? status.languages
      : cloudSpeechLanguages.languages;
  const languageNames = new Intl.DisplayNames([settings.language], {
    type: "language",
    fallback: "code",
  });
  const languageChoices = [...new Set([settings.speechLanguage, ...voiceLanguages])]
    .filter((code) => code !== "auto" && code.length >= 2 && code.length <= 16)
    .map((code) => {
      let label = code;
      try {
        label = languageNames.of(code) ?? code;
      } catch {
        // A manually saved language identifier can outlive a model's catalog.
      }
      return { code, label };
    })
    .sort((left, right) => left.label.localeCompare(right.label, settings.language));
  const chosenLanguage =
    languageChoices.find(({ code }) => code === settings.speechLanguage)?.label ?? t("Automatic");
  const canStream =
    usesPrimaryLocal && status?.supported === true && status.supportsStreaming === true;

  return (
    <div className="flex flex-col gap-7">
      <SettingsSectionHeader
        title="Voice input"
        description="Dictate into the composer using the transcription destination you choose."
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
          searchId="composer-microphone"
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
          description="Voice input uses the first connected microphone in this list."
          control={
            <Button variant="outline" size="sm" onClick={() => void refreshMicrophones()}>
              Refresh microphones
            </Button>
          }
        >
          <MicrophoneOrderList order={order} devices={microphones} />
        </SettingsRow>
        <SettingsRow
          searchId="microphone-test"
          title="Test your microphone"
          description="Records five seconds and plays them back. Nothing leaves this device."
          control={
            <MicrophoneTest
              key={microphoneId}
              microphoneId={microphoneId}
              onMicrophoneAccess={() => void refreshMicrophones()}
            />
          }
        />
        <SettingsRow
          searchId="dictation-language"
          title={t("Dictation language")}
          description={t(
            usesAppleSpeech
              ? "Automatic uses your Mac’s language. Apple Speech downloads languages on first use."
              : "Choose the language you speak or let your transcription model detect it.",
          )}
          control={
            <Select
              value={settings.speechLanguage}
              onValueChange={(speechLanguage) => {
                if (speechLanguage) void updateSettings({ speechLanguage });
              }}
            >
              <SelectTrigger size="sm" aria-label={t("Dictation language")} className="min-w-36">
                {chosenLanguage}
              </SelectTrigger>
              <SelectPopup align="end">
                <SelectItem value="auto">{t("Automatic")}</SelectItem>
                {languageChoices.map(({ code, label }) => (
                  <SelectItem key={code} value={code}>
                    {label}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          }
        />
        {usesPrimaryLocal && status?.supported && status.supportsTranslation ? (
          <SettingsRow
            title={t("Translate to English")}
            description={t("Speak in another language and get English text.")}
            control={
              <Switch
                aria-label={t("Translate to English")}
                checked={settings.speechTranslateToEnglish}
                onCheckedChange={(speechTranslateToEnglish) =>
                  void updateSettings({ speechTranslateToEnglish })
                }
              />
            }
          />
        ) : null}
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
        {settings.speechCleanupEnabled ? (
          <SettingsRow
            title="Cleanup instructions"
            description="Choose the instructions your writing model uses to clean up the transcript."
            control={
              <Select
                value={settings.speechPostProcessingPrompt.mode}
                onValueChange={(mode) => {
                  if (mode === "default" || mode === "custom") {
                    void updateSettings({
                      speechPostProcessingPrompt: { ...settings.speechPostProcessingPrompt, mode },
                    });
                  }
                }}
              >
                <SelectTrigger size="sm" aria-label="Cleanup instructions" className="min-w-36">
                  {settings.speechPostProcessingPrompt.mode === "custom" ? "Custom" : "Default"}
                </SelectTrigger>
                <SelectPopup align="end">
                  <SelectItem value="default">Default</SelectItem>
                  <SelectItem value="custom">Custom</SelectItem>
                </SelectPopup>
              </Select>
            }
          >
            {settings.speechPostProcessingPrompt.mode === "custom" ? (
              <Textarea
                className="mt-3"
                aria-label="Custom cleanup instructions"
                maxLength={10_000}
                value={settings.speechPostProcessingPrompt.customInstructions}
                onChange={(event) =>
                  void updateSettings({
                    speechPostProcessingPrompt: {
                      mode: "custom",
                      customInstructions: event.currentTarget.value,
                    },
                  })
                }
              />
            ) : null}
          </SettingsRow>
        ) : null}
        {settings.speechCleanupEnabled ? (
          <SettingsRow
            title="Correction cue"
            description="Say this phrase to correct a mistake, such as “scratch that”."
            control={
              <Input
                key={settings.speechCorrectionWord}
                aria-label="Correction cue"
                defaultValue={settings.speechCorrectionWord}
                maxLength={50}
                onBlur={(event) => {
                  const speechCorrectionWord = event.currentTarget.value.trim();
                  if (speechCorrectionWord !== settings.speechCorrectionWord) {
                    void updateSettings({ speechCorrectionWord });
                  }
                }}
              />
            }
          />
        ) : null}
        <SettingsRow
          title="Remove filler words"
          description={
            usesAppleSpeech
              ? "Apple Speech returns its own transcript."
              : "Drops um, uh and similar from transcripts."
          }
          control={
            <Switch
              aria-label="Remove filler words"
              disabled={usesAppleSpeech}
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
            remoteDestination
              ? "Connected environments transcribe the recording after you stop."
              : usesAppleSpeech
                ? "Apple Speech transcribes the recording after you stop."
                : canStream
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
          description={
            usesAppleSpeech
              ? "Apple Speech handles silence itself."
              : usesOpenAi
                ? "OpenAI handles silence itself."
                : "Trims pauses before transcribing, which is faster on long recordings."
          }
          control={
            <Switch
              aria-label="Skip silence"
              disabled={usesAppleSpeech || usesOpenAi}
              checked={settings.speechSilenceFiltering}
              onCheckedChange={(checked) =>
                void updateSettings({ speechSilenceFiltering: checked })
              }
            />
          }
        />
        <SettingsRow
          searchId="custom-voice-words"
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
      <SettingsSection
        title="Speech model"
        description={remoteDestination ? "Models on this window’s environment." : ""}
      >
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
