import "../../index.css";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { DEFAULT_SERVER_SETTINGS, EnvironmentId, type ServerConfig } from "@tabs/contracts";
import { expect, test, vi, beforeEach } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import { serverQueryKeys } from "../../lib/serverReactQuery";
import { makeTestServerProvider } from "../../test/serverProviderFixture";
import { ComposerAddProviderDialog } from "./ComposerAddProviderDialog";
import { canSetUpProvider } from "../settings/providerSetupConnection";

const host = vi.hoisted(() => ({
  api: {
    server: {
      getConfig: vi.fn(),
      providerSetup: vi.fn(),
      refreshProviders: vi.fn(),
      mutateProviderInstance: vi.fn(),
      searchAcpRegistry: vi.fn(),
      prepareAcpRegistryAgent: vi.fn(),
    },
  },
  generation: 0,
  disconnected: null as (() => void) | null,
}));
vi.mock("../../connection/environmentApiRegistry", async (original) => ({
  ...(await original<typeof import("../../connection/environmentApiRegistry")>()),
  getPrimaryEnvironmentId: () => "desktop",
  connectedEnvironmentApi: (id: string) => (id === "office" ? host.api : null),
  bindConnectedRemoteEnvironment: (id: string) => {
    const generation = host.generation;
    return id !== "office"
      ? null
      : {
          isCurrent: () => host.generation === generation,
          onDisconnect: (fn: () => void) => {
            host.disconnected = fn;
            return () => {
              host.disconnected = null;
            };
          },
        };
  },
}));

const config = {
  environment: { environmentId: EnvironmentId.make("office"), label: "Office Mac" },
  canManageProviders: true,
  settings: {
    ...DEFAULT_SERVER_SETTINGS,
    providerInstances: {
      codex_studio: { driver: "codex", displayName: "Studio", enabled: false },
    },
  },
  providers: [makeTestServerProvider({ displayName: "Personal" })],
} as unknown as ServerConfig;

const button = (name: string | RegExp) =>
  page.getByRole("button", { name, exact: typeof name === "string" });
const nameField = () => page.getByRole("textbox", { name: "Name", exact: true });
const folder = () => page.getByRole("textbox", { name: "Account folder" });

beforeEach(() => {
  vi.resetAllMocks();
  host.api.server.getConfig.mockResolvedValue(config);
  host.api.server.mutateProviderInstance.mockResolvedValue(DEFAULT_SERVER_SETTINGS);
});

async function setup() {
  const client = new QueryClient();
  const onClose = vi.fn();
  const onBrowse = vi.fn();
  const view = await render(
    <QueryClientProvider client={client}>
      <ComposerAddProviderDialog
        config={config}
        environmentId="office"
        onClose={onClose}
        onBrowse={onBrowse}
      />
    </QueryClientProvider>,
  );
  await expect.element(page.getByText("Office Mac")).toBeVisible();
  return { client, onClose, onBrowse, view };
}

test("adds a named account to the verified machine, restores edits and browses only on request", async () => {
  const { client, onBrowse } = await setup();
  expect(canSetUpProvider(config, "desktop")).toBe(false);
  expect(canSetUpProvider(config, "office")).toBe(true);
  expect(canSetUpProvider({ ...config, canManageProviders: false }, "office")).toBe(false);
  await button(/^Codex/).click();
  await nameField().fill("المكتب Studio");
  expect(getComputedStyle(nameField().element()).direction).toBe("rtl");
  await expect.element(folder()).toHaveValue("~/.codex-tabs/codex_studio-2");
  await button(/Violet for/).click();
  await button("Advanced").click();
  const id = page.getByRole("textbox", { name: "Instance ID" });
  await id.fill("codex_studio");
  await expect.element(button("Add")).toBeDisabled();
  await id.fill("codex_new");
  await expect.element(folder()).toHaveValue("~/.codex-tabs/codex_new");
  await folder().fill("~/separate");
  await nameField().fill("Studio");
  await button("Back").click();
  await button(/^Claude/).click();
  await expect.element(folder()).toHaveValue("~/.claude-tabs/claudeAgent_claude");
  await button("Back").click();
  await button(/^Codex/).click();
  await expect.element(button("Violet for Studio")).toHaveAttribute("aria-pressed", "true");
  await expect.element(folder()).toHaveValue("~/separate");
  const after = {
    ...config,
    providers: [
      ...config.providers,
      makeTestServerProvider({
        instanceId: "codex_new",
        driver: "codex",
        displayName: "Studio",
        models: [{ slug: "fixture", name: "Fixture", capabilities: null, isCustom: false }],
      }),
    ],
  };
  host.api.server.getConfig.mockResolvedValueOnce(config).mockResolvedValueOnce(after);
  await button("Add").click();
  await expect.element(button("Choose model")).toBeVisible();
  expect(host.api.server.mutateProviderInstance).toHaveBeenCalledExactlyOnceWith({
    operation: "create",
    instanceId: "codex_new",
    instance: expect.objectContaining({
      driver: "codex",
      displayName: "Studio",
      accentColor: "#8465d6",
      config: expect.objectContaining({ shadowHomePath: "~/separate" }),
    }),
  });
  expect(host.api.server.searchAcpRegistry).not.toHaveBeenCalled();
  expect(client.getQueryData(serverQueryKeys.config("desktop"))).toBeUndefined();
  expect(client.getQueryData(serverQueryKeys.config("office"))).toEqual(after);
  expect(onBrowse).not.toHaveBeenCalled();
  await button("Choose model").click();
  expect(onBrowse).toHaveBeenCalledExactlyOnceWith("codex_new");
});

test("rejects replacement connections, revoked access, and an owner mismatch before creating", async () => {
  const { onBrowse } = await setup();
  await button(/^Codex/).click();
  host.api.server.getConfig.mockResolvedValueOnce({ ...config, canManageProviders: false });
  await button("Add").click();
  await expect.element(page.getByRole("alert")).toHaveTextContent("no longer available");
  host.api.server.getConfig.mockResolvedValueOnce({
    ...config,
    environment: { environmentId: "desktop" },
  });
  await button("Add").click();
  await expect.element(page.getByRole("alert")).toHaveTextContent("no longer available");
  host.generation++;
  host.disconnected?.();
  await expect.element(page.getByText("Account setup unavailable")).toBeVisible();
  expect(host.api.server.mutateProviderInstance).not.toHaveBeenCalled();
  expect(onBrowse).not.toHaveBeenCalled();
});

test("drops a late preflight result after leaving the initiating composer", async () => {
  const { view, onBrowse } = await setup();
  await button(/^Claude/).click();
  let resolve!: (value: ServerConfig) => void;
  const preflight = new Promise<ServerConfig>((done) => {
    resolve = done;
  });
  host.api.server.getConfig.mockReturnValueOnce(preflight);
  await button("Add").click();
  await expect.element(button(/Adding/)).toBeDisabled();
  await view.unmount();
  resolve(config);
  await preflight;
  await Promise.resolve();
  expect(host.api.server.mutateProviderInstance).not.toHaveBeenCalled();
  expect(onBrowse).not.toHaveBeenCalled();
});

test("keeps long registry queries bounded, clears with Escape and ignores IME Enter", async () => {
  const { onClose } = await setup();
  host.api.server.searchAcpRegistry.mockResolvedValue({ agents: [] });
  await button("Browse ACP registry").click();
  const query = page.getByRole("textbox", { name: "Find a provider or agent" });
  await query.fill("a".repeat(150));
  await expect.element(query).toHaveValue("a".repeat(120));
  await userEvent.keyboard("{Escape}");
  await expect.element(query).toHaveValue("");
  expect(onClose).not.toHaveBeenCalled();
  await button(/^Claude/).click();
  await nameField().fill("المكتب");
  await expect.element(folder()).toHaveValue("~/.claude-tabs/claudeAgent_account");
  nameField()
    .element()
    .dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Enter",
        bubbles: true,
        cancelable: true,
        isComposing: true,
      }),
    );
  await userEvent.keyboard("{Shift>}{Enter}{/Shift}");
  expect(host.api.server.getConfig).not.toHaveBeenCalled();
  await userEvent.keyboard("{Enter}");
  await expect.element(page.getByText(/provider is starting/)).toBeVisible();
  expect(host.api.server.mutateProviderInstance).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ instanceId: "claudeAgent_account" }),
  );
});

test("browses the full catalog in batches and ignores late matches after the query changes", async () => {
  const { onClose } = await setup();
  const api = host.api.server;
  const agents = Array.from({ length: 42 }, (_, i) => ({
    id: "agent-" + i,
    name: "Agent " + i,
    version: "1",
    description: "An agent",
    icon: null,
  }));
  let complete!: (value: unknown) => void;
  api.searchAcpRegistry
    .mockResolvedValueOnce({ agents })
    .mockReturnValueOnce(
      new Promise((resolve) => {
        complete = resolve;
      }),
    )
    .mockResolvedValueOnce({ agents: [agents[39]] });
  expect(api.searchAcpRegistry).not.toHaveBeenCalled();
  await button("Browse ACP registry").click();
  const query = page.getByRole("textbox", { name: "Find a provider or agent" });
  await expect.element(query).toHaveFocus();
  await expect.element(page.getByText("Agent 21", { exact: true })).toBeInTheDocument();
  expect(api.searchAcpRegistry).toHaveBeenCalledExactlyOnceWith({ query: "", limit: 512 });
  expect(page.getByText("Agent 41", { exact: true }).query()).toBeNull();
  await button(/Show 10 more/).click();
  await expect.element(button("Add Agent 32")).toHaveFocus();
  await expect.element(page.getByText("Agent 41", { exact: true })).toBeInTheDocument();
  await query.fill("old");
  await expect.poll(() => api.searchAcpRegistry.mock.calls.length).toBe(2);
  await expect.element(button("Add Agent 41")).toBeDisabled();
  await query.fill("39");
  await userEvent.keyboard("{Enter}");
  await expect.element(button("Add Agent 39")).toBeEnabled();
  complete({ agents: [agents[2]] });
  await Promise.resolve();
  expect(api.searchAcpRegistry).toHaveBeenLastCalledWith({ query: "39", limit: 512 });
  await expect.element(button("Add Agent 39")).toBeVisible();
  expect(page.getByText("Agent 2", { exact: true }).query()).toBeNull();
  expect(onClose).not.toHaveBeenCalled();
});

test("retries registry errors without closing setup or preparing an agent", async () => {
  await setup();
  const api = host.api.server;
  api.searchAcpRegistry
    .mockRejectedValueOnce(new Error("Connection unavailable"))
    .mockResolvedValueOnce({ agents: [] });
  await button("Browse ACP registry").click();
  await expect.element(page.getByText(/Connection unavailable/)).toBeVisible();
  await button("Try again").click();
  await expect.element(page.getByText("No compatible registry agents found.")).toBeVisible();
  expect(api.searchAcpRegistry).toHaveBeenCalledTimes(2);
  expect(api.prepareAcpRegistryAgent).not.toHaveBeenCalled();
  await button("Close registry").click();
  await expect.element(button("Browse ACP registry")).toBeVisible();
});

test("scopes ACP preparation to the same owner and never loads untrusted registry artwork", async () => {
  await setup();
  const agent = {
    id: "orchard",
    name: "Orchard",
    version: "1",
    description: "Local agent",
    icon: "https://untrusted.invalid/pixel",
  };
  host.api.server.searchAcpRegistry.mockResolvedValue({ agents: [agent] });
  host.api.server.prepareAcpRegistryAgent.mockResolvedValue({ ...agent, distribution: "binary" });
  await button("Browse ACP registry").click();
  await expect.element(page.getByText("Local agent")).toBeVisible();
  expect(document.querySelector('img[src*="untrusted"]')).toBeNull();
  await button("Add Orchard").click();
  await expect.element(nameField()).toHaveValue("Orchard");
  expect(host.api.server.prepareAcpRegistryAgent).toHaveBeenCalledWith({ agentId: "orchard" });
  await button("Add").click();
  await expect.element(page.getByText(/provider is starting/)).toBeVisible();
  expect(host.api.server.mutateProviderInstance).toHaveBeenCalledExactlyOnceWith({
    operation: "create",
    instanceId: "acpRegistry_orchard",
    instance: expect.objectContaining({
      config: { source: "registry", agentId: "orchard", distribution: "auto" },
    }),
  });
});

test("creates ChatGPT accounts with a fresh ID, waits for the server, then lets the user choose a model", async () => {
  const api = host.api.server;
  const start = vi.fn();
  const subscribeAuth = vi.fn(({ instanceId }, change) => {
    change({ instanceId, phase: "idle", flowId: null, methods: [{ id: "chatgpt" }] });
    return vi.fn();
  });
  const subscribeInstall = vi.fn((_input, change) => {
    change({ driver: "codex", phase: "idle", installedVersion: "1.0", source: "local" });
    return vi.fn();
  });
  api.providerSetup.mockReturnValue({
    current: () => true,
    subscribeAuth,
    subscribeInstall,
    start,
  });
  let id = "";
  api.mutateProviderInstance.mockImplementation(async ({ instanceId, instance }) => {
    id = instanceId;
    const created = {
      ...config,
      settings: { ...config.settings, providerInstances: { [id]: instance } },
      providers: [
        makeTestServerProvider({
          instanceId: id,
          driver: "codex",
          displayName: "Studio",
          setup: { canAuthenticate: true, canInstall: true },
          auth: { status: "authenticated", subscriptionSharing: true },
          models: [{ slug: "fixture", name: "Fixture", isCustom: false, capabilities: null }],
        }),
      ],
    };
    api.getConfig.mockResolvedValueOnce(config).mockResolvedValue(created);
    return created.settings;
  });
  const { onBrowse, client } = await setup();
  await page.getByRole("textbox", { name: "Find a provider or agent" }).fill("ChatGPT");
  await button(/^Codex/).click();
  await nameField().fill("Studio");
  await folder().fill("~/stale");
  await button("Advanced").click();
  await page.getByRole("textbox", { name: "Instance ID" }).fill("old_id");
  await page.getByRole("textbox", { name: "Binary path" }).fill("/stale");
  await page.getByRole("radio", { name: "ChatGPT" }).click();
  expect(folder().query()).toBeNull();
  expect(button("Advanced").query()).toBeNull();
  await page.getByRole("radio", { name: "Existing CLI" }).click();
  await expect.element(folder()).toHaveValue("~/stale");
  await page.getByRole("radio", { name: "ChatGPT" }).click();
  await button("Add and connect").click();
  await expect.element(button("Choose model")).toBeEnabled();
  expect(id).toMatch(/^codex_[a-f0-9-]{36}$/);
  expect(api.mutateProviderInstance).toHaveBeenCalledExactlyOnceWith({
    operation: "create",
    instanceId: id,
    instance: {
      driver: "codex",
      displayName: "Studio",
      enabled: true,
      config: { enabled: true, setupMode: "managed" },
    },
  });
  expect(subscribeAuth).toHaveBeenCalledTimes(1);
  expect(start).not.toHaveBeenCalled();
  expect(client.getQueryData(serverQueryKeys.config("desktop"))).toBeUndefined();
  expect(onBrowse).not.toHaveBeenCalled();
  await button("Choose model").click();
  expect(onBrowse).toHaveBeenCalledExactlyOnceWith(id);
});

test("never offers a managed connection without the machine's setup API", async () => {
  await setup();
  await button(/^Codex/).click();
  expect(page.getByRole("radio", { name: "ChatGPT" }).query()).toBeNull();
  await expect.element(folder()).toBeVisible();
});
