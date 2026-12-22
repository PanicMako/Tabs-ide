import {
  BearerConnectionCredential,
  BearerConnectionProfile,
  BearerConnectionRegistration,
  BearerConnectionTarget,
  PrimaryConnectionTarget,
  RelayConnectionRegistration,
  RelayConnectionTarget,
  SshConnectionProfile,
  SshConnectionRegistration,
  SshConnectionTarget,
} from "@tabs/client-runtime/connection";
import {
  ConnectionCatalogDocument,
  EMPTY_CONNECTION_CATALOG_DOCUMENT,
  registerConnectionInCatalog,
} from "@tabs/client-runtime/platform";
import {
  AuthAccessWriteScope,
  AuthOrchestrationOperateScope,
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  SecretProviderKind,
  type AuthEnvironmentScope,
  type ServerConfig,
} from "@tabs/contracts";
import * as Schema from "effect/Schema";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";

import { remoteEnvironmentConfigsAtom } from "../../connection/environmentApiRegistry";
import {
  createCustomerProfile,
  deleteCustomerProfile,
  switchCustomerProfile,
} from "../../connection/customerProfiles";
import { appAtomRegistry, AppAtomRegistryProvider } from "../../state/atomRegistry";
import { VoiceTranscriptionSettings } from "./VoiceTranscriptionSettings";
import {
  chooseRemoteVoiceDestination,
  readRemoteVoiceDestination,
} from "../../speech/remoteVoiceDestination";

const { openExternal, disconnected } = vi.hoisted(() => ({
  openExternal: vi.fn(async (_url: string) => {}),
  disconnected: new Set<() => void>(),
}));
vi.mock("../../nativeApi", async (original) => ({
  ...(await original<typeof import("../../nativeApi")>()),
  ensureNativeApi: () => ({ shell: { openExternal } }),
}));

const { confirm, updateSettings, primaryVoiceConnection, api } = vi.hoisted(() => ({
  confirm: vi.fn(async () => false),
  updateSettings: vi.fn(),
  primaryVoiceConnection: vi.fn(),
  api: {},
}));

vi.mock("../../hooks/useConfirm", () => ({
  useConfirm: () => ({ confirm, confirmDialog: null }),
}));
vi.mock("../../hooks/useSettings", () => ({
  useSettings: (select: (settings: { voiceTranscriptionProvider: "local" }) => unknown) =>
    select({ voiceTranscriptionProvider: "local" }),
  useUpdateSettings: () => ({ updateSettings }),
}));
vi.mock("../../speech/primaryVoiceConnection", () => ({ primaryVoiceConnection }));
vi.mock("../../connection/environmentApiRegistry", async () => {
  const { Atom } = await import("@tabs/client-runtime/state");
  return {
    connectedEnvironmentApi: () => api,
    bindConnectedRemoteEnvironment: () => ({
      isCurrent: () => true,
      onDisconnect: (listener: () => void) => {
        disconnected.add(listener);
        return () => disconnected.delete(listener);
      },
    }),
    remoteEnvironmentConfigsAtom: Atom.make(new Map()).pipe(Atom.keepAlive),
  };
});

const keysPath = "/api/voice/cloud/keys";
const keyPath = "/api/voice/cloud/openai/key";
const sessionPath = "/api/auth/session";
const origin = (name: string) => `https://${name}.example.test`;
const token = (name: string) => `test-${name}-session`;
const storageKey = "tabs:connection-catalog";
const encodeCatalog = Schema.encodeSync(Schema.fromJsonString(ConnectionCatalogDocument));
const sshTarget = { alias: "ssh", hostname: "ssh.example.test", username: null, port: null };
const remoteReference = "op://Remote/OpenAI/key";
const primarySettings = {
  ...DEFAULT_SERVER_SETTINGS,
  secretProviders: {
    primary: { kind: SecretProviderKind.make("one_password"), label: "Primary vault" },
  },
};

function configureRemotes(...names: string[]) {
  let catalog = EMPTY_CONNECTION_CATALOG_DOCUMENT;
  const configs = new Map<string, ServerConfig>();
  for (const name of names) {
    const environmentId = EnvironmentId.make(name);
    const label = `${name} environment`;
    const connectionId = `bearer:${name}`;
    if (name === "relay") {
      catalog = registerConnectionInCatalog(
        catalog,
        new RelayConnectionRegistration({
          target: new RelayConnectionTarget({ environmentId, label }),
        }),
      );
    } else if (name === "ssh") {
      catalog = registerConnectionInCatalog(
        catalog,
        new SshConnectionRegistration({
          target: new SshConnectionTarget({ environmentId, label, connectionId: "ssh:ssh" }),
          profile: new SshConnectionProfile({
            environmentId,
            label,
            connectionId: "ssh:ssh",
            target: sshTarget,
          }),
        }),
      );
    } else {
      catalog = registerConnectionInCatalog(
        catalog,
        new BearerConnectionRegistration({
          target: new BearerConnectionTarget({ environmentId, label, connectionId }),
          profile: new BearerConnectionProfile({
            environmentId,
            label,
            connectionId,
            httpBaseUrl: origin(name),
            wsBaseUrl: `wss://${name}.example.test`,
          }),
          credential: new BearerConnectionCredential({ token: token(name) }),
        }),
      );
    }
    configs.set(name, {
      environment: { environmentId, label },
      settings: {
        ...DEFAULT_SERVER_SETTINGS,
        secretProviders: {
          remote: { kind: SecretProviderKind.make("one_password"), label: "Remote vault" },
        },
        cloudSpeechCredentials:
          name === "build" ? { openai: { provider: "remote", reference: remoteReference } } : {},
      },
    } as unknown as ServerConfig);
  }
  localStorage.setItem(storageKey, encodeCatalog(catalog));
  appAtomRegistry.set(remoteEnvironmentConfigsAtom, configs);
}

function session(scopes?: ReadonlyArray<AuthEnvironmentScope>) {
  return Response.json({
    authenticated: true,
    auth: {
      policy: "remote-reachable",
      bootstrapMethods: ["one-time-token"],
      sessionMethods: ["bearer-access-token"],
      sessionCookieName: "tabs_session",
    },
    ...(scopes ? { scopes } : {}),
  });
}

function mockHttp(handle: (url: URL, request: Request) => Response | Promise<Response>) {
  const requests: Request[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      requests.push(request);
      return handle(new URL(request.url), request);
    }),
  );
  return requests;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((complete) => {
    resolve = complete;
  });
  return { promise, resolve };
}

async function openSettings() {
  appAtomRegistry.set((await import("../../state/settings")).serverConfigAtom, {
    settings: primarySettings,
  } as unknown as ServerConfig);
  return await render(
    <AppAtomRegistryProvider>
      <VoiceTranscriptionSettings />
    </AppAtomRegistryProvider>,
  );
}

async function selectOwner(name: string) {
  await page.getByRole("combobox", { name: "Cloud credential environment" }).click();
  await page.getByRole("option", { name, exact: true }).click();
}

async function activateButton(name: string) {
  const button = page.getByRole("button", { name, exact: true });
  await expect.element(button).toBeEnabled();
  (button.element() as HTMLElement).focus();
  await userEvent.keyboard("{Enter}");
}

beforeEach(() => {
  const environmentId = EnvironmentId.make("primary");
  const httpBaseUrl = origin("primary");
  primaryVoiceConnection.mockResolvedValue({
    environmentId,
    label: "Primary",
    httpBaseUrl,
    socketUrl: "wss://primary.example.test",
    httpAuthorization: null,
    target: new PrimaryConnectionTarget({
      environmentId,
      label: "Primary",
      httpBaseUrl,
      wsBaseUrl: "wss://primary.example.test",
    }),
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  disconnected.clear();
  vi.clearAllMocks();
  appAtomRegistry.set(remoteEnvironmentConfigsAtom, new Map());
  localStorage.removeItem(storageKey);
  localStorage.removeItem("tabs:remote-voice-destination:v1");
});

it("edits the owning environment's secret reference without changing window dictation", async () => {
  configureRemotes("build");
  const payloads: unknown[] = [];
  const requests = mockHttp(async (url, request) => {
    if (url.pathname === sessionPath) {
      return session([AuthOrchestrationOperateScope, AuthAccessWriteScope]);
    }
    if (url.pathname === keysPath) {
      return Response.json({
        openai: url.origin === origin("build"),
        xai: false,
        openrouter: false,
      });
    }
    if (url.pathname === keyPath) {
      payloads.push(await request.json());
      return new Response(null, { status: 204 });
    }
    throw new Error(`Unexpected request ${url.pathname}`);
  });
  const view = await openSettings();
  try {
    await expect.element(page.getByRole("button", { name: "Add OpenAI API key" })).toBeVisible();
    await selectOwner("build environment");
    await page.getByRole("button", { name: "Manage OpenAI API key" }).click();
    await expect
      .element(page.getByRole("combobox", { name: "Credential source" }))
      .toHaveTextContent("Remote vault");
    await expect
      .element(page.getByRole("textbox", { name: "Secret reference" }))
      .toHaveValue(remoteReference);
    await page
      .getByRole("textbox", { name: "Secret reference" })
      .fill("op://Remote/OpenAI/replacement");
    await activateButton("Save key");
    await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
    await page.getByRole("button", { name: "Manage OpenAI API key" }).click();
    await activateButton("Remove key…");
    await activateButton("Remove key");
    await expect.element(page.getByRole("button", { name: "Add OpenAI API key" })).toBeVisible();

    expect(payloads).toEqual([
      { key: { provider: "remote", reference: "op://Remote/OpenAI/replacement" } },
      { key: null },
    ]);
    expect(
      requests.map((request) => [
        request.method,
        new URL(request.url).origin,
        new URL(request.url).pathname,
      ]),
    ).toEqual([
      ["GET", origin("primary"), keysPath],
      ["GET", origin("build"), sessionPath],
      ["GET", origin("build"), keysPath],
      ["POST", origin("build"), keyPath],
      ["POST", origin("build"), keyPath],
    ]);
    expect(
      requests
        .slice(1)
        .every(
          (request) =>
            request.headers.get("authorization") === `Bearer ${token("build")}` &&
            request.redirect === "error" &&
            request.credentials === "omit",
        ),
    ).toBe(true);
    expect(document.body.textContent).not.toContain(token("build"));
    const destination = page.getByRole("combobox", { name: "Transcribe with" });
    await expect.element(destination).toHaveTextContent("On this device");
    expect(confirm).not.toHaveBeenCalled();
    expect(updateSettings).not.toHaveBeenCalled();
    await destination.click();
    await page.getByRole("option", { name: "OpenAI", exact: true }).click();
    expect(confirm).toHaveBeenCalledOnce();
    expect(updateSettings).not.toHaveBeenCalled();

    await selectOwner("This window’s environment");
    await expect.element(page.getByRole("button", { name: "Add OpenAI API key" })).toBeVisible();
  } finally {
    await view.unmount();
  }
});

it("ignores an older owner's late response and explains read-only access and older provider support", async () => {
  configureRemotes("build", "review");
  const oldKeys = deferred<Response>();
  const pending = deferred<Request>();
  mockHttp((url, request) => {
    if (url.pathname === sessionPath) {
      return session(
        url.origin === origin("build")
          ? [AuthOrchestrationOperateScope, AuthAccessWriteScope]
          : [AuthOrchestrationOperateScope],
      );
    }
    if (url.origin === origin("build")) {
      pending.resolve(request);
      return oldKeys.promise;
    }
    return Response.json({ openai: false, xai: false });
  });

  const view = await openSettings();
  try {
    await selectOwner("build environment");
    const stale = await pending.promise;
    // Exercise the selector with the keyboard while the first environment is loading.
    const selector = page.getByRole("combobox", { name: "Cloud credential environment" });
    (selector.element() as HTMLElement).focus();
    await userEvent.keyboard("{Enter}");
    await page.getByRole("option", { name: "review environment", exact: true }).click();
    await expect
      .element(
        page.getByText(
          "You need permission to manage access on review environment to change credentials.",
        ),
      )
      .toBeVisible();
    oldKeys.resolve(Response.json({ openai: true, xai: true, openrouter: true }));
    expect(stale.signal.aborted).toBe(true);
    await expect
      .element(page.getByText("Update the connected environment to use this provider."))
      .toBeVisible();
    await expect
      .element(page.getByRole("button", { name: /OpenAI API key/ }))
      .not.toBeInTheDocument();
    appAtomRegistry.set(remoteEnvironmentConfigsAtom, new Map());
    await expect
      .element(page.getByRole("alert"))
      .toHaveTextContent("review environment disconnected");
    await expect
      .element(page.getByRole("button", { name: /OpenAI API key/ }))
      .not.toBeInTheDocument();
  } finally {
    await view.unmount();
  }
});

it("reports server-side permission errors without echoing the server response or credentials", async () => {
  configureRemotes("build", "relay");
  const requests = mockHttp((url) => {
    if (url.pathname === sessionPath) return session();
    if (url.pathname === keyPath) {
      return Response.json(
        {
          _tag: "EnvironmentScopeRequiredError",
          code: "insufficient_scope",
          requiredScope: "access:write",
          traceId: token("build"),
        },
        { status: 403 },
      );
    }
    return Response.json({ openai: true, xai: false });
  });
  const view = await openSettings();
  try {
    await selectOwner("relay environment");
    await expect.element(page.getByRole("alert")).toHaveTextContent("Connect directly or over SSH");
    expect(requests).toHaveLength(1);
    await selectOwner("build environment");
    await page.getByRole("button", { name: "Manage OpenAI API key" }).click();
    await activateButton("Remove key…");
    await activateButton("Remove key");
    await expect
      .element(page.getByRole("alert"))
      .toHaveTextContent("You need permission to manage access");
    expect(document.body.textContent).not.toContain(token("build"));
  } finally {
    await view.unmount();
  }
});

it("uses SSH HTTP access and abandons a save if its owner disconnects during preparation", async () => {
  configureRemotes("ssh");
  const requests = mockHttp((url) => {
    if (url.pathname === sessionPath) {
      return session([AuthOrchestrationOperateScope, AuthAccessWriteScope]);
    }
    return Response.json({ openai: false, xai: false });
  });
  const view = await openSettings();
  const catalog = localStorage.getItem(storageKey);
  const waitingForCatalog = deferred<void>();
  const delayedCatalog = deferred<string | null>();
  const getConnectionCatalog = vi.fn(async () => catalog);
  const ensureSshEnvironment = vi.fn(
    async (target: typeof sshTarget, options: { issuePairingToken: boolean }) => ({
      target,
      httpBaseUrl: origin("ssh"),
      wsBaseUrl: "wss://ssh.example.test",
      pairingToken: options.issuePairingToken ? "synthetic-bootstrap" : null,
    }),
  );
  const fetchSshEnvironmentDescriptor = vi.fn(async () => ({
    environmentId: "ssh",
    label: "ssh environment",
    platform: { os: "linux", arch: "x64" },
    serverVersion: "2.16.0",
    orchestrationProtocolVersion: 2,
    capabilities: { tabsOrchestration: true },
  }));
  const bootstrapSshBearerSession = vi.fn(async () => ({ access_token: token("ssh") }));
  vi.stubGlobal("desktopBridge", {
    getConnectionCatalog,
    ensureSshEnvironment,
    fetchSshEnvironmentDescriptor,
    bootstrapSshBearerSession,
  });

  try {
    await selectOwner("ssh environment");
    await expect.element(page.getByText("API key required").first()).toBeVisible();
    await page.getByRole("button", { name: "Add OpenAI API key" }).click();
    expect(ensureSshEnvironment.mock.calls).toEqual([
      [sshTarget, { issuePairingToken: false }],
      [sshTarget, { issuePairingToken: true }],
    ]);
    expect(fetchSshEnvironmentDescriptor).toHaveBeenCalledExactlyOnceWith(origin("ssh"));
    expect(bootstrapSshBearerSession).toHaveBeenCalledExactlyOnceWith(
      origin("ssh"),
      "synthetic-bootstrap",
    );
    expect(
      requests
        .filter((request) => new URL(request.url).origin === origin("ssh"))
        .map((request) => request.headers.get("authorization")),
    ).toEqual([`Bearer ${token("ssh")}`, `Bearer ${token("ssh")}`]);

    getConnectionCatalog.mockImplementationOnce(() => {
      waitingForCatalog.resolve();
      return delayedCatalog.promise;
    });
    await page.getByLabelText("API key", { exact: true }).fill("synthetic-key");
    await activateButton("Save key");
    await waitingForCatalog.promise;
    appAtomRegistry.set(remoteEnvironmentConfigsAtom, new Map());
    await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
    await expect.element(page.getByRole("alert")).toHaveTextContent("ssh environment disconnected");
    delayedCatalog.resolve(catalog);
    await selectOwner("This window’s environment");
    expect(requests.every((request) => request.method === "GET")).toBe(true);
    expect(updateSettings).not.toHaveBeenCalled();
  } finally {
    delayedCatalog.resolve(catalog);
    await view.unmount();
  }
});

it("hides an excluded voice owner and waits for an explicit replacement destination", async () => {
  configureRemotes("build", "review");
  const profile = createCustomerProfile({
    name: "Client",
    machineIds: ["review"],
    localProjectIds: [],
  });
  chooseRemoteVoiceDestination({
    environmentId: EnvironmentId.make("build"),
    label: "build environment",
    model: { provider: "openrouter", model: "author/model" },
  });
  switchCustomerProfile(profile.id);
  const requests = mockHttp(() => Response.json({ openai: false, xai: false, openrouter: false }));
  const view = await openSettings();
  try {
    await expect.element(page.getByText(/Dictation is paused/)).toBeVisible();
    const destination = page.getByRole("combobox", { name: "Audio destination" });
    await expect.element(destination).toHaveTextContent("Choose a destination");
    await destination.click();
    await expect.element(page.getByRole("option", { name: "review environment" })).toBeVisible();
    await expect
      .element(page.getByRole("option", { name: "build environment" }))
      .not.toBeInTheDocument();
    await page.getByRole("option", { name: "This window’s environment", exact: true }).click();
    await expect.element(page.getByText(/Dictation is paused/)).not.toBeInTheDocument();
    await page.getByRole("combobox", { name: "Cloud credential environment" }).click();
    await expect
      .element(page.getByRole("option", { name: "build environment" }))
      .not.toBeInTheDocument();
    expect(requests.every((request) => new URL(request.url).origin === origin("primary"))).toBe(
      true,
    );
  } finally {
    await view.unmount();
    deleteCustomerProfile(profile.id);
  }
});

it("requires approval for the exact audio destination while credential ownership stays independent", async () => {
  configureRemotes("build", "review", "relay");
  const requests = mockHttp((url) => {
    if (url.pathname === sessionPath) return session([AuthOrchestrationOperateScope]);
    if (url.pathname === "/.well-known/t3/environment")
      return Response.json({
        environmentId: "build",
        label: "build environment",
        platform: { os: "darwin", arch: "arm64" },
        serverVersion: "1.0.0",
        capabilities: { repositoryIdentity: true, voiceTranscriptionModelPinning: true },
      });
    if (url.pathname === "/api/voice/status")
      return Response.json({ supported: false, reason: "No local model" });
    if (url.pathname === keysPath)
      return Response.json({
        openai: false,
        xai: false,
        openrouter: url.origin === origin("build"),
      });
    if (url.pathname === "/api/voice/cloud/openrouter/models")
      return Response.json({ models: [{ id: "author/exact-model", name: "Exact model" }] });
    throw new Error(`Unexpected request ${url.pathname}`);
  });
  const view = await openSettings();
  try {
    await selectOwner("review environment");
    const destination = page.getByRole("combobox", { name: "Audio destination" });
    await destination.click();
    await expect
      .element(page.getByRole("option", { name: "relay environment" }))
      .not.toBeInTheDocument();
    await page.getByRole("option", { name: "build environment", exact: true }).click();
    const provider = page.getByRole("combobox", { name: "Remote transcription provider" });
    await provider.click();
    await expect
      .element(page.getByRole("option", { name: "OpenRouter", exact: true }))
      .toBeEnabled();
    await page.getByRole("option", { name: "OpenRouter", exact: true }).click();
    await page.getByRole("combobox", { name: "Remote OpenRouter model" }).click();
    await page.getByRole("option", { name: "Exact model", exact: true }).click();

    expect(readRemoteVoiceDestination()).toBeNull();
    await activateButton("Allow and use");
    expect(confirm).toHaveBeenCalledWith(
      expect.stringContaining("build environment (build) using author/exact-model"),
    );
    expect(readRemoteVoiceDestination()).toBeNull();

    confirm.mockResolvedValueOnce(true);
    await activateButton("Allow and use");
    await expect.poll(readRemoteVoiceDestination).toMatchObject({
      environmentId: "build",
      model: { provider: "openrouter", model: "author/exact-model" },
    });
    await expect
      .element(page.getByRole("combobox", { name: "Cloud credential environment" }))
      .toHaveTextContent("review environment");
    expect(updateSettings).not.toHaveBeenCalled();
    expect(requests.every((request) => request.method === "GET")).toBe(true);

    await destination.click();
    await page.getByRole("option", { name: "This window’s environment", exact: true }).click();
    await expect.poll(readRemoteVoiceDestination).toBeNull();
  } finally {
    await view.unmount();
  }
});

const signInPath = "/api/voice/cloud/openrouter/sign-in";
const signInState = "s".repeat(43);
function mockOpenRouter({
  expired,
  loopback,
  invalidUrl,
}: {
  expired?: boolean;
  loopback?: boolean;
  invalidUrl?: boolean;
} = {}) {
  const submissions: Array<{ origin: string; path: string; body: unknown }> = [];
  const requests = mockHttp(async (url, request) => {
    if (url.pathname === sessionPath)
      return session([AuthOrchestrationOperateScope, AuthAccessWriteScope]);
    if (url.pathname === "/.well-known/t3/environment")
      return Response.json({
        environmentId: "build",
        label: "build environment",
        platform: { os: "darwin", arch: "arm64" },
        serverVersion: "1.0.0",
        capabilities: { repositoryIdentity: true, voiceTranscriptionModelPinning: true },
      });
    if (url.pathname === keysPath)
      return Response.json({ openai: false, xai: false, openrouter: false });
    if (url.pathname.startsWith(signInPath)) {
      const path = url.pathname.slice(signInPath.length);
      submissions.push({ origin: url.origin, path, body: await request.json() });
      if (path === "")
        return Response.json({
          state: signInState,
          pasteCode: !loopback,
          authorizationUrl:
            (invalidUrl ? "https://example.test" : "https://openrouter.ai") +
            "/auth?" +
            new URLSearchParams({
              state: signInState,
              key_label: "Tabs Voice",
              code_challenge: "a".repeat(43),
              code_challenge_method: "S256",
              ...(loopback
                ? { callback_url: "http://localhost:12345/api/voice/cloud/openrouter/callback" }
                : {}),
            }),
        });
      if (path === "/status") return Response.json({ status: "received" });
      if (path === "/code" && expired)
        return Response.json({ _tag: "OpenRouterSignInError", reason: "expired" }, { status: 422 });
      if (path === "/code" || path === "/cancel") return new Response(null, { status: 204 });
    }
    throw new Error("Unexpected request " + url.pathname);
  });
  return { requests, submissions };
}

async function openOpenRouter() {
  await activateButton("Add OpenRouter API key");
  await activateButton("Sign in with OpenRouter");
}

it("submits a masked, one-use OpenRouter code to its selected machine on Enter without changing dictation", async () => {
  configureRemotes("build");
  const { submissions, requests } = mockOpenRouter();
  const view = await openSettings();
  try {
    await selectOwner("build environment");
    await openOpenRouter();
    const code = page.getByLabelText("Code from OpenRouter");
    await expect.element(code).toHaveAttribute("type", "password");
    await code.fill("  one-use-code  ");
    await userEvent.keyboard("{Enter}");
    await expect
      .element(page.getByRole("button", { name: "Manage OpenRouter API key" }))
      .toBeEnabled();
    expect(openExternal).toHaveBeenCalledExactlyOnceWith(
      expect.stringMatching(/^https:\/\/openrouter\.ai\/auth\?/u),
    );
    expect(submissions).toEqual([
      { origin: origin("build"), path: "", body: { loopback: false } },
      {
        origin: origin("build"),
        path: "/code",
        body: { state: signInState, code: "one-use-code" },
      },
    ]);
    expect(
      requests
        .filter((request) => request.method === "POST")
        .every(
          (request) =>
            request.headers.get("authorization") === "Bearer " + token("build") &&
            !request.url.includes("one-use-code"),
        ),
    ).toBe(true);
    expect(updateSettings).not.toHaveBeenCalled();
    expect(readRemoteVoiceDestination()).toBeNull();
  } finally {
    await view.unmount();
  }
});

it("finishes a local desktop sign-in on return without asking the renderer for a code", async () => {
  const prepared = await primaryVoiceConnection();
  primaryVoiceConnection.mockResolvedValue({ ...prepared, httpBaseUrl: "http://localhost:4321" });
  vi.stubGlobal("desktopBridge", { setTheme: async () => {} });
  const { submissions } = mockOpenRouter({ loopback: true });
  const view = await openSettings();
  try {
    await openOpenRouter();
    await expect
      .element(page.getByRole("button", { name: "Manage OpenRouter API key" }))
      .toBeEnabled();
    expect(submissions.map(({ path, body }) => ({ path, body }))).toEqual([
      { path: "", body: { loopback: true } },
      { path: "/status", body: { state: signInState } },
      { path: "/code", body: { state: signInState, code: null } },
    ]);
    expect(updateSettings).not.toHaveBeenCalled();
  } finally {
    await view.unmount();
  }
});

it("clears an expired code and allows a new attempt or manual key", async () => {
  const { submissions } = mockOpenRouter({ expired: true });
  const view = await openSettings();
  try {
    await openOpenRouter();
    await page.getByLabelText("Code from OpenRouter").fill("old-code");
    await activateButton("Finish sign-in");
    await expect.element(page.getByText(/This sign-in expired/)).toBeVisible();
    await activateButton("Sign in with OpenRouter");
    await expect.element(page.getByLabelText("Code from OpenRouter")).toHaveValue("");
    await activateButton("Use an API key");
    await expect.element(page.getByPlaceholder("Enter an API key or reference")).toBeVisible();
    await expect
      .poll(() => submissions.map((item) => item.path))
      .toEqual(["", "/code", "/cancel", "", "/cancel"]);
    expect(updateSettings).not.toHaveBeenCalled();
  } finally {
    await view.unmount();
  }
});

it("drops the pending code if its owner disconnects and blocks untrusted browser links", async () => {
  configureRemotes("build");
  const { submissions } = mockOpenRouter();
  const view = await openSettings();
  try {
    await selectOwner("build environment");
    await openOpenRouter();
    await page.getByLabelText("Code from OpenRouter").fill("not-sent");
    for (const listener of disconnected) listener();
    await expect.element(page.getByText(/machine disconnected/)).toBeVisible();
    await expect.element(page.getByLabelText("Code from OpenRouter")).not.toBeInTheDocument();
    expect(submissions.some((value) => value.path === "/code")).toBe(false);
    mockOpenRouter({ invalidUrl: true });
    await activateButton("Sign in with OpenRouter");
    await expect.element(page.getByText(/Could not start OpenRouter sign-in/)).toBeVisible();
    expect(openExternal).toHaveBeenCalledTimes(1);
  } finally {
    await view.unmount();
  }
});

it("only pins the suggested OpenRouter model after explicit provider approval", async () => {
  const { requests } = mockOpenRouter();
  const view = await openSettings();
  try {
    const provider = page.getByRole("combobox", { name: "Transcribe with" });
    await provider.click();
    await page.getByRole("option", { name: "OpenRouter", exact: true }).click();
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining("openai/whisper-large-v3-turbo"));
    expect(updateSettings).not.toHaveBeenCalled();
    confirm.mockResolvedValueOnce(true);
    await provider.click();
    await page.getByRole("option", { name: "OpenRouter", exact: true }).click();
    expect(updateSettings).toHaveBeenCalledExactlyOnceWith({
      voiceTranscriptionProvider: "openrouter",
      voiceCloudModel: "openai/whisper-large-v3-turbo",
    });
    expect(requests.every((request) => new URL(request.url).pathname === keysPath)).toBe(true);
  } finally {
    await view.unmount();
  }
});
