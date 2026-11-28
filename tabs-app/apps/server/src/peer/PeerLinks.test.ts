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
import * as Fiber from "effect/Fiber";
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

function fixture(
  linkedEnvironmentsEnabled = true,
  allowClientPairing = false,
  pairingResponse?: Response,
) {
  let stored: Uint8Array | undefined;
  let advertisedId = peerId;
  let advertisedLabel = "There";
  let pauseNextSession: (() => Promise<void>) | undefined;
  let reachable = true;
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
        if (!reachable) throw new Error("Peer offline");
        expect(request?.headers).toBeUndefined();
        return Response.json({ ...environment(advertisedId), label: advertisedLabel });
      case "/oauth/token": {
        const query = request?.body as URLSearchParams;
        expect(query.get("scope")).toBe(
          `peer:read peer:operate${allowClientPairing ? " peer:pair-client" : ""}`,
        );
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
      case "/api/links/session": {
        expect(new Headers(request?.headers).get("authorization")).toBe("Bearer peer-token");
        const isRevoked = revoked;
        const pause = pauseNextSession;
        pauseNextSession = undefined;
        if (pause) await pause();
        return isRevoked
          ? new Response(null, { status: 401 })
          : Response.json({
              environmentId: peerId,
              access: "operate",
              expiresAt: expiry,
              ...(allowClientPairing ? { allowClientPairing } : {}),
            });
      }
      case "/api/links/session/client-pairing":
        expect(request?.method).toBe("POST");
        expect(new Headers(request?.headers).get("authorization")).toBe("Bearer peer-token");
        expect(JSON.parse(request?.body as string)).toEqual({ environmentId: peerId });
        return (
          pairingResponse ??
          Response.json({
            environmentId: peerId,
            credential: "one-use-code",
            expiresAt: expiry,
          })
        );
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
    goOffline: () => {
      reachable = false;
    },
    advertise: (id: EnvironmentId) => {
      advertisedId = id;
    },
    rename: (label: string) => {
      advertisedLabel = label;
    },
    pauseSession: () => {
      const arrived = Promise.withResolvers<void>();
      const resume = Promise.withResolvers<void>();
      pauseNextSession = () => {
        arrived.resolve();
        return resume.promise;
      };
      return { wait: arrived.promise, resume: () => resume.resolve() };
    },
    revoke: () => {
      revoked = true;
    },
    isRevoked: () => revoked,
  };
}

const linkWith = (allowClientPairing = false) =>
  PeerLinks.use((service) =>
    service.link({
      url: origin,
      pairingCode: Redacted.make("invite"),
      access: "operate",
      expectedEnvironmentId: peerId,
      ...(allowClientPairing ? { allowClientPairing } : {}),
    }),
  );

const link = linkWith();
const pairClient = PeerLinks.use((service) => service.pairClient(peerId));

describe("direct peer pairing", () => {
  it("leaves existing operating links on manual desktop pairing", async () => {
    const { fetch, run } = fixture();
    await run(link);
    fetch.mockClear();
    expect(await run(pairClient)).toEqual({
      type: "manual",
      environmentId: peerId,
      urls: [origin],
    });
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("requests a one-time credential only from a verified, opted-in peer", async () => {
    const { run } = fixture(true, true);
    await expect(run(linkWith(true))).resolves.toMatchObject({ allowClientPairing: true });
    const result = await run(pairClient);
    expect(result).toMatchObject({ type: "credential", environmentId: peerId, urls: [origin] });
    expect(result.type === "credential" && Redacted.value(result.credential)).toBe("one-use-code");
  });

  it("falls back to manual pairing when an opted-in peer lacks the issuance route", async () => {
    const { run } = fixture(true, true, new Response(null, { status: 404 }));
    await run(linkWith(true));
    expect(await run(pairClient)).toEqual({
      type: "manual",
      environmentId: peerId,
      urls: [origin],
    });
  });

  it("rejects a credential issued for a different environment", async () => {
    const { run } = fixture(
      true,
      true,
      Response.json({
        environmentId: localId,
        credential: "one-use-code",
        expiresAt: expiry,
      }),
    );
    await run(linkWith(true));
    await expect(run(pairClient)).rejects.toMatchObject({ reason: "wrong_environment" });
  });

  it("never sends a credential request after the peer session is revoked", async () => {
    const { run, revoke, fetch } = fixture(true, true);
    await run(linkWith(true));
    revoke();
    fetch.mockClear();
    await expect(run(pairClient)).rejects.toMatchObject({ reason: "revoked" });
    expect(fetch).toHaveBeenCalledTimes(2);
  });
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

  it("keeps a verified peer's new name for the directory and subsequent offline lists", async () => {
    const { run, rename, goOffline, fetch } = fixture();
    const list = PeerLinks.use((service) => service.list);
    const names = PeerLinks.use((service) => service.names);
    await run(link);
    rename("New name");
    expect(await run(list)).toMatchObject([
      { environmentId: peerId, label: "New name", status: "reachable" },
    ]);

    goOffline();
    fetch.mockClear();
    expect(await run(names)).toEqual([{ environmentId: peerId, label: "New name" }]);
    expect(fetch).not.toHaveBeenCalled();
    expect(await run(list)).toMatchObject([
      { environmentId: peerId, label: "New name", status: "unreachable" },
    ]);
  });

  it("does not bring back a removed link when a rename probe finishes after unlink", async () => {
    const { run, rename, pauseSession } = fixture();
    await run(link);
    rename("New name");
    const session = pauseSession();
    await run(
      PeerLinks.use((service) =>
        Effect.gen(function* () {
          const listing = yield* Effect.forkChild(service.list);
          yield* Effect.promise(() => session.wait);
          expect(yield* service.unlink(peerId)).toEqual({ removed: true, endedThere: true });
          session.resume();
          expect(yield* Fiber.join(listing)).toMatchObject([
            { environmentId: peerId, label: "New name", status: "reachable" },
          ]);
          expect(yield* service.names).toEqual([]);
        }),
      ),
    );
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
