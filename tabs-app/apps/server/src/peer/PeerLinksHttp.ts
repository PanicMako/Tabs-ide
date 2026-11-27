import {
  AuthAccessReadScope,
  AuthAccessWriteScope,
  AuthOrchestrationReadScope,
  AuthPeerOperateScope,
  AuthPeerReadScope,
  EnvironmentHttpApi,
  type PeerLinkAccess,
  PeerLinkError,
} from "@tabs/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as HttpEffect from "effect/unstable/http/HttpEffect";
import * as HttpServerResponse from "effect/unstable/http/HttpServerResponse";
import * as HttpApiBuilder from "effect/unstable/httpapi/HttpApiBuilder";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import {
  failEnvironmentInternal,
  failEnvironmentScopeRequired,
  requireEnvironmentScope,
} from "../auth/http.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ServerSettings from "../serverSettings.ts";
import { PEER_LINK_SUBJECT, PeerLinks, peerLinkScopes } from "./PeerLinks.ts";

const noStore = HttpEffect.appendPreResponseHandler((_request, response) =>
  Effect.succeed(
    HttpServerResponse.setHeaders(response, { "cache-control": "no-store", pragma: "no-cache" }),
  ),
);

const peerLinksEnabled = Effect.flatMap(ServerSettings.ServerSettingsService, (settings) =>
  settings.getSettings.pipe(
    Effect.map((current) => current.linkedEnvironmentsEnabled),
    Effect.orElseSucceed(() => false),
  ),
);

export const requirePeerSession = Effect.fn("peerLinks.requirePeerSession")(function* (
  access: PeerLinkAccess,
  allowDisabled = false,
) {
  const scope = access === "operate" ? AuthPeerOperateScope : AuthPeerReadScope;
  const session = yield* requireEnvironmentScope(scope);
  if (
    session.subject !== PEER_LINK_SUBJECT ||
    session.method !== "bearer-access-token" ||
    !session.expiresAt ||
    (!allowDisabled && !(yield* peerLinksEnabled))
  ) {
    return yield* failEnvironmentScopeRequired(scope);
  }
  return { ...session, expiresAt: DateTime.toUtc(session.expiresAt) };
});

export const layer = HttpApiBuilder.group(EnvironmentHttpApi, "peerLinks", (handlers) =>
  Effect.gen(function* () {
    const auth = yield* EnvironmentAuth.EnvironmentAuth;
    const environment = yield* ServerEnvironment.ServerEnvironment;
    const peers = yield* PeerLinks;

    return handlers
      .handle("list", () =>
        Effect.gen(function* () {
          const session = yield* requireEnvironmentScope(AuthAccessReadScope);
          yield* noStore;
          const links = yield* peers.list;
          return { links, canManage: session.scopes.has(AuthAccessWriteScope) };
        }),
      )
      .handle("names", () =>
        requireEnvironmentScope(AuthOrchestrationReadScope).pipe(Effect.andThen(peers.names)),
      )
      .handle("invite", ({ payload }) =>
        Effect.gen(function* () {
          yield* requireEnvironmentScope(AuthAccessWriteScope);
          if (!(yield* peerLinksEnabled)) {
            return yield* new PeerLinkError({
              reason: "disabled",
              message: "Linked environments is off on this machine.",
            });
          }
          yield* noStore;
          const issued = yield* auth
            .createPairingLink({
              subject: PEER_LINK_SUBJECT,
              scopes: peerLinkScopes(payload.access),
            })
            .pipe(
              Effect.catch((error) =>
                failEnvironmentInternal("pairing_credential_issuance_failed", error),
              ),
            );
          return { credential: issued.credential, expiresAt: issued.expiresAt };
        }),
      )
      .handle("link", ({ payload }) =>
        requireEnvironmentScope(AuthAccessWriteScope).pipe(Effect.andThen(peers.link(payload))),
      )
      .handle("unlink", ({ payload }) =>
        requireEnvironmentScope(AuthAccessWriteScope).pipe(
          Effect.andThen(peers.unlink(payload.environmentId)),
        ),
      )
      .handle("session", () =>
        Effect.gen(function* () {
          const session = yield* requirePeerSession("read", true);
          yield* noStore;
          const { environmentId } = yield* environment.getDescriptor;
          return {
            environmentId,
            access: session.scopes.has(AuthPeerOperateScope)
              ? ("operate" as const)
              : ("read" as const),
            expiresAt: session.expiresAt,
          };
        }),
      )
      .handle("endSession", () =>
        Effect.gen(function* () {
          const session = yield* requirePeerSession("read", true);
          const ended = yield* auth
            .revokeSession(session.sessionId)
            .pipe(
              Effect.catch((error) =>
                failEnvironmentInternal("client_session_revoke_failed", error),
              ),
            );
          return { ended };
        }),
      );
  }),
);
