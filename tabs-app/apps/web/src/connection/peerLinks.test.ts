import {
  AuthStandardClientScopes,
  EnvironmentId,
  PEER_LINK_PAIR_CLIENT_PATH,
} from "@tabs/contracts";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { registerManualRemote } from "./manualConnections";
import { connectLinkedPeer } from "./peerLinks";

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

function fixture({
  pairingResponse,
  advertise = () => destination,
}: {
  readonly pairingResponse?: Response;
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
      return Response.json({
        access_token: "desktop-bearer",
        expires_in: 3600,
        scope: AuthStandardClientScopes.join(" "),
        issued_token_type: "urn:ietf:params:oauth:token-type:access_token",
        token_type: "Bearer",
      });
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
    expect(exchanges[0]![1]?.body).toBeInstanceOf(Uint8Array);
    const body = new TextDecoder().decode(exchanges[0]![1]?.body as Uint8Array);
    expect(new URLSearchParams(body).get("subject_token")).toBe("one-time-code");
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
