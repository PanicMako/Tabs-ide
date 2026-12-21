import type { EnvironmentId, NativeApi, ServerConfig } from "@tabs/contracts";
import { HTTP_USAGE_LIMIT_SOURCES_CAPABILITY } from "@tabs/contracts";
import { Atom } from "@tabs/client-runtime/state";

import { hiddenThreadTags } from "../lib/threadVisibility";
import { appAtomRegistry } from "../state/atomRegistry";
import { createWsNativeApi } from "../wsNativeApi";
import { WsTransport } from "../wsTransport";
import { ensureNativeApi } from "../nativeApi";
import { resolveManualConnectionSocket, t3EnvironmentLabel } from "./manualConnections";
import { rememberEnvironmentKind } from "./environmentKind";
import {
  classifySshEnvironmentDescriptor,
  verifySshEnvironment,
} from "./sshEnvironmentCompatibility";

export { environmentKind, useEnvironmentKind } from "./environmentKind";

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
  | { readonly type: "disconnected"; readonly environmentId: EnvironmentId };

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

function publishRemoteConfig(environmentId: string, config: ServerConfig | null) {
  appAtomRegistry.update(remoteEnvironmentConfigsAtom, (current) => {
    const next = new Map(current);
    if (config) next.set(environmentId, config);
    else next.delete(environmentId);
    return next;
  });
  publishRemoteTags(environmentId, config?.settings);
}

export function applyRemoteSettingsFields(
  environmentId: string,
  expected: ServerConfig["settings"],
  fields: Partial<ServerConfig["settings"]>,
) {
  const entry = entries.get(environmentId);
  if (!entry?.transport || entry.config.settings !== expected) return;
  entry.config = { ...entry.config, settings: { ...expected, ...fields } };
  publishRemoteConfig(environmentId, entry.config);
}

const entries = new Map<string, EnvironmentApiEntry>();

function isVerifiedEntry(entry: EnvironmentApiEntry): boolean {
  return entry.t3Hostname === undefined || entry.verifiedGeneration != null;
}
const listeners = new Set<(event: EnvironmentApiRegistryEvent) => void>();
let primaryEnvironmentId: string | null = null;

export const environmentTagPreferencesAtom = Atom.make<{
  readonly primaryEnvironmentId: string | null;
  readonly remoteTags: ReadonlyMap<string, ReadonlyArray<string>>;
}>({ primaryEnvironmentId: null, remoteTags: new Map() }).pipe(Atom.keepAlive);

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
  emit({ type: "connected", environmentId, api, primary: true });
  return environmentId;
}

export async function connectEnvironmentApi(environmentId: string): Promise<NativeApi> {
  const existing = entries.get(environmentId);
  if (existing && isVerifiedEntry(existing)) return existing.api;
  if (existing) disconnectEnvironmentApi(environmentId);
  setConnectionError(environmentId, null);
  const connection = await resolveManualConnectionSocket(environmentId);
  const { environmentKind, sshHostname } = connection;
  const failT3Reconnect = (error: unknown) => {
    if (environmentKind !== "t3" || entries.get(environmentId)?.transport !== transport) return;
    disconnectEnvironmentApi(environmentId);
    setConnectionError(
      environmentId,
      error instanceof Error ? error.message : "Could not reconnect to T3 Code.",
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
      failT3Reconnect(error);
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
    onHandshakeError: failT3Reconnect,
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
  let identityVerified = false;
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
      if (current?.transport !== transport || !identityVerified) return;
      current.config = { ...current.config, settings };
      publishRemoteConfig(environmentId, current.config);
    },
  });
  const config = await api.server
    .getConfig()
    .then(verifyConfig)
    .catch((error: unknown) => {
      transport.dispose();
      throw error;
    });
  const verifiedGeneration = transport.getOpenConnectionGeneration();
  if (environmentKind === "t3" && verifiedGeneration === null) {
    transport.dispose();
    throw new Error(
      "The T3 Code connection closed while verifying the server. Try connecting again.",
    );
  }
  const entry = {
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
  identityVerified = true;
  rememberEnvironmentKind(environmentId, environmentKind);
  entries.set(environmentId, entry);
  if (environmentKind === "t3") publishConnectedT3Labels();
  publishRemoteConfig(environmentId, entry.config);
  let stillRegistering = true;
  let reconnectRevision = 0;
  transport.onOpen(() => {
    if (!stillRegistering) {
      identityVerified = false;
      const reconnect = ++reconnectRevision;
      const generation = transport.getOpenConnectionGeneration();
      const requestedAt = settingsRevision;
      // Policy is loaded at server startup. Refresh the entry if this transport reconnects
      // to a restarted server, and ignore results from a superseded connection.
      void api.server
        .getConfig()
        .then((refreshed) => {
          if (
            entries.get(environmentId) !== entry ||
            reconnect !== reconnectRevision ||
            generation !== transport.getOpenConnectionGeneration()
          ) {
            return;
          }
          verifyConfig(refreshed);
          const settings =
            requestedAt !== settingsRevision && streamedSettings !== undefined
              ? streamedSettings
              : refreshed.settings;
          identityVerified = true;
          entry.verifiedGeneration = generation;
          entry.config = { ...refreshed, settings, ...takeUsage(generation) };
          if (environmentKind === "t3") publishConnectedT3Labels();
          publishRemoteConfig(environmentId, entry.config);
          emit({
            type: "connected",
            environmentId: refreshed.environment.environmentId,
            api,
            primary: false,
          });
        })
        .catch((error) => {
          failT3Reconnect(error);
          console.warn("Could not refresh environment configuration", error);
        });
    }
    if (environmentKind === "tabs") {
      void import("../stores/messageQueueStore")
        .then(({ reconcileAllPendingCancellations }) =>
          reconcileAllPendingCancellations(api, undefined, environmentId),
        )
        .catch((error) => console.error("Environment queue cancellation recovery failed", error));
    }
  });
  if (environmentKind === "t3") {
    transport.onClose(() => {
      if (entries.get(environmentId) !== entry || !isVerifiedEntry(entry)) return;
      entry.verifiedGeneration = null;
      identityVerified = false;
      publishRemoteConfig(environmentId, null);
      publishConnectedT3Labels();
      emit({ type: "disconnected", environmentId: environmentId as EnvironmentId });
    });
  }
  stillRegistering = false;
  emit({ type: "connected", environmentId: environmentId as EnvironmentId, api, primary: false });
  return api;
}

export async function environmentApi(environmentId?: string | null): Promise<NativeApi> {
  const target = environmentId ?? primaryEnvironmentId ?? (await initializePrimaryEnvironmentApi());
  return entries.get(target)?.api ?? connectEnvironmentApi(target);
}

export function connectedEnvironmentApi(environmentId: string): NativeApi | null {
  const entry = entries.get(environmentId);
  return entry && isVerifiedEntry(entry) ? entry.api : null;
}

/** Pins work associated with a remote environment to its currently verified socket. */
export function bindConnectedRemoteEnvironment(environmentId: EnvironmentId) {
  const entry = entries.get(environmentId);
  const transport = entry?.transport;
  const generation = entry?.verifiedGeneration;
  if (!transport || generation == null || transport.getOpenConnectionGeneration() !== generation)
    return null;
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

export function disconnectEnvironmentApi(environmentId: string): void {
  if (environmentId === primaryEnvironmentId) return;
  const entry = entries.get(environmentId);
  entries.delete(environmentId);
  entry?.transport?.dispose();
  setConnectionError(environmentId, null);
  if (entry?.t3Hostname !== undefined) publishConnectedT3Labels();
  publishRemoteConfig(environmentId, null);
  emit({ type: "disconnected", environmentId: environmentId as EnvironmentId });
}
