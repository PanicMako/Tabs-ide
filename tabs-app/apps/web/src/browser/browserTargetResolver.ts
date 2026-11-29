import { fetchRemoteEnvironmentDescriptor } from "@tabs/client-runtime/environment";
import * as Effect from "effect/Effect";
import { FetchHttpClient } from "effect/unstable/http";
import {
  EnvironmentId,
  PREVIEW_TUNNEL_PATH,
  type ThreadId,
  type DesktopPreviewTunnelAccessRequest,
  type DesktopPreviewTunnelDestination,
  type DesktopPreviewTunnelTarget,
  type DiscoveredLocalServer,
} from "@tabs/contracts";
import { isLoopbackHost } from "@tabs/shared/preview";

import { DESKTOP_LOCAL_CONNECTION_ID_PREFIX } from "../connection/desktopLocal";
import {
  connectedEnvironmentApi,
  environmentConfig,
  isPrimaryEnvironment,
  onEnvironmentApiRegistryEvent,
} from "../connection/environmentApiRegistry";
import {
  invalidateManualConnectionHttpAccess,
  listManualConnections,
  resolveManualConnectionHttpAccess,
  type SavedManualConnection,
} from "../connection/manualConnections";

export type PreviewEnvironmentSupport = "local" | "remote-tunnel" | "unsupported";

const manualConnectionKinds = new Map<string, SavedManualConnection["kind"]>();
const discoveredServersByEnvironment = new Map<string, ReadonlyArray<DiscoveredLocalServer>>();
const resolverListeners = new Set<() => void>();
let refreshInFlight: Promise<void> | null = null;
let started = false;

function notifyResolverListeners(): void {
  for (const listener of resolverListeners) {
    listener();
  }
}

export function onPreviewTargetResolverChange(listener: () => void): () => void {
  resolverListeners.add(listener);
  return () => {
    resolverListeners.delete(listener);
  };
}

export function hasDesktopPreviewTunnelBridge(): boolean {
  return (
    typeof window !== "undefined" &&
    Boolean(
      window.desktopBridge?.supportsRemoteLoopbackPreview &&
      window.desktopBridge.onPreviewTunnelAccessRequest &&
      window.desktopBridge?.respondPreviewTunnelAccess,
    )
  );
}

export function isLocalPreviewEnvironment(environmentId?: string | null): boolean {
  if (environmentId?.startsWith(DESKTOP_LOCAL_CONNECTION_ID_PREFIX)) return true;
  if (environmentId && environmentId !== "primary" && !isPrimaryEnvironment(environmentId)) {
    return false;
  }
  const usingRemoteWebSocket =
    typeof window !== "undefined" &&
    new URLSearchParams(window.location?.search ?? "").has("tabsWsUrl");
  return !usingRemoteWebSocket;
}

export async function refreshManualConnectionKinds(): Promise<void> {
  if (refreshInFlight) return refreshInFlight;
  refreshInFlight = (async () => {
    try {
      const entries = await listManualConnections();
      let changed = entries.length !== manualConnectionKinds.size;
      const next = new Map<string, SavedManualConnection["kind"]>();
      for (const entry of entries) {
        next.set(entry.environmentId, entry.kind);
        if (manualConnectionKinds.get(entry.environmentId) !== entry.kind) {
          changed = true;
        }
      }
      manualConnectionKinds.clear();
      for (const [id, kind] of next) {
        manualConnectionKinds.set(id, kind);
      }
      if (changed) notifyResolverListeners();
    } catch {
      // Fail closed when connection catalog storage cannot be read.
    } finally {
      refreshInFlight = null;
    }
  })();
  return refreshInFlight;
}

export function classifyPreviewEnvironment(
  environmentId?: string | null,
): PreviewEnvironmentSupport {
  if (isLocalPreviewEnvironment(environmentId)) return "local";
  if (!hasDesktopPreviewTunnelBridge()) return "unsupported";
  const kind = environmentId ? manualConnectionKinds.get(environmentId) : undefined;
  if (
    environmentId &&
    (kind === "ssh" || kind === "remote") &&
    environmentConfig(environmentId)?.environment.capabilities.remoteLoopbackPreview === true
  ) {
    return "remote-tunnel";
  }
  return "unsupported";
}

export function canOpenDiscoveredServerInBrowser(input: {
  readonly environmentId?: string | null | undefined;
  readonly connected: boolean;
}): boolean {
  const support = classifyPreviewEnvironment(input.environmentId);
  if (support === "local") return input.connected;
  if (support === "remote-tunnel") {
    return (
      input.connected &&
      Boolean(input.environmentId && connectedEnvironmentApi(input.environmentId))
    );
  }
  return false;
}

export function supportsRemotePreviewCompanions(environmentId?: string): boolean {
  return (
    environmentId !== undefined &&
    classifyPreviewEnvironment(environmentId) === "remote-tunnel" &&
    environmentConfig(environmentId)?.environment.capabilities.remoteLoopbackPreviewCompanions ===
      true
  );
}

export function isPreviewBindingDiscovered(
  target: DesktopPreviewTunnelTarget,
  servers = discoveredServersByEnvironment.get(target.environmentId) ?? [],
): boolean {
  const discovered = (port: number, pid: number | undefined) =>
    servers.some(
      (server) =>
        server.port === port &&
        server.pid !== null &&
        (pid === undefined || server.pid === pid) &&
        server.terminal?.threadId === target.threadId &&
        (target.terminalId === undefined || server.terminal.terminalId === target.terminalId),
    );
  return (
    discovered(target.port, target.pid) &&
    (target.companionPorts?.every((entry) => discovered(entry.port, entry.pid)) ?? true)
  );
}

export function updateDiscoveredServersSnapshot(
  environmentId: string,
  nextServers: ReadonlyArray<DiscoveredLocalServer>,
): void {
  const previous = discoveredServersByEnvironment.get(environmentId) ?? [];
  discoveredServersByEnvironment.set(environmentId, nextServers);

  if (isLocalPreviewEnvironment(environmentId)) return;

  const invalidate =
    typeof window !== "undefined" ? window.desktopBridge?.invalidatePreviewTunnel : undefined;
  if (!invalidate) return;

  for (const prev of previous) {
    if (!prev.terminal) continue;
    const stillPresent = nextServers.some(
      (next) =>
        next.port === prev.port &&
        next.pid === prev.pid &&
        next.terminal !== null &&
        next.terminal.threadId === prev.terminal!.threadId &&
        next.terminal.terminalId === prev.terminal!.terminalId,
    );
    if (!stillPresent) {
      void invalidate({
        environmentId: EnvironmentId.make(environmentId),
        threadId: prev.terminal.threadId,
        port: prev.port,
      }).catch(() => undefined);
    }
  }
}

export function clearDiscoveredServersSnapshot(environmentId: string): void {
  discoveredServersByEnvironment.delete(environmentId);
}

export function parseLoopbackUrlPort(rawUrl: string | null | undefined): number | null {
  if (!rawUrl) return null;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    if (!isLoopbackHost(parsed.hostname)) return null;
    const port = parsed.port ? Number(parsed.port) : parsed.protocol === "http:" ? 80 : 443;
    return Number.isInteger(port) && port >= 1 && port <= 65_535 ? port : null;
  } catch {
    return null;
  }
}

async function fetchWebSocketTicket(
  httpBaseUrl: string,
  bearerToken: string,
): Promise<{ status: number; ticket: string | null }> {
  const response = await fetch(new URL("/api/auth/websocket-ticket", httpBaseUrl), {
    method: "POST",
    redirect: "error",
    credentials: "omit",
    headers: {
      Authorization: `Bearer ${bearerToken}`,
      "Content-Type": "application/json",
    },
    body: "{}",
    cache: "no-store",
    signal: AbortSignal.timeout(5_000),
  });
  if (!response.ok) {
    return { status: response.status, ticket: null };
  }
  const body = (await response.json()) as { ticket?: unknown };
  return {
    status: response.status,
    ticket: typeof body.ticket === "string" && body.ticket.length > 0 ? body.ticket : null,
  };
}

const pendingOwnerChecks = new Map<string, Promise<boolean>>();

function verifyPreviewOwner(environmentId: string, httpBaseUrl: string): Promise<boolean> {
  const url = URL.parse(httpBaseUrl);
  if (!url || !["http:", "https:"].includes(url.protocol) || url.username || url.password) {
    return Promise.resolve(false);
  }
  const key = JSON.stringify([environmentId, url.origin]);
  const existing = pendingOwnerChecks.get(key);
  if (existing) return existing;
  const verification = Effect.runPromise(
    fetchRemoteEnvironmentDescriptor({ httpBaseUrl, timeoutMs: 3_000 }).pipe(
      Effect.provide(FetchHttpClient.layer),
      Effect.provideService(FetchHttpClient.RequestInit, {
        redirect: "error",
        cache: "no-store",
        credentials: "omit",
      }),
    ),
  )
    .then(
      (descriptor) => descriptor.environmentId === environmentId,
      () => false,
    )
    .finally(() => pendingOwnerChecks.delete(key));
  pendingOwnerChecks.set(key, verification);
  return verification;
}

export async function resolveRemotePreviewEndpointUrl(
  target: DesktopPreviewTunnelDestination,
): Promise<string | null> {
  if (isLocalPreviewEnvironment(target.environmentId)) return null;
  if (!target.terminalId || !hasDesktopPreviewTunnelBridge()) return null;

  await refreshManualConnectionKinds();
  if (classifyPreviewEnvironment(target.environmentId) !== "remote-tunnel") return null;
  if (!connectedEnvironmentApi(target.environmentId)) return null;
  if (target.pid !== undefined && !supportsRemotePreviewCompanions(target.environmentId))
    return null;
  if (!isPreviewBindingDiscovered(target)) return null;

  let access = await resolveManualConnectionHttpAccess(target.environmentId).catch(() => null);
  if (!access || !(await verifyPreviewOwner(target.environmentId, access.httpBaseUrl))) return null;

  let ticketResult = await fetchWebSocketTicket(access.httpBaseUrl, access.bearerToken).catch(
    () => ({ status: 0, ticket: null }),
  );
  if (ticketResult.status === 401) {
    invalidateManualConnectionHttpAccess(target.environmentId);
    access = await resolveManualConnectionHttpAccess(target.environmentId).catch(() => null);
    if (!access || !(await verifyPreviewOwner(target.environmentId, access.httpBaseUrl)))
      return null;
    ticketResult = await fetchWebSocketTicket(access.httpBaseUrl, access.bearerToken).catch(() => ({
      status: 0,
      ticket: null,
    }));
  }
  if (!ticketResult.ticket) return null;

  // Re-check liveness after minting so a disconnect mid-flight fails closed.
  if (!connectedEnvironmentApi(target.environmentId) || !isPreviewBindingDiscovered(target)) {
    return null;
  }

  const endpoint = new URL(PREVIEW_TUNNEL_PATH, access.httpBaseUrl);
  endpoint.protocol = endpoint.protocol === "https:" ? "wss:" : "ws:";
  endpoint.searchParams.set("threadId", target.threadId);
  endpoint.searchParams.set("port", String(target.port));
  if (target.terminalId) {
    endpoint.searchParams.set("terminalId", target.terminalId);
  }
  if (target.pid !== undefined) endpoint.searchParams.set("pid", String(target.pid));
  endpoint.searchParams.set("wsTicket", ticketResult.ticket);
  return endpoint.toString();
}

export function startDesktopPreviewTunnelHost(): () => void {
  if (started) return () => {};
  started = true;
  void refreshManualConnectionKinds();

  const unsubscribeRegistry = onEnvironmentApiRegistryEvent((event) => {
    if (event.type === "disconnected") {
      clearDiscoveredServersSnapshot(event.environmentId);
      if (!isLocalPreviewEnvironment(event.environmentId)) {
        void window.desktopBridge
          ?.invalidatePreviewTunnel?.({
            environmentId: EnvironmentId.make(event.environmentId),
          })
          .catch(() => undefined);
      }
      notifyResolverListeners();
      return;
    }
    if (!event.primary) {
      void refreshManualConnectionKinds();
    }
    notifyResolverListeners();
  });

  const bridge = typeof window !== "undefined" ? window.desktopBridge : undefined;
  const unsubscribeRequests = bridge?.onPreviewTunnelAccessRequest?.(
    (request: DesktopPreviewTunnelAccessRequest) => {
      void resolveRemotePreviewEndpointUrl(request)
        .catch(() => null)
        .then((endpointUrl) =>
          bridge.respondPreviewTunnelAccess?.({
            requestId: request.requestId,
            endpointUrl,
          }),
        );
    },
  );

  return () => {
    unsubscribeRegistry();
    unsubscribeRequests?.();
    started = false;
  };
}

export function resetPreviewTargetResolverForTesting(): void {
  manualConnectionKinds.clear();
  discoveredServersByEnvironment.clear();
  resolverListeners.clear();
  refreshInFlight = null;
  started = false;
}
