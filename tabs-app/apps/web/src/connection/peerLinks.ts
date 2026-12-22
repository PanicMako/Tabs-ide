import {
  type EnvironmentId,
  OrchestrationV2GetTurnItemResult,
  PeerThreadSnapshot,
  OrchestrationV2ThreadHistoryPage,
  PEER_RECEIVE_THREAD_ACTION_PATH,
  PEER_RECEIVE_THREAD_HISTORY_PATH,
  PEER_RECEIVE_THREAD_ITEM_PATH,
  PEER_RECEIVE_THREAD_PATH,
  PEER_RECEIVE_THREAD_STREAM_PATH,
  PEER_RECEIVE_THREADS_PATH,
  PEER_THREAD_ACTION_PATH,
  PEER_THREAD_HISTORY_PATH,
  PEER_THREAD_ITEM_PATH,
  PEER_THREAD_PATH,
  PEER_THREAD_STREAM_PATH,
  PEER_THREAD_SHARES_PATH,
  PEER_THREADS_PATH,
  PEER_LINK_INVITE_PATH,
  PEER_LINK_NAMES_PATH,
  PEER_LINK_PAIR_CLIENT_PATH,
  PEER_LINK_UNLINK_PATH,
  PEER_LINKS_PATH,
  PeerLink,
  PeerLinkCreateInput,
  PeerLinkClientPairingResult,
  PeerLinkError,
  PeerLinkInvite,
  PeerLinkInviteInput,
  PeerLinkList,
  PeerLinkName,
  PeerLinkRemoveResult,
  type PeerThreadAction,
  PeerThreadError,
  PeerThreadIds,
  PeerThreadManifest,
  PeerThreadLiveUpdate,
  type PeerThreadRef,
  PeerThreadShares,
  type PeerThreadShareChange,
  type ThreadId,
  type TurnItemId,
} from "@tabs/contracts";
import * as Redacted from "effect/Redacted";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { primaryVoiceConnection } from "../speech/primaryVoiceConnection";
import {
  isPersonalProfile,
  machineAllowed,
  ProfileMachineError,
  subscribeCustomerProfiles,
} from "./customerProfiles";
import {
  connectEnvironmentApi,
  connectedEnvironmentIds,
  isPrimaryEnvironment,
} from "./environmentApiRegistry";
import {
  invalidateManualConnectionHttpAccess,
  listManualConnections,
  registerLinkedPeerRemote,
  resolveManualConnectionHttpAccess,
} from "./manualConnections";

export interface LinkedThreadOpenTarget {
  readonly environmentId: EnvironmentId;
  readonly threadId?: ThreadId;
  readonly viaEnvironmentId?: EnvironmentId | undefined;
}

export type PeerThreadTarget = PeerThreadRef & Pick<LinkedThreadOpenTarget, "viaEnvironmentId">;

export type SharedPhoneThreadTarget = {
  readonly threadId: ThreadId;
  readonly sharedPhone: true;
  readonly environmentId?: never;
  readonly viaEnvironmentId?: never;
};

export type ReadableThreadTarget = PeerThreadTarget | SharedPhoneThreadTarget;

const sharedPhone = { sharedPhone: true } as const;
type PeerRoute = {
  readonly environmentId?: EnvironmentId;
  readonly viaEnvironmentId?: EnvironmentId | undefined;
  readonly manageLinks?: boolean;
};
type RequestSource = typeof sharedPhone | PeerRoute;

async function peerSource(viaEnvironmentId?: EnvironmentId) {
  if (isPrimaryEnvironment(viaEnvironmentId)) {
    const primary = await primaryVoiceConnection();
    return {
      httpBaseUrl: primary.httpBaseUrl,
      bearerToken:
        primary.httpAuthorization?._tag === "Bearer" ? primary.httpAuthorization.token : null,
    };
  }
  if (!viaEnvironmentId) throw new Error("Choose a source environment.");
  return resolveManualConnectionHttpAccess(viaEnvironmentId);
}

async function requestSource(source: RequestSource) {
  if ("sharedPhone" in source) {
    return {
      httpBaseUrl: window.location.origin,
      bearerToken: null,
      fetchOptions: { credentials: "same-origin", mode: "same-origin" } as const,
      viaEnvironmentId: undefined,
    };
  }
  return {
    ...(await peerSource(source.viaEnvironmentId)),
    fetchOptions: { credentials: "include" } as const,
    viaEnvironmentId: source.viaEnvironmentId,
  };
}

class PeerClientPairingUnavailable extends Error {}

/** The peer no longer authorizes this content or cannot verify its identity. */
export class PeerThreadAccessError extends Error {}

function peerRouteAllowed({ environmentId, viaEnvironmentId }: PeerRoute) {
  return (
    (environmentId === undefined || machineAllowed(environmentId)) &&
    (viaEnvironmentId === undefined ||
      isPrimaryEnvironment(viaEnvironmentId) ||
      machineAllowed(viaEnvironmentId))
  );
}

function blockedPeer() {
  return new PeerThreadAccessError("This machine is unavailable in the current profile.");
}

/** Revocation is final for this request, even if the user switches back before it resolves. */
async function withPeerAccess<A>(
  source: RequestSource,
  signal: AbortSignal | undefined,
  run: (signal: AbortSignal) => Promise<A>,
): Promise<A> {
  if ("sharedPhone" in source) return run(signal ?? new AbortController().signal);
  const access = new AbortController();
  const check = () => {
    if (!peerRouteAllowed(source)) {
      access.abort(blockedPeer());
    } else if (source.manageLinks && !isPersonalProfile()) {
      access.abort(new ProfileMachineError("Switch to Personal to manage linked machines."));
    }
  };
  check();
  access.signal.throwIfAborted();
  const unsubscribe = subscribeCustomerProfiles(check);
  try {
    const result = await run(signal ? AbortSignal.any([signal, access.signal]) : access.signal);
    access.signal.throwIfAborted();
    return result;
  } catch (error) {
    access.signal.throwIfAborted();
    throw error;
  } finally {
    unsubscribe();
  }
}

const deniedPeerReasons = new Set([
  "denied",
  "missing",
  "expired",
  "revoked",
  "unknown_link",
  "wrong_environment",
  "disabled",
  "incompatible",
]);

function peerResponseError(status: number, body: unknown) {
  const decoded = Schema.decodeUnknownOption(Schema.Union([PeerLinkError, PeerThreadError]))(body);
  const refused = Option.getOrUndefined(decoded);
  const permissionDenied = status === 401 || status === 403;
  const message =
    refused?.message ??
    (permissionDenied
      ? "This connection does not have permission for the linked environment operation."
      : `The server could not complete the request (${status}).`);
  return permissionDenied ||
    status === 404 ||
    status === 410 ||
    (refused && deniedPeerReasons.has(refused.reason))
    ? new PeerThreadAccessError(message)
    : new Error(message);
}

export function requestPeerLinkApi<A>(
  path: typeof PEER_LINKS_PATH | typeof PEER_LINK_INVITE_PATH | typeof PEER_LINK_UNLINK_PATH,
  schema: Schema.Decoder<A>,
  body: unknown,
  signal?: AbortSignal,
) {
  return requestJson({ manageLinks: true }, path, schema, body, signal);
}

function requestJson<A>(
  source: RequestSource,
  path: string,
  schema: Schema.Decoder<A>,
  body?: unknown,
  signal?: AbortSignal,
) {
  return withPeerAccess(source, signal, async (signal) => {
    const connection = await requestSource(source);
    signal.throwIfAborted();
    const { viaEnvironmentId } = connection;
    const response = await fetch(new URL(path, connection.httpBaseUrl), {
      method: body === undefined ? "GET" : "POST",
      ...connection.fetchOptions,
      cache: "no-store",
      redirect: "error",
      headers: {
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        ...(connection.bearerToken ? { Authorization: `Bearer ${connection.bearerToken}` } : {}),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.any([AbortSignal.timeout(45_000), signal]),
    }).catch((error: unknown) => {
      if (viaEnvironmentId && !signal.aborted)
        invalidateManualConnectionHttpAccess(viaEnvironmentId);
      throw error;
    });
    const result: unknown = await response.json().catch(() => null);
    signal.throwIfAborted();
    if (path === PEER_LINK_PAIR_CLIENT_PATH && [404, 405].includes(response.status)) {
      throw new PeerClientPairingUnavailable();
    }
    if (!response.ok) {
      if (response.status === 401 && viaEnvironmentId) {
        invalidateManualConnectionHttpAccess(viaEnvironmentId);
      }
      throw peerResponseError(response.status, result);
    }
    try {
      return Schema.decodeUnknownSync(Schema.toCodecJson(schema))(result);
    } catch (error) {
      if (path === PEER_LINK_PAIR_CLIENT_PATH) throw new PeerClientPairingUnavailable();
      throw error;
    }
  });
}

/** Only the profile editor needs the full inventory, including currently hidden machines. */
export const listAllPeerLinks = () => requestJson({}, PEER_LINKS_PATH, PeerLinkList);

export async function listPeerLinks(): Promise<typeof PeerLinkList.Type> {
  const { links, canManage } = await listAllPeerLinks();
  return { links: links.filter(peerRouteAllowed), canManage: canManage && isPersonalProfile() };
}

export async function listPeerLinkNames(
  viaEnvironmentId?: EnvironmentId,
): Promise<readonly (typeof PeerLinkName.Type)[]> {
  const names = await requestJson(
    { viaEnvironmentId },
    PEER_LINK_NAMES_PATH,
    Schema.Array(PeerLinkName),
  );
  return names.filter(peerRouteAllowed);
}

export const createPeerLinkInvite = (input: typeof PeerLinkInviteInput.Encoded) =>
  requestPeerLinkApi(PEER_LINK_INVITE_PATH, PeerLinkInvite, input);

export const linkPeerEnvironment = (input: typeof PeerLinkCreateInput.Encoded) =>
  requestPeerLinkApi(PEER_LINKS_PATH, PeerLink, input);

const peerUnlinkListeners = new Set<(environmentId: EnvironmentId) => void>();

export function subscribeToPeerEnvironmentUnlinks(
  listener: (environmentId: EnvironmentId) => void,
) {
  peerUnlinkListeners.add(listener);
  return () => {
    peerUnlinkListeners.delete(listener);
  };
}

export async function unlinkPeerEnvironment(environmentId: EnvironmentId) {
  const result = await requestPeerLinkApi(PEER_LINK_UNLINK_PATH, PeerLinkRemoveResult, {
    environmentId,
  });
  const target = readLinkedThreadTarget();
  if (target?.environmentId === environmentId && isPrimaryEnvironment(target.viaEnvironmentId)) {
    openLinkedThread(null);
  }
  for (const listener of peerUnlinkListeners) listener(environmentId);
  return result;
}

type LinkedPeerConnection =
  | { readonly type: "connected" }
  | { readonly type: "manual"; readonly urls: readonly string[]; readonly message: string };

const pendingPeerConnections = new Map<string, Promise<LinkedPeerConnection>>();

type ManualPairing = { readonly host: string; readonly pairingCode: string };

async function pairLinkedPeer(
  target: LinkedThreadOpenTarget,
  signal: AbortSignal,
  manual?: ManualPairing,
) {
  const { environmentId } = target;
  if (manual) {
    await registerLinkedPeerRemote({
      urls: [manual.host],
      pairingCode: manual.pairingCode,
      expectedEnvironmentId: environmentId,
      signal,
    });
    return;
  }
  const pairing = await requestJson(
    target,
    PEER_LINK_PAIR_CLIENT_PATH,
    PeerLinkClientPairingResult,
    { environmentId },
    signal,
  ).catch((error: unknown) => ({
    type: "manual" as const,
    urls: [],
    message:
      error instanceof PeerClientPairingUnavailable
        ? "This server does not support automatic desktop pairing."
        : error instanceof Error
          ? error.message
          : "Automatic desktop pairing failed.",
  }));
  signal.throwIfAborted();
  if ("message" in pairing) return pairing;
  if (pairing.environmentId !== environmentId) {
    throw new Error("The pairing response named a different environment.");
  }
  if (pairing.type === "manual") {
    return {
      type: "manual" as const,
      urls: pairing.urls,
      message: "This link does not support automatic desktop pairing.",
    };
  }
  if (pairing.expiresAt.epochMilliseconds <= Date.now()) {
    throw new Error("The pairing code expired. Try opening the environment again.");
  }
  try {
    await registerLinkedPeerRemote({
      urls: pairing.urls,
      pairingCode: Redacted.value(pairing.credential),
      expectedEnvironmentId: environmentId,
      signal,
    });
  } catch (error) {
    return {
      type: "manual" as const,
      urls: pairing.urls,
      message: error instanceof Error ? error.message : "Could not pair with this environment.",
    };
  }
}

export function connectLinkedPeer(
  target: LinkedThreadOpenTarget,
  manual?: ManualPairing,
): Promise<LinkedPeerConnection> {
  const { environmentId, viaEnvironmentId } = target;
  if (!peerRouteAllowed(target)) return Promise.reject(blockedPeer());
  if (!window.desktopBridge) {
    return Promise.reject(new Error("Open the linked environment from the Tabs desktop app."));
  }
  const key = JSON.stringify([
    isPrimaryEnvironment(viaEnvironmentId) ? null : viaEnvironmentId,
    environmentId,
  ]);
  const existing = pendingPeerConnections.get(key);
  if (existing) return existing;
  const pending = withPeerAccess<LinkedPeerConnection>(target, undefined, async (signal) => {
    if (!connectedEnvironmentIds().includes(environmentId)) {
      const saved = (await listManualConnections()).find(
        (connection) => connection.environmentId === environmentId,
      );
      signal.throwIfAborted();
      if (saved && saved.kind !== "remote") {
        throw new Error("Connect to the saved environment from Connections first.");
      }
      if (!saved) {
        const fallback = await withPeerAccess(
          { ...target, manageLinks: true },
          signal,
          (pairingSignal) => pairLinkedPeer(target, pairingSignal, manual),
        );
        if (fallback) return fallback;
      }
      signal.throwIfAborted();
      await connectEnvironmentApi(environmentId);
    }
    return { type: "connected" };
  }).finally(() => {
    if (pendingPeerConnections.get(key) === pending) pendingPeerConnections.delete(key);
  });
  pendingPeerConnections.set(key, pending);
  return pending;
}

function withQuery(path: string, query: Readonly<Record<string, string>>) {
  return `${path}?${new URLSearchParams(query)}`;
}

export const listPeerThreads = (
  environmentId: EnvironmentId,
  signal?: AbortSignal,
  viaEnvironmentId?: EnvironmentId,
) =>
  requestJson(
    { environmentId, viaEnvironmentId },
    withQuery(PEER_THREADS_PATH, { environmentId }),
    PeerThreadManifest,
    undefined,
    signal,
  );

export const listSharedPhoneThreads = (signal?: AbortSignal) =>
  requestJson(sharedPhone, PEER_RECEIVE_THREADS_PATH, PeerThreadManifest, undefined, signal);

export const actOnSharedPhoneThread = (action: Exclude<PeerThreadAction, { type: "launch" }>) =>
  requestJson(sharedPhone, PEER_RECEIVE_THREAD_ACTION_PATH, PeerThreadIds, action);

function threadPath(
  target: ReadableThreadTarget,
  peerPath: string,
  phonePath: string,
  query: Readonly<Record<string, string>> = {},
) {
  return "sharedPhone" in target
    ? withQuery(phonePath, { threadId: target.threadId, ...query })
    : withQuery(peerPath, {
        environmentId: target.environmentId,
        threadId: target.threadId,
        ...query,
      });
}

export const getPeerThreadSnapshot = (target: ReadableThreadTarget, signal?: AbortSignal) =>
  requestJson(
    target,
    threadPath(target, PEER_THREAD_PATH, PEER_RECEIVE_THREAD_PATH),
    PeerThreadSnapshot,
    undefined,
    signal,
  );

export const getPeerThreadHistory = (
  target: ReadableThreadTarget,
  cursor: string,
  signal?: AbortSignal,
) =>
  requestJson(
    target,
    threadPath(target, PEER_THREAD_HISTORY_PATH, PEER_RECEIVE_THREAD_HISTORY_PATH, { cursor }),
    OrchestrationV2ThreadHistoryPage,
    undefined,
    signal,
  );

export const getPeerThreadItem = (
  target: ReadableThreadTarget,
  itemId: TurnItemId,
  signal?: AbortSignal,
) =>
  requestJson(
    target,
    threadPath(target, PEER_THREAD_ITEM_PATH, PEER_RECEIVE_THREAD_ITEM_PATH, { itemId }),
    OrchestrationV2GetTurnItemResult,
    undefined,
    signal,
  );

export const actOnPeerThread = (
  environmentId: EnvironmentId,
  action: PeerThreadAction,
  viaEnvironmentId?: EnvironmentId,
) =>
  requestJson({ environmentId, viaEnvironmentId }, PEER_THREAD_ACTION_PATH, PeerThreadIds, {
    environmentId,
    action,
  });

let linkedThreadTarget: LinkedThreadOpenTarget | null = null;
const linkedThreadListeners = new Set<() => void>();

export function openLinkedThread(target: LinkedThreadOpenTarget | null) {
  if (target && !peerRouteAllowed(target)) return;
  linkedThreadTarget = target;
  for (const listener of linkedThreadListeners) listener();
}

subscribeCustomerProfiles(() => {
  pendingPeerConnections.clear();
  if (linkedThreadTarget && !peerRouteAllowed(linkedThreadTarget)) openLinkedThread(null);
});

export const readLinkedThreadTarget = () => linkedThreadTarget;

export function subscribeToLinkedThreadOpens(listener: () => void) {
  linkedThreadListeners.add(listener);
  return () => {
    linkedThreadListeners.delete(listener);
  };
}

const ShareUpdate = Schema.Struct({ updated: Schema.Boolean });

export const listPeerThreadShares = (threadId: ThreadId) =>
  requestJson({}, withQuery(PEER_THREAD_SHARES_PATH, { threadId }), PeerThreadShares);

export const changePeerThreadShare = (input: typeof PeerThreadShareChange.Type) =>
  requestJson({}, PEER_THREAD_SHARES_PATH, ShareUpdate, input);

const decodeLiveUpdate = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.toCodecJson(PeerThreadLiveUpdate)),
);

export function streamPeerThread(
  target: ReadableThreadTarget,
  signal: AbortSignal,
  onUpdate: (update: PeerThreadLiveUpdate) => void,
) {
  return withPeerAccess(target, signal, async (signal) => {
    const source = await requestSource(target);
    signal.throwIfAborted();
    const { viaEnvironmentId } = source;
    const local = new AbortController();
    const streamSignal = AbortSignal.any([signal, local.signal]);
    let timeout = setTimeout(() => local.abort(), 35_000);
    const resetTimeout = () => {
      clearTimeout(timeout);
      timeout = setTimeout(() => local.abort(), 25_000);
    };
    try {
      const response = await fetch(
        new URL(
          threadPath(target, PEER_THREAD_STREAM_PATH, PEER_RECEIVE_THREAD_STREAM_PATH),
          source.httpBaseUrl,
        ),
        {
          ...source.fetchOptions,
          cache: "no-store",
          redirect: "error",
          headers: {
            accept: "application/x-ndjson",
            ...(source.bearerToken ? { authorization: `Bearer ${source.bearerToken}` } : {}),
          },
          signal: streamSignal,
        },
      );
      streamSignal.throwIfAborted();
      if (!response.ok) {
        if (response.status === 401 && viaEnvironmentId)
          invalidateManualConnectionHttpAccess(viaEnvironmentId);
        throw peerResponseError(response.status, await response.json().catch(() => null));
      }
      if (!response.body) throw new Error("Could not open the linked thread stream.");
      const reader = response.body
        .pipeThrough(new TextDecoderStream(), { signal: streamSignal })
        .getReader();
      try {
        let buffer = "";
        while (!streamSignal.aborted) {
          const next = await reader.read();
          if (next.done) break;
          resetTimeout();
          buffer += next.value;
          let end = buffer.indexOf("\n");
          while (end !== -1) {
            const update = decodeLiveUpdate(buffer.slice(0, end));
            if (Option.isSome(update) && !streamSignal.aborted) onUpdate(update.value);
            buffer = buffer.slice(end + 1);
            end = buffer.indexOf("\n");
          }
          if (buffer.length > 16 * 1024 * 1024) {
            throw new Error("The linked thread stream returned an oversized update.");
          }
        }
      } finally {
        await reader.cancel().catch(() => undefined);
        reader.releaseLock();
      }
    } finally {
      clearTimeout(timeout);
    }
  });
}
