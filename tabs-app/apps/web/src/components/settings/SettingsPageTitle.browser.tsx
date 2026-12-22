import "../../index.css";
import "../../localFonts.css";
import {
  DEFAULT_SERVER_SETTINGS,
  type GitEnvironmentResult,
  type NativeApi,
  type ServerConfig,
} from "@tabs/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";
import { remoteEnvironmentConfigsAtom } from "~/connection/environmentApiRegistry";
import { appAtomRegistry, AppAtomRegistryProvider } from "~/state/atomRegistry";
import { serverConfigAtom } from "~/state/settings";
import { DocumentationSettings } from "./DocumentationSettings";
import { SourceControlSettingsPanel } from "./SourceControlSettings";
import { SettingsPageTitle, SettingsSection, SettingsSectionHeader } from "./SettingsLayout";
import { DEFAULT_FONT_PREFERENCES } from "../../lib/themes";
import { useTheme, snapshotThemeState, restoreThemeSnapshot } from "../../hooks/useTheme";
import { applyTestColorScheme, resetTestColorScheme } from "../../test/colorScheme";

const environmentApi = vi.hoisted(() => vi.fn<(id: string) => Promise<NativeApi>>());
vi.mock("~/connection/environmentApiRegistry", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/connection/environmentApiRegistry")>()),
  environmentApi,
}));

vi.mock("~/nativeApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/nativeApi")>()),
  ensureNativeApi: () => ({ server: { getConfig: async () => null } }),
}));

let discovery = { isLoading: true, error: null as Error | null };
vi.mock("../../lib/sourceControlReactQuery", () => ({
  useSourceControlDiscovery: () => ({
    ...discovery,
    data: undefined,
    refetch: vi.fn(),
    isFetching: false,
  }),
}));
vi.mock("../../state/scopedStateStore", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../state/scopedStateStore")>()),
  useSettingsViewState: () => [{}, vi.fn()],
}));

function FontSwitch({ font }: { font: string }) {
  const { setFontPreferences } = useTheme();
  return (
    <button
      onClick={() =>
        setFontPreferences({
          ...DEFAULT_FONT_PREFERENCES,
          headingFont: font,
          sectionFont: "'Newsreader', serif",
        })
      }
    >
      Apply test font
    </button>
  );
}

it.each(["light", "dark"] as const)(
  "renders the released Settings divider and panel shape in %s mode",
  async (scheme) => {
    applyTestColorScheme(scheme);
    const view = await render(
      <>
        <SettingsSectionHeader title="General" description="General settings" />
        <SettingsSection title="Appearance">Appearance settings</SettingsSection>
      </>,
    );
    try {
      const divider = view.container.querySelector('[data-slot="settings-divider"]')!;
      const panel = view.container.querySelector('[data-slot="settings-section-panel"]')!;
      const dividerStyle = getComputedStyle(divider);
      expect(dividerStyle.height).toBe("5px");
      expect(dividerStyle.backgroundImage).toContain(
        scheme === "dark" ? "rgba(255, 255, 255, 0.25)" : "rgba(0, 0, 0, 0.12)",
      );
      expect(getComputedStyle(panel).borderRadius).toBe("36px");
      expect(getComputedStyle(panel, "::before").borderRadius).toBe("35px");
    } finally {
      await view.unmount();
      resetTestColorScheme();
    }
  },
);

it("keeps standalone page titles aligned with shared headers across loading/error states and font changes", async () => {
  const theme = snapshotThemeState();
  const stored = localStorage.getItem("tabs:font-preferences");
  try {
    for (const [font, size] of [
      ["'Hebdomadal', sans-serif", "40px"],
      ["'Culont', sans-serif", "40px"],
      ["'KS Bistra', sans-serif", "40px"],
      ["'Exotica', sans-serif", "40px"],
      ["'Mirano', sans-serif", "40px"],
      ["'Darker Grotesque', sans-serif", "40px"],
      ["'ZT Otez', serif", "28px"],
    ]) {
      for (const state of [
        { isLoading: true, error: null },
        { isLoading: false, error: new Error("Unavailable") },
        { isLoading: false, error: null },
      ]) {
        discovery = state;
        const view = await render(
          <>
            <FontSwitch font={font!} />
            <SettingsSectionHeader title="Themes" description="Theme settings" />
            <SettingsPageTitle>Providers</SettingsPageTitle>
            <SettingsPageTitle>Diagnostics</SettingsPageTitle>
            <SettingsPageTitle>Connections</SettingsPageTitle>
            <SettingsPageTitle>Keybindings</SettingsPageTitle>
            <DocumentationSettings />
            <SourceControlSettingsPanel startProviderAction={vi.fn()} providerActionBusy={false} />
          </>,
        );
        try {
          await page.getByRole("button", { name: "Apply test font" }).click();
          const titles = view.container.querySelectorAll<HTMLElement>(
            '[data-slot="settings-page-title"]',
          );
          expect(titles.length).toBe(7);
          for (const title of titles) {
            expect(getComputedStyle(title).fontSize).toBe(size);
            expect(getComputedStyle(title).fontFamily).toContain(
              font!.split(",")[0]!.replaceAll("'", ""),
            );
          }
          const section = Array.from(view.container.querySelectorAll("h2, h3")).find(
            (title) => title.textContent === "Version Control",
          );
          if (section) expect(getComputedStyle(section).fontFamily).toContain("Newsreader");
        } finally {
          await view.unmount();
        }
      }
    }
  } finally {
    if (stored === null) localStorage.removeItem("tabs:font-preferences");
    else localStorage.setItem("tabs:font-preferences", stored);
    restoreThemeSnapshot(theme);
  }
});

it("uses the selected environment's GitHub CLI account and device sign-in APIs", async () => {
  const primary = {
    cwd: "/local",
    settings: DEFAULT_SERVER_SETTINGS,
    environment: { environmentId: "local", label: "Local", capabilities: {} },
  } as unknown as ServerConfig;
  const remote = {
    cwd: "/remote",
    settings: DEFAULT_SERVER_SETTINGS,
    environment: { environmentId: "remote", label: "Remote", capabilities: {} },
  } as unknown as ServerConfig;
  const primaryConfig = appAtomRegistry.get(serverConfigAtom);
  const remoteConfigs = appAtomRegistry.get(remoteEnvironmentConfigsAtom);
  const queryClient = new QueryClient();
  let accountResult: GitEnvironmentResult = {
    git: { installed: true, version: null },
    gitHub: {
      cliInstalled: true,
      version: null,
      authenticated: true,
      activeLogin: "current",
      accounts: [
        { host: "ghe.example.com", login: "current", active: true, scopes: [] },
        {
          host: "ghe.example.com",
          login: "profile",
          authLogin: "stored",
          active: false,
          scopes: [],
        },
      ],
    },
  };
  const localRead = vi.fn().mockResolvedValue({
    ...accountResult,
    gitHub: { ...accountResult.gitHub, accounts: [] },
  });
  const remoteRead = vi.fn().mockImplementation(async () => accountResult);
  const switchAccount = vi.fn().mockImplementation(async () => {
    accountResult = {
      ...accountResult,
      gitHub: {
        ...accountResult.gitHub,
        activeLogin: "profile",
        accounts: accountResult.gitHub.accounts.map((account) => ({
          ...account,
          active: account.login === "profile",
        })),
      },
    };
    return accountResult;
  });
  const signInStart = vi.fn().mockRejectedValue(new Error("Device flow unavailable in this test."));
  const localSignInStart = vi
    .fn()
    .mockRejectedValue(new Error("Device flow unavailable in this test."));
  const startProviderAction = vi.fn();
  environmentApi.mockImplementation(async (id) => {
    if (id === "local") {
      return {
        git: { environment: localRead },
        sourceControl: { signInStart: localSignInStart },
      } as unknown as NativeApi;
    }
    if (id !== "remote") throw new Error("Unexpected environment");
    return {
      git: { environment: remoteRead, gitHubSwitchAccount: switchAccount },
      pullRequests: { invalidate: vi.fn().mockResolvedValue(undefined) },
      sourceControl: { signInStart },
    } as unknown as NativeApi;
  });
  discovery = { isLoading: true, error: null };
  appAtomRegistry.set(serverConfigAtom, primary);
  appAtomRegistry.set(remoteEnvironmentConfigsAtom, new Map([["remote", remote]]));

  const view = await render(
    <AppAtomRegistryProvider>
      <QueryClientProvider client={queryClient}>
        <SourceControlSettingsPanel
          startProviderAction={startProviderAction}
          providerActionBusy={false}
        />
      </QueryClientProvider>
    </AppAtomRegistryProvider>,
  );
  try {
    await expect.element(page.getByRole("button", { name: "Sign in to GitHub" })).toBeVisible();
    expect(localRead).toHaveBeenCalledWith({ cwd: "/local" });
    await page.getByRole("button", { name: "Sign in to GitHub" }).click();
    await page.getByRole("button", { name: "Use terminal" }).click();
    expect(startProviderAction).toHaveBeenCalledExactlyOnceWith({
      provider: "github",
      providerName: "GitHub CLI",
      command: "gh auth login",
      kind: "login",
    });
    startProviderAction.mockClear();
    await page.getByRole("combobox", { name: "GitHub account environment" }).click();
    await page.getByRole("option", { name: "Remote" }).click();
    await expect.element(page.getByText("ghe.example.com", { exact: true })).toBeVisible();
    expect(remoteRead).toHaveBeenCalledWith({ cwd: "/remote" });
    await page.getByRole("button", { name: "Make active" }).click();
    await expect.element(page.getByText("Active GitHub account updated.")).toBeVisible();
    expect(switchAccount).toHaveBeenCalledWith({ host: "ghe.example.com", login: "stored" });
    await page.getByRole("button", { name: "Sign in to GitHub" }).click();
    await expect.element(page.getByText("Device flow unavailable in this test.")).toBeVisible();
    expect(signInStart).toHaveBeenCalledWith({ provider: "github", host: "github.com" });
    await expect
      .element(page.getByRole("button", { name: "Use terminal" }))
      .not.toBeInTheDocument();
    await expect.element(page.getByText("gh auth login", { exact: true })).toBeVisible();
    expect(startProviderAction).not.toHaveBeenCalled();

    await page.getByRole("button", { name: "Cancel", exact: true }).click();
    appAtomRegistry.set(remoteEnvironmentConfigsAtom, new Map());
    await expect.element(page.getByText("The selected environment is disconnected.")).toBeVisible();
    await expect
      .element(page.getByRole("button", { name: "Sign in to GitHub" }))
      .not.toBeInTheDocument();
  } finally {
    await view.unmount();
    appAtomRegistry.set(serverConfigAtom, primaryConfig);
    appAtomRegistry.set(remoteEnvironmentConfigsAtom, remoteConfigs);
    environmentApi.mockReset();
    queryClient.clear();
  }
});
