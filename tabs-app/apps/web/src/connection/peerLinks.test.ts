import {
  AuthPeerManageScope,
  AuthSettingsWriteScope,
  AuthStandardClientScopes,
  EnvironmentId,
  ThreadId,
  PEER_LINK_PAIR_CLIENT_PATH,
} from "@tabs/contracts";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { registerManualRemote } from "./manualConnections";
import {
  connectLinkedPeer,
  getPeerThreadSnapshot,
  openLinkedThread,
  PeerThreadAccessError,
  readLinkedThreadTarget,
  streamPeerThread,
  subscribeToPeerEnvironmentUnlinks,
  unlinkPeerEnvironment,
} from "./peerLinks";

const { connect } = vi.hoisted(() => ({
  connect: vi.fn(async (_id: string) => undefined),
}));
vi.mock("./environmentApiRegistry", () => ({
  connectEnvironmentApi: connect,
  connectedEnvironmentIds: () => [],
  isPrimaryEnvironment: () => true,
}));
vi.mock("../speech/primaryVoiceConnection", () => ({
  primaryVoiceConnection: async () => ({ httpBaseUrl: "https://local.example" }),
}));

const destination = EnvironmentId.makeUnsafe("destination");
const peer = "https://peer.example";
const alternate = "https://alternate.example";
const descriptor = (environmentId: string) => ({
  environmentId,
  label: "Peer",
  platform: { os: "linux", arch: "x64" },
  capabilities: { repositoryIdentity: true, peerLinks: true },
  serverVersion: "2.10.0",
  orchestrationProtocolVersion: 2,
});

const fetch = vi.fn<typeof globalThis.fetch>();

function exchangeParams(options: RequestInit | undefined) {
  expect(options?.body).toBeInstanceOf(Uint8Array);
  return new URLSearchParams(new TextDecoder().decode(options?.body as Uint8Array));
}

function bearerResponse(scope: string) {
  return Response.json({
    access_token: "desktop-bearer",
    expires_in: 3600,
    scope,
    issued_token_type: "urn:ietf:params:oauth:token-type:access_token",
    token_type: "Bearer",
  });
}

function fixture({
  pairingResponse,
  exchange,
  advertise = () => destination,
}: {
  readonly pairingResponse?: Response;
  readonly exchange?: (scope: string | null) => Response;
  readonly advertise?: (url: URL) => EnvironmentId;
} = {}) {
  let catalog: string | null = null;
  const save = vi.fn(async (document: string) => {
    catalog = document;
    return true;
  });
  vi.stubGlobal("window", {
    desktopBridge: {
      getConnectionCatalog: async () => catalog,
      setConnectionCatalog: save,
    },
  });
  fetch.mockImplementation(async (input, options) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.pathname === PEER_LINK_PAIR_CLIENT_PATH) {
      return (
        pairingResponse ??
        Response.json({
          type: "credential",
          environmentId: destination,
          urls: [peer, alternate],
          credential: "one-time-code",
          expiresAt: "2125-01-01T00:00:00.000Z",
        })
      );
    }
    if (url.pathname === "/.well-known/t3/environment") {
      expect(options?.body).toBeUndefined();
      return Response.json(descriptor(advertise(url)));
    }
    if (url.pathname === "/oauth/token") {
      const scope = exchangeParams(options).get("scope");
      return exchange?.(scope) ?? bearerResponse(AuthStandardClientScopes.join(" "));
    }
    throw new Error(`Unexpected request to ${url.pathname}`);
  });
  return { fetchMock: fetch, save };
}

beforeAll(() => vi.stubGlobal("fetch", fetch));
beforeEach(() => {
  connect.mockClear();
  fetch.mockReset();
});
afterEach(() => Reflect.deleteProperty(globalThis, "window"));
afterAll(() => vi.unstubAllGlobals());

describe("linked peer desktop handoff", () => {
  it("verifies an alternate before exchanging a code and connects the saved environment", async () => {
    const { fetchMock, save } = fixture({
      advertise: (url) => (url.origin === peer ? EnvironmentId.makeUnsafe("other") : destination),
    });
    const first = connectLinkedPeer({ environmentId: destination });
    const second = connectLinkedPeer({ environmentId: destination });
    expect(first).toBe(second);
    await expect(first).resolves.toEqual({ type: "connected" });
    const exchanges = fetchMock.mock.calls.filter(
      ([url]) => new URL(url instanceof Request ? url.url : url).pathname === "/oauth/token",
    );
    expect(exchanges).toHaveLength(1);
    expect(String(exchanges[0]![0])).toBe(`${alternate}/oauth/token`);
    expect(exchanges[0]![1]).toMatchObject({ redirect: "error", credentials: "omit" });
    const body = exchangeParams(exchanges[0]![1]);
    expect(body.get("subject_token")).toBe("one-time-code");
    expect(body.get("scope")).toBe(AuthStandardClientScopes.join(" "));
    expect(save).toHaveBeenCalledOnce();
    expect(save.mock.calls[0]?.[0]).toContain("desktop-bearer");
    expect(save.mock.calls[0]?.[0]).not.toContain("one-time-code");
    expect(connect).toHaveBeenCalledExactlyOnceWith(destination);
  });

  it.each([404, 405, 403])(
    "offers manual pairing after HTTP %i from the source",
    async (status) => {
      const { fetchMock, save } = fixture({ pairingResponse: new Response(null, { status }) });
      await expect(connectLinkedPeer({ environmentId: destination })).resolves.toMatchObject({
        type: "manual",
        urls: [],
      });
      expect(fetchMock).toHaveBeenCalledOnce();
      expect(save).not.toHaveBeenCalled();
      expect(connect).not.toHaveBeenCalled();
    },
  );

  it("offers manual pairing with the addresses returned for an existing link", async () => {
    const { fetchMock } = fixture({
      pairingResponse: Response.json({
        type: "manual",
        environmentId: destination,
        urls: [peer],
      }),
    });
    await expect(connectLinkedPeer({ environmentId: destination })).resolves.toMatchObject({
      type: "manual",
      urls: [peer],
    });
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("connects a saved direct environment without a new code", async () => {
    const { fetchMock } = fixture();
    await registerManualRemote({ host: peer, pairingCode: "existing-code" });
    fetchMock.mockClear();
    await expect(connectLinkedPeer({ environmentId: destination })).resolves.toEqual({
      type: "connected",
    });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(connect).toHaveBeenCalledExactlyOnceWith(destination);
  });

  it("does not redeem a code at an address that reports a different environment", async () => {
    const { fetchMock, save } = fixture({ advertise: () => EnvironmentId.makeUnsafe("other") });
    await expect(
      connectLinkedPeer(
        { environmentId: destination },
        {
          host: peer,
          pairingCode: "manual-code",
        },
      ),
    ).rejects.toThrow("could not reach");
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(save).not.toHaveBeenCalled();
    expect(connect).not.toHaveBeenCalled();
  });

  it("never redeems an expired pairing code", async () => {
    const { fetchMock, save } = fixture({
      pairingResponse: Response.json({
        type: "credential",
        environmentId: destination,
        urls: [peer],
        credential: "expired-code",
        expiresAt: "2020-01-01T00:00:00.000Z",
      }),
    });
    await expect(connectLinkedPeer({ environmentId: destination })).rejects.toThrow("expired");
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(save).not.toHaveBeenCalled();
    expect(connect).not.toHaveBeenCalled();
  });

  it("refuses a non-loopback HTTP origin before making any request", async () => {
    const { fetchMock } = fixture();
    await expect(
      connectLinkedPeer(
        { environmentId: destination },
        {
          host: "http://peer.example",
          pairingCode: "manual-code",
        },
      ),
    ).rejects.toThrow("Enter an HTTPS address");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("does not request a desktop credential from a web client", async () => {
    const { fetchMock } = fixture();
    vi.stubGlobal("window", {});
    await expect(connectLinkedPeer({ environmentId: destination })).rejects.toThrow("desktop app");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("direct desktop pairing for settings access", () => {
  const standardScopes = AuthStandardClientScopes.join(" ");
  const settingsScopes = `${standardScopes} ${AuthSettingsWriteScope}`;
  const pairing = { host: peer, pairingCode: "fixture-pairing-code" };

  it("uses the standard scopes when settings access has not been requested", async () => {
    const exchange = vi.fn(() => bearerResponse(standardScopes));
    const { save } = fixture({ exchange });

    await expect(registerManualRemote(pairing)).resolves.toBe(destination);

    expect(exchange).toHaveBeenCalledExactlyOnceWith(standardScopes);
    expect(save).toHaveBeenCalledOnce();
  });

  it("requests exactly the standard scopes plus settings write and uses existing credential storage", async () => {
    const exchange = vi.fn(() => bearerResponse(settingsScopes));
    const { save } = fixture({ exchange });

    await expect(registerManualRemote({ ...pairing, requestSettingsAccess: true })).resolves.toBe(
      destination,
    );

    expect(exchange).toHaveBeenCalledExactlyOnceWith(settingsScopes);
    expect(save).toHaveBeenCalledOnce();
    expect(save.mock.calls[0]?.[0]).toContain("desktop-bearer");
    expect(save.mock.calls[0]?.[0]).not.toContain(pairing.pairingCode);
  });

  it.each([standardScopes, `${settingsScopes} access:write`])(
    "keeps the original connection when the host returns different scopes",
    async (returnedScopes) => {
      const exchange = vi.fn((scope) =>
        bearerResponse(scope === standardScopes ? standardScopes : returnedScopes),
      );
      const { save } = fixture({ exchange });
      await registerManualRemote(pairing);
      save.mockClear();
      exchange.mockClear();

      await expect(
        registerManualRemote({ ...pairing, requestSettingsAccess: true }),
      ).rejects.toThrow("different permissions");

      expect(exchange).toHaveBeenCalledExactlyOnceWith(settingsScopes);
      expect(save).not.toHaveBeenCalled();
    },
  );

  it("guides a scope denial back to Connections and does not retry or reveal the code", async () => {
    const exchange = vi.fn(() =>
      Response.json(
        { code: "invalid_request", reason: "scope_not_granted", detail: pairing.pairingCode },
        { status: 400 },
      ),
    );
    const { save } = fixture({ exchange });

    const result = registerManualRemote({ ...pairing, requestSettingsAccess: true });
    await expect(result).rejects.toThrow("Connections → Let another device in");
    await expect(result).rejects.not.toThrow(pairing.pairingCode);
    expect(exchange).toHaveBeenCalledExactlyOnceWith(settingsScopes);
    expect(save).not.toHaveBeenCalled();
  });

  it("rejects a settings request outside the desktop before exchanging a code", async () => {
    const { fetchMock } = fixture();
    vi.stubGlobal("window", {});

    await expect(registerManualRemote({ ...pairing, requestSettingsAccess: true })).rejects.toThrow(
      "desktop app",
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("direct desktop pairing for linked-environment access", () => {
  const scopes = [...AuthStandardClientScopes, AuthPeerManageScope].join(" ");
  const pairing = { host: peer, pairingCode: "fixture-pairing-code", requestPeerManagement: true };

  it("requests exactly the standard scopes plus peer management", async () => {
    const exchange = vi.fn(() => bearerResponse(scopes));
    const { save } = fixture({ exchange });
    await expect(registerManualRemote(pairing)).resolves.toBe(destination);
    expect(exchange).toHaveBeenCalledExactlyOnceWith(scopes);
    expect(save).toHaveBeenCalledOnce();
  });

  it("declines a broader token without overwriting the saved credentials", async () => {
    const exchange = vi.fn(() => bearerResponse(`${scopes} access:write`));
    const { save } = fixture({ exchange });
    await expect(registerManualRemote(pairing)).rejects.toThrow("different permissions");
    expect(save).not.toHaveBeenCalled();
  });

  it("rejects an insecure remote address before sending the code", async () => {
    const { fetchMock } = fixture();
    await expect(registerManualRemote({ ...pairing, host: "http://192.168.1.3" })).rejects.toThrow(
      "HTTPS",
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("linked thread authorization failures", () => {
  const target = { environmentId: destination, threadId: ThreadId.makeUnsafe("linked-thread") };

  it("preserves a typed missing or revoked read failure", async () => {
    fetch.mockResolvedValueOnce(
      Response.json(
        { _tag: "PeerThreadError", reason: "missing", message: "Share ended." },
        { status: 400 },
      ),
    );
    await expect(getPeerThreadSnapshot(target)).rejects.toBeInstanceOf(PeerThreadAccessError);
    fetch.mockResolvedValueOnce(
      Response.json(
        { _tag: "PeerLinkError", reason: "revoked", message: "Link ended." },
        { status: 400 },
      ),
    );
    await expect(
      streamPeerThread(target, new AbortController().signal, () => {}),
    ).rejects.toBeInstanceOf(PeerThreadAccessError);
    fetch.mockResolvedValueOnce(new Response(null, { status: 403 }));
    await expect(
      streamPeerThread(target, new AbortController().signal, () => {}),
    ).rejects.toBeInstanceOf(PeerThreadAccessError);
  });

  it("keeps a peer outage eligible for recovery", async () => {
    fetch.mockResolvedValueOnce(
      Response.json(
        { _tag: "PeerThreadError", reason: "unreachable", message: "Offline." },
        { status: 400 },
      ),
    );
    const failure = await getPeerThreadSnapshot(target).catch((error: unknown) => error);
    expect(failure).toMatchObject({ message: "Offline." });
    expect(failure).not.toBeInstanceOf(PeerThreadAccessError);
  });

  it("notifies viewers and closes the matching dialog after the server confirms unlink", async () => {
    const unlinked = vi.fn();
    const unsubscribe = subscribeToPeerEnvironmentUnlinks(unlinked);
    try {
      openLinkedThread(target);
      fetch.mockResolvedValueOnce(new Response(null, { status: 403 }));
      await expect(unlinkPeerEnvironment(target.environmentId)).rejects.toThrow();
      expect(unlinked).not.toHaveBeenCalled();
      fetch.mockResolvedValueOnce(Response.json({ removed: true, endedThere: true }));
      await unlinkPeerEnvironment(EnvironmentId.makeUnsafe("a-different-peer"));
      expect(readLinkedThreadTarget()).toEqual(target);
      fetch.mockResolvedValueOnce(Response.json({ removed: true, endedThere: false }));
      await unlinkPeerEnvironment(target.environmentId);
      expect(readLinkedThreadTarget()).toBeNull();
      expect(unlinked.mock.calls).toEqual([["a-different-peer"], [target.environmentId]]);
    } finally {
      unsubscribe();
      openLinkedThread(null);
    }
  });
});
