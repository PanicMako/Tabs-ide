import * as NodeServices from "@effect/platform-node/NodeServices";
import { AuthAdministrativeScopes, AuthPhoneSharedThreadsScope } from "@tabs/contracts";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as HttpServerRequest from "effect/unstable/http/HttpServerRequest";

import * as ServerConfig from "../config.ts";
import {
  layerConfig as persistentDatabase,
  SqlitePersistenceMemory,
} from "../persistence/Sqlite.ts";
import * as PairingGrantStore from "./PairingGrantStore.ts";
import * as EnvironmentAuth from "./EnvironmentAuth.ts";

import * as ServerSecretStore from "./ServerSecretStore.ts";
import * as SessionStore from "./SessionStore.ts";

/** Pinned so dev-mode cookie tests can assert the port-scoped name. */
const TEST_SERVER_PORT = 13_773;

const makeServerConfigLayer = (overrides?: Partial<ServerConfig.ServerConfig["Service"]>) =>
  Layer.effect(
    ServerConfig.ServerConfig,
    Effect.gen(function* () {
      const config = yield* ServerConfig.ServerConfig;
      return {
        ...config,
        ...overrides,
        // Keep the test server deterministic even when the default test layer
        // changes its development port.
        port: TEST_SERVER_PORT,
      } satisfies ServerConfig.ServerConfig["Service"];
    }),
  ).pipe(Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3-auth-server-test-" })));

const makeEnvironmentAuthLayer = (overrides?: Partial<ServerConfig.ServerConfig["Service"]>) =>
  EnvironmentAuth.layer.pipe(
    Layer.provide(SqlitePersistenceMemory),
    Layer.provide(ServerSecretStore.layer),
    Layer.provide(makeServerConfigLayer(overrides)),
  );

const makeCookieRequest = (
  cookieName: string,
  sessionToken: string,
): Parameters<EnvironmentAuth.EnvironmentAuth["Service"]["authenticateHttpRequest"]>[0] =>
  ({
    cookies: {
      [cookieName]: sessionToken,
    },
    headers: {},
  }) as unknown as Parameters<
    EnvironmentAuth.EnvironmentAuth["Service"]["authenticateHttpRequest"]
  >[0];

const requestMetadata = {
  deviceType: "desktop" as const,
  os: "macOS",
  browser: "Chrome",
  ipAddress: "192.168.1.23",
};

it.layer(NodeServices.layer)("EnvironmentAuth.layer", (it) => {
  it.effect("classifies invalid bootstrap credential failures for the HTTP boundary", () =>
    Effect.sync(() => {
      const error = EnvironmentAuth.toBootstrapExchangeError(
        new PairingGrantStore.UnknownBootstrapCredentialError({}),
      );

      expect(error._tag).toBe("ServerAuthInvalidCredentialError");
    }),
  );

  it.effect("maps unexpected bootstrap failures to 500", () =>
    Effect.sync(() => {
      const cause = new PairingGrantStore.BootstrapCredentialConsumeError({
        cause: new Error("sqlite is unavailable"),
      });
      const error = EnvironmentAuth.toBootstrapExchangeError(cause);

      expect(error._tag).toBe("ServerAuthBootstrapCredentialValidationError");
      expect(error.message).toBe("Failed to validate bootstrap credential.");
      if (error._tag === "ServerAuthBootstrapCredentialValidationError") {
        expect(error.cause).toBe(cause);
      }
    }),
  );

  it.effect("issues standard pairing credentials by default", () =>
    Effect.gen(function* () {
      const serverAuth = yield* EnvironmentAuth.EnvironmentAuth;
      const sessions = yield* SessionStore.SessionStore;

      const pairingCredential = yield* serverAuth.issuePairingCredential();
      const exchanged = yield* serverAuth.createBrowserSession(
        pairingCredential.credential,
        requestMetadata,
      );
      const verified = yield* serverAuth.authenticateHttpRequest(
        makeCookieRequest(sessions.cookieName, exchanged.sessionToken),
      );

      expect(verified.sessionId.length).toBeGreaterThan(0);
      expect(verified.scopes).toEqual([
        "orchestration:read",
        "orchestration:operate",
        "terminal:operate",
        "review:write",
        "relay:read",
      ]);
      expect(verified.subject).toBe("one-time-token");
    }).pipe(Effect.provide(makeEnvironmentAuthLayer())),
  );

  it.effect("does not exchange ordinary pairing grants for administrative access tokens", () =>
    Effect.gen(function* () {
      const serverAuth = yield* EnvironmentAuth.EnvironmentAuth;
      const pairingCredential = yield* serverAuth.issuePairingCredential();

      const error = yield* serverAuth
        .exchangeBootstrapCredentialForAccessToken(
          pairingCredential.credential,
          ["orchestration:read", "access:write"],
          requestMetadata,
        )
        .pipe(Effect.flip);

      expect(error._tag).toBe("ServerAuthScopeNotGrantedError");
    }).pipe(Effect.provide(makeEnvironmentAuthLayer())),
  );

  it.effect(
    "keeps ordinary browser permissions on upgrades and refuses reconnect after sign-out",
    () =>
      Effect.gen(function* () {
        const auth = yield* EnvironmentAuth.EnvironmentAuth;
        const sessions = yield* SessionStore.SessionStore;
        const scopes = ["orchestration:read", "orchestration:operate", "review:write"] as const;
        const { credential } = yield* auth.issuePairingCredential({ scopes });
        const device = { deviceType: "mobile", os: "iOS", browser: "Safari" } as const;
        const browser = yield* auth.createBrowserSession(credential, device);
        expect(browser.response.scopes).toEqual(scopes);
        const replay = yield* auth.createBrowserSession(credential, device).pipe(Effect.flip);
        expect(replay._tag).toBe("ServerAuthInvalidCredentialError");

        const upgrade = HttpServerRequest.fromWeb(
          new Request("https://work.example/ws?orchestrationProtocol=2", {
            headers: { cookie: `${sessions.cookieName}=${browser.sessionToken}` },
          }),
        );
        const connected = yield* auth.authenticateWebSocketUpgrade(upgrade);
        expect(connected.method).toBe("browser-session-cookie");
        expect(connected.scopes).toEqual(scopes);
        const reconnected = yield* auth.authenticateWebSocketUpgrade(upgrade);
        expect(reconnected.sessionId).toBe(connected.sessionId);

        expect(yield* auth.revokeSession(connected.sessionId)).toBe(true);
        const denied = yield* auth.authenticateWebSocketUpgrade(upgrade).pipe(Effect.flip);
        expect(denied._tag).toBe("ServerAuthInvalidCredentialError");
      }).pipe(Effect.provide(makeEnvironmentAuthLayer())),
  );

  it.effect(
    "accepts a shared phone only as a browser cookie and never over WebSocket or OAuth",
    () =>
      Effect.gen(function* () {
        const auth = yield* EnvironmentAuth.EnvironmentAuth;
        const sessions = yield* SessionStore.SessionStore;
        const scopes = [AuthPhoneSharedThreadsScope] as const;
        const issue = auth.issuePairingCredential({ scopes });
        const { credential } = yield* issue;
        const { response, sessionToken, cookieName } = yield* auth.createBrowserSession(
          credential,
          requestMetadata,
        );
        expect(response.scopes).toEqual(scopes);
        expect(response.sessionMethod).toBe("browser-session-cookie");
        expect(cookieName).toBe(sessions.phoneCookieName);
        const cookie = { cookie: `${cookieName}=${sessionToken}` };
        const request = (path: string, headers: Record<string, string> = {}) =>
          HttpServerRequest.fromWeb(new Request(`https://work.example${path}`, { headers }));
        const current = yield* auth.authenticateHttpRequest(
          request("/api/links/inbound/threads", cookie),
        );
        expect(current.scopes).toEqual(scopes);
        const replay = yield* auth
          .createBrowserSession(credential, requestMetadata)
          .pipe(Effect.flip);
        expect(replay._tag).toBe("ServerAuthInvalidCredentialError");
        const bearer = yield* auth
          .authenticateHttpRequest(
            request("/api/links/inbound/threads", { authorization: `Bearer ${sessionToken}` }),
          )
          .pipe(Effect.flip);
        expect(bearer._tag).toBe("ServerAuthInvalidCredentialError");

        const exchange = yield* auth
          .exchangeBootstrapCredentialForAccessToken(
            (yield* issue).credential,
            undefined,
            requestMetadata,
          )
          .pipe(Effect.flip);
        expect(exchange._tag).toBe("ServerAuthInvalidCredentialError");
        const ticket = yield* sessions.issueWebSocketToken(current.sessionId);
        for (const upgrade of [
          request("/ws", cookie),
          request(`/ws?token=${sessionToken}`),
          request(`/ws?token=${(yield* issue).credential}`),
          request(`/ws?wsTicket=${ticket.token}`),
        ]) {
          const denied = yield* auth.authenticateWebSocketUpgrade(upgrade).pipe(Effect.flip);
          expect(denied._tag).toBe("ServerAuthInvalidCredentialError");
        }
        expect(yield* auth.listSessions()).toHaveLength(1);
        const mixed = yield* auth
          .issuePairingCredential({
            scopes: [...scopes, "orchestration:read"],
          })
          .pipe(Effect.flip);
        expect(mixed._tag).toBe("ServerAuthPairingLinkCreationError");
        const issued = yield* auth.issueSession({ scopes }).pipe(Effect.flip);
        expect(issued._tag).toBe("ServerAuthSessionTokenIssueError");
      }).pipe(Effect.provide(makeEnvironmentAuthLayer())),
  );

  it.effect("retains a phone session when desktop restarts on a different loopback port", () =>
    Effect.gen(function* () {
      const config = yield* ServerConfig.ServerConfig;
      const desktop = (port: number) =>
        EnvironmentAuth.layer.pipe(
          Layer.provide(persistentDatabase),
          Layer.provide(ServerSecretStore.layer),
          Layer.provide(ServerConfig.layer({ ...config, mode: "desktop", port })),
        );
      const scopes = [AuthPhoneSharedThreadsScope] as const;
      const first = yield* Effect.gen(function* () {
        const auth = yield* EnvironmentAuth.EnvironmentAuth;
        const sessions = yield* SessionStore.SessionStore;
        const code = yield* auth.issuePairingCredential({ scopes });
        const phone = yield* auth.createBrowserSession(code.credential, requestMetadata);
        return { phone, normalName: sessions.cookieName };
      }).pipe(Effect.provide(desktop(41234)));

      yield* Effect.gen(function* () {
        const auth = yield* EnvironmentAuth.EnvironmentAuth;
        const sessions = yield* SessionStore.SessionStore;
        expect(sessions.cookieName).not.toBe(first.normalName);
        expect(first.phone.cookieName).toBeDefined();
        expect(sessions.phoneCookieName).toBe(first.phone.cookieName);
        const code = yield* auth.issuePairingCredential();
        const ordinary = yield* auth.createBrowserSession(code.credential, requestMetadata);
        const { sessionToken } = first.phone;
        const request = HttpServerRequest.fromWeb(
          new Request("https://work.example/api/auth/session", {
            headers: {
              cookie: `${sessions.cookieName}=${ordinary.sessionToken}; ${first.phone.cookieName}=${sessionToken}`,
            },
          }),
        );
        const current = yield* auth.authenticateHttpRequest(request);
        expect(current.scopes).toEqual(scopes);
        for (const mismatched of [
          makeCookieRequest(sessions.cookieName, sessionToken),
          makeCookieRequest(sessions.phoneCookieName, ordinary.sessionToken),
        ]) {
          expect((yield* auth.getSessionState(mismatched)).authenticated).toBe(false);
        }
        expect(yield* auth.revokeSession(current.sessionId)).toBe(true);
        expect((yield* auth.getSessionState(request)).authenticated).toBe(false);
      }).pipe(Effect.provide(desktop(42345)));

      const other = yield* SessionStore.SessionStore.pipe(
        Effect.provide(makeEnvironmentAuthLayer({ mode: "desktop" })),
      );
      expect(other.phoneCookieName).not.toBe(first.phone.cookieName);
    }).pipe(Effect.provide(makeServerConfigLayer())),
  );

  it.effect("inherits a constrained pairing grant when token exchange omits scope", () =>
    Effect.gen(function* () {
      const serverAuth = yield* EnvironmentAuth.EnvironmentAuth;
      const pairingCredential = yield* serverAuth.issuePairingCredential({
        scopes: ["orchestration:read"],
      });

      const token = yield* serverAuth.exchangeBootstrapCredentialForAccessToken(
        pairingCredential.credential,
        undefined,
        requestMetadata,
      );

      expect(token.scope).toBe("orchestration:read");
    }).pipe(Effect.provide(makeEnvironmentAuthLayer())),
  );

  it.effect("keeps user-issued administrative pairing links manageable", () =>
    Effect.gen(function* () {
      const serverAuth = yield* EnvironmentAuth.EnvironmentAuth;
      const pairingCredential = yield* serverAuth.issuePairingCredential({
        scopes: AuthAdministrativeScopes,
      });
      const listedPairingLinks = yield* serverAuth.listPairingLinks();

      expect(
        listedPairingLinks.find((pairingLink) => pairingLink.id === pairingCredential.id)?.subject,
      ).toBe("one-time-token");
    }).pipe(Effect.provide(makeEnvironmentAuthLayer())),
  );

  it.effect("issues startup pairing URLs that bootstrap administrative sessions", () =>
    Effect.gen(function* () {
      const serverAuth = yield* EnvironmentAuth.EnvironmentAuth;
      const sessions = yield* SessionStore.SessionStore;

      const pairingUrl = yield* serverAuth.issueStartupPairingUrl("http://127.0.0.1:3773");
      const token = new URLSearchParams(new URL(pairingUrl).hash.slice(1)).get("token");
      const listedPairingLinks = yield* serverAuth.listPairingLinks();
      expect(token).toBeTruthy();
      expect(
        listedPairingLinks.some(
          (pairingLink) => pairingLink.subject === "administrative-bootstrap",
        ),
      ).toBe(false);

      const exchanged = yield* serverAuth.createBrowserSession(token ?? "", requestMetadata);
      const verified = yield* serverAuth.authenticateHttpRequest(
        makeCookieRequest(sessions.cookieName, exchanged.sessionToken),
      );

      expect(verified.scopes).toEqual([
        "orchestration:read",
        "orchestration:operate",
        "terminal:operate",
        "review:write",
        "relay:read",
        "settings:write",
        "access:read",
        "access:write",
        "relay:write",
      ]);
      expect(verified.subject).toBe("administrative-bootstrap");
    }).pipe(Effect.provide(makeEnvironmentAuthLayer())),
  );

  it.effect(
    "lists pairing links and revokes other sessions while keeping the administrative session",
    () =>
      Effect.gen(function* () {
        const serverAuth = yield* EnvironmentAuth.EnvironmentAuth;
        const sessions = yield* SessionStore.SessionStore;

        const administrativeExchange = yield* serverAuth.createBrowserSession(
          "desktop-bootstrap-token",
          requestMetadata,
        );
        const administrativeSession = yield* serverAuth.authenticateHttpRequest(
          makeCookieRequest(sessions.cookieName, administrativeExchange.sessionToken),
        );
        const pairingCredential = yield* serverAuth.issuePairingCredential({
          label: "Julius iPhone",
        });
        const listedPairingLinks = yield* serverAuth.listPairingLinks();
        const clientExchange = yield* serverAuth.createBrowserSession(
          pairingCredential.credential,
          {
            ...requestMetadata,
            deviceType: "mobile",
            os: "iOS",
            browser: "Safari",
            ipAddress: "192.168.1.88",
          },
        );
        const clientSession = yield* serverAuth.authenticateHttpRequest(
          makeCookieRequest(sessions.cookieName, clientExchange.sessionToken),
        );
        const clientsBeforeRevoke = yield* serverAuth.listClientSessions(
          administrativeSession.sessionId,
        );
        const revokedCount = yield* serverAuth.revokeOtherClientSessions(
          administrativeSession.sessionId,
        );
        const clientsAfterRevoke = yield* serverAuth.listClientSessions(
          administrativeSession.sessionId,
        );

        expect(listedPairingLinks.map((entry) => entry.id)).toContain(pairingCredential.id);
        expect(listedPairingLinks.find((entry) => entry.id === pairingCredential.id)?.label).toBe(
          "Julius iPhone",
        );
        expect(clientsBeforeRevoke).toHaveLength(2);
        expect(
          clientsBeforeRevoke.find((entry) => entry.sessionId === administrativeSession.sessionId)
            ?.current,
        ).toBe(true);
        expect(
          clientsBeforeRevoke.find((entry) => entry.sessionId === clientSession.sessionId)?.current,
        ).toBe(false);
        expect(
          clientsBeforeRevoke.find((entry) => entry.sessionId === clientSession.sessionId)?.client
            .label,
        ).toBe("Julius iPhone");
        expect(
          clientsBeforeRevoke.find((entry) => entry.sessionId === clientSession.sessionId)?.client
            .deviceType,
        ).toBe("mobile");
        expect(revokedCount).toBe(1);
        expect(clientsAfterRevoke).toHaveLength(1);
        expect(clientsAfterRevoke[0]?.sessionId).toBe(administrativeSession.sessionId);
      }).pipe(
        Effect.provide(
          makeEnvironmentAuthLayer({
            desktopBootstrapToken: "desktop-bootstrap-token",
          }),
        ),
      ),
  );

  it.effect(
    "authenticateWebSocketUpgrade accepts desktopBootstrapToken via token query param",
    () =>
      Effect.gen(function* () {
        const auth = yield* EnvironmentAuth.EnvironmentAuth;
        const upgradeReq = {
          url: "http://127.0.0.1:13773/ws?orchestrationProtocol=2&token=desktop-bootstrap-token",
          headers: { host: "127.0.0.1:13773" },
          cookies: {},
        } as any;
        const session = yield* auth.authenticateWebSocketUpgrade(upgradeReq);
        expect(session).toBeDefined();
        expect(session.scopes).toEqual(expect.arrayContaining([...AuthAdministrativeScopes]));
      }).pipe(
        Effect.provide(
          makeEnvironmentAuthLayer({
            desktopBootstrapToken: "desktop-bootstrap-token",
          }),
        ),
      ),
  );
});
