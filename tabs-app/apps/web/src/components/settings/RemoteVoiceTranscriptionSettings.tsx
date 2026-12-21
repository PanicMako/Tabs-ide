import {
  getCloudSpeechKeys,
  getCloudSpeechModels,
  getEnvironmentSpeechStatus,
  VoiceTranscriptionError,
} from "@tabs/client-runtime/voice-input";
import {
  CloudSpeechModelId,
  CLOUD_SPEECH_LABELS,
  FIXED_CLOUD_SPEECH_MODELS,
  DEFAULT_OPENROUTER_TRANSCRIPTION_MODEL,
  type CloudSpeechKeys,
  type CloudSpeechModel,
  type EnvironmentSpeechStatus,
  type ServerConfig,
} from "@tabs/contracts";
import { cloudSpeechDisclosure } from "@tabs/shared/speech";
import * as Schema from "effect/Schema";
import { useEffect, useState } from "react";

import { runSpeech } from "../../speech/browserVoiceInput";
import { useConfirm } from "../../hooks/useConfirm";
import {
  prepareRemoteVoiceApproval,
  prepareRemoteVoiceConnection,
  requireRemoteVoiceConnection,
  type RemoteVoiceDestination,
  type RemoteVoiceModel,
} from "../../speech/remoteVoiceDestination";
import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger } from "../ui/select";
import { SettingsRow } from "./SettingsLayout";

const PROVIDERS = ["openai", "xai", "openrouter"] as const;
const isCloudModel = Schema.is(CloudSpeechModelId);
const isVoiceError = Schema.is(VoiceTranscriptionError);

type Access = {
  readonly signal: AbortSignal;
  readonly status: EnvironmentSpeechStatus | null;
  readonly keys: CloudSpeechKeys | null;
  readonly models: readonly CloudSpeechModel[];
};

export function RemoteVoiceTranscriptionSettings({
  config,
  active,
}: {
  readonly config: ServerConfig;
  readonly active: RemoteVoiceDestination | null;
}) {
  const { environmentId, label } = config.environment;
  const saved = active?.environmentId === environmentId ? active.model : null;
  const [provider, setProvider] = useState<RemoteVoiceModel["provider"]>(
    saved?.provider ?? "local",
  );
  const [pickedModel, setModelId] = useState(saved?.provider === "openrouter" ? saved.model : "");
  const [access, setAccess] = useState<Access | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { confirm, confirmDialog } = useConfirm();

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- probes the selected environment's authenticated speech endpoints
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    let unsubscribe: (() => void) | undefined;
    setAccess(null);
    setError(null);

    void (async () => {
      const connection = requireRemoteVoiceConnection(environmentId);
      unsubscribe = connection.onDisconnect(() => {
        controller.abort();
        setAccess(null);
        setError("Reconnect to this environment to use it for transcription.");
      });
      const prepared = await prepareRemoteVoiceConnection(environmentId, connection, signal);
      const options = { signal };
      const [status, keys] = await Promise.allSettled([
        runSpeech(getEnvironmentSpeechStatus(prepared), options),
        runSpeech(getCloudSpeechKeys(prepared), options),
      ]);
      const knownKeys = keys.status === "fulfilled" ? keys.value : null;
      const models = knownKeys?.openrouter
        ? await runSpeech(getCloudSpeechModels(prepared), options).then(
            (result) => result.models,
            () => [],
          )
        : [];
      if (!signal.aborted)
        setAccess({
          signal,
          status: status.status === "fulfilled" ? status.value : null,
          keys: knownKeys,
          models,
        });
    })().catch((reason: unknown) => {
      if (!signal.aborted)
        setError(
          isVoiceError(reason)
            ? reason.message
            : "Could not load this environment’s voice settings.",
        );
    });

    return () => {
      controller.abort();
      unsubscribe?.();
    };
  }, [config, environmentId]);

  // A suggested model is never an approval. The exact route is still confirmed below.
  const modelId =
    pickedModel ||
    (access?.models.some((m) => m.id === DEFAULT_OPENROUTER_TRANSCRIPTION_MODEL)
      ? DEFAULT_OPENROUTER_TRANSCRIPTION_MODEL
      : "");
  const status = access?.status;
  const nativeModel = status?.supported && status.state !== "missing-model" ? status : null;
  const model: RemoteVoiceModel | null =
    provider === "local"
      ? nativeModel && { provider, model: nativeModel.modelId }
      : !access?.keys?.[provider]
        ? null
        : provider === "openrouter"
          ? isCloudModel(modelId) && access.models.some(({ id }) => id === modelId)
            ? { provider, model: modelId }
            : null
          : provider === "openai"
            ? { provider, model: FIXED_CLOUD_SPEECH_MODELS.openai }
            : { provider, model: FIXED_CLOUD_SPEECH_MODELS.xai };
  const granted =
    model !== null && model.provider === saved?.provider && model.model === saved.model;
  const approve = async () => {
    if (!access || access.signal.aborted || !model) return;
    const route = `Tabs will send microphone recordings and vocabulary hints to ${label} (${environmentId}) using ${model.model}.`;
    const onward =
      model.provider === "local" ? "" : `\n\n${cloudSpeechDisclosure(model.provider, label)}`;
    try {
      const approveIfCurrent = prepareRemoteVoiceApproval({ environmentId, label, model });
      if (!(await confirm(`${route}${onward}\n\nAllow this destination on this device?`))) return;
      if (access.signal.aborted) return;
      if (!approveIfCurrent()) setError("The audio destination changed. Review it and try again.");
    } catch {
      setError("Could not save your audio permission on this device.");
    }
  };

  return (
    <>
      <SettingsRow
        title="Remote transcription provider"
        description="The connected environment runs its own model or uses its configured cloud credentials."
        control={
          <Select value={provider} onValueChange={(value) => value && setProvider(value)}>
            <SelectTrigger
              size="sm"
              aria-label="Remote transcription provider"
              className="min-w-44"
            >
              {provider === "local" ? "Environment model" : CLOUD_SPEECH_LABELS[provider]}
            </SelectTrigger>
            <SelectPopup align="end">
              <SelectItem value="local">Environment model</SelectItem>
              {PROVIDERS.map((value) => (
                <SelectItem key={value} value={value} disabled={!access?.keys?.[value]}>
                  {CLOUD_SPEECH_LABELS[value]}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        }
      />
      {provider === "openrouter" && (
        <SettingsRow
          title="Remote OpenRouter model"
          description="Choose the exact model to allow on this device."
          control={
            <Select value={modelId} onValueChange={(value) => value && setModelId(value)}>
              <SelectTrigger
                size="sm"
                aria-label="Remote OpenRouter model"
                className="min-w-44 max-w-72"
              >
                {access?.models.find(({ id }) => id === modelId)?.name ?? "Choose a model"}
              </SelectTrigger>
              <SelectPopup align="end">
                {access?.models.map(({ id, name }) => (
                  <SelectItem key={id} value={id}>
                    {name}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          }
        />
      )}
      <SettingsRow
        title="Audio permission"
        description={
          error ??
          (!access
            ? "Checking the connection and transcription access."
            : granted && model
              ? `${model.model} is allowed on this device.`
              : model
                ? `Allow microphone recordings to be sent to ${label} for ${model.model}.`
                : provider === "local"
                  ? "Install and select a speech model on the connected environment to use it here."
                  : "Choose an available model and configure its provider credentials on the connected environment.")
        }
        status={
          <span role="status" className="sr-only">
            {error}
          </span>
        }
        control={
          <Button
            size="sm"
            variant="outline"
            disabled={!model || granted}
            onClick={() => void approve()}
          >
            Allow and use
          </Button>
        }
      />
      {confirmDialog}
    </>
  );
}
