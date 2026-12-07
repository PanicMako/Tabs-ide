import {
  type EnvironmentId,
  OrchestrationV2GetTurnItemResult,
  PeerThreadSnapshot,
  OrchestrationV2ThreadHistoryPage,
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

class PeerClientPairingUnavailable extends Error {}

/** The peer no longer authorizes this content or cannot verify its identity. */
export class PeerThreadAccessError extends Error {}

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

export async function requestPeerLinkApi<A>(
  path: string,
  schema: Schema.Decoder<A>,
  body?: unknown,
  signal?: AbortSignal,
  viaEnvironmentId?: EnvironmentId,
) {
  const connection = await peerSource(viaEnvironmentId);
  const response = await fetch(new URL(path, connection.httpBaseUrl), {
    method: body === undefined ? "GET" : "POST",
    credentials: "include",
    cache: "no-store",
    redirect: "error",
    headers: {
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      ...(connection.bearerToken ? { Authorization: `Bearer ${connection.bearerToken}` } : {}),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.any([AbortSignal.timeout(45_000), ...(signal ? [signal] : [])]),
  }).catch((error: unknown) => {
    if (viaEnvironmentId && !signal?.aborted)
      invalidateManualConnectionHttpAccess(viaEnvironmentId);
    throw error;
  });
  const result: unknown = await response.json().catch(() => null);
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
}

export const listPeerLinks = () => requestPeerLinkApi(PEER_LINKS_PATH, PeerLinkList);
export const listPeerLinkNames = (viaEnvironmentId?: EnvironmentId) =>
  requestPeerLinkApi(
    PEER_LINK_NAMES_PATH,
    Schema.Array(PeerLinkName),
    undefined,
    undefined,
    viaEnvironmentId,
  );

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

const pendingPeerConnections = new Map<EnvironmentId, Promise<LinkedPeerConnection>>();

export function connectLinkedPeer(
  target: LinkedThreadOpenTarget,
  manual?: { readonly host: string; readonly pairingCode: string },
): Promise<LinkedPeerConnection> {
  const { environmentId, viaEnvironmentId } = target;
  if (!window.desktopBridge) {
    return Promise.reject(new Error("Open the linked environment from the Tabs desktop app."));
  }
  const existing = pendingPeerConnections.get(environmentId);
  if (existing) return existing;
  const pending = (async (): Promise<LinkedPeerConnection> => {
    if (!connectedEnvironmentIds().includes(environmentId)) {
      const saved = (await listManualConnections()).find(
        (connection) => connection.environmentId === environmentId,
      );
      if (saved && saved.kind !== "remote") {
        throw new Error("Connect to the saved environment from Connections first.");
      }
      if (!saved) {
        if (manual) {
          await registerLinkedPeerRemote({
            urls: [manual.host],
            pairingCode: manual.pairingCode,
            expectedEnvironmentId: environmentId,
          });
        } else {
          const pairing = await requestPeerLinkApi(
            PEER_LINK_PAIR_CLIENT_PATH,
            PeerLinkClientPairingResult,
            { environmentId },
            undefined,
            viaEnvironmentId,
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
          if ("message" in pairing) return pairing;
          if (pairing.environmentId !== environmentId) {
            throw new Error("The pairing response named a different environment.");
          }
          if (pairing.type === "manual") {
            return {
              type: "manual",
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
            });
          } catch (error) {
            return {
              type: "manual",
              urls: pairing.urls,
              message:
                error instanceof Error ? error.message : "Could not pair with this environment.",
            };
          }
        }
      }
      await connectEnvironmentApi(environmentId);
    }
    return { type: "connected" };
  })().finally(() => pendingPeerConnections.delete(environmentId));
  pendingPeerConnections.set(environmentId, pending);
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
  requestPeerLinkApi(
    withQuery(PEER_THREADS_PATH, { environmentId }),
    PeerThreadManifest,
    undefined,
    signal,
    viaEnvironmentId,
  );

export const getPeerThreadSnapshot = (
  { viaEnvironmentId, ...target }: PeerThreadTarget,
  signal?: AbortSignal,
) =>
  requestPeerLinkApi(
    withQuery(PEER_THREAD_PATH, { ...target }),
    PeerThreadSnapshot,
    undefined,
    signal,
    viaEnvironmentId,
  );

export const getPeerThreadHistory = (
  { viaEnvironmentId, ...target }: PeerThreadTarget,
  cursor: string,
  signal?: AbortSignal,
) =>
  requestPeerLinkApi(
    withQuery(PEER_THREAD_HISTORY_PATH, { ...target, cursor }),
    OrchestrationV2ThreadHistoryPage,
    undefined,
    signal,
    viaEnvironmentId,
  );

export const getPeerThreadItem = (
  { viaEnvironmentId, ...target }: PeerThreadTarget,
  itemId: TurnItemId,
  signal?: AbortSignal,
) =>
  requestPeerLinkApi(
    withQuery(PEER_THREAD_ITEM_PATH, { ...target, itemId }),
    OrchestrationV2GetTurnItemResult,
    undefined,
    signal,
    viaEnvironmentId,
  );

export const actOnPeerThread = (
  environmentId: EnvironmentId,
  action: PeerThreadAction,
  viaEnvironmentId?: EnvironmentId,
) =>
  requestPeerLinkApi(
    PEER_THREAD_ACTION_PATH,
    PeerThreadIds,
    { environmentId, action },
    undefined,
    viaEnvironmentId,
  );

let linkedThreadTarget: LinkedThreadOpenTarget | null = null;
const linkedThreadListeners = new Set<() => void>();

export function openLinkedThread(target: LinkedThreadOpenTarget | null) {
  linkedThreadTarget = target;
  for (const listener of linkedThreadListeners) listener();
}

export const readLinkedThreadTarget = () => linkedThreadTarget;

export function subscribeToLinkedThreadOpens(listener: () => void) {
  linkedThreadListeners.add(listener);
  return () => {
    linkedThreadListeners.delete(listener);
  };
}

const ShareUpdate = Schema.Struct({ updated: Schema.Boolean });

export const listPeerThreadShares = (threadId: ThreadId) =>
  requestPeerLinkApi(withQuery(PEER_THREAD_SHARES_PATH, { threadId }), PeerThreadShares);

export const changePeerThreadShare = (input: typeof PeerThreadShareChange.Type) =>
  requestPeerLinkApi(PEER_THREAD_SHARES_PATH, ShareUpdate, input);

const decodeLiveUpdate = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.toCodecJson(PeerThreadLiveUpdate)),
);

export async function streamPeerThread(
  { viaEnvironmentId, ...target }: PeerThreadTarget,
  signal: AbortSignal,
  onUpdate: (update: PeerThreadLiveUpdate) => void,
) {
  const source = await peerSource(viaEnvironmentId);
  const local = new AbortController();
  const streamSignal = AbortSignal.any([signal, local.signal]);
  let timeout = setTimeout(() => local.abort(), 35_000);
  const resetTimeout = () => {
    clearTimeout(timeout);
    timeout = setTimeout(() => local.abort(), 25_000);
  };
  try {
    const response = await fetch(
      new URL(withQuery(PEER_THREAD_STREAM_PATH, target), source.httpBaseUrl),
      {
        credentials: "include",
        cache: "no-store",
        redirect: "error",
        headers: {
          accept: "application/x-ndjson",
          ...(source.bearerToken ? { authorization: `Bearer ${source.bearerToken}` } : {}),
        },
        signal: streamSignal,
      },
    );
    if (!response.ok) {
      if (response.status === 401 && viaEnvironmentId)
        invalidateManualConnectionHttpAccess(viaEnvironmentId);
      throw peerResponseError(response.status, await response.json().catch(() => null));
    }
    if (!response.body) throw new Error("Could not open the linked thread stream.");
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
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
}
