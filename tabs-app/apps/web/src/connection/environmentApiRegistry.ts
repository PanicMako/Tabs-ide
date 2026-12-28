import type { EnvironmentId, NativeApi, ServerConfig } from "@tabs/contracts";
import { HTTP_USAGE_LIMIT_SOURCES_CAPABILITY } from "@tabs/contracts";
import { Atom } from "@tabs/client-runtime/state";

import { hiddenThreadTags } from "../lib/threadVisibility";
import { appAtomRegistry } from "../state/atomRegistry";
import { environmentTagPreferencesAtom } from "../state/environmentTags";
import { createWsNativeApi, getWsTransport } from "../wsNativeApi";
import { WsTransport } from "../wsTransport";
import { ensureNativeApi } from "../nativeApi";
import { registerThreadHandoffApi } from "../state/threadHandoff";
import {
  machineAllowed,
  ProfileMachineError,
  requireMachineAllowed,
  subscribeCustomerProfiles,
} from "./customerProfiles";
import { resolveManualConnectionSocket, t3EnvironmentLabel } from "./manualConnections";
import { rememberEnvironmentKind } from "./environmentKind";
import {
  classifySshEnvironmentDescriptor,
  verifySshEnvironment,
} from "./sshEnvironmentCompatibility";

export { environmentKind, useEnvironmentKind } from "./environmentKind";
export { environmentTagPreferencesAtom };

interface EnvironmentApiEntry {
  readonly api: NativeApi;
  readonly transport: WsTransport | null;
  readonly t3Hostname?: string;
  config: ServerConfig;
  verifiedGeneration?: number | null;
}

export type EnvironmentApiRegistryEvent =
  | {
      readonly type: "connected";
      readonly environmentId: EnvironmentId;
      readonly api: NativeApi;
      readonly primary: boolean;
    }
  | {
      readonly type: "disconnected";
      readonly environmentId: EnvironmentId;
      readonly layout?: "forget";
      readonly reconnecting?: true;
    };

export const remoteEnvironmentConfigsAtom = Atom.make<ReadonlyMap<string, ServerConfig>>(
  new Map(),
).pipe(Atom.keepAlive);
export const remoteEnvironmentConnectionErrorsAtom = Atom.make<ReadonlyMap<string, string>>(
  new Map(),
).pipe(Atom.keepAlive);

function setConnectionError(environmentId: string, message: string | null) {
  appAtomRegistry.update(remoteEnvironmentConnectionErrorsAtom, (current) => {
    if (message === null && !current.has(environmentId)) return current;
    const next = new Map(current);
    if (message === null) next.delete(environmentId);
    else next.set(environmentId, message);
    return next;
  });
}

function publishConnectedT3Labels() {
  const workers = Array.from(entries.entries()).filter(
    ([, entry]) => entry.t3Hostname !== undefined && isVerifiedEntry(entry),
  );
  for (const [environmentId, entry] of workers) {
    const label = t3EnvironmentLabel(workers.length, entry.t3Hostname ?? "");
    if (label === entry.config.environment.label) continue;
    entry.config = { ...entry.config, environment: { ...entry.config.environment, label } };
    publishRemoteConfig(environmentId, entry.config);
  }
}

function publishRemoteConfig(
  environmentId: string,
  config: ServerConfig | null,
  options?: { preserveTags?: boolean },
) {
  appAtomRegistry.update(remoteEnvironmentConfigsAtom, (current) => {
    const next = new Map(current);
    if (config) next.set(environmentId, config);
    else next.delete(environmentId);
    return next;
  });
  if (!options?.preserveTags) publishRemoteTags(environmentId, config?.settings);
}

export function applyRemoteSettingsFields(
  environmentId: string,
  expected: ServerConfig["settings"],
  fields: Partial<ServerConfig["settings"]>,
) {
  const entry = entries.get(environmentId);
  if (!entry?.transport || !isVerifiedEntry(entry) || entry.config.settings !== expected) return;
  entry.config = { ...entry.config, settings: { ...expected, ...fields } };
  publishRemoteConfig(environmentId, entry.config);
}

const entries = new Map<string, EnvironmentApiEntry>();
const connecting = new Map<string, { controller: AbortController; result: Promise<NativeApi> }>();
// Clearing a machine's shell can make a still-mounted route try to hydrate its thread again.
// Only an explicit Connect should undo a user's Disconnect.
const disconnected = new Set<string>();
// A profile change can suspend a live connection without forgetting it or its layout.
const suspended = new Set<string>();

function isVerifiedEntry(entry: EnvironmentApiEntry): boolean {
  return (
    entry.transport === null ||
    (machineAllowed(entry.config.environment.environmentId) &&
      entry.verifiedGeneration != null &&
      entry.transport.getOpenConnectionGeneration() === entry.verifiedGeneration)
  );
}
const listeners = new Set<(event: EnvironmentApiRegistryEvent) => void>();
let primaryEnvironmentId: string | null = null;

function setPrimaryEnvironmentId(environmentId: string | null) {
  primaryEnvironmentId = environmentId;
  appAtomRegistry.update(environmentTagPreferencesAtom, (current) => ({
    ...current,
    primaryEnvironmentId: environmentId,
  }));
}

function publishRemoteTags(environmentId: string, settings?: ServerConfig["settings"]) {
  const tags = hiddenThreadTags(settings);
  appAtomRegistry.update(environmentTagPreferencesAtom, (current) => {
    const old = current.remoteTags.get(environmentId) ?? [];
    if (old.length === tags.length && old.every((tag, index) => tag === tags[index])) {
      return current;
    }
    const remoteTags = new Map(current.remoteTags);
    if (tags.length > 0) remoteTags.set(environmentId, tags);
    else remoteTags.delete(environmentId);
    return { ...current, remoteTags };
  });
}

function emit(event: EnvironmentApiRegistryEvent): void {
  for (const listener of listeners) listener(event);
}

export function onEnvironmentApiRegistryEvent(
  listener: (event: EnvironmentApiRegistryEvent) => void,
): () => void {
  listeners.add(listener);
  for (const [environmentId, entry] of entries) {
    if (!isVerifiedEntry(entry)) continue;
    listener({
      type: "connected",
      environmentId: environmentId as EnvironmentId,
      api: entry.api,
      primary: environmentId === primaryEnvironmentId,
    });
  }
  return () => listeners.delete(listener);
}

export async function initializePrimaryEnvironmentApi(): Promise<EnvironmentId> {
  const api = ensureNativeApi();
  const config = await api.server.getConfig();
  const environmentId = config.environment.environmentId;
  setPrimaryEnvironmentId(environmentId);
  entries.set(environmentId, { api, transport: null, config });
  registerThreadHandoffApi(api.threadHandoff ?? null);
  registerThreadHandoffApi(api.threadHandoff ?? null, environmentId);
  emit({ type: "connected", environmentId, api, primary: true });
  return environmentId;
}

export async function connectEnvironmentApi(environmentId: string): Promise<NativeApi> {
  if (environmentId !== primaryEnvironmentId) requireMachineAllowed(environmentId);
  const existing = entries.get(environmentId);
  if (existing && isVerifiedEntry(existing)) return existing.api;
  const pending = connecting.get(environmentId);
  if (pending) return pending.result;
  if (existing) disconnectEnvironmentApi(environmentId);
  disconnected.delete(environmentId);
  setConnectionError(environmentId, null);
  const controller = new AbortController();
  const result = connectRemoteEnvironment(environmentId, controller);
  connecting.set(environmentId, { controller, result });
  return result;
}

async function connectRemoteEnvironment(
  environmentId: string,
  controller: AbortController,
): Promise<NativeApi> {
  try {
    const api = await openRemoteEnvironment(environmentId, controller.signal);
    controller.signal.throwIfAborted();
    return api;
  } catch (error) {
    controller.signal.throwIfAborted();
    setConnectionError(
      environmentId,
      error instanceof Error ? error.message : "Could not connect to this machine.",
    );
    throw error;
  } finally {
    if (connecting.get(environmentId)?.controller === controller) {
      connecting.delete(environmentId);
      suspended.delete(environmentId);
    }
  }
}

async function openRemoteEnvironment(
  environmentId: string,
  signal: AbortSignal,
): Promise<NativeApi> {
  const connection = await resolveManualConnectionSocket(environmentId);
  signal.throwIfAborted();
  const { environmentKind, sshHostname } = connection;
  const failReconnect = (error: unknown) => {
    if (entries.get(environmentId)?.transport !== transport) return;
    disconnectEnvironmentApi(environmentId);
    setConnectionError(
      environmentId,
      error instanceof Error ? error.message : "Could not reconnect to this machine.",
    );
  };
  const refreshUrl = async (): Promise<string> => {
    try {
      const refreshed = await resolveManualConnectionSocket(environmentId, environmentKind);
      if (refreshed.environmentKind !== environmentKind) {
        throw new Error(
          "The SSH server changed between Tabs and T3 Code. Add it in Connections to use it.",
        );
      }
      return refreshed.socketUrl;
    } catch (error) {
      // Tabs retries temporary ticket failures using the transport's backoff.
      if (environmentKind === "t3") failReconnect(error);
      throw error;
    }
  };
  const verifyConfig = (config: ServerConfig): ServerConfig => {
    if (sshHostname !== undefined) {
      const verified = classifySshEnvironmentDescriptor(config.environment);
      verifySshEnvironment(
        verified.descriptor,
        verified.environmentKind,
        environmentId,
        environmentKind,
      );
    } else if (config.environment.environmentId !== environmentId) {
      throw new Error(
        `Environment identity mismatch: expected ${environmentId}, received ${config.environment.environmentId}.`,
      );
    }
    return config;
  };
  const transport = new WsTransport({
    clientCapabilities: [HTTP_USAGE_LIMIT_SOURCES_CAPABILITY],
    url: connection.socketUrl,
    environmentId,
    environmentKind,
    refreshUrl,
    onHandshakeError: failReconnect,
    protocol: "rpc",
  });
  // A stream can deliver the first limits before getConfig verifies this
  // socket. Keep only those newer fields, scoped to this connection attempt.
  type UsageUpdate = Partial<Pick<ServerConfig, "providers" | "usageLimitSources">>;
  let pendingUsage: { generation: number; fields: UsageUpdate } | undefined;
  const takeUsage = (generation: number | null) => {
    const fields = pendingUsage?.generation === generation ? pendingUsage.fields : {};
    pendingUsage = undefined;
    return fields;
  };
  const receiveUsage = (sourceEnvironmentId: string, fields: UsageUpdate) => {
    const generation = transport.getOpenConnectionGeneration();
    if (sourceEnvironmentId !== environmentId || generation === null) return;
    const current = entries.get(environmentId);
    if (current && current.transport !== transport) return;
    if (!current || current.verifiedGeneration !== generation) {
      pendingUsage = { generation, fields: { ...takeUsage(generation), ...fields } };
      return;
    }
    if (!isVerifiedEntry(current)) return;
    current.config = { ...current.config, ...fields };
    publishRemoteConfig(environmentId, current.config);
  };
  let streamedSettings: ServerConfig["settings"] | undefined;
  let settingsRevision = 0;
  const api = createWsNativeApi({
    transport,
    singleton: false,
    onUsageSourcesUpdated: (usageLimitSources, id) => receiveUsage(id, { usageLimitSources }),
    onUsageProvidersUpdated: (providers, id) => receiveUsage(id, { providers }),
    onServerSettingsUpdated(settings, sourceEnvironmentId) {
      if (sourceEnvironmentId !== undefined && sourceEnvironmentId !== environmentId) return;
      streamedSettings = settings;
      settingsRevision++;
      const current = entries.get(environmentId);
      if (current?.transport !== transport || !isVerifiedEntry(current)) return;
      current.config = { ...current.config, settings };
      publishRemoteConfig(environmentId, current.config);
    },
  });
  const cancel = () => transport.dispose();
  signal.addEventListener("abort", cancel, { once: true });
  let config: ServerConfig;
  try {
    config = await api.server.getConfig();
    signal.throwIfAborted();
    verifyConfig(config);
  } catch (error) {
    if (!signal.aborted) transport.dispose();
    throw error;
  } finally {
    signal.removeEventListener("abort", cancel);
  }
  const verifiedGeneration = transport.getOpenConnectionGeneration();
  if (verifiedGeneration === null) {
    transport.dispose();
    throw new Error(
      `The ${environmentKind === "t3" ? "T3 Code" : "Tabs"} connection closed while verifying the server. Try connecting again.`,
    );
  }
  const entry: EnvironmentApiEntry = {
    api,
    transport,
    ...(environmentKind === "t3" && sshHostname !== undefined ? { t3Hostname: sshHostname } : {}),
    verifiedGeneration,
    config: {
      ...config,
      ...(streamedSettings ? { settings: streamedSettings } : {}),
      ...takeUsage(verifiedGeneration),
    },
  };
  rememberEnvironmentKind(environmentId, environmentKind);
  entries.set(environmentId, entry);
  const publishVerifiedConnection = () => {
    if (environmentKind === "t3") publishConnectedT3Labels();
    publishRemoteConfig(environmentId, entry.config);
    registerThreadHandoffApi(api.threadHandoff ?? null, entry.config.environment.environmentId);
    emit({
      type: "connected",
      environmentId: entry.config.environment.environmentId,
      api,
      primary: false,
    });
    if (environmentKind === "tabs") {
      const generation = entry.verifiedGeneration;
      void import("../stores/messageQueueStore")
        .then(({ reconcileAllPendingCancellations }) => {
          if (
            entries.get(environmentId) !== entry ||
            generation !== transport.getOpenConnectionGeneration()
          )
            return;
          return reconcileAllPendingCancellations(api, undefined, environmentId);
        })
        .catch((error) => console.error("Environment queue cancellation recovery failed", error));
    }
  };
  let stillRegistering = true;
  let reconnectRevision = 0;
  transport.onOpen(() => {
    if (!stillRegistering) {
      if (entries.get(environmentId) !== entry) return;
      const reconnect = ++reconnectRevision;
      const generation = transport.getOpenConnectionGeneration();
      if (generation === null) return;
      const isCurrent = () =>
        entries.get(environmentId) === entry &&
        reconnect === reconnectRevision &&
        generation === transport.getOpenConnectionGeneration();
      const requestedAt = settingsRevision;
      // Policy is loaded at server startup. Refresh the entry if this transport reconnects
      // to a restarted server, and ignore results from a superseded connection.
      void api.server
        .getConfig()
        .then((refreshed) => {
          if (!isCurrent()) return;
          verifyConfig(refreshed);
          const settings =
            requestedAt !== settingsRevision && streamedSettings !== undefined
              ? streamedSettings
              : refreshed.settings;
          entry.verifiedGeneration = generation;
          entry.config = { ...refreshed, settings, ...takeUsage(generation) };
          publishVerifiedConnection();
        })
        .catch((error) => {
          if (isCurrent()) failReconnect(error);
        });
    }
  });
  transport.onClose(() => {
    if (entries.get(environmentId) !== entry) return;
    reconnectRevision++;
    if (entry.verifiedGeneration === null) return;
    entry.verifiedGeneration = null;
    publishRemoteConfig(environmentId, null, { preserveTags: true });
    if (environmentKind === "t3") publishConnectedT3Labels();
    emit({
      type: "disconnected",
      environmentId: environmentId as EnvironmentId,
      reconnecting: true,
    });
  });
  stillRegistering = false;
  publishVerifiedConnection();
  return api;
}

export async function environmentApi(environmentId?: string | null): Promise<NativeApi> {
  const target = environmentId ?? primaryEnvironmentId ?? (await initializePrimaryEnvironmentApi());
  if (target !== primaryEnvironmentId) requireMachineAllowed(target);
  const entry = entries.get(target);
  if (entry) {
    if (isVerifiedEntry(entry)) return entry.api;
    throw new Error("This machine is reconnecting. Try again when it is connected.");
  }
  if (disconnected.has(target)) {
    throw new Error(
      "This machine is disconnected. Select Connect in Remote Machines to use it again.",
    );
  }
  return connectEnvironmentApi(target);
}

export function connectedEnvironmentApi(environmentId: string): NativeApi | null {
  const entry = entries.get(environmentId);
  return entry && isVerifiedEntry(entry) ? entry.api : null;
}

/** Only returns a transport that is currently open and registered to this environment. */
export function connectedEnvironmentTransport(environmentId: string): WsTransport | null {
  const entry = entries.get(environmentId);
  if (!entry || !isVerifiedEntry(entry)) return null;
  const transport = entry.transport ?? getWsTransport();
  return transport?.getOpenConnectionGeneration() != null ? transport : null;
}

/** Pins work associated with a remote environment to its currently verified socket. */
export function bindConnectedRemoteEnvironment(environmentId: EnvironmentId) {
  const entry = entries.get(environmentId);
  const transport = entry?.transport;
  const generation = entry?.verifiedGeneration;
  if (!transport || !isVerifiedEntry(entry)) return null;
  return {
    isCurrent: () =>
      entries.get(environmentId) === entry &&
      transport.getOpenConnectionGeneration() === generation,
    onDisconnect: (listener: () => void) => transport.onClose(listener),
  };
}

export function environmentConfig(environmentId: string): ServerConfig | null {
  const entry = entries.get(environmentId);
  return entry && isVerifiedEntry(entry) ? entry.config : null;
}

/** The last verified capabilities remain available while the socket reconnects. */
export function supportsThreadTriageReplay(environmentId: string): boolean {
  return entries.get(environmentId)?.config.environment.capabilities.threadTriageReplay === true;
}

export function connectedEnvironmentIds(): ReadonlyArray<string> {
  return [...entries].flatMap(([id, entry]) => (isVerifiedEntry(entry) ? [id] : []));
}

export function getPrimaryEnvironmentId(): string | null {
  return primaryEnvironmentId;
}

export function setPrimaryEnvironmentIdForTesting(id: string | null): void {
  setPrimaryEnvironmentId(id);
}

export function isPrimaryEnvironment(environmentId?: string): boolean {
  return (
    environmentId === undefined ||
    environmentId === "primary" ||
    (primaryEnvironmentId !== null && environmentId === primaryEnvironmentId)
  );
}

export function disconnectEnvironmentApi(environmentId: string, layout?: "forget"): void {
  if (environmentId === primaryEnvironmentId) return;
  suspended.delete(environmentId);
  disconnected.add(environmentId);
  closeRemoteEnvironment(environmentId, new Error("The machine was disconnected."), layout);
}

function closeRemoteEnvironment(environmentId: string, reason: Error, layout?: "forget") {
  const pending = connecting.get(environmentId);
  connecting.delete(environmentId);
  pending?.controller.abort(reason);
  const entry = entries.get(environmentId);
  entries.delete(environmentId);
  entry?.transport?.dispose();
  registerThreadHandoffApi(null, environmentId as EnvironmentId);
  setConnectionError(environmentId, null);
  if (entry?.t3Hostname !== undefined) publishConnectedT3Labels();
  publishRemoteConfig(environmentId, null);
  emit({
    type: "disconnected",
    environmentId: environmentId as EnvironmentId,
    ...(layout ? { layout } : {}),
  });
}

const unsubscribeProfiles = subscribeCustomerProfiles(() => {
  for (const id of new Set([...entries.keys(), ...connecting.keys()])) {
    if (id === primaryEnvironmentId || machineAllowed(id)) continue;
    if (entries.has(id)) suspended.add(id);
    closeRemoteEnvironment(id, new ProfileMachineError());
  }
  for (const id of appAtomRegistry.get(remoteEnvironmentConnectionErrorsAtom).keys()) {
    if (!machineAllowed(id)) setConnectionError(id, null);
  }
  for (const id of suspended) {
    if (!machineAllowed(id) || connecting.has(id)) continue;
    // A failed restore is surfaced in remoteEnvironmentConnectionErrorsAtom just like Connect.
    void connectEnvironmentApi(id).catch(() => undefined);
  }
});
import.meta.hot?.dispose(unsubscribeProfiles);
