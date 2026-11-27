import {
  getCloudSpeechKeys,
  getCloudSpeechModels,
  setCloudSpeechKey,
} from "@tabs/client-runtime/voice-input";
import { builtInSecretProviderDefinitions } from "@tabs/shared/secretProviders/registry";
import { cloudSpeechDisclosure } from "@tabs/shared/speech";
import {
  CloudSpeechApiKey,
  CLOUD_SPEECH_LABELS,
  isSecretReference,
  type SecretProviderId,
  SecretReference,
  type CloudSpeechKeys,
  type CloudSpeechModel,
  type CloudSpeechModelId,
  type CloudSpeechProvider,
} from "@tabs/contracts";
import * as Schema from "effect/Schema";
import { useCallback, useEffect, useId, useState } from "react";

import { useConfirm } from "../../hooks/useConfirm";
import { useSettings, useUpdateSettings } from "../../hooks/useSettings";
import { runSpeech } from "../../speech/browserVoiceInput";
import { primaryVoiceConnection } from "../../speech/primaryVoiceConnection";
import { useServerSettings } from "../../state/settings";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Select, SelectItem, SelectPopup, SelectTrigger } from "../ui/select";
import { SettingsRow, SettingsSection } from "./SettingsLayout";

type Destination = "local" | CloudSpeechProvider;

const PROVIDERS: ReadonlyArray<CloudSpeechProvider> = ["openai", "xai", "openrouter"];
const isApiKey = Schema.is(CloudSpeechApiKey);
const isReference = Schema.is(SecretReference);

function CloudSpeechCredentialDialog({
  provider,
  configured,
  onSaved,
  onClose,
}: {
  provider: CloudSpeechProvider;
  configured: boolean;
  onSaved: (configured: boolean) => void;
  onClose: () => void;
}) {
  const { cloudSpeechCredentials, secretProviders } = useServerSettings();
  const existing = cloudSpeechCredentials?.[provider];
  const savedReference = isSecretReference(existing) ? existing : null;
  const [sourceId, setSourceId] = useState<SecretProviderId | null>(
    savedReference?.provider ?? null,
  );
  const [draft, setDraft] = useState(savedReference?.reference ?? "");
  const [removing, setRemoving] = useState(false);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const fieldId = useId();
  const formId = useId();
  const label = CLOUD_SPEECH_LABELS[provider];
  const value = draft.trim();
  const sources = Object.entries(secretProviders).filter(([, config]) =>
    builtInSecretProviderDefinitions.find(config.kind),
  );
  const source = sources.find(([id]) => id === sourceId)?.[1];
  const reference = sourceId && { provider: sourceId, reference: value };
  const key =
    sourceId === null
      ? isApiKey(value)
        ? value
        : undefined
      : isReference(reference) &&
          source &&
          builtInSecretProviderDefinitions.find(source.kind)?.isReference(value)
        ? reference
        : undefined;

  const save = async (next: string | SecretReference | null) => {
    if (saving) return;
    setFailed(false);
    setSaving(true);
    try {
      const prepared = await primaryVoiceConnection();
      await runSpeech(setCloudSpeechKey(prepared, provider, next));
      setDraft("");
      onSaved(next !== null);
      onClose();
    } catch {
      setFailed(true);
      setSaving(false);
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !saving) onClose();
      }}
    >
      <DialogPopup showCloseButton={!saving}>
        <DialogHeader>
          <DialogTitle>{removing ? `Remove the ${label} key?` : `${label} API key`}</DialogTitle>
          <DialogDescription>
            {removing
              ? `Anyone using ${label} for transcription through this environment will lose access.`
              : "This credential belongs to the connected environment. Anyone with dictation access to it can use the credential."}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          {!removing && (
            <form
              id={formId}
              className="grid gap-2"
              onSubmit={(event) => {
                event.preventDefault();
                if (key !== undefined) void save(key);
              }}
            >
              {(sources.length > 0 || sourceId !== null) && (
                <Select
                  value={sourceId ?? ""}
                  disabled={saving}
                  onValueChange={(next) => {
                    if (next === null) return;
                    setSourceId(next ? (next as SecretProviderId) : null);
                    setDraft("");
                    setFailed(false);
                  }}
                >
                  <SelectTrigger aria-label="Credential source">
                    {sourceId === null
                      ? "API key"
                      : (source?.label ?? "Unavailable secret provider")}
                  </SelectTrigger>
                  <SelectPopup>
                    <SelectItem value="">API key</SelectItem>
                    {sources.map(([id, config]) => (
                      <SelectItem key={id} value={id}>
                        {config.label}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              )}
              <Label htmlFor={fieldId}>
                {sourceId !== null
                  ? "Secret reference"
                  : configured
                    ? "Replace API key"
                    : "API key"}
              </Label>
              <Input
                id={fieldId}
                type={sourceId === null ? "password" : "text"}
                autoComplete="off"
                spellCheck={false}
                maxLength={4096}
                placeholder={
                  configured ? "Enter a new key or reference" : "Enter an API key or reference"
                }
                aria-describedby={`${fieldId}-help`}
                value={draft}
                disabled={saving}
                onChange={(event) => setDraft(event.target.value)}
              />
              <p id={`${fieldId}-help`} className="text-sm text-muted-foreground">
                {sourceId !== null
                  ? "Enter an op:// reference from the selected 1Password account."
                  : "The environment stores the key in its secret store."}
              </p>
            </form>
          )}
          {failed && (
            <p role="alert" className="text-sm text-destructive">
              Could not save this change. Check your connection and environment access.
            </p>
          )}
        </DialogPanel>
        <DialogFooter>
          {configured && !removing && (
            <Button
              type="button"
              variant="ghost"
              className="sm:mr-auto"
              disabled={saving}
              onClick={() => {
                setFailed(false);
                setRemoving(true);
              }}
            >
              Remove key…
            </Button>
          )}
          <Button type="button" variant="outline" disabled={saving} onClick={onClose}>
            Cancel
          </Button>
          {removing ? (
            <Button
              type="button"
              variant="destructive"
              disabled={saving}
              onClick={() => void save(null)}
            >
              Remove key
            </Button>
          ) : (
            <Button type="submit" form={formId} disabled={saving || key === undefined}>
              Save key
            </Button>
          )}
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

/** Where dictated audio is transcribed: the on-device model or an explicitly chosen provider. */
export function VoiceTranscriptionSettings() {
  const destination = useSettings((settings) => settings.voiceTranscriptionProvider);
  const cloudModel = useSettings((settings) => settings.voiceCloudModel);
  const { updateSettings } = useUpdateSettings();
  const { confirm, confirmDialog } = useConfirm();
  const [keys, setKeys] = useState<CloudSpeechKeys | null>(null);
  const [keysFailed, setKeysFailed] = useState(false);
  const [editing, setEditing] = useState<CloudSpeechProvider | null>(null);
  const [models, setModels] = useState<ReadonlyArray<CloudSpeechModel> | null>(null);

  const refreshKeys = useCallback(async () => {
    setKeysFailed(false);
    try {
      const prepared = await primaryVoiceConnection();
      setKeys(await runSpeech(getCloudSpeechKeys(prepared)));
    } catch {
      setKeysFailed(true);
    }
  }, []);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- read credential presence from the connected environment
  useEffect(() => {
    void refreshKeys();
  }, [refreshKeys]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads OpenRouter's public model catalog once OpenRouter is chosen
  useEffect(() => {
    if (destination !== "openrouter" || models !== null) return;
    let disposed = false;
    void primaryVoiceConnection()
      .then((prepared) => runSpeech(getCloudSpeechModels(prepared)))
      .then((result) => {
        if (!disposed) setModels(result.models);
      })
      .catch(() => {
        if (!disposed) setModels([]);
      });
    return () => {
      disposed = true;
    };
  }, [destination, models]);

  const chooseDestination = async (next: Destination) => {
    if (next === destination) return;
    if (
      next !== "local" &&
      !(await confirm(cloudSpeechDisclosure(next, "The connected environment")))
    )
      return;
    await updateSettings({ voiceTranscriptionProvider: next });
  };

  const cloud = destination === "local" ? null : destination;

  return (
    <>
      <SettingsSection title="Transcription">
        <SettingsRow
          title="Transcribe with"
          description={
            cloud
              ? `The connected environment sends recordings to ${CLOUD_SPEECH_LABELS[cloud]} after you stop.`
              : "Speech is transcribed by the environment's local model."
          }
          control={
            <Select
              value={destination}
              onValueChange={(value) => {
                if (value) void chooseDestination(value as Destination);
              }}
            >
              <SelectTrigger size="sm" aria-label="Transcribe with" className="min-w-44">
                {cloud ? CLOUD_SPEECH_LABELS[cloud] : "On this device"}
              </SelectTrigger>
              <SelectPopup align="end">
                <SelectItem value="local">On this device</SelectItem>
                {PROVIDERS.map((provider) => (
                  <SelectItem
                    key={provider}
                    value={provider}
                    disabled={keys !== null && keys[provider] === undefined}
                  >
                    {CLOUD_SPEECH_LABELS[provider]}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          }
        />
        {cloud === "openrouter" && (
          <SettingsRow
            title="Model"
            description="OpenRouter has no default transcription model. Only zero-retention models are listed."
            control={
              <Select
                value={cloudModel ?? ""}
                onValueChange={(value) => {
                  if (value) void updateSettings({ voiceCloudModel: value as CloudSpeechModelId });
                }}
              >
                <SelectTrigger
                  size="sm"
                  aria-label="OpenRouter model"
                  className="min-w-52 max-w-72"
                >
                  {models === null
                    ? "Loading…"
                    : (models.find((model) => model.id === cloudModel)?.name ??
                      (models.length === 0 ? "No models available" : "Choose a model"))}
                </SelectTrigger>
                <SelectPopup align="end">
                  {(models ?? []).map((model) => (
                    <SelectItem key={model.id} value={model.id}>
                      {model.name}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            }
          />
        )}
      </SettingsSection>
      <SettingsSection title="Cloud transcription credentials">
        {keysFailed ? (
          <SettingsRow
            title="Could not load cloud credentials"
            description="Check the connection or update the environment if it does not support cloud transcription."
            control={
              <Button size="sm" variant="outline" onClick={() => void refreshKeys()}>
                Retry
              </Button>
            }
          />
        ) : keys === null ? (
          <p role="status" className="px-3 py-2 text-sm text-muted-foreground">
            Checking the connected environment for credentials…
          </p>
        ) : (
          PROVIDERS.map((provider) => {
            const configured = keys[provider];
            return (
              <SettingsRow
                key={provider}
                title={CLOUD_SPEECH_LABELS[provider]}
                description={
                  configured === undefined
                    ? "Update the connected environment to use this provider."
                    : configured
                      ? "API key configured"
                      : "API key required"
                }
                control={
                  configured !== undefined && (
                    <Button
                      size="sm"
                      variant="outline"
                      aria-label={`${configured ? "Manage" : "Add"} ${CLOUD_SPEECH_LABELS[provider]} API key`}
                      onClick={() => setEditing(provider)}
                    >
                      {configured ? "Manage key" : "Add key"}
                    </Button>
                  )
                }
              />
            );
          })
        )}
      </SettingsSection>
      {editing && (
        <CloudSpeechCredentialDialog
          key={editing}
          provider={editing}
          configured={keys?.[editing] === true}
          onSaved={(configured) =>
            setKeys((previous) => previous && { ...previous, [editing]: configured })
          }
          onClose={() => setEditing(null)}
        />
      )}
      {confirmDialog}
    </>
  );
}
