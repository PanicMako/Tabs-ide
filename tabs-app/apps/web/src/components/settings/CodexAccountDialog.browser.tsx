import "../../index.css";
import {
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  ProviderInstanceId,
  ProviderDriverKind,
  type ServerConfig,
  type ProviderAuthState,
  type ProviderInstallState,
  type ProviderSetupConnection,
} from "@tabs/contracts";
import { CHATGPT_USAGE_URL } from "@tabs/shared/usageLimits";
import { beforeEach, afterEach, expect, test, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";
import { makeTestServerProvider } from "../../test/serverProviderFixture";
import { CustomAgentProviders } from "./CustomAgentProviders";
import { CodexAccountDialog } from "./CodexAccountDialog";
import type { ProviderSetupBinding } from "./providerSetupConnection";

vi.mock("../../hooks/useTheme", async (original) => ({
  ...(await original<typeof import("../../hooks/useTheme")>()),
  useTheme: () => ({ fontPreferences: {} }),
}));

const mocks = vi.hoisted(() => ({ confirm: vi.fn(), open: vi.fn() }));
vi.mock("../../lib/customConfirm", () => ({ showCustomConfirm: mocks.confirm }));
vi.mock("../../nativeApi", async (original) => ({
  ...(await original<typeof import("../../nativeApi")>()),
  ensureNativeApi: () => ({ shell: { openExternal: mocks.open } }),
}));
const instanceId = ProviderInstanceId.make("codex_fixture");
const method = (id: string, name = id) => ({ id, name, type: "agent" as const, description: null });
const methods = [method("chatgpt"), method("chatgpt-change-account")];
const profile = {
  ...method("chatgpt-profile:work", "example@example.invalid · Work"),
  accountEmail: "example@example.invalid",
};
const unfinished = { ...method("chatgpt-profile:first", "Connection 1"), canRemove: true };
const authorization = new URL("https://auth.openai.com/api/accounts/authorize");
const state = "s".repeat(36);
const redirect = "http://127.0.0.1:54001/auth/callback";
authorization.search = new URLSearchParams({
  state,
  redirect_uri: redirect,
  code_challenge: "c".repeat(43),
  code_challenge_method: "S256",
  response_type: "code",
  client_id: "dynamic_agent_client",
}).toString();
const callback = redirect + "?code=fixture&client_id=oaiapp_test&state=" + state;
const idle: ProviderAuthState = {
  instanceId,
  phase: "idle",
  flowId: null,
  methods,
  message: null,
  expiresAt: null,
  authorizationUrl: null,
};
const starting: ProviderAuthState = { ...idle, phase: "starting", flowId: "flow-one" };
const waiting: ProviderAuthState = {
  ...starting,
  phase: "waiting",
  interaction: {
    id: "step",
    type: "browser",
    url: authorization.href,
    requiresConsent: false,
    acceptsCallback: true,
    callbackKind: "url",
  },
};
const installed: ProviderInstallState = {
  driver: ProviderDriverKind.make("codex"),
  operationId: null,
  phase: "idle",
  downloadedBytes: 0,
  totalBytes: null,
  version: "1",
  installedVersion: "1",
  source: "local",
  canRemove: false,
  message: null,
};
const button = (name: string) => page.getByRole("button", { name, exact: true });
const address = () => page.getByLabelText("ChatGPT sign-in redirect URL");
const config = (connected = false, models = connected) =>
  ({
    environment: { environmentId: EnvironmentId.make("office"), label: "Studio Mac" },
    canManageProviders: true,
    settings: {
      ...DEFAULT_SERVER_SETTINGS,
      providerInstances: {
        [instanceId]: {
          driver: "codex",
          enabled: true,
          displayName: "Design",
          accentColor: "#8465d6",
          config: { setupMode: "managed", homePath: "/work" },
        },
      },
    },
    providers: [
      makeTestServerProvider({
        instanceId,
        driver: "codex",
        setup: { canAuthenticate: true, canInstall: true },
        auth: connected
          ? { status: "authenticated", subscriptionSharing: true, email: profile.accountEmail }
          : { status: "unauthenticated" },
        models: models ? [{ slug: "test", name: "Test", isCustom: false, capabilities: null }] : [],
      }),
    ],
  }) as unknown as ServerConfig;

async function mount(
  options: {
    auth?: ProviderAuthState;
    runtime?: ProviderInstallState;
    connected?: boolean;
    settings?: boolean;
  } = {},
) {
  let sendAuth!: (state: ProviderAuthState) => void;
  let sendInstall!: (state: ProviderInstallState) => void;
  let fail!: () => void;
  const current = vi.fn(() => true);
  const stopAuth = vi.fn(),
    stopInstall = vi.fn();
  const setup = {
    current,
    subscribeAuth: vi.fn<ProviderSetupConnection["subscribeAuth"]>((_input, change, lost) => {
      change(options.auth ?? idle);
      sendAuth = change;
      fail = lost;
      return stopAuth;
    }),
    subscribeInstall: vi.fn<ProviderSetupConnection["subscribeInstall"]>((_input, change) => {
      change(options.runtime ?? installed);
      sendInstall = change;
      return stopInstall;
    }),
    start: vi.fn<ProviderSetupConnection["start"]>().mockResolvedValue(starting),
    cancel: vi.fn().mockResolvedValue({ ...starting, phase: "cancelled" }),
    logout: vi.fn().mockResolvedValue(idle),
    removeMethod: vi.fn().mockResolvedValue({ ...idle, methods: [...methods, profile] }),
    install: vi.fn(),
    cancelInstall: vi.fn(),
    complete: vi.fn().mockResolvedValue(waiting),
    respond: vi.fn(),
  } satisfies ProviderSetupConnection;
  const read = vi.fn().mockResolvedValue(config(options.connected));
  const refreshProviders = vi.fn().mockResolvedValue({});
  const mutateProviderInstance = vi.fn().mockResolvedValue({});
  const connection = {
    current,
    setup,
    read,
    id: EnvironmentId.make("office"),
    primary: false,
    server: () => ({ refreshProviders, mutateProviderInstance }),
  } as unknown as ProviderSetupBinding;
  const onBrowse = vi.fn(),
    onConfig = vi.fn(),
    onClose = vi.fn();
  const view = await render(
    <CodexAccountDialog
      instanceId={instanceId}
      name="Design"
      machine="Studio Mac"
      connection={connection}
      onConfig={onConfig}
      onClose={onClose}
      {...(options.settings ? {} : { onBrowse })}
    />,
  );
  await expect.poll(() => setup.subscribeAuth.mock.calls.length).toBe(1);
  return {
    view,
    setup,
    read,
    current,
    refreshProviders,
    mutateProviderInstance,
    onBrowse,
    onClose,
    onConfig,
    stopAuth,
    stopInstall,
    sendAuth: (next: ProviderAuthState) => sendAuth(next),
    sendInstall: (next: ProviderInstallState) => sendInstall(next),
    fail: () => fail(),
  };
}

beforeEach(() => {
  mocks.confirm.mockReset().mockResolvedValue(true);
  mocks.open.mockReset().mockResolvedValue(undefined);
  vi.stubGlobal("desktopBridge", undefined);
});
afterEach(() => vi.unstubAllGlobals());

test("a fast waiting event wins over the start reply and a callback is delivered exactly once", async () => {
  const receive = vi.fn().mockResolvedValue(callback),
    cancel = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("desktopBridge", {
    receiveCodexAuthCallback: receive,
    cancelCodexAuthCallback: cancel,
  });
  const f = await mount();
  expect(f.setup.start).not.toHaveBeenCalled();
  f.setup.start.mockImplementationOnce(async () => {
    f.sendAuth(waiting);
    return starting;
  });
  await button("Continue with ChatGPT").click();
  await expect.poll(() => f.setup.complete.mock.calls.length).toBe(1);
  expect(f.setup.start).toHaveBeenCalledExactlyOnceWith({
    instanceId,
    methodId: "chatgpt",
    callbackMode: "client",
  });
  expect(f.setup.complete).toHaveBeenCalledWith({
    instanceId,
    flowId: "flow-one",
    callbackUrl: callback,
  });
  f.sendAuth({ ...waiting });
  await expect.element(page.getByText("Verifying your sign-in…")).toBeVisible();
  expect(receive).toHaveBeenCalledExactlyOnceWith(authorization.href);
  expect(f.refreshProviders).not.toHaveBeenCalled();
  f.sendAuth({ ...starting, phase: "verifying" });
  expect(button("Choose model").query()).toBeNull();
  f.sendAuth({ ...starting, phase: "succeeded" });
  await expect.element(button("Check again")).toBeEnabled();
  expect(f.refreshProviders).toHaveBeenCalledExactlyOnceWith({ instanceId });
  expect(button("Choose model").query()).toBeNull();
  f.read.mockResolvedValue(config(true, false));
  await button("Check again").click();
  await expect.element(page.getByText(/No models are available/)).toBeVisible();
  f.read.mockResolvedValue(config(true));
  await button("Check again").click();
  await expect.element(button("Choose model")).toBeEnabled();
  expect(f.onBrowse).not.toHaveBeenCalled();
  await button("Choose model").click();
  expect(f.onBrowse).toHaveBeenCalledExactlyOnceWith(instanceId);
  expect(cancel).toHaveBeenCalledWith(authorization.href);
});

test("pasted redirects stay masked, clear immediately, require this flow and never leak a rejected code", async () => {
  const f = await mount();
  f.setup.start.mockResolvedValueOnce(waiting);
  await button("Continue with ChatGPT").click();
  await expect.element(address()).toHaveAttribute("type", "password");
  await address().fill(callback.replace(state, "other"));
  await button("Connect").click();
  await expect.element(address()).toHaveValue("");
  await expect.element(page.getByRole("alert")).toHaveTextContent("full redirect URL");
  expect(f.setup.complete).not.toHaveBeenCalled();
  f.setup.complete.mockRejectedValueOnce(new Error("bad code=fixture"));
  await address().fill(callback.slice(7));
  await button("Connect").click();
  await expect.element(page.getByRole("alert")).toHaveTextContent("Could not verify");
  await expect.element(address()).toHaveValue("");
  expect(document.body.innerText).not.toContain("code=fixture");
  expect(f.setup.complete).toHaveBeenCalledWith({
    instanceId,
    flowId: "flow-one",
    callbackUrl: callback,
  });
  await button("Cancel sign-in").click();
  await expect.element(button("Continue with ChatGPT")).toBeEnabled();
  expect(f.setup.cancel).toHaveBeenCalledExactlyOnceWith({ instanceId, flowId: "flow-one" });
  expect(address().query()).toBeNull();
});

test("a foreign or masked sign-in cannot be opened, completed or cancelled", async () => {
  const receive = vi.fn();
  vi.stubGlobal("desktopBridge", { receiveCodexAuthCallback: receive });
  const f = await mount({ auth: { ...waiting, flowId: null, interaction: null } });
  await expect.element(page.getByText(/another window/)).toBeVisible();
  f.sendAuth({ ...waiting, flowId: "not-started-here" });
  await expect.element(page.getByText(/another window/)).toBeVisible();
  expect(button("Cancel sign-in").query()).toBeNull();
  expect(button("Open sign-in page").query()).toBeNull();
  await f.view.unmount();
  expect(f.setup.cancel).not.toHaveBeenCalled();
  expect(f.setup.complete).not.toHaveBeenCalled();
  expect(receive).not.toHaveBeenCalled();
});

test.each(["disconnect", "unmount", "cancel"] as const)(
  "drops a desktop callback after %s",
  async (reason) => {
    let complete!: (value: string) => void;
    const result = new Promise<string>((resolve) => {
      complete = resolve;
    });
    const receive = vi.fn(() => result),
      cancel = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("desktopBridge", {
      receiveCodexAuthCallback: receive,
      cancelCodexAuthCallback: cancel,
    });
    const f = await mount();
    f.setup.start.mockResolvedValueOnce(waiting);
    await button("Continue with ChatGPT").click();
    await expect.poll(() => receive.mock.calls.length).toBe(1);
    if (reason === "unmount") await f.view.unmount();
    else if (reason === "cancel") await button("Cancel sign-in").click();
    else {
      f.current.mockReturnValue(false);
      f.fail();
    }
    await expect.poll(() => cancel.mock.calls.length).toBe(1);
    complete(callback);
    await result;
    await Promise.resolve();
    expect(f.setup.complete).not.toHaveBeenCalled();
    expect(f.setup.cancel).toHaveBeenCalledTimes(reason === "disconnect" ? 0 : 1);
    if (reason === "unmount") {
      expect(f.stopAuth).toHaveBeenCalledOnce();
      expect(f.stopInstall).toHaveBeenCalledOnce();
    }
  },
);

test("a successful browser return never sends the code after the target account changes", async () => {
  const f = await mount();
  f.setup.start.mockResolvedValueOnce(waiting);
  await button("Continue with ChatGPT").click();
  f.read.mockResolvedValue({ ...config(), providers: [] });
  await address().fill(callback);
  await button("Connect").click();
  await expect.element(page.getByRole("alert")).toHaveTextContent("Could not verify");
  expect(f.setup.complete).not.toHaveBeenCalled();
});

test("an explicit install follows only its own operation and never implicitly starts sign-in", async () => {
  const f = await mount({ runtime: { ...installed, installedVersion: null } });
  const active = {
    ...installed,
    phase: "downloading" as const,
    operationId: "new",
    installedVersion: null,
  };
  f.setup.install.mockResolvedValue(active);
  expect(f.setup.install).not.toHaveBeenCalled();
  await button("Install Codex").click();
  await expect.element(button("Cancel install")).toBeVisible();
  f.sendInstall({ ...installed, operationId: "old", phase: "succeeded" });
  await expect.element(button("Cancel install")).toBeVisible();
  expect(f.refreshProviders).not.toHaveBeenCalled();
  f.sendInstall({ ...installed, operationId: "new", phase: "succeeded" });
  await expect.element(button("Continue with ChatGPT")).toBeEnabled();
  expect(f.refreshProviders).toHaveBeenCalledExactlyOnceWith({ instanceId });
  expect(f.setup.start).not.toHaveBeenCalled();
});

test("keeps incomplete cleanup, saved profile selection and the isolated CLI fallback", async () => {
  const f = await mount({
    settings: true,
    auth: { ...idle, methods: [...methods, profile, unfinished] },
  });
  await expect.element(button("Use existing CLI")).toBeEnabled();
  expect(document.body.innerText).not.toContain(profile.accountEmail);
  expect(button("Remove Work").query()).toBeNull();
  mocks.confirm.mockResolvedValueOnce(false);
  await button("Remove Connection 1").click();
  expect(f.setup.removeMethod).not.toHaveBeenCalled();
  await button("Remove Connection 1").click();
  await expect.poll(() => f.setup.removeMethod.mock.calls.length).toBe(1);
  expect(f.setup.removeMethod).toHaveBeenCalledWith({
    instanceId,
    methodId: "chatgpt-profile:first",
  });
  await button("Reconnect account").click();
  expect(f.setup.start).toHaveBeenCalledWith({
    instanceId,
    methodId: "chatgpt-profile:work",
    callbackMode: "client",
  });
  await button("Cancel sign-in").click();
  await button("Use existing CLI").click();
  await expect.poll(() => f.onClose.mock.calls.length).toBe(1);
  expect(f.mutateProviderInstance).toHaveBeenCalledExactlyOnceWith({
    operation: "upsert",
    instanceId,
    instance: {
      driver: "codex",
      enabled: true,
      displayName: "Design",
      accentColor: "#8465d6",
      config: {
        setupMode: "existing",
        homePath: "/work",
        shadowHomePath: "~/.codex-tabs/codex_fixture",
      },
    },
  });
});

test("uses the fixed plan link, confirms account changes and refreshes after logout", async () => {
  const f = await mount({
    connected: true,
    settings: true,
    auth: { ...idle, methods: [...methods, profile] },
  });
  await button("Manage usage").click();
  expect(mocks.open).toHaveBeenCalledExactlyOnceWith(CHATGPT_USAGE_URL);
  await button("Change account").click();
  await page.getByRole("radio", { name: "Use a different account" }).click();
  mocks.confirm.mockResolvedValueOnce(false);
  await button("Continue with ChatGPT").click();
  expect(f.setup.start).not.toHaveBeenCalled();
  await button("Disconnect").click();
  await expect.poll(() => f.refreshProviders.mock.calls.length).toBe(1);
  expect(f.setup.logout).toHaveBeenCalledExactlyOnceWith({ instanceId });
  expect(f.refreshProviders).toHaveBeenCalledWith({ instanceId });
});

test("a rejected automatic callback does not reopen a browser on the same pending flow", async () => {
  const receive = vi.fn().mockResolvedValue(callback);
  vi.stubGlobal("desktopBridge", {
    receiveCodexAuthCallback: receive,
    cancelCodexAuthCallback: vi.fn().mockResolvedValue(undefined),
  });
  const f = await mount();
  f.setup.start.mockResolvedValueOnce(waiting);
  f.setup.complete.mockRejectedValue(new Error("failed"));
  await button("Continue with ChatGPT").click();
  await expect.element(page.getByRole("alert")).toHaveTextContent("Could not verify");
  await button("Paste a redirect URL").click();
  await expect.element(address()).toBeVisible();
  expect(receive).toHaveBeenCalledOnce();
  expect(f.setup.complete).toHaveBeenCalledOnce();
});

test("can cancel the exact install after confirmation, including a failed first attempt", async () => {
  const f = await mount({ runtime: { ...installed, installedVersion: null } });
  f.setup.install.mockRejectedValueOnce(new Error("unavailable")).mockResolvedValueOnce({
    ...installed,
    phase: "verifying",
    operationId: "active",
    installedVersion: null,
  });
  await button("Install Codex").click();
  await expect.element(page.getByRole("alert")).toHaveTextContent("Could not install");
  await button("Install Codex").click();
  f.setup.cancelInstall.mockResolvedValue({
    ...installed,
    phase: "cancelled",
    operationId: "active",
    installedVersion: null,
  });
  await button("Cancel install").click();
  await expect.element(button("Install Codex")).toBeEnabled();
  expect(f.setup.cancelInstall).toHaveBeenCalledExactlyOnceWith({
    instanceId,
    operationId: "active",
  });
  expect(f.setup.start).not.toHaveBeenCalled();
});

test("switching to CLI succeeds when replacing the driver closes the auth stream before the write returns", async () => {
  const f = await mount({ settings: true });
  f.mutateProviderInstance.mockImplementationOnce(async () => {
    f.fail();
    const saved = config();
    f.read.mockResolvedValue({
      ...saved,
      providers: [makeTestServerProvider({ instanceId, driver: "codex" })],
      settings: {
        ...saved.settings,
        providerInstances: { [instanceId]: { driver: "codex", config: { setupMode: "existing" } } },
      },
    });
    return saved.settings;
  });
  await button("Use existing CLI").click();
  await expect.poll(() => f.onClose.mock.calls.length, { timeout: 1000 }).toBe(1);
  expect(f.setup.start).not.toHaveBeenCalled();
});

test("a converted account signs in through its own CLI terminal, never the machine default", async () => {
  const start = vi.fn();
  const account = config();
  const instance = account.settings.providerInstances[instanceId]!;
  const view = await render(
    <CustomAgentProviders
      serverConfig={account}
      instances={account.settings.providerInstances}
      serverProviders={account.providers}
      startProviderAction={start}
    />,
  );
  await expect.element(button("Connect ChatGPT")).toBeVisible();
  expect(button("Sign in").query()).toBeNull();
  await view.rerender(
    <CustomAgentProviders
      serverConfig={account}
      instances={{
        [instanceId]: {
          ...instance,
          config: { setupMode: "existing", shadowHomePath: "~/.codex-tabs/work" },
        },
      }}
      serverProviders={account.providers}
      startProviderAction={start}
    />,
  );
  await button("Sign in").click();
  expect(start).toHaveBeenCalledExactlyOnceWith({
    provider: "codex",
    providerInstanceId: instanceId,
    providerName: "Design",
    command: "codex login",
    kind: "login",
  });
  expect(button("Connect ChatGPT").query()).toBeNull();
});
