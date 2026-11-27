import {
  type EnvironmentId,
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
} from "@tabs/contracts";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { primaryVoiceConnection } from "../speech/primaryVoiceConnection";

export async function requestPeerLinkApi<A>(
  path: string,
  schema: Schema.Decoder<A>,
  body?: unknown,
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
    signal: AbortSignal.timeout(45_000),
  });
  const result: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const error = Schema.decodeUnknownOption(PeerLinkError)(result);
    if (Option.isSome(error)) throw new Error(error.value.message);
    if (response.status === 401 || response.status === 403) {
      throw new Error("This connection does not have permission to manage linked environments.");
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
