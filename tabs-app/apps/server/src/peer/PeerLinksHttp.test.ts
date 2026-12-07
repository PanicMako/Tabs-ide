import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  AuthAccessWriteScope,
  AuthPeerManageScope,
  AuthSettingsWriteScope,
  type AuthEnvironmentScope,
  AuthPeerOperateScope,
  AuthPeerPairClientScope,
  AuthPeerReadScope,
  AuthSessionId,
  AuthStandardClientScopes,
  EnvironmentId,
  EnvironmentPeerLinksHttpApi,
  PEER_LINK_ISSUE_CLIENT_PAIRING_PATH,
  PEER_LINK_PAIR_CLIENT_PATH,
  PEER_LINK_INVITE_PATH,
  PEER_LINKS_PATH,
} from "@tabs/contracts";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Etag from "effect/unstable/http/Etag";
import * as HttpPlatform from "effect/unstable/http/HttpPlatform";
import * as HttpRouter from "effect/unstable/http/HttpRouter";
import * as HttpApi from "effect/unstable/httpapi/HttpApi";
import * as HttpApiBuilder from "effect/unstable/httpapi/HttpApiBuilder";
import { describe, expect, it, vi } from "vitest";

import { EnvironmentAuth } from "../auth/EnvironmentAuth.ts";
import { layerAuthenticatedAuth } from "../auth/http.ts";
import { ServerEnvironment } from "../environment/ServerEnvironment.ts";
import * as ServerSettings from "../serverSettings.ts";
import { PEER_LINK_SUBJECT, PeerLinks } from "./PeerLinks.ts";
import { layer } from "./PeerLinksHttp.ts";

class PairingTestApi extends HttpApi.make("environment").add(EnvironmentPeerLinksHttpApi) {}

const environmentId = EnvironmentId.makeUnsafe("peer");
const peerScopes = [AuthPeerReadScope, AuthPeerOperateScope, AuthPeerPairClientScope] as const;
const expiry = DateTime.makeUnsafe("2125-01-01T00:00:00.000Z");

async function callPairingRoute(input: {
  readonly path: string;
  readonly scopes: readonly AuthEnvironmentScope[];
  readonly method?: "GET" | "POST";
  readonly sessionMethod?: "browser-session-cookie" | "bearer-access-token";
  readonly payload?: unknown;
  readonly subject?: string;
  readonly browserOrigin?: string;
  readonly requestedId?: string;
  readonly enabled?: boolean;
}) {
  const issue = vi.fn<EnvironmentAuth["Service"]["createPairingLink"]>(() =>
    Effect.succeed({
      id: "code-id",
      subject: "one-time-token",
      scopes: AuthStandardClientScopes,
      credential: "client-code",
      createdAt: expiry,
      expiresAt: expiry,
    }),
  );
  const pairClient = vi.fn<PeerLinks["Service"]["pairClient"]>((id) =>
    Effect.succeed({ type: "manual", environmentId: id, urls: ["https://peer.example"] }),
  );
  const settings = ServerSettings.layerTest({ linkedEnvironmentsEnabled: input.enabled ?? true });
  const requestContext = await Effect.runPromise(Effect.scoped(Layer.build(settings)));
  const deps = Layer.mergeAll(
    Layer.mock(EnvironmentAuth)({
      createPairingLink: issue,
      authenticateHttpRequest: () =>
        Effect.succeed({
          sessionId: AuthSessionId.makeUnsafe("test"),
          method: input.sessionMethod ?? "bearer-access-token",
          subject: input.subject ?? PEER_LINK_SUBJECT,
          scopes: input.scopes,
          expiresAt: expiry,
        }),
    }),
    Layer.mock(ServerEnvironment)({
      getDescriptor: Effect.succeed({
        environmentId,
        label: "Peer",
        platform: { os: "linux", arch: "x64" },
        capabilities: { repositoryIdentity: true, peerLinks: true },
        serverVersion: "2.10.0",
        orchestrationProtocolVersion: 2,
      }),
    }),
    Layer.mock(PeerLinks)({ pairClient, list: Effect.succeed([]) }),
    settings,
  );
  const routes = HttpApiBuilder.layer(PairingTestApi).pipe(
    Layer.provide(layer),
    Layer.provide(layerAuthenticatedAuth),
    Layer.provide(deps),
    Layer.provideMerge(
      HttpPlatform.layer.pipe(
        Layer.provideMerge(NodeServices.layer),
        Layer.provideMerge(Etag.layerWeak),
      ),
    ),
  );
  const { handler, dispose } = HttpRouter.toWebHandler(routes, { disableLogger: true });
  try {
    const response = await handler(
      new Request(`https://peer.example${input.path}`, {
        method: input.method ?? "POST",
        headers: {
          "content-type": "application/json",
          ...(input.browserOrigin ? { origin: input.browserOrigin } : {}),
        },
        ...(input.method === "GET"
          ? {}
          : {
              body: JSON.stringify(
                input.payload ?? { environmentId: input.requestedId ?? environmentId },
              ),
            }),
      }),
      requestContext,
    );
    return { response, body: (await response.json()) as unknown, issue, pairClient };
  } finally {
    await dispose();
  }
}

describe("linked-environment management grant", () => {
  it("allows a scoped bearer to list links and make a peer invitation", async () => {
    const input = { scopes: [AuthPeerManageScope], subject: "ordinary-client" };
    const list = await callPairingRoute({ ...input, method: "GET", path: PEER_LINKS_PATH });
    expect(list.response.status).toBe(200);
    expect(list.body).toEqual({ links: [], canManage: true });

    const invite = await callPairingRoute({
      ...input,
      path: PEER_LINK_INVITE_PATH,
      payload: { access: "read" },
    });
    expect(invite.response.status).toBe(200);
    expect(invite.issue).toHaveBeenCalledWith({
      scopes: [AuthPeerReadScope],
      subject: PEER_LINK_SUBJECT,
    });
  });

  it.each([
    { scopes: [...AuthStandardClientScopes, AuthSettingsWriteScope] },
    { scopes: [AuthPeerManageScope], sessionMethod: "browser-session-cookie" as const },
  ])("denies a peer invitation without a direct management grant (%#)", async (input) => {
    const result = await callPairingRoute({
      ...input,
      subject: "ordinary-client",
      path: PEER_LINK_INVITE_PATH,
      payload: { access: "read" },
    });
    expect(result.response.status).toBe(403);
    expect(result.issue).not.toHaveBeenCalled();
  });
});

describe("desktop peer client pairing routes", () => {
  it("issues a three-minute standard client credential on the explicitly scoped peer route", async () => {
    const result = await callPairingRoute({
      path: PEER_LINK_ISSUE_CLIENT_PAIRING_PATH,
      scopes: peerScopes,
    });
    expect(result.response.status).toBe(200);
    expect(result.response.headers.get("cache-control")).toBe("no-store");
    expect(result.body).toEqual({
      environmentId,
      credential: "client-code",
      expiresAt: "2125-01-01T00:00:00.000Z",
    });
    const options = result.issue.mock.calls[0]?.[0];
    expect(options?.scopes).toEqual(AuthStandardClientScopes);
    expect(options?.ttl && Duration.toMillis(options.ttl)).toBe(180_000);
  });

  it.each([
    { scopes: [AuthPeerReadScope] },
    { scopes: [AuthPeerReadScope, AuthPeerOperateScope] },
    { scopes: peerScopes, subject: "ordinary-client" },
    { scopes: peerScopes, browserOrigin: "https://renderer.example" },
    { scopes: peerScopes, enabled: false },
  ])("rejects invalid peer issuance principals and requests (%#)", async (input) => {
    const result = await callPairingRoute({ ...input, path: PEER_LINK_ISSUE_CLIENT_PAIRING_PATH });
    expect(result.response.status).toBe(403);
    expect(result.issue).not.toHaveBeenCalled();
  });

  it("refuses to issue a credential for the wrong environment", async () => {
    const result = await callPairingRoute({
      path: PEER_LINK_ISSUE_CLIENT_PAIRING_PATH,
      scopes: peerScopes,
      requestedId: "other",
    });
    expect(result.response.status).toBe(400);
    expect(result.body).toMatchObject({ reason: "wrong_environment" });
    expect(result.issue).not.toHaveBeenCalled();
  });

  it.each([
    { scopes: AuthStandardClientScopes },
    { scopes: [AuthAccessWriteScope] },
    { scopes: [...AuthStandardClientScopes, AuthPeerManageScope] },
  ] as const)(
    "requires management and standard client scopes to request a credential (%#)",
    async ({ scopes }) => {
      const result = await callPairingRoute({ path: PEER_LINK_PAIR_CLIENT_PATH, scopes });
      expect(result.response.status).toBe(403);
      expect(result.pairClient).not.toHaveBeenCalled();
    },
  );

  it("accepts a fully authorized desktop caller", async () => {
    const result = await callPairingRoute({
      path: PEER_LINK_PAIR_CLIENT_PATH,
      scopes: [AuthAccessWriteScope, ...AuthStandardClientScopes],
      subject: "ordinary-client",
    });
    expect(result.response.status).toBe(200);
    expect(result.pairClient).toHaveBeenCalledWith(environmentId);
  });
});
