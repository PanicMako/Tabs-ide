import { useAtomValue } from "@effect/atom-react";
import { RemoteEnvironmentAuthUndeclaredStatusError } from "@tabs/client-runtime/rpc";
import {
  getCloudSpeechCredentialSession,
  getCloudSpeechKeys,
  getCloudSpeechModels,
  setCloudSpeechKey,
} from "@tabs/client-runtime/voice-input";
import { builtInSecretProviderDefinitions } from "@tabs/shared/secretProviders/registry";
import { cloudSpeechDisclosure } from "@tabs/shared/speech";
import {
  AuthAccessWriteScope,
  CloudSpeechApiKey,
  CLOUD_SPEECH_LABELS,
  DEFAULT_OPENROUTER_TRANSCRIPTION_MODEL,
  EnvironmentAuthInvalidError,
  EnvironmentOperationForbiddenError,
  EnvironmentResourceNotFoundError,
  EnvironmentScopeRequiredError,
  isSecretReference,
  type SecretProviderId,
  SecretReference,
  type CloudSpeechKeys,
  type CloudSpeechModel,
  type CloudSpeechModelId,
  type CloudSpeechProvider,
  type EnvironmentId,
  type ServerConfig,
  type ServerSettings,
} from "@tabs/contracts";
import * as Schema from "effect/Schema";
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";

import {
  activeCustomerProfile,
  machineAllowed,
  withMachineAccess,
} from "../../connection/customerProfiles";
import {
  connectedEnvironmentApi,
  remoteEnvironmentConfigsAtom,
} from "../../connection/environmentApiRegistry";
import {
  invalidateManualConnectionHttpAccess,
  listManualConnections,
  type SavedManualConnection,
  resolveManualPreparedHttpConnection,
} from "../../connection/manualConnections";
import { useConfirm } from "../../hooks/useConfirm";
import { useSettings, useUpdateSettings } from "../../hooks/useSettings";
import {
  requestAppleSpeechMicrophonePermission,
  supportsAppleSpeechLocale,
  useAppleSpeechStatus,
} from "../../speech/appleSpeech";
import { runSpeech } from "../../speech/browserVoiceInput";
import { primaryVoiceConnection } from "../../speech/primaryVoiceConnection";
import {
  chooseRemoteVoiceDestination,
  useRemoteVoiceDestinationState,
} from "../../speech/remoteVoiceDestination";
import { useCustomerProfiles } from "../../state/customerProfiles";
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
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { SettingsRow, SettingsSection } from "./SettingsLayout";
import { OpenRouterSignIn } from "./OpenRouterSignIn";
import { RemoteVoiceTranscriptionSettings } from "./RemoteVoiceTranscriptionSettings";

type Destination = "apple-speech" | "local" | CloudSpeechProvider;

const PROVIDERS: ReadonlyArray<CloudSpeechProvider> = ["openai", "xai", "openrouter"];
const isApiKey = Schema.is(CloudSpeechApiKey);
const isReference = Schema.is(SecretReference);

type CredentialMetadata = Pick<ServerSettings, "cloudSpeechCredentials" | "secretProviders">;
type SaveCredential = (
  provider: CloudSpeechProvider,
  key: string | SecretReference | null,
  signal: AbortSignal,
) => Promise<void>;
type CredentialFailure =
  | "disconnected"
  | "relay"
  | "authentication"
  | "permission"
  | "unsupported"
  | "request";
type CredentialAccess = { keys: CloudSpeechKeys; canManage: boolean };

class CredentialAccessError extends Error {
  readonly reason: CredentialFailure;

  constructor(reason: CredentialFailure) {
    super(reason);
    this.reason = reason;
  }
}

function credentialFailure(error: unknown): CredentialFailure {
  if (error instanceof CredentialAccessError) return error.reason;
  if (error instanceof EnvironmentAuthInvalidError) return "authentication";
  if (
    error instanceof EnvironmentScopeRequiredError ||
    error instanceof EnvironmentOperationForbiddenError
  ) {
    return "permission";
  }
  if (error instanceof EnvironmentResourceNotFoundError) return "unsupported";
  if (error instanceof RemoteEnvironmentAuthUndeclaredStatusError) {
    if (error.status === 401) return "authentication";
    if (error.status === 403) return "permission";
    if (error.status === 404 || error.status === 405) return "unsupported";
  }
  return "request";
}

const accessHelp: Record<CredentialFailure, string> = {
  disconnected: "Reconnect to this environment to manage its credentials.",
  relay: "Connect directly or over SSH to manage credentials for this environment.",
  authentication: "Reconnect to this environment to renew your access.",
  permission: "This connection needs dictation access to check cloud credentials.",
  unsupported: "Update this environment to manage cloud transcription credentials.",
  request: "Check the connection and try again.",
};

async function readPrimaryCredentials(signal: AbortSignal): Promise<CredentialAccess> {
  const connection = await primaryVoiceConnection();
  signal.throwIfAborted();
  return { keys: await runSpeech(getCloudSpeechKeys(connection), { signal }), canManage: true };
}

const savePrimaryCredential: SaveCredential = async (provider, key, signal) => {
  const connection = await primaryVoiceConnection();
  signal.throwIfAborted();
  await runSpeech(setCloudSpeechKey(connection, provider, key), { signal });
};

function useCredentialAccess(read: (signal: AbortSignal) => Promise<CredentialAccess>) {
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{
    read: typeof read;
    attempt: number;
    access?: CredentialAccess;
    failure?: CredentialFailure;
  } | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- read credential presence from the owning environment
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    void read(signal).then(
      (access) => {
        if (!signal.aborted) setResult({ read, attempt, access });
      },
      (error) => {
        if (!signal.aborted) setResult({ read, attempt, failure: credentialFailure(error) });
      },
    );
    return () => controller.abort();
  }, [read, attempt]);

  const current = result?.read === read && result.attempt === attempt ? result : null;
  return {
    access: current?.access,
    failure: current?.failure,
    retry: () => setAttempt((value) => value + 1),
    onSaved: (provider: CloudSpeechProvider, configured: boolean) => {
      setResult((previous) =>
        previous?.read === read && previous.attempt === attempt && previous.access
          ? {
              ...previous,
              access: {
                ...previous.access,
                keys: { ...previous.access.keys, [provider]: configured },
              },
            }
          : previous,
      );
    },
  };
}

function CloudSpeechCredentialDialog({
  provider,
  configured,
  ownerLabel,
  ownerId,
  metadata,
  saveCredential,
  onSaved,
  onClose,
}: {
  provider: CloudSpeechProvider;
  configured: boolean;
  ownerLabel: string;
  ownerId: EnvironmentId | undefined;
  metadata: CredentialMetadata;
  saveCredential: SaveCredential;
  onSaved: (provider: CloudSpeechProvider, configured: boolean) => void;
  onClose: () => void;
}) {
  const { cloudSpeechCredentials, secretProviders } = metadata;
  const existing = cloudSpeechCredentials?.[provider];
  const savedReference = isSecretReference(existing) ? existing : null;
  const [sourceId, setSourceId] = useState<SecretProviderId | null>(
    savedReference?.provider ?? null,
  );
  const [draft, setDraft] = useState(savedReference?.reference ?? "");
  const [removing, setRemoving] = useState(false);
  const [signingIn, setSigningIn] = useState(false);
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<CredentialFailure | null>(null);
  const saveRequest = useRef<AbortController | null>(null);
  useLayoutEffect(() => () => saveRequest.current?.abort(), []);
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
    if (saveRequest.current) return;
    const controller = new AbortController();
    saveRequest.current = controller;
    const { signal } = controller;
    setFailure(null);
    setSaving(true);
    try {
      await saveCredential(provider, next, signal);
      if (signal.aborted) return;
      onSaved(provider, next !== null);
      onClose();
    } catch (error) {
      if (!signal.aborted) {
        setFailure(credentialFailure(error));
        setSaving(false);
      }
    } finally {
      saveRequest.current = null;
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
              ? `Anyone using ${label} for transcription through ${ownerLabel} will lose access.`
              : `Anyone with dictation access to ${ownerLabel} can use this credential.`}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          {!removing && provider === "openrouter" && sourceId === null && (
            <OpenRouterSignIn
              owner={ownerId}
              configured={configured}
              disabled={saving}
              onActive={setSigningIn}
              onSaving={setSaving}
              onSaved={() => {
                onSaved("openrouter", true);
                onClose();
              }}
            />
          )}
          {!removing && !signingIn && (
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
                    setFailure(null);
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
          {failure && (
            <p role="alert" className="text-sm text-destructive">
              {failure === "permission"
                ? "You need permission to manage access on this environment to change credentials."
                : `Could not save this change. ${accessHelp[failure]}`}
            </p>
          )}
        </DialogPanel>
        <DialogFooter>
          {configured && !removing && !signingIn && (
            <Button
              type="button"
              variant="ghost"
              className="sm:mr-auto"
              disabled={saving}
              onClick={() => {
                setFailure(null);
                setRemoving(true);
              }}
            >
              Remove key…
            </Button>
          )}
          <Button type="button" variant="outline" disabled={saving} onClick={onClose}>
            Cancel
          </Button>
          {signingIn ? null : removing ? (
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

function CredentialRows({
  ownerId,
  label,
  metadata,
  credentials,
  saveCredential,
}: {
  label: string;
  ownerId?: EnvironmentId;
  metadata: CredentialMetadata;
  credentials: ReturnType<typeof useCredentialAccess>;
  saveCredential: SaveCredential;
}) {
  const [editing, setEditing] = useState<CloudSpeechProvider | null>(null);
  const { access, failure, retry, onSaved } = credentials;
  if (failure) {
    return (
      <SettingsRow
        title="Could not load cloud credentials"
        description=""
        status={<span role="alert">{accessHelp[failure]}</span>}
        control={
          failure !== "relay" && (
            <Button size="sm" variant="outline" onClick={retry}>
              Retry
            </Button>
          )
        }
      />
    );
  }
  if (!access) {
    return (
      <p role="status" className="px-3 py-2 text-sm text-muted-foreground">
        Checking {label} for credentials…
      </p>
    );
  }
  const { keys, canManage } = access;
  return (
    <>
      {!canManage && (
        <p role="status" className="px-3 py-2 text-sm text-muted-foreground">
          You need permission to manage access on {label} to change credentials.
        </p>
      )}
      {PROVIDERS.map((provider) => {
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
              canManage &&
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
      })}
      {editing && canManage && keys[editing] !== undefined && (
        <CloudSpeechCredentialDialog
          key={editing}
          provider={editing}
          configured={keys[editing]}
          ownerLabel={label}
          ownerId={ownerId}
          metadata={metadata}
          saveCredential={saveCredential}
          onSaved={onSaved}
          onClose={() => setEditing(null)}
        />
      )}
    </>
  );
}

function RemoteCredentialRows({ config }: { config: ServerConfig }) {
  const { environmentId, label } = config.environment;
  const api = connectedEnvironmentApi(environmentId);
  const prepare = useCallback(
    async (signal: AbortSignal) => {
      const checkOwner = () => {
        signal.throwIfAborted();
        if (!api || connectedEnvironmentApi(environmentId) !== api) {
          throw new CredentialAccessError("disconnected");
        }
      };
      checkOwner();
      const connection = await resolveManualPreparedHttpConnection(environmentId);
      checkOwner();
      if (!connection) throw new CredentialAccessError("relay");
      return connection;
    },
    [api, environmentId],
  );

  const request = useCallback(
    async <A,>(signal: AbortSignal, run: (signal: AbortSignal) => Promise<A>) => {
      try {
        return await withMachineAccess(environmentId, (profileSignal) =>
          run(AbortSignal.any([signal, profileSignal])),
        );
      } catch (error) {
        if (!signal.aborted && credentialFailure(error) === "authentication") {
          invalidateManualConnectionHttpAccess(environmentId);
        }
        throw error;
      }
    },
    [environmentId],
  );

  const read = useCallback(
    (signal: AbortSignal) =>
      request(signal, async (signal) => {
        const connection = await prepare(signal);
        signal.throwIfAborted();
        const session = await runSpeech(getCloudSpeechCredentialSession(connection), { signal });
        signal.throwIfAborted();
        if (!session.authenticated) throw new CredentialAccessError("authentication");
        const keys = await runSpeech(getCloudSpeechKeys(connection), { signal });
        // Older sessions omit scopes. The write endpoint still checks permission.
        return { keys, canManage: session.scopes?.includes(AuthAccessWriteScope) ?? true };
      }),
    [prepare, request],
  );
  const credentials = useCredentialAccess(read);

  const save: SaveCredential = (provider, key, signal) =>
    request(signal, async (signal) => {
      const connection = await prepare(signal);
      signal.throwIfAborted();
      await runSpeech(setCloudSpeechKey(connection, provider, key), { signal });
    });

  return (
    <CredentialRows
      ownerId={environmentId}
      label={label}
      credentials={credentials}
      metadata={config.settings}
      saveCredential={save}
    />
  );
}

/** Audio routing and the credential owner are independent choices. */
export function VoiceTranscriptionSettings() {
  const profile = activeCustomerProfile(useCustomerProfiles());
  return <ProfileVoiceSettings key={JSON.stringify([profile.id, profile.machineIds])} />;
}

function ProfileVoiceSettings() {
  const destination = useSettings((settings) => settings.voiceTranscriptionProvider);
  const appleSpeechEnabled = Boolean(useSettings((settings) => settings.voiceAppleSpeechEnabled));
  const speechLanguage = useSettings((settings) => settings.speechLanguage) ?? "auto";
  const cloudModel = useSettings((settings) => settings.voiceCloudModel);
  const { updateSettings } = useUpdateSettings();
  const { confirm, confirmDialog } = useConfirm();
  const primarySettings = useServerSettings();
  const remotes = useAtomValue(remoteEnvironmentConfigsAtom);
  const { destination: activeDestination, excluded } = useRemoteVoiceDestinationState();
  const appleSpeechStatus = useAppleSpeechStatus();
  const [viewingEnvironment, setViewingEnvironment] = useState<string | null>(null);
  const [audioError, setAudioError] = useState<string | null>(null);
  const targetId = viewingEnvironment ?? activeDestination?.environmentId ?? "";
  const needsDestination = excluded && !targetId;
  const credentialOwners = [...remotes.values()].filter(({ environment }) =>
    machineAllowed(environment.environmentId),
  );
  const [connections, setConnections] = useState<readonly SavedManualConnection[]>([]);
  const remoteDestinations = connections.filter(
    ({ environmentId, kind }) =>
      kind !== "relay" && machineAllowed(environmentId) && remotes.has(environmentId),
  );
  const target = remoteDestinations.some(({ environmentId }) => environmentId === targetId)
    ? remotes.get(targetId)
    : undefined;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- filters connected environments through the saved direct and SSH routes
  useEffect(() => {
    let disposed = false;
    void listManualConnections().then(
      (saved) => {
        if (!disposed) setConnections(saved);
      },
      () => {
        if (!disposed) setConnections([]);
      },
    );
    return () => {
      disposed = true;
    };
  }, [remotes]);

  const [owner, setOwner] = useState<{ environmentId: EnvironmentId; label: string } | null>(null);
  const remote = owner ? remotes.get(owner.environmentId) : undefined;
  const primaryCredentials = useCredentialAccess(readPrimaryCredentials);
  const keys = primaryCredentials.access?.keys;
  const [models, setModels] = useState<ReadonlyArray<CloudSpeechModel> | null>(null);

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

  const selectedDestination: Destination = appleSpeechEnabled ? "apple-speech" : destination;
  const showAppleSpeechOption = appleSpeechStatus.supported || appleSpeechEnabled;
  const appleSpeechLabel = appleSpeechStatus.available
    ? "Apple Speech"
    : "Apple Speech (unavailable)";
  const appleSpeechUnsupportedLanguage =
    appleSpeechEnabled &&
    appleSpeechStatus.available &&
    speechLanguage !== "auto" &&
    appleSpeechStatus.locales.length > 0 &&
    !supportsAppleSpeechLocale(appleSpeechStatus.locales, speechLanguage);

  const chooseDestination = async (next: Destination) => {
    if (next === selectedDestination) return;
    if (next === "apple-speech") {
      await updateSettings({ voiceAppleSpeechEnabled: true });
      return;
    }
    if (
      next !== "local" &&
      !(await confirm(
        cloudSpeechDisclosure(next, "The connected environment") +
          (next === "openrouter"
            ? "\n\nThis machine will use " +
              (cloudModel ?? DEFAULT_OPENROUTER_TRANSCRIPTION_MODEL) +
              ". If unavailable, choose another model before recording."
            : ""),
      ))
    )
      return;
    await updateSettings({
      voiceTranscriptionProvider: next,
      ...(next === "openrouter" && !cloudModel
        ? { voiceCloudModel: DEFAULT_OPENROUTER_TRANSCRIPTION_MODEL }
        : {}),
      ...(appleSpeechEnabled ? { voiceAppleSpeechEnabled: false } : {}),
    });
  };

  const cloud = appleSpeechEnabled || destination === "local" ? null : destination;

  return (
    <>
      <SettingsSection title="Transcription">
        {(remoteDestinations.length > 0 || targetId || excluded) && (
          <SettingsRow
            title="Audio destination"
            description={
              excluded
                ? "Dictation is paused because the saved machine is unavailable in this profile. Choose another destination or switch profiles."
                : activeDestination
                  ? `This device allows recordings to ${activeDestination.label} using ${activeDestination.model.model}.`
                  : "Use this window’s environment or allow a connected environment to receive recordings."
            }
            status={
              <span role="status" className="sr-only">
                {audioError}
              </span>
            }
            control={
              <Select
                value={needsDestination ? null : targetId}
                onValueChange={(value) => {
                  if (value === null || (value && !machineAllowed(value))) return;
                  try {
                    if (value === "") chooseRemoteVoiceDestination(null);
                    setViewingEnvironment(value || null);
                    setAudioError(null);
                  } catch {
                    setAudioError("Could not save your audio permission on this device.");
                  }
                }}
              >
                <SelectTrigger
                  size="sm"
                  aria-label="Audio destination"
                  className="min-w-44 max-w-72"
                >
                  <SelectValue>
                    {needsDestination
                      ? "Choose a destination"
                      : (target?.environment.label ??
                        (targetId
                          ? activeDestination?.environmentId === targetId
                            ? activeDestination.label
                            : targetId
                          : "This window’s environment"))}
                  </SelectValue>
                </SelectTrigger>
                <SelectPopup align="end">
                  <SelectItem value="">This window’s environment</SelectItem>
                  {remoteDestinations.map(({ environmentId, label }) => (
                    <SelectItem key={environmentId} value={environmentId}>
                      {label}
                    </SelectItem>
                  ))}
                  {targetId && !target && (
                    <SelectItem value={targetId} disabled>
                      Disconnected environment
                    </SelectItem>
                  )}
                </SelectPopup>
              </Select>
            }
          />
        )}
        {audioError && <p className="px-4 pb-3 text-sm text-muted-foreground">{audioError}</p>}
        {needsDestination ? null : targetId ? (
          target ? (
            <RemoteVoiceTranscriptionSettings
              key={targetId}
              config={target}
              active={activeDestination}
            />
          ) : (
            <p role="status" className="px-4 py-3 text-sm text-muted-foreground">
              Connect to this environment in Workspaces to use it for transcription.
            </p>
          )
        ) : (
          <>
            <SettingsRow
              title="Transcribe with"
              description={
                appleSpeechEnabled
                  ? !appleSpeechStatus.available
                    ? appleSpeechStatus.reason === "unsupported-platform" ||
                      appleSpeechStatus.reason === "unsupported-os-version"
                      ? "Apple Speech requires the Tabs desktop app on macOS 26 or later."
                      : "Apple Speech is not available on this Mac."
                    : appleSpeechStatus.microphonePermission === "denied" ||
                        appleSpeechStatus.microphonePermission === "restricted"
                      ? "Microphone access is denied. Allow Tabs in System Settings → Privacy & Security."
                      : "On-device dictation via Apple Speech. Audio never leaves this Mac."
                  : cloud
                    ? `The connected environment sends recordings to ${CLOUD_SPEECH_LABELS[cloud]} after you stop.`
                    : "Speech is transcribed by the environment's local model."
              }
              status={
                appleSpeechUnsupportedLanguage ? (
                  <span role="alert">
                    Apple Speech does not support the selected language ({speechLanguage}) on this
                    Mac.
                  </span>
                ) : undefined
              }
              control={
                <div className="flex items-center gap-2">
                  {appleSpeechEnabled &&
                    appleSpeechStatus.available &&
                    appleSpeechStatus.microphonePermission === "not-determined" && (
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => void requestAppleSpeechMicrophonePermission()}
                      >
                        Allow microphone
                      </Button>
                    )}
                  <Select
                    value={selectedDestination}
                    onValueChange={(value) => {
                      if (value) void chooseDestination(value as Destination);
                    }}
                  >
                    <SelectTrigger size="sm" aria-label="Transcribe with" className="min-w-44">
                      {appleSpeechEnabled
                        ? appleSpeechLabel
                        : cloud
                          ? CLOUD_SPEECH_LABELS[cloud]
                          : "On this device"}
                    </SelectTrigger>
                    <SelectPopup align="end">
                      {showAppleSpeechOption && (
                        <SelectItem value="apple-speech">{appleSpeechLabel}</SelectItem>
                      )}
                      <SelectItem value="local">On this device</SelectItem>
                      {PROVIDERS.map((provider) => (
                        <SelectItem
                          key={provider}
                          value={provider}
                          disabled={keys !== undefined && keys[provider] === undefined}
                        >
                          {CLOUD_SPEECH_LABELS[provider]}
                        </SelectItem>
                      ))}
                    </SelectPopup>
                  </Select>
                </div>
              }
            />
            {cloud === "openrouter" && (
              <SettingsRow
                title="Model"
                description="Only zero-retention models are listed. Choose another model if the selected one is unavailable."
                control={
                  <Select
                    value={cloudModel ?? ""}
                    onValueChange={(value) => {
                      if (value)
                        void updateSettings({ voiceCloudModel: value as CloudSpeechModelId });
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
          </>
        )}
      </SettingsSection>
      <SettingsSection title="Cloud transcription credentials">
        {(credentialOwners.length > 0 || owner) && (
          <SettingsRow
            title="Owning environment"
            description="Choose where to view or manage API keys. Audio routing is set above."
            control={
              <Select
                value={owner?.environmentId ?? ""}
                onValueChange={(value) => {
                  if (value === "") setOwner(null);
                  else if (value && machineAllowed(value)) {
                    const config = remotes.get(value);
                    if (config) {
                      const { environmentId, label } = config.environment;
                      setOwner({ environmentId, label });
                    }
                  }
                }}
              >
                <SelectTrigger
                  size="sm"
                  aria-label="Cloud credential environment"
                  className="min-w-44 max-w-72"
                >
                  <SelectValue>
                    {remote?.environment.label ?? owner?.label ?? "This window’s environment"}
                  </SelectValue>
                </SelectTrigger>
                <SelectPopup align="end">
                  <SelectItem value="">This window’s environment</SelectItem>
                  {credentialOwners.map(({ environment }) => (
                    <SelectItem key={environment.environmentId} value={environment.environmentId}>
                      {environment.label}
                    </SelectItem>
                  ))}
                  {owner && !remote && (
                    <SelectItem value={owner.environmentId} disabled>
                      {owner.label} (disconnected)
                    </SelectItem>
                  )}
                </SelectPopup>
              </Select>
            }
          />
        )}
        {owner ? (
          remote ? (
            <RemoteCredentialRows key={owner.environmentId} config={remote} />
          ) : (
            <p role="alert" className="px-3 py-2 text-sm text-muted-foreground">
              {owner.label} disconnected. {accessHelp.disconnected}
            </p>
          )
        ) : (
          <CredentialRows
            label="this window’s environment"
            metadata={primarySettings}
            credentials={primaryCredentials}
            saveCredential={savePrimaryCredential}
          />
        )}
      </SettingsSection>
      {confirmDialog}
    </>
  );
}
