import {
  type EnvironmentId,
  OrchestrationV2GetTurnItemResult,
  OrchestrationV2ThreadBoundedSnapshot,
  OrchestrationV2ThreadHistoryPage,
  PEER_THREAD_ACTION_PATH,
  PEER_THREAD_HISTORY_PATH,
  PEER_THREAD_ITEM_PATH,
  PEER_THREAD_PATH,
  PEER_THREADS_PATH,
  PEER_LINK_INVITE_PATH,
  PEER_LINK_NAMES_PATH,
  PEER_LINK_UNLINK_PATH,
  PEER_LINKS_PATH,
  PeerLink,
  PeerLinkCreateInput,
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
  type PeerThreadRef,
  type ThreadId,
  type TurnItemId,
} from "@tabs/contracts";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { primaryVoiceConnection } from "../speech/primaryVoiceConnection";

export async function requestPeerLinkApi<A>(
  path: string,
  schema: Schema.Decoder<A>,
  body?: unknown,
  signal?: AbortSignal,
) {
  const connection = await primaryVoiceConnection();
  const response = await fetch(new URL(path, connection.httpBaseUrl), {
    method: body === undefined ? "GET" : "POST",
    credentials: "include",
    cache: "no-store",
    redirect: "error",
    headers: {
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      ...(connection.httpAuthorization?._tag === "Bearer"
        ? { Authorization: `Bearer ${connection.httpAuthorization.token}` }
        : {}),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.any([AbortSignal.timeout(45_000), ...(signal ? [signal] : [])]),
  });
  const result: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const error = Schema.decodeUnknownOption(Schema.Union([PeerLinkError, PeerThreadError]))(
      result,
    );
    if (Option.isSome(error)) throw new Error(error.value.message);
    if (response.status === 401 || response.status === 403) {
      throw new Error(
        "This connection does not have permission for the linked environment operation.",
      );
    }
    throw new Error(`The server could not complete the request (${response.status}).`);
  }
  return Schema.decodeUnknownSync(Schema.toCodecJson(schema))(result);
}

export const listPeerLinks = () => requestPeerLinkApi(PEER_LINKS_PATH, PeerLinkList);
export const listPeerLinkNames = () =>
  requestPeerLinkApi(PEER_LINK_NAMES_PATH, Schema.Array(PeerLinkName));

export const createPeerLinkInvite = (input: typeof PeerLinkInviteInput.Encoded) =>
  requestPeerLinkApi(PEER_LINK_INVITE_PATH, PeerLinkInvite, input);

export const linkPeerEnvironment = (input: typeof PeerLinkCreateInput.Encoded) =>
  requestPeerLinkApi(PEER_LINKS_PATH, PeerLink, input);

export const unlinkPeerEnvironment = (environmentId: EnvironmentId) =>
  requestPeerLinkApi(PEER_LINK_UNLINK_PATH, PeerLinkRemoveResult, { environmentId });

function withQuery(path: string, query: Readonly<Record<string, string>>) {
  return `${path}?${new URLSearchParams(query)}`;
}

export const listPeerThreads = (environmentId: EnvironmentId, signal?: AbortSignal) =>
  requestPeerLinkApi(
    withQuery(PEER_THREADS_PATH, { environmentId }),
    PeerThreadManifest,
    undefined,
    signal,
  );

export const getPeerThreadSnapshot = (target: PeerThreadRef, signal?: AbortSignal) =>
  requestPeerLinkApi(
    withQuery(PEER_THREAD_PATH, { ...target }),
    OrchestrationV2ThreadBoundedSnapshot,
    undefined,
    signal,
  );

export const getPeerThreadHistory = (target: PeerThreadRef, cursor: string) =>
  requestPeerLinkApi(
    withQuery(PEER_THREAD_HISTORY_PATH, { ...target, cursor }),
    OrchestrationV2ThreadHistoryPage,
  );

export const getPeerThreadItem = (target: PeerThreadRef, itemId: TurnItemId) =>
  requestPeerLinkApi(
    withQuery(PEER_THREAD_ITEM_PATH, { ...target, itemId }),
    OrchestrationV2GetTurnItemResult,
  );

export const actOnPeerThread = (environmentId: EnvironmentId, action: PeerThreadAction) =>
  requestPeerLinkApi(PEER_THREAD_ACTION_PATH, PeerThreadIds, { environmentId, action });

export interface LinkedThreadOpenTarget {
  readonly environmentId: EnvironmentId;
  readonly threadId?: ThreadId;
}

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
