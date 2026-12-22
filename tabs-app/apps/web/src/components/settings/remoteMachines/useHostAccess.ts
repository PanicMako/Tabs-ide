import { useMachineQueryKey } from "~/state/customerProfiles";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthPhoneSharedThreadsScope,
  AuthReviewWriteScope,
  type AuthEnvironmentScope,
  type DesktopTailscaleServeState,
  type PeerLinkAccess,
  type PeerLinkSummary,
  type ServerDirectEndpoint,
} from "@tabs/contracts";
import { directPeerOrigin } from "@tabs/shared/hostClassification";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import {
  DIRECT_PEER_MANAGEMENT_PAIRING_SCOPES,
  DIRECT_SETTINGS_PAIRING_SCOPES,
} from "~/connection/manualConnections";
import { createPeerLinkInvite, listPeerLinks, unlinkPeerEnvironment } from "~/connection/peerLinks";
import { useConfirm } from "~/hooks/useConfirm";
import { useSettings, useUpdateSettings } from "~/hooks/useSettings";
import { primaryVoiceConnection } from "~/speech/primaryVoiceConnection";
import { useServerConfig } from "~/state/settings";
import { toastManager } from "~/components/ui/toast";
import {
  buildPairingLinkUrl,
  describeAccessClient,
  ENDPOINT_KIND_LABEL,
} from "../remoteAccess.logic";

export interface PairingLink {
  readonly id: string;
  readonly scopes?: readonly AuthEnvironmentScope[];
  readonly label?: string;
  readonly createdAt: string;
  readonly expiresAt: string;
}

export interface ClientSession {
  readonly sessionId: string;
  readonly scopes?: readonly AuthEnvironmentScope[];
  readonly client: {
    readonly label?: string;
    readonly deviceType?: string;
    readonly os?: string;
    readonly browser?: string;
  };
  readonly lastConnectedAt: string | null;
  readonly issuedAt: string;
  readonly connected: boolean;
  readonly current: boolean;
}

export type PhoneAccessLevel = "phone-shared" | "phone-all";
export type HostAccessLevel = "standard" | "settings" | "peer-management" | PhoneAccessLevel;

const PHONE_GRANTS = {
  "phone-shared": [AuthPhoneSharedThreadsScope],
  "phone-all": [AuthOrchestrationReadScope, AuthOrchestrationOperateScope, AuthReviewWriteScope],
} as const;

export function isPhoneLevel(level: HostAccessLevel): level is PhoneAccessLevel {
  return level === "phone-shared" || level === "phone-all";
}

function matchesPhoneGrant(level: PhoneAccessLevel, scopes?: readonly AuthEnvironmentScope[]) {
  const expected = PHONE_GRANTS[level];
  return scopes?.length === expected.length && expected.every((scope) => scopes.includes(scope));
}

export function phoneAccessLabel(scopes?: readonly AuthEnvironmentScope[]) {
  if (matchesPhoneGrant("phone-shared", scopes)) return ACCESS_LEVEL_COPY["phone-shared"].label;
  if (matchesPhoneGrant("phone-all", scopes)) return ACCESS_LEVEL_COPY["phone-all"].label;
  return null;
}

export type FreshPairing = {
  readonly id: string;
  readonly level: HostAccessLevel;
  readonly address: string;
  /** The one-time pairing code (the credential). */
  readonly credential: string;
  /** Desktop grants with elevated permissions require manual entry. */
  readonly url: string | null;
  readonly expiresAt: string;
  /** When this page made it, so a draining ring knows the full span. */
  readonly madeAt: number;
};

export interface TailscaleStatus {
  readonly available: boolean;
  readonly running: boolean;
  readonly magicDnsName: string | null;
  readonly ipv4: string | null;
  readonly serve?: DesktopTailscaleServeState;
}

export type ReachTone = "ok" | "warn" | "idle" | "checking";

export interface ReachSummary {
  readonly tone: ReachTone;
  /** True when at least one address other devices can use exists right now. */
  readonly open: boolean;
  readonly title: string;
  readonly detail: string;
  readonly action: { readonly label: string; readonly run: () => void } | null;
}

export interface LinkedInvite {
  readonly credential: string;
  readonly expiresAt: string;
  readonly access: PeerLinkAccess;
}

/** One shared key per endpoint, so every version (and every remount) reuses the same fetch. */
export const HOST_QUERY_KEYS = {
  pairingLinks: ["remote-machines", "host", "pairing-links"],
  clients: ["remote-machines", "host", "clients"],
  peerLinks: ["remote-machines", "host", "peer-links"],
  tailscale: ["remote-machines", "host", "tailscale"],
} as const;
/** Data is fresh for 15 s; polling is 20 s, paused while the window is hidden. */
export const HOST_STALE_MS = 15_000;
export const HOST_POLL_MS = 20_000;
const TAILSCALE_DOWNLOAD_URL = "https://tailscale.com/download";

export const ACCESS_LEVEL_COPY: Record<
  HostAccessLevel,
  { readonly label: string; readonly short: string; readonly description: string }
> = {
  standard: {
    label: "Run and answer threads",
    short: "Run threads",
    description:
      "Can see all projects and threads, run agents, edit files, review changes and use terminals on this machine.",
  },
  settings: {
    label: "Full access, including settings",
    short: "Full access",
    description:
      "Includes all threads, files and terminals, plus settings, Linear accounts and project bindings.",
  },
  "peer-management": {
    label: "Manage linked environments",
    short: "Linked environments",
    description:
      "Includes all threads, files and terminals, plus inviting, linking and unlinking environments. Requires HTTPS or loopback.",
  },
  "phone-shared": {
    label: "Shared threads only",
    short: "Shared only",
    description:
      "Opens in your phone’s browser. Use Share with device to choose threads the phone can read and stop. Supervised threads also allow replies and approvals.",
  },
  "phone-all": {
    label: "All threads",
    short: "All threads",
    description:
      "Scan in T3 Code Mobile to see every project and thread, run agents, edit files and review changes on this machine. Direct terminal access and pairing administration are off.",
  },
};

class PairingSettingsRequestError extends Error {}

/** Calls this window's own server, on the same connection voice input uses. */
async function accessRequest<T>(
  path: string,
  init?: { method: "POST"; body?: unknown; settingsPairing?: boolean },
) {
  const connection = await primaryVoiceConnection();
  const response = await fetch(new URL(path, connection.httpBaseUrl), {
    method: init?.method ?? "GET",
    headers: {
      "Content-Type": "application/json",
      ...(connection.httpAuthorization?._tag === "Bearer"
        ? { Authorization: `Bearer ${connection.httpAuthorization.token}` }
        : {}),
    },
    ...(init ? { body: JSON.stringify(init.body ?? {}) } : {}),
    credentials: "include",
    redirect: "error",
    cache: "no-store",
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) {
    if (init?.settingsPairing && (response.status === 401 || response.status === 403)) {
      throw new PairingSettingsRequestError(
        "Open Connections on the owning desktop with permission to manage access and edit settings.",
      );
    }
    if (init?.settingsPairing && [400, 404, 405, 422].includes(response.status)) {
      throw new PairingSettingsRequestError(
        "Update the owning server to make a code with settings access.",
      );
    }
    throw new Error(`The server answered ${response.status}.`);
  }
  return (await response.json()) as T;
}

function fail(title: string, error: unknown) {
  toastManager.add({
    type: "error",
    title,
    description: error instanceof Error ? error.message : "Try again.",
  });
}

export function deviceDisplayName(client: ClientSession["client"]) {
  return describeAccessClient(client);
}

export function endpointLabel(endpoint: ServerDirectEndpoint) {
  return ENDPOINT_KIND_LABEL[endpoint.kind] ?? endpoint.kind;
}

export function endpointHost(httpBaseUrl: string) {
  try {
    return new URL(httpBaseUrl).host;
  } catch {
    return httpBaseUrl;
  }
}

/**
 * Everything the "this Mac's access" versions need, from the real server and desktop bridge:
 * Tailscale status, reachable addresses, one-time pairing links/codes, paired devices and
 * linked environments. Reads go through shared react-query keys (one per endpoint, 15 s fresh,
 * 20 s poll while visible); every mutation refetches straight away instead of polling harder.
 */
export function useHostAccess() {
  const isDesktop = typeof window !== "undefined" && !!window.desktopBridge;
  const config = useServerConfig();
  const advertised = config?.directEndpoints ?? EMPTY_ENDPOINTS;
  const { confirm, confirmDialog } = useConfirm();
  const queryClient = useQueryClient();
  const polling = {
    staleTime: HOST_STALE_MS,
    refetchInterval: HOST_POLL_MS,
    refetchIntervalInBackground: false,
  } as const;

  // Tailscale
  const tailscaleQuery = useQuery({
    queryKey: HOST_QUERY_KEYS.tailscale,
    queryFn: () => window.desktopBridge!.getTailscaleStatus(),
    enabled: isDesktop,
    retry: false,
    ...polling,
  });
  const tailscale: TailscaleStatus | null = tailscaleQuery.data ?? null;
  const tailscaleLoading = isDesktop && tailscaleQuery.isPending;
  const serve = useMutation({
    mutationFn: async (enabled: boolean) => {
      const change = window.desktopBridge?.setTailscaleServeEnabled;
      if (!change) throw new Error("This version of Tabs cannot manage Tailscale.");
      await queryClient.cancelQueries({ queryKey: HOST_QUERY_KEYS.tailscale });
      return change(enabled);
    },
    onSuccess(result) {
      queryClient.setQueryData<TailscaleStatus>(
        HOST_QUERY_KEYS.tailscale,
        (current) => current && { ...current, serve: result },
      );
      if (result.enabled && result.endpointUrl) chooseAddress(result.endpointUrl);
    },
    onError() {
      void refetchTailscale();
    },
  });
  const serveUrl =
    !tailscaleQuery.isError && tailscale?.serve?.enabled ? tailscale.serve.endpointUrl : null;
  const endpoints = useMemo<readonly ServerDirectEndpoint[]>(
    () =>
      serveUrl && !advertised.some((entry) => entry.httpBaseUrl === serveUrl)
        ? [{ kind: "tailnet", httpBaseUrl: serveUrl }, ...advertised]
        : advertised,
    [advertised, serveUrl],
  );

  const openTailscaleDownload = useCallback(() => {
    window.desktopBridge?.openExternal(TAILSCALE_DOWNLOAD_URL);
  }, []);
  const { refetch: refetchTailscale } = tailscaleQuery;
  const recheckTailscale = useCallback(() => void refetchTailscale(), [refetchTailscale]);

  // Address
  const [endpointUrl, setEndpointUrl] = useState<string | null>(null);
  const chosen =
    endpoints.find((entry) => entry.httpBaseUrl === endpointUrl)?.httpBaseUrl ??
    endpoints.find((entry) => entry.kind === "tailnet")?.httpBaseUrl ??
    endpoints[0]?.httpBaseUrl ??
    null;

  const reach = useMemo<ReachSummary>(() => {
    const hasTailnet = endpoints.some((entry) => entry.kind === "tailnet");
    const get = tailscale && !tailscale.available;
    const off = tailscale?.available && !tailscale.running;
    const action = get
      ? { label: "Get Tailscale", run: openTailscaleDownload }
      : off
        ? { label: "Check again", run: recheckTailscale }
        : null;
    if (isDesktop && tailscaleLoading && endpoints.length === 0) {
      return {
        tone: "checking",
        open: false,
        title: "Checking Tailscale",
        detail: "One moment.",
        action: null,
      };
    }
    if (endpoints.length === 0) {
      return {
        tone: "idle",
        open: false,
        title: "Only this Mac can reach itself",
        detail: get
          ? "Install Tailscale to make a private network between your own devices, then start Tabs on it."
          : off
            ? "Tailscale is turned off. Turn it on, then Tabs can share this Mac over it."
            : "Use a private Tailscale address so your other devices can reach Tabs.",
        action,
      };
    }
    if (hasTailnet) {
      return {
        tone: "ok",
        open: true,
        title: "Reachable over Tailscale",
        detail: "Other devices use this address from anywhere you are signed in to Tailscale.",
        action: null,
      };
    }
    return {
      tone: "warn",
      open: true,
      title: "Reachable on this network only",
      detail: get
        ? "Tailscale is not installed, so only devices on this network can connect. Tailscale adds a private, encrypted address that works anywhere."
        : off
          ? "Tailscale is turned off, so only devices on this network can connect."
          : "Only devices on the same network can connect right now.",
      action,
    };
  }, [endpoints, isDesktop, openTailscaleDownload, recheckTailscale, tailscale, tailscaleLoading]);

  // Pairing links and paired devices
  const [fresh, setFresh] = useState<FreshPairing | null>(null);
  const [creating, setCreating] = useState<HostAccessLevel | null>(null);
  const creatingRef = useRef(false);
  const [revoking, setRevoking] = useState<ReadonlySet<string>>(EMPTY_SET);
  const markRevoking = useCallback((id: string, on: boolean) => {
    setRevoking((current) => {
      const next = new Set(current);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  }, []);
  const linksQuery = useQuery({
    queryKey: HOST_QUERY_KEYS.pairingLinks,
    queryFn: async () => {
      const rows = await accessRequest<PairingLink[]>("/api/auth/pairing-links");
      // Avoid retaining the one-time secrets returned by the access API in the query cache.
      return rows.map(({ id, scopes, label, createdAt, expiresAt }) => ({
        id,
        ...(scopes ? { scopes } : {}),
        ...(label ? { label } : {}),
        createdAt,
        expiresAt,
      }));
    },
    retry: false,
    ...polling,
  });
  const clientsQuery = useQuery({
    queryKey: HOST_QUERY_KEYS.clients,
    queryFn: () => accessRequest<ClientSession[]>("/api/auth/clients"),
    retry: false,
    ...polling,
  });
  const links = linksQuery.data ?? EMPTY_LINKS;
  const validFresh =
    fresh &&
    fresh.address === chosen &&
    !linksQuery.isError &&
    links.some(
      (link) =>
        link.id === fresh.id &&
        (!isPhoneLevel(fresh.level) || matchesPhoneGrant(fresh.level, link.scopes)),
    )
      ? fresh
      : null;
  // Discard the secret when the grant disappears or its address goes away.
  if (fresh && !validFresh) setFresh(null);
  useEffect(() => {
    if (!validFresh) return;
    const timer = window.setTimeout(
      () => setFresh((code) => (code === validFresh ? null : code)),
      Math.max(0, Date.parse(validFresh.expiresAt) - Date.now()),
    );
    return () => window.clearTimeout(timer);
  }, [validFresh]);
  const clients = clientsQuery.data ?? EMPTY_CLIENTS;
  const loaded = !linksQuery.isPending && !clientsQuery.isPending;
  const loadErrorRaw = clientsQuery.error ?? linksQuery.error;
  const loadError =
    loadErrorRaw instanceof Error
      ? loadErrorRaw.message
      : loadErrorRaw
        ? "Could not load access."
        : null;

  const refresh = useCallback(
    () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: HOST_QUERY_KEYS.pairingLinks }),
        queryClient.invalidateQueries({ queryKey: HOST_QUERY_KEYS.clients }),
      ]),
    [queryClient],
  );

  const chooseAddress = useCallback(
    (value: string) => {
      if (value === chosen) return;
      setEndpointUrl(value);
      setFresh(null);
    },
    [chosen],
  );

  const createPairing = useCallback(
    async (level: HostAccessLevel, label?: string) => {
      if (!chosen || creatingRef.current || (level !== "standard" && !isDesktop)) return;
      if (level === "peer-management" && directPeerOrigin(chosen) === null) return;
      if (isPhoneLevel(level) && !chosen.startsWith("https://")) return;
      creatingRef.current = true;
      setCreating(level);
      try {
        const trimmed = label?.trim();
        const result = await accessRequest<{ id: string; credential: string; expiresAt: string }>(
          "/api/auth/pairing-token",
          {
            method: "POST",
            body: isPhoneLevel(level)
              ? {
                  scopes: PHONE_GRANTS[level],
                  label: trimmed || (level === "phone-all" ? "T3 Code Mobile" : "Phone"),
                }
              : level === "settings"
                ? { scopes: DIRECT_SETTINGS_PAIRING_SCOPES, label: "Desktop settings access" }
                : level === "peer-management"
                  ? {
                      scopes: DIRECT_PEER_MANAGEMENT_PAIRING_SCOPES,
                      label: "Desktop linked-environment access",
                    }
                  : trimmed
                    ? { label: trimmed }
                    : {},
            settingsPairing: level === "settings",
          },
        );
        await refresh();
        if (isPhoneLevel(level)) {
          const query = queryClient.getQueryState<readonly PairingLink[]>(
            HOST_QUERY_KEYS.pairingLinks,
          );
          const issued = query?.data?.find((link) => link.id === result.id);
          if (query?.status !== "success" || !matchesPhoneGrant(level, issued?.scopes)) {
            // Never display a credential that a different server issued with broader access.
            await accessRequest("/api/auth/pairing-links/revoke", {
              method: "POST",
              body: { id: result.id },
            });
            await refresh();
            throw new Error(
              "Could not verify phone access. Check the server version and try again.",
            );
          }
        }
        setFresh({
          id: result.id,
          level,
          address: chosen,
          credential: result.credential,
          url:
            level === "standard" || isPhoneLevel(level)
              ? buildPairingLinkUrl(chosen, result.credential)
              : null,
          expiresAt: result.expiresAt,
          madeAt: Date.now(),
        });
      } catch (error) {
        if (level === "settings" && !(error instanceof PairingSettingsRequestError)) {
          fail("Could not make a desktop code", new Error("Try again on the owning desktop."));
        } else {
          fail(
            level === "standard" || isPhoneLevel(level)
              ? "Could not make a pairing link"
              : "Could not make a desktop code",
            error,
          );
        }
      } finally {
        creatingRef.current = false;
        setCreating(null);
      }
    },
    [chosen, isDesktop, queryClient, refresh],
  );

  const revokeLink = useCallback(
    async (id: string) => {
      if (revoking.has(id)) return;
      markRevoking(id, true);
      try {
        await accessRequest("/api/auth/pairing-links/revoke", { method: "POST", body: { id } });
        setFresh((previous) => (previous?.id === id ? null : previous));
        await refresh();
        toastManager.add({ type: "success", title: "Pairing link revoked" });
      } catch (error) {
        fail("Could not revoke the link", error);
      } finally {
        markRevoking(id, false);
      }
    },
    [markRevoking, refresh, revoking],
  );

  const revokeClient = useCallback(
    async (client: ClientSession) => {
      const { name } = describeAccessClient(client.client);
      if (!(await confirm(`Sign ${name} out?\n\nIt will need a new pairing link to come back.`)))
        return;
      if (revoking.has(client.sessionId)) return;
      markRevoking(client.sessionId, true);
      try {
        await accessRequest("/api/auth/clients/revoke", {
          method: "POST",
          body: { sessionId: client.sessionId },
        });
        await refresh();
        toastManager.add({ type: "success", title: `${name} signed out` });
      } catch (error) {
        fail("Could not sign that device out", error);
      } finally {
        markRevoking(client.sessionId, false);
      }
    },
    [confirm, markRevoking, refresh, revoking],
  );

  const others = useMemo(() => clients.filter((client) => !client.current), [clients]);
  const revokeOthers = useCallback(async () => {
    if (
      !(await confirm(
        others.length === 1
          ? "Sign out 1 other device?"
          : `Sign out ${others.length} other devices?`,
      ))
    )
      return;
    try {
      await accessRequest("/api/auth/clients/revoke-others", { method: "POST" });
      void refresh();
      toastManager.add({ type: "success", title: "Other devices signed out" });
    } catch (error) {
      fail("Could not sign the other devices out", error);
    }
  }, [confirm, others.length, refresh]);

  // Linked environments
  const settings = useSettings();
  const { updateSettings } = useUpdateSettings();
  const linkedSupported = config?.environment.capabilities.peerLinks === true;
  const linkedQuery = useQuery({
    queryKey: useMachineQueryKey(HOST_QUERY_KEYS.peerLinks),
    queryFn: () => listPeerLinks(),
    enabled: linkedSupported,
    retry: false,
    ...polling,
  });
  const linked = linkedQuery.data ?? null;
  const linkedError = linkedQuery.error
    ? linkedQuery.error instanceof Error
      ? linkedQuery.error.message
      : "Try again."
    : null;
  const [linkedBusy, setLinkedBusy] = useState<string | null>(null);
  const [invite, setInvite] = useState<LinkedInvite | null>(null);
  const [inviting, setInviting] = useState(false);
  const refreshLinked = useCallback(
    () => queryClient.invalidateQueries({ queryKey: HOST_QUERY_KEYS.peerLinks }),
    [queryClient],
  );

  const createInvite = useCallback(
    async (access: PeerLinkAccess, allowClientPairing: boolean) => {
      if (inviting) return;
      setInviting(true);
      try {
        const result = await createPeerLinkInvite({
          access,
          ...(access === "operate" && allowClientPairing ? { allowClientPairing } : {}),
        });
        setInvite({
          credential: result.credential,
          expiresAt: new Date(result.expiresAt.epochMilliseconds).toISOString(),
          access,
        });
      } catch (error) {
        fail("Could not make a pairing code", error);
      } finally {
        setInviting(false);
      }
    },
    [inviting],
  );

  const unlink = useCallback(
    async (link: PeerLinkSummary) => {
      if (!(await confirm(`Unlink ${link.label}?`))) return;
      setLinkedBusy(link.environmentId);
      try {
        const { removed, endedThere } = await unlinkPeerEnvironment(link.environmentId);
        if (removed && !endedThere) {
          toastManager.add({
            type: "warning",
            title: "Link removed from this machine",
            description:
              "The peer could not confirm revocation. Revoke its session from Remote Machines there.",
          });
        }
        await refreshLinked();
      } catch (error) {
        fail("Could not unlink environment", error);
      } finally {
        setLinkedBusy(null);
      }
    },
    [confirm, refreshLinked],
  );

  return {
    isDesktop,
    confirmDialog,
    endpoints,
    chosen,
    chooseAddress,
    reach,
    tailscale,
    canManageServe: Boolean(
      isDesktop && window.desktopBridge?.setTailscaleServeEnabled && tailscale?.running,
    ),
    serveBusy: serve.isPending,
    serveError: serve.isError
      ? "Could not change private access. Check Tailscale and try again."
      : tailscale?.serve?.error,
    setServeEnabled: serve.mutate,
    tailscaleChecking: tailscaleQuery.isFetching,
    recheckTailscale,
    revoking,
    fresh: validFresh,
    creating,
    createPairing,
    links,
    revokeLink,
    clients,
    others,
    loaded,
    loadError,
    revokeClient,
    revokeOthers,
    refresh,
    linkedSupported,
    linked,
    linkedError,
    linkedBusy,
    linkedEnabled: settings.linkedEnvironmentsEnabled,
    setLinkedEnabled: (enabled: boolean) => updateSettings({ linkedEnvironmentsEnabled: enabled }),
    refreshLinked,
    invite,
    inviting,
    createInvite,
    clearInvite: () => setInvite(null),
    unlink,
  };
}

const EMPTY_ENDPOINTS: ReadonlyArray<ServerDirectEndpoint> = [];
const EMPTY_SET: ReadonlySet<string> = new Set();
const EMPTY_LINKS: ReadonlyArray<PairingLink> = [];
const EMPTY_CLIENTS: ReadonlyArray<ClientSession> = [];

export type HostAccess = ReturnType<typeof useHostAccess>;
