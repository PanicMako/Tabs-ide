import { fetchRemoteEnvironmentDescriptor } from "@tabs/client-runtime/environment";
import {
  getEnvironmentSpeechSession,
  VoiceTranscriptionError,
} from "@tabs/client-runtime/voice-input";
import {
  AuthOrchestrationOperateScope,
  CloudSpeechModelId,
  EnvironmentId,
  FIXED_CLOUD_SPEECH_MODELS,
  SpeechModelId,
} from "@tabs/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { FetchHttpClient } from "effect/unstable/http";
import { useMemo, useSyncExternalStore } from "react";

import {
  getCustomerProfiles,
  machineAllowed,
  ProfileMachineError,
  requireMachineAllowed,
  subscribeCustomerProfiles,
  withMachineAccess,
} from "../connection/customerProfiles";
import { bindConnectedRemoteEnvironment } from "../connection/environmentApiRegistry";
import {
  invalidateManualConnectionHttpAccess,
  resolveManualPreparedHttpConnection,
} from "../connection/manualConnections";

const DestinationModel = Schema.Union([
  Schema.Struct({ provider: Schema.Literal("local"), model: SpeechModelId }),
  Schema.Struct({
    provider: Schema.Literal("openai"),
    model: Schema.Literal(FIXED_CLOUD_SPEECH_MODELS.openai),
  }),
  Schema.Struct({
    provider: Schema.Literal("xai"),
    model: Schema.Literal(FIXED_CLOUD_SPEECH_MODELS.xai),
  }),
  Schema.Struct({ provider: Schema.Literal("openrouter"), model: CloudSpeechModelId }),
]);
export type RemoteVoiceModel = typeof DestinationModel.Type;

const Choice = Schema.fromJsonString(
  Schema.Struct({
    id: Schema.String,
    destination: Schema.NullOr(
      Schema.Struct({
        environmentId: EnvironmentId,
        label: Schema.String,
        model: DestinationModel,
      }),
    ),
  }),
);
export type RemoteVoiceDestination = NonNullable<(typeof Choice.Type)["destination"]>;
const decodeChoice = Schema.decodeUnknownSync(Choice);
const encodeChoice = Schema.encodeSync(Choice);

const STORAGE_KEY = "tabs:remote-voice-destination:v1";
const excludedRevision = "excluded";
const listeners = new Set<() => void>();
const readChoice = () => window.localStorage.getItem(STORAGE_KEY);
export function readVoiceDestinationRevision() {
  try {
    const raw = readChoice();
    const destination = destinationFromChoice(raw);
    return destination && !machineAllowed(destination.environmentId) ? excludedRevision : raw;
  } catch {
    return null;
  }
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  const unsubscribeProfile = subscribeCustomerProfiles(listener);
  const onStorage = (event: StorageEvent) => {
    if (event.key === STORAGE_KEY || event.key === null) listener();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    unsubscribeProfile();
    listeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

export function chooseRemoteVoiceDestination(destination: RemoteVoiceDestination | null) {
  if (destination) requireMachineAllowed(destination.environmentId);
  window.localStorage.setItem(STORAGE_KEY, encodeChoice({ id: crypto.randomUUID(), destination }));
  for (const listener of listeners) listener();
}

export function prepareRemoteVoiceApproval(destination: RemoteVoiceDestination) {
  requireMachineAllowed(destination.environmentId);
  const profile = getCustomerProfiles();
  const previous = readChoice();
  return () => {
    if (getCustomerProfiles() !== profile || readChoice() !== previous) return false;
    chooseRemoteVoiceDestination(destination);
    return true;
  };
}

function destinationFromChoice(raw: string | null) {
  return raw === null ? null : decodeChoice(raw).destination;
}

export function readRemoteVoiceDestination() {
  try {
    const destination = destinationFromChoice(readChoice());
    return destination && machineAllowed(destination.environmentId) ? destination : null;
  } catch {
    return null;
  }
}

export function useRemoteVoiceDestination() {
  return useRemoteVoiceDestinationState().destination;
}

export function useRemoteVoiceDestinationState() {
  const raw = useVoiceDestinationRevision();
  return useMemo(() => {
    if (raw === excludedRevision) return { destination: null, excluded: true };
    try {
      return { destination: destinationFromChoice(raw), excluded: false };
    } catch {
      return { destination: null, excluded: false };
    }
  }, [raw]);
}

export function useVoiceDestinationRevision() {
  return useSyncExternalStore(subscribe, readVoiceDestinationRevision, () => null);
}

type RemoteConnection = NonNullable<ReturnType<typeof bindConnectedRemoteEnvironment>>;

const unavailable = (message: string) =>
  new VoiceTranscriptionError({ code: "unavailable", message });

const excludedDestination = () =>
  unavailable(
    "This profile excludes the transcription machine. Choose another audio destination in Voice settings.",
  );

export function requireRemoteVoiceConnection(environmentId: EnvironmentId): RemoteConnection {
  if (!machineAllowed(environmentId)) throw excludedDestination();
  const connection = bindConnectedRemoteEnvironment(environmentId);
  if (!connection) throw unavailable("Connect to the transcription environment in Workspaces.");
  return connection;
}

/** Preparing or inspecting a destination sends only metadata. */
export async function prepareRemoteVoiceConnection(
  environmentId: EnvironmentId,
  connection: RemoteConnection,
  signal: AbortSignal,
) {
  try {
    return await withMachineAccess(environmentId, (profileSignal) =>
      verifyRemoteVoiceConnection(
        environmentId,
        connection,
        AbortSignal.any([profileSignal, signal]),
      ),
    );
  } catch (error) {
    if (error instanceof ProfileMachineError) throw excludedDestination();
    throw error;
  }
}

async function verifyRemoteVoiceConnection(
  environmentId: EnvironmentId,
  connection: RemoteConnection,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  const prepared = await resolveManualPreparedHttpConnection(environmentId);
  signal.throwIfAborted();
  if (!connection.isCurrent()) throw unavailable("The transcription environment disconnected.");
  if (!prepared || prepared.environmentId !== environmentId)
    throw unavailable("Connect directly or over SSH to use this transcription environment.");
  const descriptor = await Effect.runPromise(
    fetchRemoteEnvironmentDescriptor({ httpBaseUrl: prepared.httpBaseUrl }).pipe(
      Effect.provide(FetchHttpClient.layer),
      Effect.provideService(FetchHttpClient.Fetch, globalThis.fetch.bind(globalThis)),
      Effect.provideService(FetchHttpClient.RequestInit, {
        redirect: "error",
        cache: "no-store",
        credentials: "omit",
      }),
    ),
    { signal },
  );
  signal.throwIfAborted();
  if (!connection.isCurrent()) throw unavailable("The transcription environment disconnected.");
  if (descriptor.environmentId !== environmentId)
    throw unavailable("The response came from a different transcription environment.");
  if (descriptor.capabilities.voiceTranscriptionModelPinning !== true)
    throw unavailable("Update the connected environment to use it for voice transcription.");
  const session = await Effect.runPromise(getEnvironmentSpeechSession(prepared), { signal });
  signal.throwIfAborted();
  if (!connection.isCurrent()) throw unavailable("The transcription environment disconnected.");
  if (!session.authenticated) {
    invalidateManualConnectionHttpAccess(environmentId);
    throw unavailable("Reconnect to the transcription environment to renew access.");
  }
  if (!session.scopes?.includes(AuthOrchestrationOperateScope))
    throw unavailable("This connection needs permission to use voice transcription.");
  return prepared;
}

export function bindVoiceRecordingDestination() {
  // Read from storage at the recording boundary so a stale React render cannot grant access.
  let raw: string | null;
  let destination: RemoteVoiceDestination | null;
  try {
    raw = readChoice();
    destination = destinationFromChoice(raw);
  } catch {
    throw unavailable("Review the transcription destination in Settings → Labs → Voice input.");
  }
  const connection = destination ? requireRemoteVoiceConnection(destination.environmentId) : null;
  let invalidated = false;
  const isCurrent = () => {
    try {
      return (
        !invalidated &&
        readChoice() === raw &&
        (!destination || machineAllowed(destination.environmentId)) &&
        (!connection || connection.isCurrent())
      );
    } catch {
      return false;
    }
  };
  const watch = (signal: AbortSignal, onInvalidated?: () => void) => {
    const controller = new AbortController();
    const check = () => {
      if (isCurrent()) return;
      invalidated = true;
      release();
      controller.abort(new DOMException("The transcription destination changed.", "AbortError"));
      onInvalidated?.();
    };
    const unsubscribe = subscribe(check);
    const disconnect = connection?.onDisconnect(check);
    function release() {
      unsubscribe();
      disconnect?.();
      signal.removeEventListener("abort", release);
    }
    if (signal.aborted) release();
    else {
      signal.addEventListener("abort", release, { once: true });
      check();
    }
    return { signal: AbortSignal.any([signal, controller.signal]), release };
  };
  return { destination, connection, isCurrent, watch };
}
