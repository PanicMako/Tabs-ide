import {
  AuthAccessReadScope,
  AuthAccessWriteScope,
  AuthOrchestrationReadScope,
  AuthPeerOperateScope,
  AuthPeerManageScope,
  AuthPeerPairClientScope,
  AuthStandardClientScopes,
  AuthPeerReadScope,
  EnvironmentHttpApi,
  EnvironmentAuthenticatedPrincipal,
  type EnvironmentSessionPrincipalShape,
  type PeerLinkAccess,
  PeerLinkError,
} from "@tabs/contracts";
import * as Duration from "effect/Duration";
import * as Redacted from "effect/Redacted";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as HttpEffect from "effect/unstable/http/HttpEffect";
import * as HttpServerRequest from "effect/unstable/http/HttpServerRequest";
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

function hasPeerManagementGrant(session: EnvironmentSessionPrincipalShape) {
  return session.method === "bearer-access-token" && session.scopes.has(AuthPeerManageScope);
}

const requirePeerManagement = Effect.flatMap(EnvironmentAuthenticatedPrincipal, (session) =>
  session.scopes.has(AuthAccessWriteScope) || hasPeerManagementGrant(session)
    ? Effect.void
    : failEnvironmentScopeRequired(AuthPeerManageScope),
);

export const layer = HttpApiBuilder.group(EnvironmentHttpApi, "peerLinks", (handlers) =>
  Effect.gen(function* () {
    const auth = yield* EnvironmentAuth.EnvironmentAuth;
    const environment = yield* ServerEnvironment.ServerEnvironment;
    const peers = yield* PeerLinks;

    return handlers
      .handle("list", () =>
        Effect.gen(function* () {
          const session = yield* EnvironmentAuthenticatedPrincipal;
          const hasGrant = hasPeerManagementGrant(session);
          if (!hasGrant && !session.scopes.has(AuthAccessReadScope)) {
            return yield* failEnvironmentScopeRequired(AuthAccessReadScope);
          }
          yield* noStore;
          const links = yield* peers.list;
          return { links, canManage: hasGrant || session.scopes.has(AuthAccessWriteScope) };
        }),
      )
      .handle("names", () =>
        requireEnvironmentScope(AuthOrchestrationReadScope).pipe(Effect.andThen(peers.names)),
      )
      .handle("invite", ({ payload }) =>
        Effect.gen(function* () {
          yield* requirePeerManagement;
          if (!(yield* peerLinksEnabled)) {
            return yield* new PeerLinkError({
              reason: "disabled",
              message: "Linked environments is off on this machine.",
            });
          }
          if (payload.allowClientPairing && payload.access !== "operate") {
            return yield* new PeerLinkError({
              reason: "pairing_rejected",
              message: "Client pairing requires an operating link.",
            });
          }
          yield* noStore;
          const issued = yield* auth
            .createPairingLink({
              subject: PEER_LINK_SUBJECT,
              scopes: peerLinkScopes(payload.access, payload.allowClientPairing),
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
        requirePeerManagement.pipe(Effect.andThen(peers.link(payload))),
      )
      .handle("unlink", ({ payload }) =>
        requirePeerManagement.pipe(Effect.andThen(peers.unlink(payload.environmentId))),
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
            ...(session.scopes.has(AuthPeerPairClientScope) ? { allowClientPairing: true } : {}),
            expiresAt: session.expiresAt,
          };
        }),
      )
      .handle("pairClient", ({ payload }) =>
        Effect.gen(function* () {
          yield* requireEnvironmentScope(AuthAccessWriteScope);
          // A source client must already hold every scope the destination will grant.
          for (const scope of AuthStandardClientScopes) yield* requireEnvironmentScope(scope);
          yield* noStore;
          return yield* peers.pairClient(payload.environmentId);
        }),
      )
      .handle("issueClientPairing", ({ payload }) =>
        Effect.gen(function* () {
          const request = yield* HttpServerRequest.HttpServerRequest;
          if (request.headers.origin !== undefined) {
            return yield* failEnvironmentScopeRequired(AuthPeerPairClientScope);
          }
          const session = yield* requirePeerSession("operate");
          if (!session.scopes.has(AuthPeerPairClientScope)) {
            return yield* failEnvironmentScopeRequired(AuthPeerPairClientScope);
          }
          const { environmentId } = yield* environment.getDescriptor;
          if (payload.environmentId !== environmentId) {
            return yield* new PeerLinkError({
              reason: "wrong_environment",
              message: "The pairing request named a different environment.",
            });
          }
          const now = yield* DateTime.now;
          const remainingMs = session.expiresAt.epochMilliseconds - now.epochMilliseconds;
          if (remainingMs <= 0) return yield* failEnvironmentScopeRequired(AuthPeerPairClientScope);
          yield* noStore;
          const issued = yield* auth
            .createPairingLink({
              scopes: AuthStandardClientScopes,
              ttl: Duration.min(Duration.minutes(3), Duration.millis(remainingMs)),
              label: "Desktop via linked environment",
            })
            .pipe(
              Effect.catch((error) =>
                failEnvironmentInternal("pairing_credential_issuance_failed", error),
              ),
            );
          return {
            environmentId,
            credential: Redacted.make(issued.credential),
            expiresAt: issued.expiresAt,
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
