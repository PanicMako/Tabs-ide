import "../../index.css";
import "@xterm/xterm/css/xterm.css";
import {
  EnvironmentId,
  ProviderInstanceId,
  type ProviderAuthInteraction,
  type ProviderAuthState,
  type ProviderSetupConnection,
  type ServerConfig,
} from "@tabs/contracts";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import { makeTestServerProvider } from "../../test/serverProviderFixture";
import { ProviderAccountDialog } from "./ProviderAccountDialog";
import type { ProviderSetupBinding } from "./providerSetupConnection";

const mocks = vi.hoisted(() => ({ external: vi.fn(), confirm: vi.fn() }));
vi.mock("../../lib/customConfirm", () => ({ showCustomConfirm: mocks.confirm }));
vi.mock("../../nativeApi", async (original) => ({
  ...(await original<typeof import("../../nativeApi")>()),
  ensureNativeApi: () => ({ shell: { openExternal: mocks.external } }),
}));
const instanceId = ProviderInstanceId.make("provider_work");
const methods = [
  { id: "google", name: "Sign in with Google", description: null, type: "agent" as const },
  {
    id: "terminal",
    name: "Terminal login",
    description: "Use the agent’s own login command.",
    type: "terminal" as const,
  },
];
const idle: ProviderAuthState = {
  instanceId,
  phase: "idle",
  flowId: null,
  message: null,
  expiresAt: null,
  authorizationUrl: null,
  methods,
};
const starting: ProviderAuthState = { ...idle, phase: "starting", flowId: "flow" };
const browser = {
  type: "browser" as const,
  id: "web",
  url: "https://accounts.google.com/test",
  requiresConsent: false,
  acceptsCallback: true,
  callbackKind: "url" as const,
};
const button = (name: string) => page.getByRole("button", { name, exact: true });

async function mount(driver = "antigravity", init = idle, connected = false) {
  let emit!: (state: ProviderAuthState) => void;
  const current = vi.fn(() => true);
  const setup = {
    current,
    subscribeAuth: vi.fn<ProviderSetupConnection["subscribeAuth"]>((_, change) => {
      emit = change;
      change(init);
      return () => {};
    }),
    start: vi.fn<ProviderSetupConnection["start"]>().mockResolvedValue(starting),
    respond: vi.fn<ProviderSetupConnection["respond"]>().mockResolvedValue(starting),
    complete: vi.fn<ProviderSetupConnection["complete"]>().mockResolvedValue(starting),
    cancel: vi.fn().mockResolvedValue({ ...starting, phase: "cancelled" }),
    logout: vi.fn().mockResolvedValue(idle),
    removeMethod: vi.fn(),
    subscribeInstall: vi.fn(),
    install: vi.fn(),
    cancelInstall: vi.fn(),
  } satisfies ProviderSetupConnection;
  const config = (signedIn: boolean) => {
    const provider = makeTestServerProvider({
      driver,
      instanceId,
      setup: { canAuthenticate: true, canInstall: false },
      auth: signedIn
        ? { status: "authenticated", email: "orchard@example.invalid", canLogout: true }
        : { status: "unknown" },
      models: signedIn
        ? [{ slug: "local", name: "Local", isCustom: false, capabilities: null }]
        : [],
    });
    return { providers: [provider] } as unknown as ServerConfig;
  };
  const read = vi.fn().mockResolvedValue(config(connected));
  const refreshProviders = vi.fn().mockResolvedValue(undefined);
  const connection = {
    id: EnvironmentId.make("office"),
    current,
    read,
    setup,
    primary: false,
    server: () => ({ refreshProviders }),
  } as unknown as ProviderSetupBinding;
  const onBrowse = vi.fn();
  const view = await render(
    <ProviderAccountDialog
      driver={makeTestServerProvider({ driver }).driver}
      instanceId={instanceId}
      name="Orchard"
      machine="Office Mac"
      connection={connection}
      onConfig={vi.fn()}
      onClose={vi.fn()}
      onBrowse={onBrowse}
    />,
  );
  await expect.poll(() => setup.subscribeAuth.mock.calls.length).toBe(1);
  return {
    setup,
    read,
    config,
    current,
    refreshProviders,
    onBrowse,
    view,
    emit: (state: ProviderAuthState) => emit(state),
    step: (interaction: ProviderAuthInteraction) =>
      emit({ ...starting, phase: "waiting", interaction }),
  };
}
beforeEach(() => {
  mocks.external.mockReset().mockResolvedValue(undefined);
  mocks.confirm.mockReset().mockResolvedValue(true);
  vi.stubGlobal("desktopBridge", {});
});
afterEach(() => vi.unstubAllGlobals());

test("offers sign-in for an unchecked Antigravity account and refreshes models before claiming success", async () => {
  const f = await mount();
  await button("Sign in").click();
  expect(f.setup.start).toHaveBeenCalledExactlyOnceWith({
    instanceId,
    methodId: "google",
    callbackMode: "client",
  });
  f.step(browser);
  await button("Open sign-in page").click();
  expect(mocks.external).toHaveBeenCalledWith(browser.url);
  const redirect = page.getByLabelText("Redirect URL");
  await expect.element(redirect).toHaveAttribute("type", "password");
  await redirect.fill("code-only");
  await button("Continue").click();
  expect(f.setup.complete).not.toHaveBeenCalled();
  await redirect.fill("http://127.0.0.1:4300/?code=example");
  await button("Continue").click();
  expect(f.setup.complete).toHaveBeenCalledExactlyOnceWith({
    instanceId,
    flowId: "flow",
    callbackUrl: "http://127.0.0.1:4300/?code=example",
  });
  f.emit({ ...starting, phase: "succeeded" });
  await expect
    .element(page.getByText("The provider hasn’t confirmed this account yet."))
    .toBeVisible();
  expect(f.refreshProviders).toHaveBeenCalledWith({ instanceId });
  expect(button("Choose model").query()).toBeNull();
  f.read.mockResolvedValue(f.config(true));
  await button("Check again").click();
  await expect.element(page.getByRole("status")).toHaveTextContent(/^Connected/);
  expect(document.body.innerText).not.toContain("orchard@example.invalid");
  expect(f.onBrowse).not.toHaveBeenCalled();
  await button("Choose model").click();
  expect(f.onBrowse).toHaveBeenCalledExactlyOnceWith(instanceId);
});

test("does not expose or cancel a sign-in started by another window", async () => {
  const f = await mount("cursor", { ...starting, phase: "waiting", interaction: browser });
  await expect.element(page.getByText("A sign-in is in progress in another window.")).toBeVisible();
  expect(button("Open sign-in page").query()).toBeNull();
  expect(button("Cancel sign-in").query()).toBeNull();
  await f.view.unmount();
  expect(f.setup.cancel).not.toHaveBeenCalled();
});

test("requires explicit consent and refuses unsafe or replaced links", async () => {
  const f = await mount("acpRegistry");
  await button("Sign in").click();
  f.step({ ...browser, url: "https://person@example.test" });
  await expect.element(page.getByRole("alert")).toHaveTextContent("Invalid sign-in address");
  expect(button("Open sign-in page").query()).toBeNull();
  f.step({ ...browser, requiresConsent: true });
  expect(mocks.external).not.toHaveBeenCalled();
  f.setup.respond.mockRejectedValueOnce(new Error("sensitive details"));
  await button("Open sign-in page").click();
  await expect.element(page.getByRole("alert")).toHaveTextContent("Could not submit");
  expect(document.body.innerText).not.toContain("sensitive details");
  expect(mocks.external).not.toHaveBeenCalled();
  f.setup.respond.mockImplementationOnce(async () => {
    f.step({ ...browser, id: "other" });
    return starting;
  });
  await button("Open sign-in page").click();
  expect(f.setup.respond).toHaveBeenCalledWith({
    instanceId,
    flowId: "flow",
    interactionId: "web",
    response: { type: "browser", action: "accept" },
  });
  expect(mocks.external).not.toHaveBeenCalled();
  await f.view.unmount();
  expect(f.setup.cancel).toHaveBeenCalledExactlyOnceWith({ instanceId, flowId: "flow" });
});

test("displays device codes only to the owner and handles a pasted code separately", async () => {
  const f = await mount("cursor");
  await button("Sign in").click();
  f.step({
    type: "deviceCode",
    id: "device",
    url: "https://example.test/sign-in",
    userCode: "QX59-89ZY",
  });
  await expect.element(page.getByText("QX59-89ZY")).toBeVisible();
  expect(page.getByLabelText("Redirect URL").query()).toBeNull();
  f.step({ ...browser, callbackKind: "code" });
  const code = page.getByLabelText("One-time code");
  await code.fill("https://example.test/redirect");
  await button("Continue").click();
  expect(f.setup.complete).not.toHaveBeenCalled();
  await code.fill(" 123456 ");
  await button("Continue").click();
  expect(f.setup.complete).toHaveBeenCalledExactlyOnceWith({
    instanceId,
    flowId: "flow",
    callbackUrl: "123456",
  });
  expect(document.body.innerText).not.toContain("123456");
});

test("clears credentials between requests and never sends drafts to a replacement machine", async () => {
  const f = await mount("acpRegistry");
  await button("Sign in").click();
  const fields = [
    { name: "region", label: "Region", secret: false },
    { name: "key", label: "Access key", secret: true },
  ];
  f.step({ type: "credentials", id: "first", fields });
  const key = page.getByLabelText("Access key");
  await expect.element(key).toHaveAttribute("type", "password");
  await key.fill("private");
  f.step({ type: "credentials", id: "second", fields });
  await expect.element(key).toHaveValue("");
  await key.fill("new-key");
  await page.getByLabelText("Region").fill("west");
  await button("Connect").click();
  expect(f.setup.respond).toHaveBeenCalledExactlyOnceWith({
    instanceId,
    flowId: "flow",
    interactionId: "second",
    response: { type: "credentials", values: { region: "west", key: "new-key" } },
  });
  await expect.element(key).toHaveValue("");
  await key.fill("late");
  f.current.mockReturnValue(false);
  await button("Connect").click();
  expect(f.setup.respond).toHaveBeenCalledTimes(1);
  await f.view.unmount();
  expect(f.setup.cancel).not.toHaveBeenCalled();
});

test("routes terminal input to the chosen method, then disposes and cancels it", async () => {
  const f = await mount("acpRegistry");
  await page.getByRole("radio", { name: "Terminal login" }).click();
  await button("Sign in").click();
  expect(f.setup.start).toHaveBeenCalledWith({
    instanceId,
    methodId: "terminal",
    callbackMode: "client",
  });
  f.step({ type: "terminal", id: "pty", output: "Code: ", outputOffset: 6 });
  const terminal = page.getByRole("group", { name: "Provider sign-in terminal" });
  await expect.element(terminal).toBeVisible();
  await expect
    .poll(() =>
      f.setup.respond.mock.calls.some(
        ([{ response }]) => response.type === "terminal" && !!response.size,
      ),
    )
    .toBe(true);
  await userEvent.keyboard("123");
  await expect
    .poll(() =>
      f.setup.respond.mock.calls
        .map(([{ response }]) => (response.type === "terminal" ? response.data : ""))
        .join(""),
    )
    .toBe("123");
  expect(
    f.setup.respond.mock.calls.every(
      ([value]) =>
        value.instanceId === instanceId && value.flowId === "flow" && value.interactionId === "pty",
    ),
  ).toBe(true);
  await button("Cancel sign-in").click();
  await expect.element(terminal).not.toBeInTheDocument();
  expect(f.setup.cancel).toHaveBeenCalledOnce();
});

test("handles expiry and rechecks a changed driver before a retry", async () => {
  const f = await mount();
  await button("Sign in").click();
  f.emit({ ...starting, phase: "failed", message: "Sign-in expired. Start again." });
  await expect.element(page.getByRole("alert")).toHaveTextContent("expired");
  f.read.mockResolvedValue({
    providers: [
      makeTestServerProvider({
        instanceId,
        driver: "cursor",
        setup: { canAuthenticate: true, canInstall: false },
      }),
    ],
  });
  await button("Retry sign-in").click();
  expect(f.setup.start).toHaveBeenCalledOnce();
});

test("keeps setup open while the local agent refreshes model discovery", async () => {
  const f = await mount("acpRegistry");
  await button("Sign in").click();
  const ready = f.config(true);
  f.read.mockResolvedValue({
    providers: ready.providers.map((provider) => ({
      ...provider,
      setup: { canAuthenticate: false, canInstall: false },
    })),
  });
  f.emit({ ...starting, phase: "succeeded" });
  await expect.element(page.getByRole("status")).toHaveTextContent(/^Connected/);
  await expect.element(button("Change account")).toBeEnabled();
  expect(f.setup.subscribeAuth).toHaveBeenCalledOnce();
});

test("wraps long method names, handles cancellation and supports re-entry", async () => {
  const label =
    "Konto mit dem Anmeldedienst Ihrer Organisation auf dieser Arbeitsstation verbinden";
  const f = await mount("acpRegistry", {
    ...idle,
    methods: [...methods, { id: "agent", type: "agent", description: null, name: label }],
  });
  const item = page.getByText(label).element();
  expect(item.scrollWidth).toBeLessThanOrEqual(item.clientWidth + 1);
  await page.getByRole("radio", { name: label }).click();
  await button("Sign in").click();
  expect(f.setup.start).toHaveBeenCalledWith({
    instanceId,
    methodId: "agent",
    callbackMode: "client",
  });
  await button("Cancel sign-in").click();
  await expect.element(button("Sign in")).toBeEnabled();
});
