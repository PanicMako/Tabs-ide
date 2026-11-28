import type { EnvironmentId, NativeApi, ServerConfig } from "@tabs/contracts";
import { Atom } from "@tabs/client-runtime/state";

import { hiddenThreadTags } from "../lib/threadVisibility";
import { appAtomRegistry } from "../state/atomRegistry";
import { createWsNativeApi } from "../wsNativeApi";
import { WsTransport } from "../wsTransport";
import { ensureNativeApi } from "../nativeApi";
import { resolveManualConnectionSocketUrl } from "./manualConnections";

interface EnvironmentApiEntry {
  readonly api: NativeApi;
  readonly transport: WsTransport | null;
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
  if (existing) return existing.api;
  const refreshUrl = () => resolveManualConnectionSocketUrl(environmentId);
  const transport = new WsTransport({
    url: await refreshUrl(),
    environmentId,
    refreshUrl,
    protocol: "rpc",
  });
  let streamedSettings: ServerConfig["settings"] | undefined;
  let settingsRevision = 0;
  let identityVerified = false;
  const api = createWsNativeApi({
    transport,
    singleton: false,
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
  const config = await api.server.getConfig().catch((error: unknown) => {
    transport.dispose();
    throw error;
  });
  if (config.environment.environmentId !== environmentId) {
    transport.dispose();
    throw new Error(
      `Environment identity mismatch: expected ${environmentId}, received ${config.environment.environmentId}.`,
    );
  }
  const entry = {
    api,
    transport,
    verifiedGeneration: transport.getOpenConnectionGeneration(),
    config: streamedSettings ? { ...config, settings: streamedSettings } : config,
  };
  identityVerified = true;
  entries.set(environmentId, entry);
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
            generation !== transport.getOpenConnectionGeneration() ||
            refreshed.environment.environmentId !== environmentId
          ) {
            return;
          }
          const settings =
            requestedAt !== settingsRevision && streamedSettings !== undefined
              ? streamedSettings
              : refreshed.settings;
          identityVerified = true;
          entry.verifiedGeneration = generation;
          entry.config = { ...refreshed, settings };
          publishRemoteConfig(environmentId, entry.config);
          emit({
            type: "connected",
            environmentId: refreshed.environment.environmentId,
            api,
            primary: false,
          });
        })
        .catch((error) => console.warn("Could not refresh environment configuration", error));
    }
    void import("../stores/messageQueueStore")
      .then(({ reconcileAllPendingCancellations }) =>
        reconcileAllPendingCancellations(api, undefined, environmentId),
      )
      .catch((error) => console.error("Environment queue cancellation recovery failed", error));
  });
  stillRegistering = false;
  emit({ type: "connected", environmentId: environmentId as EnvironmentId, api, primary: false });
  return api;
}

export async function environmentApi(environmentId?: string | null): Promise<NativeApi> {
  const target = environmentId ?? primaryEnvironmentId ?? (await initializePrimaryEnvironmentApi());
  return entries.get(target)?.api ?? connectEnvironmentApi(target);
}

export function connectedEnvironmentApi(environmentId: string): NativeApi | null {
  return entries.get(environmentId)?.api ?? null;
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
  return entries.get(environmentId)?.config ?? null;
}

export function connectedEnvironmentIds(): ReadonlyArray<string> {
  return [...entries.keys()];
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
  entry?.transport?.dispose();
  entries.delete(environmentId);
  publishRemoteConfig(environmentId, null);
  emit({ type: "disconnected", environmentId: environmentId as EnvironmentId });
}
