import {
  AuthPeerManageScope,
  AuthSettingsWriteScope,
  AuthStandardClientScopes,
  CommandId,
  EnvironmentId,
  ThreadId,
  TurnItemId,
  PEER_LINK_PAIR_CLIENT_PATH,
  PEER_RECEIVE_THREADS_PATH,
  PEER_RECEIVE_THREAD_ACTION_PATH,
  PEER_RECEIVE_THREAD_HISTORY_PATH,
  PEER_RECEIVE_THREAD_ITEM_PATH,
  PEER_RECEIVE_THREAD_PATH,
  PEER_RECEIVE_THREAD_STREAM_PATH,
  PEER_THREAD_ITEM_PATH,
} from "@tabs/contracts";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ProfileMachineError } from "./customerProfiles";
import { registerManualRemote } from "./manualConnections";
import {
  actOnPeerThread,
  actOnSharedPhoneThread,
  connectLinkedPeer,
  createPeerLinkInvite,
  getPeerThreadHistory,
  getPeerThreadItem,
  getPeerThreadSnapshot,
  linkPeerEnvironment,
  listAllPeerLinks,
  listPeerLinkNames,
  listPeerLinks,
  listPeerThreads,
  listSharedPhoneThreads,
  openLinkedThread,
  PeerThreadAccessError,
  readLinkedThreadTarget,
  type SharedPhoneThreadTarget,
  streamPeerThread,
  subscribeToLinkedThreadOpens,
  subscribeToPeerEnvironmentUnlinks,
  unlinkPeerEnvironment,
} from "./peerLinks";

const profile = vi.hoisted(() => {
  let allowed: readonly string[] | null = null;
  const listeners = new Set<() => void>();
  return {
    select(ids: readonly string[] | null) {
      allowed = ids;
      for (const listener of listeners) listener();
    },
    machineAllowed: (id: string) => allowed === null || allowed.includes(id),
    isPersonalProfile: () => allowed === null,
    subscribeCustomerProfiles(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
});
vi.mock("./customerProfiles", () => {
  class ProfileMachineError extends Error {}
  return {
    ...profile,
    ProfileMachineError,
    requireMachineAllowed(id: string) {
      if (!profile.machineAllowed(id)) throw new ProfileMachineError();
    },
    async withMachineAccess<T>(id: string | undefined, run: (signal: AbortSignal) => Promise<T>) {
      if (id === undefined ? !profile.isPersonalProfile() : !profile.machineAllowed(id)) {
        throw new ProfileMachineError();
      }
      return run(new AbortController().signal);
    },
  };
});

const { connect, primary } = vi.hoisted(() => ({
  connect: vi.fn(async (_id: string) => undefined),
  primary: vi.fn(async () => ({
    httpBaseUrl: "https://local.example",
    httpAuthorization: { _tag: "Bearer", token: "local-token" },
  })),
}));
vi.mock("./environmentApiRegistry", () => ({
  connectEnvironmentApi: connect,
  connectedEnvironmentIds: () => [],
  isPrimaryEnvironment: (id?: string) => id === undefined || id === "primary" || id === "local",
}));
vi.mock("../speech/primaryVoiceConnection", () => ({
  primaryVoiceConnection: primary,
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
  profile.select(null);
  connect.mockClear();
  primary.mockClear();
  fetch.mockReset();
});
afterEach(() => Reflect.deleteProperty(globalThis, "window"));
afterAll(() => vi.unstubAllGlobals());

describe("shared phone HTTP access", () => {
  const origin = "https://machine.example:8443";
  const threadId = ThreadId.make("shared/one?other=1");
  const target: SharedPhoneThreadTarget = { sharedPhone: true, threadId };
  const itemId = TurnItemId.make("item?20");
  const signal = new AbortController().signal;

  beforeEach(() => {
    vi.stubGlobal("window", { location: { origin } });
  });

  it("uses only same-origin cookies and sends only the fields accepted by each inbound route", async () => {
    profile.select([]);
    const list = { threads: [], projects: [], canOperate: false };
    const history = { snapshotSequence: 2, items: [], nextCursor: null, hasMoreHistory: false };
    const action = { type: "stop", commandId: CommandId.make("stop"), threadId } as const;
    const updates = vi.fn();
    fetch
      .mockResolvedValueOnce(Response.json(list))
      .mockResolvedValueOnce(new Response(null, { status: 401 }))
      .mockResolvedValueOnce(Response.json(history))
      .mockResolvedValueOnce(Response.json({ item: null }))
      .mockResolvedValueOnce(new Response('{"type":"heartbeat"}\n'))
      .mockResolvedValueOnce(Response.json({ threadId }));
    await expect(listSharedPhoneThreads(signal)).resolves.toEqual(list);
    await expect(getPeerThreadSnapshot(target, signal)).rejects.toBeInstanceOf(
      PeerThreadAccessError,
    );
    await expect(getPeerThreadHistory(target, "before?2&next", signal)).resolves.toEqual(history);
    await expect(getPeerThreadItem(target, itemId, signal)).resolves.toEqual({ item: null });
    await streamPeerThread(target, signal, updates);
    expect(updates).toHaveBeenCalledExactlyOnceWith({ type: "heartbeat" });
    await expect(actOnSharedPhoneThread(action)).resolves.toEqual({ threadId });
    expect(primary).not.toHaveBeenCalled();
    expect(connect).not.toHaveBeenCalled();
    expect(
      fetch.mock.calls.map(([input, init]) => {
        const url = new URL(String(input));
        expect(url.origin).toBe(origin);
        expect(init).toMatchObject({
          credentials: "same-origin",
          mode: "same-origin",
          redirect: "error",
          cache: "no-store",
        });
        expect(new Headers(init?.headers).has("authorization")).toBe(false);
        return [url.pathname, Object.fromEntries(url.searchParams)];
      }),
    ).toEqual([
      [PEER_RECEIVE_THREADS_PATH, {}],
      [PEER_RECEIVE_THREAD_PATH, { threadId }],
      [PEER_RECEIVE_THREAD_HISTORY_PATH, { threadId, cursor: "before?2&next" }],
      [PEER_RECEIVE_THREAD_ITEM_PATH, { threadId, itemId }],
      [PEER_RECEIVE_THREAD_STREAM_PATH, { threadId }],
      [PEER_RECEIVE_THREAD_ACTION_PATH, {}],
    ]);
    expect(fetch.mock.calls.at(-1)?.[1]).toMatchObject({
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(action),
    });
  });

  it("propagates a removed share and a signed-out session without falling back to the desktop", async () => {
    fetch
      .mockResolvedValueOnce(
        Response.json(
          {
            _tag: "PeerThreadError",
            reason: "missing",
            message: "Share ended.",
          },
          { status: 400 },
        ),
      )
      .mockResolvedValueOnce(new Response(null, { status: 401 }));
    await expect(streamPeerThread(target, signal, vi.fn())).rejects.toBeInstanceOf(
      PeerThreadAccessError,
    );
    await expect(listSharedPhoneThreads()).rejects.toBeInstanceOf(PeerThreadAccessError);
    expect(primary).not.toHaveBeenCalled();
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("passes cancellation through to phone requests and streams", async () => {
    const controller = new AbortController();
    fetch.mockImplementation(async (_input, init) => {
      init?.signal?.throwIfAborted();
      throw new Error("Expected the request to have been stopped.");
    });
    controller.abort();
    await expect(listSharedPhoneThreads(controller.signal)).rejects.toMatchObject({
      name: "AbortError",
    });
    await expect(streamPeerThread(target, controller.signal, vi.fn())).rejects.toMatchObject({
      name: "AbortError",
    });
    expect(primary).not.toHaveBeenCalled();
  });

  it("retains the peer origin, authorization and destination ID for linked desktop requests", async () => {
    fetch.mockResolvedValueOnce(Response.json({ item: null }));
    await getPeerThreadItem({ threadId, environmentId: destination }, itemId);
    expect(primary).toHaveBeenCalledOnce();
    const [input, init] = fetch.mock.calls[0]!;
    const url = new URL(String(input));
    expect(url.origin).toBe("https://local.example");
    expect(url.pathname).toBe(PEER_THREAD_ITEM_PATH);
    expect(Object.fromEntries(url.searchParams)).toEqual({
      environmentId: destination,
      threadId,
      itemId,
    });
    expect(init).toMatchObject({
      credentials: "include",
      headers: { Authorization: "Bearer local-token" },
    });
  });
});

describe("customer profile access to linked machines", () => {
  const other = EnvironmentId.makeUnsafe("other");
  const target = { environmentId: destination, threadId: ThreadId.make("thread") };
  const item = TurnItemId.make("item");
  const stop = {
    type: "stop",
    commandId: CommandId.make("stop"),
    threadId: target.threadId,
  } as const;

  it("filters names and links, but keeps the complete inventory for editing profiles", async () => {
    const names = [
      { environmentId: destination, label: "Client" },
      { environmentId: other, label: "Hidden" },
    ];
    const links = names.map((name) => ({
      ...name,
      urls: [peer],
      access: "read",
      status: "reachable",
      linkedAt: "2024-01-01T00:00:00.000Z",
      expiresAt: "2125-01-01T00:00:00.000Z",
    }));
    const inventory = { links, canManage: true };
    fetch
      .mockResolvedValueOnce(Response.json(inventory))
      .mockResolvedValueOnce(Response.json(names))
      .mockResolvedValueOnce(Response.json(inventory))
      .mockResolvedValueOnce(Response.json(inventory));
    profile.select([destination]);
    await expect(listPeerLinks()).resolves.toMatchObject({ links: [names[0]], canManage: false });
    await expect(listPeerLinkNames(EnvironmentId.makeUnsafe("local"))).resolves.toEqual([names[0]]);
    await expect(listAllPeerLinks()).resolves.toMatchObject({ links: names, canManage: true });
    profile.select(null);
    await expect(listPeerLinks()).resolves.toMatchObject({ links: names, canManage: true });
  });

  it.each([
    { excluded: "destination", denied: destination, allowed: [other] },
    { excluded: "source", denied: other, allowed: [destination] },
  ])(
    "rejects an excluded $excluded before any request, action or desktop handoff",
    async ({ allowed, denied }) => {
      fixture();
      const route = { ...target, viaEnvironmentId: other };
      profile.select(allowed);
      openLinkedThread(route);
      expect(readLinkedThreadTarget()).toBeNull();
      await expect(listPeerThreads(destination, undefined, other)).rejects.toBeInstanceOf(
        PeerThreadAccessError,
      );
      await expect(getPeerThreadSnapshot(route)).rejects.toBeInstanceOf(PeerThreadAccessError);
      await expect(getPeerThreadHistory(route, "before")).rejects.toBeInstanceOf(
        PeerThreadAccessError,
      );
      await expect(getPeerThreadItem(route, item)).rejects.toBeInstanceOf(PeerThreadAccessError);
      await expect(actOnPeerThread(destination, stop, other)).rejects.toBeInstanceOf(
        PeerThreadAccessError,
      );
      await expect(
        streamPeerThread(route, new AbortController().signal, vi.fn()),
      ).rejects.toBeInstanceOf(PeerThreadAccessError);
      await expect(connectLinkedPeer(route)).rejects.toBeInstanceOf(PeerThreadAccessError);
      await expect(listPeerLinkNames(denied)).rejects.toBeInstanceOf(PeerThreadAccessError);
      expect(primary).not.toHaveBeenCalled();
      expect(fetch).not.toHaveBeenCalled();
      expect(connect).not.toHaveBeenCalled();
    },
  );

  it("lets customers use granted links but reserves pairing and administration for Personal", async () => {
    fixture();
    profile.select([destination]);
    await expect(createPeerLinkInvite({ access: "read" })).rejects.toBeInstanceOf(
      ProfileMachineError,
    );
    await expect(
      linkPeerEnvironment({ url: peer, access: "read", pairingCode: "code" }),
    ).rejects.toBeInstanceOf(ProfileMachineError);
    await expect(unlinkPeerEnvironment(destination)).rejects.toBeInstanceOf(ProfileMachineError);
    await expect(connectLinkedPeer(target)).rejects.toBeInstanceOf(ProfileMachineError);
    await expect(
      connectLinkedPeer(target, { host: peer, pairingCode: "code" }),
    ).rejects.toBeInstanceOf(ProfileMachineError);
    expect(fetch).not.toHaveBeenCalled();
    fetch.mockResolvedValueOnce(Response.json({ threadId: target.threadId }));
    await expect(actOnPeerThread(destination, stop)).resolves.toEqual({
      threadId: target.threadId,
    });
  });

  it("closes a held thread when the route loses access, without reopening on switch back", () => {
    const route = { ...target, viaEnvironmentId: other };
    const changed = vi.fn();
    const unsubscribe = subscribeToLinkedThreadOpens(changed);
    try {
      openLinkedThread(route);
      profile.select([other, destination]);
      expect(readLinkedThreadTarget()).toEqual(route);
      profile.select([destination]);
      expect(readLinkedThreadTarget()).toBeNull();
      profile.select(null);
      expect(readLinkedThreadTarget()).toBeNull();
      expect(changed).toHaveBeenCalledTimes(2);
    } finally {
      unsubscribe();
      openLinkedThread(null);
    }
  });

  it("drops a response even if its transport ignores revocation and the user switches back", async () => {
    fetch.mockImplementationOnce(async () => {
      profile.select([]);
      profile.select(null);
      return Response.json({ item: null });
    });
    await expect(getPeerThreadItem(target, item)).rejects.toBeInstanceOf(PeerThreadAccessError);
    expect(fetch.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
  });

  it("cancels an idle stream without waiting for the next heartbeat", async () => {
    const cancel = vi.fn();
    const body = new ReadableStream<Uint8Array>({ cancel });
    fetch.mockResolvedValueOnce(new Response(body));
    const stream = streamPeerThread(target, new AbortController().signal, vi.fn());
    await vi.waitFor(() => expect(body.locked).toBe(true));
    profile.select([]);
    await expect(stream).rejects.toBeInstanceOf(PeerThreadAccessError);
    expect(cancel).toHaveBeenCalledOnce();
  });

  it("cuts off an open stream immediately, including buffered updates", async () => {
    fetch.mockResolvedValueOnce(new Response('{"type":"heartbeat"}\n{"type":"heartbeat"}\n'));
    const onUpdate = vi.fn(() => profile.select([]));
    await expect(
      streamPeerThread(target, new AbortController().signal, onUpdate),
    ).rejects.toBeInstanceOf(PeerThreadAccessError);
    expect(onUpdate).toHaveBeenCalledOnce();
    expect(fetch.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
  });

  it("discards a late pairing response and permits a fresh attempt with the same ID", async () => {
    const { save } = fixture();
    let finish!: (response: Response) => void;
    fetch.mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          finish = resolve;
        }),
    );
    const first = connectLinkedPeer(target);
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledOnce());
    profile.select([]);
    await expect(connectLinkedPeer(target)).rejects.toBeInstanceOf(PeerThreadAccessError);
    profile.select(null);
    const second = connectLinkedPeer(target);
    expect(second).not.toBe(first);
    finish(
      Response.json({
        type: "credential",
        environmentId: destination,
        urls: [peer],
        credential: "old-code",
        expiresAt: "2125-01-01T00:00:00.000Z",
      }),
    );
    await expect(first).rejects.toBeInstanceOf(PeerThreadAccessError);
    await expect(second).resolves.toEqual({ type: "connected" });
    expect(save).toHaveBeenCalledOnce();
    expect(connect).toHaveBeenCalledExactlyOnceWith(destination);
  });

  it("cancels pairing when leaving Personal even if the machine remains allowed", async () => {
    const { save } = fixture({
      advertise() {
        profile.select([destination]);
        return destination;
      },
    });
    await expect(
      connectLinkedPeer(target, { host: peer, pairingCode: "code" }),
    ).rejects.toBeInstanceOf(ProfileMachineError);
    expect(fetch).toHaveBeenCalledOnce();
    expect(connect).not.toHaveBeenCalled();
    expect(save).not.toHaveBeenCalled();
  });

  it("never reuses an allowed desktop handoff for the same target via an excluded source", async () => {
    fixture();
    await registerManualRemote({ host: peer, pairingCode: "existing-code" });
    fetch.mockClear();
    profile.select([destination]);
    const primaryRoute = connectLinkedPeer(target);
    expect(
      connectLinkedPeer({ ...target, viaEnvironmentId: EnvironmentId.makeUnsafe("local") }),
    ).toBe(primaryRoute);
    await expect(connectLinkedPeer({ ...target, viaEnvironmentId: other })).rejects.toBeInstanceOf(
      PeerThreadAccessError,
    );
    await expect(primaryRoute).resolves.toEqual({ type: "connected" });
    expect(connect).toHaveBeenCalledExactlyOnceWith(destination);
    expect(fetch).not.toHaveBeenCalled();
  });
});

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
