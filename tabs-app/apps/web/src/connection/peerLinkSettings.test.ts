import {
  AuthAccessWriteScope,
  AuthPeerManageScope,
  AuthSettingsWriteScope,
  EnvironmentId,
  PEER_LINKS_PATH,
  PEER_LINK_INVITE_PATH,
} from "@tabs/contracts";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createCustomerProfile,
  deleteCustomerProfile,
  ProfileMachineError,
  switchCustomerProfile,
} from "~/connection/customerProfiles";
import { connectedPeerOrigins, linkConnectedPeerEnvironment } from "~/connection/peerLinkSettings";

const { bind, config, httpAccess } = vi.hoisted(() => ({
  bind: vi.fn(),
  config: vi.fn(),
  httpAccess: vi.fn(),
}));
vi.mock("~/connection/environmentApiRegistry", () => ({
  bindConnectedRemoteEnvironment: bind,
  environmentConfig: config,
  isPrimaryEnvironment: () => true,
}));
vi.mock("~/connection/manualConnections", () => ({
  resolveManualConnectionHttpAccess: httpAccess,
  invalidateManualConnectionHttpAccess: vi.fn(),
}));
vi.mock("~/speech/primaryVoiceConnection", () => ({
  primaryVoiceConnection: async () => ({
    environmentId: "local",
    httpBaseUrl: "https://local.example",
  }),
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
beforeAll(() => {
  vi.stubGlobal("fetch", fetch);
  const values = new Map<string, string>();
  vi.stubGlobal("window", {
    localStorage: {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
    },
  });
});
beforeEach(() => {
  bind.mockReset();
  config.mockReset();
  httpAccess.mockReset();
  fetch.mockReset();
});
afterAll(() => vi.unstubAllGlobals());

describe("linking from a connected owner", () => {
  const local = EnvironmentId.makeUnsafe("local");
  const expiresAt = "2125-01-01T00:00:00.000Z";
  const input = {
    environmentId: destination,
    invite: { access: "operate", allowClientPairing: true },
  } as const;
  function setup({
    hasGrant = true,
    managementScope = AuthPeerManageScope as
      | typeof AuthPeerManageScope
      | typeof AuthAccessWriteScope,
    wrongIdentity = false,
    disconnectAfterInvite = false,
    afterInvite = () => {},
    expiredInvite = false,
    reverseFailure = false,
    backExists = false,
  } = {}) {
    let connected = true;
    let onDisconnect: (() => void) | undefined;
    const unsubscribe = vi.fn();
    bind.mockReturnValue({
      isCurrent: () => connected,
      onDisconnect: (callback: () => void) => {
        onDisconnect = callback;
        return unsubscribe;
      },
    });
    config.mockReturnValue({
      environment: descriptor(destination),
      settings: { linkedEnvironmentsEnabled: true },
      directEndpoints: [
        { httpBaseUrl: alternate },
        { httpBaseUrl: "http://192.168.1.3" },
        { httpBaseUrl: peer },
      ],
    });
    httpAccess.mockResolvedValue({
      httpBaseUrl: peer,
      bearerToken: "owner-bearer",
      connectionMethod: "direct",
    });
    const operations: Array<{ path: string; host: string; payload: unknown }> = [];
    fetch.mockImplementation(async (request, options) => {
      const url = new URL(request instanceof Request ? request.url : request);
      const primary = url.hostname === "local.example";
      const headers = new Headers(options?.headers);
      const payload = options?.body
        ? JSON.parse(
            options.body instanceof Uint8Array
              ? new TextDecoder().decode(options.body)
              : String(options.body),
          )
        : null;
      operations.push({ path: url.pathname, host: url.hostname, payload });
      expect(options?.redirect).toBe("error");
      if (!primary) expect(options?.credentials).toBe("omit");
      if (url.pathname === "/.well-known/t3/environment") {
        expect(headers.has("authorization")).toBe(false);
        return Response.json(descriptor(wrongIdentity ? "different" : destination));
      }
      expect(headers.get("authorization")).toBe(primary ? null : "Bearer owner-bearer");
      if (url.pathname === "/api/auth/session") {
        return Response.json({
          authenticated: true,
          auth: {
            policy: "remote-reachable",
            bootstrapMethods: ["one-time-token"],
            sessionMethods: ["bearer-access-token"],
            sessionCookieName: "fixture",
          },
          scopes: hasGrant ? [managementScope] : [AuthSettingsWriteScope],
        });
      }
      if (url.pathname === PEER_LINK_INVITE_PATH) {
        afterInvite();
        if (!primary && disconnectAfterInvite) {
          connected = false;
          onDisconnect?.();
        }
        return Response.json({
          credential: primary ? "return-code" : "peer-code",
          expiresAt: expiredInvite ? "2000-01-01T00:00:00.000Z" : expiresAt,
        });
      }
      if (url.pathname === PEER_LINKS_PATH) {
        const link = {
          environmentId: primary ? destination : local,
          label: primary ? "Peer" : "Local",
          urls: [primary ? peer : "https://local.example"],
          access: "operate",
          linkedAt: expiresAt,
          expiresAt,
        };
        if (options?.method === "GET") {
          return Response.json({
            links: backExists ? [{ ...link, status: "reachable" }] : [],
            canManage: true,
          });
        }
        return reverseFailure && !primary
          ? new Response(null, { status: 403 })
          : Response.json(link);
      }
      throw new Error("Unexpected linked environment request.");
    });
    return { operations, unsubscribe };
  }
  const reverse = {
    ...input,
    linkBack: { environmentId: local, urls: ["http://localhost:3000", "https://local.example"] },
  };

  it.each([AuthPeerManageScope, AuthAccessWriteScope])(
    "uses known HTTPS routes and pairs back with the selected access (%s)",
    async (managementScope) => {
      const { operations, unsubscribe } = setup({ managementScope });
      await expect(linkConnectedPeerEnvironment(reverse)).resolves.toMatchObject({
        link: { environmentId: destination },
        linkBackFailed: false,
      });
      expect(operations.filter(({ payload }) => payload !== null)).toEqual([
        { host: "peer.example", path: PEER_LINK_INVITE_PATH, payload: input.invite },
        {
          host: "local.example",
          path: PEER_LINKS_PATH,
          payload: {
            ...input.invite,
            url: peer,
            alternateUrls: [alternate],
            expectedEnvironmentId: destination,
            pairingCode: "peer-code",
          },
        },
        { host: "local.example", path: PEER_LINK_INVITE_PATH, payload: { access: "operate" } },
        {
          host: "peer.example",
          path: PEER_LINKS_PATH,
          payload: {
            access: "operate",
            url: "https://local.example",
            alternateUrls: [],
            expectedEnvironmentId: local,
            pairingCode: "return-code",
          },
        },
      ]);
      expect(unsubscribe).toHaveBeenCalledOnce();
    },
  );

  it.each([
    { settings: { wrongIdentity: true }, message: "did not answer as", expectedCalls: 1 },
    { settings: { hasGrant: false }, message: "linked-environment access", expectedCalls: 2 },
    { settings: { disconnectAfterInvite: true }, message: "Reconnect", expectedCalls: 3 },
    { settings: { expiredInvite: true }, message: "expired", expectedCalls: 3 },
  ])(
    "stops before linking when the target is unverified, unprivileged, or disconnected",
    async ({ settings, message, expectedCalls }) => {
      const { operations, unsubscribe } = setup(settings);
      await expect(linkConnectedPeerEnvironment(input)).rejects.toThrow(message);
      expect(operations).toHaveLength(expectedCalls);
      expect(operations.some(({ host }) => host === "local.example")).toBe(false);
      expect(unsubscribe).toHaveBeenCalledOnce();
    },
  );

  it("requires Personal before contacting the linked owner, even for an allowed machine", async () => {
    const profile = createCustomerProfile({
      name: "Client",
      machineIds: [destination],
      localProjectIds: [],
    });
    try {
      setup();
      switchCustomerProfile(profile.id);
      await expect(linkConnectedPeerEnvironment(input)).rejects.toBeInstanceOf(ProfileMachineError);
      expect(bind).not.toHaveBeenCalled();
      expect(fetch).not.toHaveBeenCalled();
    } finally {
      deleteCustomerProfile(profile.id);
    }
  });

  it("does not redeem the owner's invite after a profile switch", async () => {
    const profile = createCustomerProfile({
      name: "Client",
      machineIds: [destination],
      localProjectIds: [],
    });
    try {
      const { operations, unsubscribe } = setup({
        afterInvite: () => switchCustomerProfile(profile.id),
      });
      await expect(linkConnectedPeerEnvironment(reverse)).rejects.toBeInstanceOf(
        ProfileMachineError,
      );
      expect(operations.some(({ host }) => host === "local.example")).toBe(false);
      expect(unsubscribe).toHaveBeenCalledOnce();
    } finally {
      deleteCustomerProfile(profile.id);
    }
  });

  it("preserves the forward link when the reverse request fails", async () => {
    setup({ reverseFailure: true });
    await expect(linkConnectedPeerEnvironment(reverse)).resolves.toMatchObject({
      link: { environmentId: destination },
      linkBackFailed: true,
    });
  });

  it("lets a normal connection reuse its verified address with an explicitly supplied code", async () => {
    const { operations } = setup({ hasGrant: false });
    await expect(
      linkConnectedPeerEnvironment({ ...input, pairingCode: "owner-code" }),
    ).resolves.toMatchObject({ link: { environmentId: destination } });
    expect(operations).toHaveLength(2);
    expect(operations[1]).toMatchObject({
      host: "local.example",
      path: PEER_LINKS_PATH,
      payload: { pairingCode: "owner-code", expectedEnvironmentId: destination, url: peer },
    });
  });

  it("preserves an existing reverse link without minting a replacement", async () => {
    const { operations } = setup({ backExists: true });
    await expect(linkConnectedPeerEnvironment(reverse)).resolves.toMatchObject({
      linkBackFailed: false,
    });
    expect(operations.filter(({ path }) => path === PEER_LINK_INVITE_PATH)).toHaveLength(1);
  });

  it("filters non-HTTPS, loopback and unsafe addresses before using a code", async () => {
    expect(
      connectedPeerOrigins([
        "http://192.168.1.3",
        "http://127.0.0.1",
        "https://localhost",
        "https://tabs.localhost",
        "https://example.com/previews",
        "https://user@example.com",
        peer,
        `${peer}/`,
      ]),
    ).toEqual([peer]);
    setup();
    httpAccess.mockResolvedValue({
      httpBaseUrl: "http://localhost:3000",
      bearerToken: "owner-bearer",
      connectionMethod: "ssh",
    });
    config.mockReturnValue({
      environment: descriptor(destination),
      settings: { linkedEnvironmentsEnabled: true },
      directEndpoints: [{ httpBaseUrl: "http://192.168.1.3" }],
    });
    await expect(linkConnectedPeerEnvironment(input)).rejects.toThrow("no HTTPS address");
    expect(fetch).not.toHaveBeenCalled();
  });
});
