import {
  AuthOrchestrationReadScope,
  AuthPeerOperateScope,
  AuthPeerReadScope,
  AuthSessionId,
  DEFAULT_SERVER_SETTINGS,
  EnvironmentAuthenticatedPrincipal,
  EnvironmentId,
  type ExecutionEnvironmentDescriptor,
} from "@tabs/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as FetchHttpClient from "effect/unstable/http/FetchHttpClient";
import { describe, expect, it, vi } from "vitest";

import { ServerSecretStore } from "../auth/ServerSecretStore.ts";
import { ServerEnvironment } from "../environment/ServerEnvironment.ts";
import * as ServerSettings from "../serverSettings.ts";
import { layer, PEER_LINK_SUBJECT, peerOrigin, PeerLinks } from "./PeerLinks.ts";
import { requirePeerSession } from "./PeerLinksHttp.ts";

const localId = EnvironmentId.makeUnsafe("here");
const peerId = EnvironmentId.makeUnsafe("there");
const origin = "https://example.com";
const expiry = "2125-01-01T00:00:00.000Z";

const environment = (environmentId: EnvironmentId): ExecutionEnvironmentDescriptor => ({
  environmentId,
  label: environmentId === localId ? "Here" : "There",
  platform: { os: "linux", arch: "x64" },
  capabilities: { repositoryIdentity: true, peerLinks: true },
  serverVersion: "2.10.0",
  orchestrationProtocolVersion: 2,
});

function fixture(linkedEnvironmentsEnabled = true) {
  let stored: Uint8Array | undefined;
  let advertisedId = peerId;
  let revoked = false;
  let enabled = linkedEnvironmentsEnabled;
  const unexpectedStoreCall = () => Effect.die("Unexpected credential store operation");
  const secrets = Layer.succeed(ServerSecretStore, {
    get: () => Effect.sync(() => Option.fromUndefinedOr(stored)),
    set: (_name, bytes) =>
      Effect.sync(() => {
        stored = Uint8Array.from(bytes);
      }),
    create: unexpectedStoreCall,
    remove: unexpectedStoreCall,
    getOrCreateRandom: unexpectedStoreCall,
  });
  const machine = Layer.succeed(ServerEnvironment, {
    getEnvironmentId: Effect.succeed(localId),
    getDescriptor: Effect.succeed(environment(localId)),
  });

  const fetch = vi.fn(async (target: string | URL | Request, request?: RequestInit) => {
    const url = new URL(target instanceof Request ? target.url : target);
    expect(url.origin).toBe(origin);
    expect(request?.redirect).toBe("error");
    switch (url.pathname) {
      case "/.well-known/t3/environment":
        expect(request?.headers).toBeUndefined();
        return Response.json(environment(advertisedId));
      case "/oauth/token": {
        const query = request?.body as URLSearchParams;
        expect(query.get("scope")).toBe("peer:read peer:operate");
        expect(query.get("client_label")).toBe("Here");
        expect(query.get("subject_token")).toBe("invite");
        return Response.json({
          access_token: "peer-token",
          expires_in: 86_400,
          scope: "peer:read peer:operate",
          issued_token_type: "urn:ietf:params:oauth:token-type:access_token",
          token_type: "Bearer",
        });
      }
      case "/api/links/session":
        expect(new Headers(request?.headers).get("authorization")).toBe("Bearer peer-token");
        return revoked
          ? new Response(null, { status: 401 })
          : Response.json({ environmentId: peerId, access: "operate", expiresAt: expiry });
      case "/api/links/session/end":
        expect(new Headers(request?.headers).get("authorization")).toBe("Bearer peer-token");
        revoked = true;
        return Response.json({ ended: true });
      default:
        throw new Error(`Unexpected request to ${url.pathname}`);
    }
  });
  const runtime = layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        secrets,
        machine,
        Layer.mock(ServerSettings.ServerSettingsService)({
          getSettings: Effect.sync(() => ({
            ...DEFAULT_SERVER_SETTINGS,
            linkedEnvironmentsEnabled: enabled,
          })),
        }),
      ),
    ),
  );
  const run = <A, E>(effect: Effect.Effect<A, E, PeerLinks>) =>
    Effect.runPromise(
      effect.pipe(
        Effect.provide(runtime),
        Effect.provideService(
          FetchHttpClient.Fetch,
          Object.assign(fetch, { preconnect: () => {} }),
        ),
      ),
    );
  return {
    run,
    setEnabled: (next: boolean) => {
      enabled = next;
    },
    fetch,
    advertise: (id: EnvironmentId) => {
      advertisedId = id;
    },
    revoke: () => {
      revoked = true;
    },
    isRevoked: () => revoked,
  };
}

const link = PeerLinks.use((service) =>
  service.link({
    url: origin,
    pairingCode: Redacted.make("invite"),
    access: "operate",
    expectedEnvironmentId: peerId,
  }),
);

describe("direct peer pairing", () => {
  it("does not start direct pairing when linked environments are disabled", async () => {
    const { run, fetch } = fixture(false);
    await expect(run(link)).rejects.toMatchObject({ reason: "disabled" });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("retains saved peers while off and still allows unlink cleanup", async () => {
    const { run, setEnabled, fetch, isRevoked } = fixture();
    await run(link);

    setEnabled(false);
    fetch.mockClear();
    expect(await run(PeerLinks.use((service) => service.list))).toMatchObject([
      { environmentId: peerId, status: "unreachable" },
    ]);
    expect(fetch).not.toHaveBeenCalled();

    expect(await run(PeerLinks.use((service) => service.unlink(peerId)))).toMatchObject({
      removed: true,
      endedThere: true,
    });
    expect(isRevoked()).toBe(true);
  });

  it("accepts encrypted origins and explicit loopback HTTP", () => {
    expect(peerOrigin("https://example.com:8443")).toBe("https://example.com:8443");
    expect(peerOrigin("http://[::1]:3773")).toBe("http://[::1]:3773");
    for (const address of [
      "http://example.com",
      "https://user:pass@example.com",
      "https://example.com/?token=secret",
      "https://example.com/callback",
      "file:///tmp/example",
    ]) {
      expect(peerOrigin(address)).toBeNull();
    }
  });

  it("stores a link across service reloads and revokes it remotely on unlink", async () => {
    const { run, isRevoked } = fixture();
    const created = await run(link);
    expect(created).toMatchObject({ environmentId: peerId, label: "There", access: "operate" });
    expect(created).not.toHaveProperty("token");
    expect(await run(PeerLinks.use((service) => service.names))).toEqual([
      { environmentId: peerId, label: "There" },
    ]);
    const resolved = await run(PeerLinks.use((service) => service.resolve(peerId)));
    expect(resolved.origin).toBe(origin);
    expect(Redacted.value(resolved.token)).toBe("peer-token");
    expect(await run(PeerLinks.use((service) => service.unlink(peerId)))).toEqual({
      removed: true,
      endedThere: true,
    });
    expect(isRevoked()).toBe(true);
    expect(await run(PeerLinks.use((service) => service.list))).toEqual([]);
  });

  it("does not send the code or a saved token when the address answers as another environment", async () => {
    const { run, advertise, fetch } = fixture();
    const other = EnvironmentId.makeUnsafe("other");
    advertise(other);
    await expect(run(link)).rejects.toMatchObject({ reason: "wrong_environment" });
    expect(fetch).toHaveBeenCalledTimes(1);

    advertise(peerId);
    await run(link);
    advertise(other);
    fetch.mockClear();
    await expect(run(PeerLinks.use((service) => service.resolve(peerId)))).rejects.toMatchObject({
      reason: "wrong_environment",
    });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls[0]?.[1]?.headers).toBeUndefined();
  });

  it("detects when the peer revokes a saved session", async () => {
    const { run, revoke } = fixture();
    await run(link);
    revoke();
    expect(await run(PeerLinks.use((service) => service.list))).toMatchObject([
      { status: "revoked" },
    ]);
    await expect(run(PeerLinks.use((service) => service.resolve(peerId)))).rejects.toMatchObject({
      reason: "revoked",
    });
  });

  it("allows only fields from an explicitly scoped peer bearer session", async () => {
    const principal = {
      sessionId: AuthSessionId.makeUnsafe("peer-session"),
      subject: PEER_LINK_SUBJECT,
      method: "bearer-access-token",
      scopes: new Set([AuthPeerReadScope]),
      expiresAt: DateTime.makeUnsafe(expiry),
    } as const;
    const enabledSettings = ServerSettings.ServerSettingsService.layerTest({
      linkedEnvironmentsEnabled: true,
    });
    await expect(
      Effect.runPromise(
        requirePeerSession("read").pipe(
          Effect.provideService(EnvironmentAuthenticatedPrincipal, principal),
          Effect.provide(enabledSettings),
        ),
      ),
    ).resolves.toMatchObject({ sessionId: "peer-session" });
    await expect(
      Effect.runPromise(
        requirePeerSession("operate").pipe(
          Effect.provideService(EnvironmentAuthenticatedPrincipal, principal),
          Effect.provide(enabledSettings),
        ),
      ),
    ).rejects.toMatchObject({ requiredScope: AuthPeerOperateScope });
    await expect(
      Effect.runPromise(
        requirePeerSession("read").pipe(
          Effect.provideService(EnvironmentAuthenticatedPrincipal, {
            ...principal,
            subject: "normal-client",
            scopes: new Set([AuthOrchestrationReadScope]),
          }),
          Effect.provide(enabledSettings),
        ),
      ),
    ).rejects.toMatchObject({ requiredScope: AuthPeerReadScope });
  });
});
