import {
  CONFIGURED_LOCAL_SERVER_URLS_MAX_ITEMS,
  PREVIEW_URL_MAX_LENGTH,
  type DiscoveredLocalServer,
  type NativeApi,
  type ThreadId,
} from "@tabs/contracts";
import { isLoopbackHost } from "@tabs/shared/preview";
import { useEffect, useMemo, useState } from "react";
import { onEnvironmentApiRegistryEvent } from "./connection/environmentApiRegistry";
import { readNativeApi } from "./nativeApi";

const EMPTY_PORTS: ReadonlyArray<DiscoveredLocalServer> = Object.freeze([]);

export interface DiscoveredPortsState {
  readonly servers: ReadonlyArray<DiscoveredLocalServer>;
  readonly configuredUrlProbing: boolean;
}

export function boundConfiguredLocalServerUrls(
  urls: ReadonlyArray<string> | undefined,
): ReadonlyArray<string> {
  const bounded: string[] = [];
  const seen = new Set<string>();
  for (const raw of urls ?? []) {
    if (raw.length === 0 || raw.length > PREVIEW_URL_MAX_LENGTH || raw.trim().length !== raw.length)
      continue;
    try {
      const url = new URL(raw);
      if (url.protocol !== "http:" && url.protocol !== "https:") continue;
      if (!isLoopbackHost(url.hostname) || url.href.length > PREVIEW_URL_MAX_LENGTH) continue;
      url.hash = "";
      if (seen.has(url.href)) continue;
      seen.add(url.href);
      bounded.push(url.href);
      if (bounded.length >= CONFIGURED_LOCAL_SERVER_URLS_MAX_ITEMS) break;
    } catch {
      // Invalid and non-local project preview URLs are not discovery candidates.
    }
  }
  return bounded;
}

interface PortDiscovery {
  readonly state: DiscoveredPortsState;
  readonly primary: boolean;
  readonly stopServer?: (server: DiscoveredLocalServer) => Promise<void> | undefined;
}

const EMPTY_DISCOVERY: PortDiscovery = {
  state: { servers: EMPTY_PORTS, configuredUrlProbing: true },
  primary: false,
};

function usePortDiscovery(environmentId: string | null): PortDiscovery {
  const target = useMemo(() => ({ environmentId }), [environmentId]);
  const [current, setCurrent] = useState<{
    target: typeof target;
    discovery: PortDiscovery;
  } | null>(null);

  useEffect(() => {
    let subscribedApi: NativeApi | undefined;
    let unsubscribePorts: (() => void) | undefined;

    const reset = () => {
      unsubscribePorts?.();
      unsubscribePorts = undefined;
      subscribedApi = undefined;
      setCurrent(null);
    };

    const subscribe = (api: NativeApi, primary: boolean) => {
      if (subscribedApi === api) return;
      reset();
      if (!api.preview?.subscribePorts) return;
      subscribedApi = api;
      let active = true;
      const stopServer: PortDiscovery["stopServer"] = api.preview.stopLocalServer
        ? (server) => {
            if (!active || !server.canStop || server.pid === null || !server.terminal) return;
            return api.preview.stopLocalServer({
              threadId: server.terminal.threadId,
              pid: server.pid,
              port: server.port,
            });
          }
        : undefined;
      const unsubscribe = api.preview.subscribePorts(
        (snapshot) => {
          if (!active) return;
          setCurrent({
            target,
            discovery: {
              state: {
                servers: snapshot.servers,
                configuredUrlProbing: snapshot.configuredUrlProbing === true,
              },
              primary,
              ...(stopServer ? { stopServer } : {}),
            },
          });
        },
        {
          onResubscribe: () => {
            if (active) setCurrent(null);
          },
        },
      );
      unsubscribePorts = () => {
        active = false;
        unsubscribe();
      };
    };

    const owner = target.environmentId;
    if (owner === null || owner === "primary") {
      const api = readNativeApi();
      if (api) subscribe(api, true);
      return () => unsubscribePorts?.();
    }

    // The registry replays existing connections and reports disconnects and replacements.
    const unsubscribeRegistry = onEnvironmentApiRegistryEvent((event) => {
      if (event.environmentId !== owner) return;
      if (event.type === "disconnected") {
        reset();
      } else {
        subscribe(event.api, event.primary);
      }
    });
    return () => {
      unsubscribeRegistry();
      unsubscribePorts?.();
    };
  }, [target]);

  return current?.target === target ? current.discovery : EMPTY_DISCOVERY;
}

export function useDiscoveredPortsState(
  environmentId: string | null,
  _configuredUrls?: ReadonlyArray<string>,
): DiscoveredPortsState {
  return usePortDiscovery(environmentId).state;
}

export function useDiscoveredPorts(
  environmentId: string | null,
  configuredUrls?: ReadonlyArray<string>,
): ReadonlyArray<DiscoveredLocalServer> {
  return useDiscoveredPortsState(environmentId, configuredUrls).servers;
}

export function useThreadDiscoveredPorts(input: {
  readonly environmentId: string | null;
  readonly threadId: ThreadId | null;
}) {
  const { state, primary, stopServer } = usePortDiscovery(input.environmentId);
  const servers = useMemo(
    () =>
      input.threadId
        ? state.servers.filter((port) => port.terminal?.threadId === input.threadId)
        : EMPTY_PORTS,
    [input.threadId, state.servers],
  );
  return { servers, primary, stopServer };
}
