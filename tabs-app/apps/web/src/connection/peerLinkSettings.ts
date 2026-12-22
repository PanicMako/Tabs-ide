import { fetchRemoteEnvironmentDescriptor } from "@tabs/client-runtime/environment";
import { makeEnvironmentHttpApiClient } from "@tabs/client-runtime/rpc";
import {
  AuthAccessWriteScope,
  AuthPeerManageScope,
  type EnvironmentId,
  PEER_LINKS_PATH,
  PEER_LINK_INVITE_PATH,
  PeerLink,
  type PeerLinkCreateInput,
  PeerLinkInvite,
  type PeerLinkInviteInput,
} from "@tabs/contracts";
import { directPeerOrigin, isLocalLoopbackHost } from "@tabs/shared/hostClassification";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import { FetchHttpClient, type HttpClient } from "effect/unstable/http";

import { withMachineAccess } from "~/connection/customerProfiles";
import {
  bindConnectedRemoteEnvironment,
  environmentConfig,
} from "~/connection/environmentApiRegistry";
import { resolveManualConnectionHttpAccess } from "~/connection/manualConnections";
import { requestPeerLinkApi } from "~/connection/peerLinks";
import { primaryVoiceConnection } from "~/speech/primaryVoiceConnection";

/** A different machine cannot use a loopback or SSH tunnel address from this client. */
export function connectedPeerOrigins(addresses: readonly string[]): readonly string[] {
  const origins = addresses.flatMap((address) => {
    const origin = directPeerOrigin(address);
    if (origin === null) return [];
    const url = new URL(origin);
    if (
      url.protocol !== "https:" ||
      isLocalLoopbackHost(url.hostname) ||
      url.hostname.replace(/\.$/, "").endsWith(".localhost")
    )
      return [];
    return [origin];
  });
  return [...new Set(origins)].slice(0, 5);
}

export class ConnectedPeerLinkNeedsCode extends Error {}

function disconnected() {
  return new Error("Reconnect to this environment before linking it.");
}

type ConnectedPeerLinkInput = {
  readonly environmentId: EnvironmentId;
  readonly invite: typeof PeerLinkInviteInput.Encoded;
  readonly pairingCode?: string;
  readonly linkBack?: {
    readonly environmentId: EnvironmentId;
    readonly urls: readonly string[];
  };
};

export function linkConnectedPeerEnvironment(input: ConnectedPeerLinkInput) {
  return withMachineAccess(undefined, (signal) => createConnectedPeerLink(input, signal));
}

async function createConnectedPeerLink(
  input: ConnectedPeerLinkInput,
  profileSignal: AbortSignal,
): Promise<{ readonly link: PeerLink; readonly linkBackFailed: boolean }> {
  const { environmentId, invite, linkBack } = input;
  const binding = bindConnectedRemoteEnvironment(environmentId);
  const config = environmentConfig(environmentId);
  if (!binding || config?.environment.environmentId !== environmentId) throw disconnected();
  if (!config.environment.capabilities.peerLinks || !config.settings.linkedEnvironmentsEnabled) {
    throw new Error("Enable linked environments on the other machine first.");
  }
  const controller = new AbortController();
  const signal = AbortSignal.any([controller.signal, profileSignal]);
  const unsubscribe = binding.onDisconnect(() => controller.abort(disconnected()));
  const requireCurrent = () => {
    if (!binding.isCurrent()) throw disconnected();
    signal.throwIfAborted();
  };
  try {
    const connection = await resolveManualConnectionHttpAccess(environmentId);
    requireCurrent();
    const urls = connectedPeerOrigins([
      ...(connection.connectionMethod === "direct" ? [connection.httpBaseUrl] : []),
      ...(config.directEndpoints ?? []).map(({ httpBaseUrl }) => httpBaseUrl),
    ]);
    const [url, ...alternateUrls] = urls;
    if (url === undefined) {
      throw new Error("This machine has no HTTPS address that another environment can use.");
    }
    const runHttp = <A, E>(request: Effect.Effect<A, E, HttpClient.HttpClient>) =>
      Effect.runPromise(
        request.pipe(
          Effect.timeout("10 seconds"),
          Effect.provideService(FetchHttpClient.RequestInit, {
            redirect: "error",
            cache: "no-store",
            credentials: "omit",
          }),
          Effect.provide(FetchHttpClient.layer),
        ),
        { signal },
      );
    const { httpBaseUrl, bearerToken } = connection;
    const peer = await runHttp(fetchRemoteEnvironmentDescriptor({ httpBaseUrl }));
    requireCurrent();
    if (peer.environmentId !== environmentId || !peer.capabilities.peerLinks) {
      throw new Error("The saved address did not answer as the selected environment.");
    }
    const api = await runHttp(makeEnvironmentHttpApiClient(httpBaseUrl));
    requireCurrent();
    const headers = { authorization: `Bearer ${bearerToken}` };
    const secureOwner = directPeerOrigin(httpBaseUrl) !== null;
    let pairingCode = input.pairingCode?.trim();
    if (!pairingCode) {
      requireCurrent();
      if (!secureOwner) {
        throw new ConnectedPeerLinkNeedsCode(
          "Use a pairing code or a secure connection to this machine.",
        );
      }
      const session = await runHttp(api.auth.session({ headers }));
      requireCurrent();
      if (
        !session.authenticated ||
        !session.scopes?.some(
          (scope) => scope === AuthPeerManageScope || scope === AuthAccessWriteScope,
        )
      ) {
        throw new ConnectedPeerLinkNeedsCode(
          "Reconnect with linked-environment access or enter a pairing code from the other machine.",
        );
      }
      const issued = await runHttp(api.peerLinks.invite({ headers, payload: invite })).catch(() => {
        requireCurrent();
        throw new ConnectedPeerLinkNeedsCode(
          "Get a pairing code from Connections on the environment you want to reach.",
        );
      });
      requireCurrent();
      if (issued.expiresAt.epochMilliseconds <= Date.now()) {
        throw new Error("The pairing code expired. Try linking the environment again.");
      }
      pairingCode = issued.credential;
    }
    requireCurrent();
    const link = await requestPeerLinkApi(
      PEER_LINKS_PATH,
      PeerLink,
      {
        ...invite,
        url,
        alternateUrls,
        pairingCode,
        expectedEnvironmentId: environmentId,
      } satisfies typeof PeerLinkCreateInput.Encoded,
      signal,
    );
    profileSignal.throwIfAborted();
    if (link.environmentId !== environmentId) {
      throw new Error("The link did not match the selected environment.");
    }
    if (linkBack === undefined) return { link, linkBackFailed: false };
    try {
      requireCurrent();
      const primary = await primaryVoiceConnection();
      requireCurrent();
      if (primary.environmentId !== linkBack.environmentId) return { link, linkBackFailed: true };
      const [backUrl, ...backAlternates] = connectedPeerOrigins(linkBack.urls);
      if (!secureOwner || backUrl === undefined) return { link, linkBackFailed: true };
      const existing = await runHttp(api.peerLinks.list({ headers }));
      requireCurrent();
      if (existing.links.some((entry) => entry.environmentId === linkBack.environmentId)) {
        return { link, linkBackFailed: false };
      }
      if (!existing.canManage) return { link, linkBackFailed: true };
      // Reverse links keep the chosen thread access. Desktop client pairing is a separate grant.
      const reverse = await requestPeerLinkApi(
        PEER_LINK_INVITE_PATH,
        PeerLinkInvite,
        { access: invite.access } satisfies typeof PeerLinkInviteInput.Encoded,
        signal,
      );
      requireCurrent();
      if (reverse.expiresAt.epochMilliseconds <= Date.now()) return { link, linkBackFailed: true };
      const linkedBack = await runHttp(
        api.peerLinks.link({
          headers,
          payload: {
            access: invite.access,
            url: backUrl,
            alternateUrls: backAlternates,
            pairingCode: Redacted.make(reverse.credential),
            expectedEnvironmentId: linkBack.environmentId,
          },
        }),
      );
      profileSignal.throwIfAborted();
      return { link, linkBackFailed: linkedBack.environmentId !== linkBack.environmentId };
    } catch {
      profileSignal.throwIfAborted();
      return { link, linkBackFailed: true };
    }
  } finally {
    unsubscribe();
  }
}
