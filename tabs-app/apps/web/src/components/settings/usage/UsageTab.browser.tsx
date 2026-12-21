import "../../../index.css";
import {
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  USAGE_CONTRACT_VERSION,
  type UsageDay,
  type UsageSummary,
} from "@tabs/contracts";
import { StrictMode } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import {
  AppAtomRegistryProvider,
  appAtomRegistry,
  resetAppAtomRegistryForTests,
} from "../../../state/atomRegistry";
import {
  setUsageChartStyle,
  usageSummaryStateAtom,
  usageTimeWindowAtom,
} from "../../../state/usage";
import { serverConfigAtom } from "../../../state/settings";
import { makeTestServerProvider } from "../../../test/serverProviderFixture";
import { UsageLimitsPage } from "./UsageLimitsPage";
import { UsageTab } from "./UsageTab";

const readUsageSummary = vi.hoisted(() => vi.fn<() => Promise<UsageSummary>>());
vi.mock("~/nativeApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/nativeApi")>()),
  ensureNativeApi: () => ({ server: { getConfig: async () => null, readUsageSummary } }),
}));

function seed() {
  resetAppAtomRegistryForTests();
  setUsageChartStyle("bars");
  const data: UsageSummary = {
    contractVersion: USAGE_CONTRACT_VERSION,
    readAt: "2026-10-08T12:00:00.000Z",
    timeZone: "UTC",
    sinceDay: "2026-10-08" as UsageDay,
    untilDay: "2026-10-08" as UsageDay,
    buckets: [
      {
        day: "2026-10-08" as UsageDay,
        hourStart: "2026-10-08T10:00:00.000Z",
        provider: "codex",
        model: "unknown-model",
        totals: {
          uncachedInputTokens: 100,
          cachedInputTokens: 200,
          cacheCreationTokens: 0,
          outputTokens: 50,
          reasoningTokens: 0,
        },
        costUsd: 0,
        cacheSavingsUsd: 0,
        costSource: "unpriced",
        records: 1,
        unpricedRecords: 1,
        sessions: 1,
      },
    ],
    sources: [
      {
        fingerprint: {
          hostId: "test",
          provider: "codex",
          resolvedHomePath: "/test",
          volumeId: "test",
        },
        status: "ok",
        scannedFiles: 1,
        skippedFiles: 0,
        malformedRecords: 0,
        distinctSessions: 1,
        message: null,
      },
    ],
    pricing: { status: "fresh", source: "litellm", fetchedAt: null, knownModels: 0 },
    scanDurationMs: 1,
  };
  readUsageSummary.mockResolvedValue(data);
  appAtomRegistry.set(usageSummaryStateAtom, {
    data,
    loading: false,
    error: null,
    lastFetchedAt: Date.now(),
  });
}
afterEach(() => resetAppAtomRegistryForTests());

it("distinguishes unknown prices from zero cost and retains token details", async () => {
  seed();
  const view = await render(
    <AppAtomRegistryProvider>
      <UsageTab />
    </AppAtomRegistryProvider>,
  );
  try {
    await expect.element(page.getByText("unknown-model", { exact: true })).toBeVisible();
    await page.getByRole("radio", { name: "API cost", exact: true }).click();
    const summary = page.getByRole("region", { name: "Usage overview" });
    await expect.element(summary.getByText("Unavailable", { exact: true })).toBeVisible();
    await expect.element(summary.getByText("1 request", { exact: true })).toBeVisible();
    const summaryElement = summary.element() as HTMLElement;
    summaryElement.style.setProperty("--font-sans", "Arial");
    summaryElement.style.setProperty("--font-display", "Georgia");
    const figure = summaryElement.querySelector(".usage-hero-figure")!;
    await expect.poll(() => figure.textContent).toBe("$0.00");
    expect(getComputedStyle(figure).fontFamily).toBe("Arial");
    await expect
      .element(page.getByRole("button", { name: "Set prices for unknown-model", exact: true }))
      .toBeVisible();
    await expect.element(page.getByText("—", { exact: true })).toBeVisible();
    await expect.element(page.getByText("Uncached input", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: /^Codex \d/ }).click();
    await expect
      .element(page.getByRole("button", { name: /^Codex \d/, pressed: true }))
      .toBeVisible();
    await expect
      .element(page.getByRole("button", { name: "Clear Codex provider filter" }))
      .toBeVisible();
  } finally {
    await view.unmount();
  }
});

it("links the header tabs to their panels and displays used quota in the account card", async () => {
  seed();
  const now = Date.now();
  const checkedAt = new Date(now).toISOString();
  appAtomRegistry.set(serverConfigAtom, {
    environment: {
      environmentId: EnvironmentId.make("local"),
      label: "Local",
      platform: { os: "darwin", arch: "arm64" },
      serverVersion: "2.12.0",
      capabilities: { repositoryIdentity: false, httpUsageLimitSources: true },
    },
    auth: {
      policy: "loopback-browser",
      bootstrapMethods: [],
      sessionMethods: [],
      sessionCookieName: "test-session",
    },
    cwd: "/repo",
    keybindingsConfigPath: "/repo/keybindings.json",
    keybindings: [],
    issues: [],
    availableEditors: [],
    observability: {
      logsDirectoryPath: "/repo/logs",
      localTracingEnabled: false,
      otlpTracesEnabled: false,
      otlpMetricsEnabled: false,
    },
    settings: DEFAULT_SERVER_SETTINGS,
    canManageProviders: true,
    providers: [
      makeTestServerProvider({
        displayName: "Work Codex",
        checkedAt,
        usageLimits: {
          checkedAt,
          windows: [
            {
              id: "session",
              kind: "session",
              label: "Session",
              usedPercent: 80,
              windowDurationMins: 300,
              resetsAt: new Date(now + 60 * 60 * 1000).toISOString(),
            },
          ],
        },
      }),
    ],
  });

  const view = await render(
    <AppAtomRegistryProvider>
      <UsageLimitsPage />
    </AppAtomRegistryProvider>,
  );
  try {
    const tablist = page.getByRole("tablist", { name: "Usage settings section" });
    const usage = tablist.getByRole("tab", { name: "Usage", exact: true });
    const limits = tablist.getByRole("tab", { name: "Limits", exact: true });
    const metric = page.getByRole("radiogroup", { name: "Usage metric" });
    await expect.element(tablist).toHaveAttribute("data-orbit-kind", "spotlight");
    await expect.element(metric).toHaveAttribute("data-orbit-kind", "spotlight");
    const usageStyle = getComputedStyle(usage.element());
    const metricStyle = getComputedStyle(metric.getByRole("radio", { checked: true }).element());
    expect(usageStyle.height).toBe(metricStyle.height);
    expect(usageStyle.fontFamily).toBe(metricStyle.fontFamily);
    expect(usageStyle.color).toBe(metricStyle.color);
    await usage.element().focus();
    await userEvent.keyboard("{ArrowRight}");
    await expect.element(limits).toHaveFocus();
    await expect.element(limits).toHaveAttribute("aria-selected", "true");
    const panel = page.getByRole("tabpanel", { name: "Limits", exact: true });
    expect(limits.element().getAttribute("aria-controls")).toBe(panel.element().id);
    const account = panel.getByRole("group", { name: "Work Codex", exact: true });
    await expect.element(account.getByText("80% used", { exact: true })).toBeVisible();
    const fill = account.element().querySelector<HTMLElement>(".usage-runway-fill");
    expect(fill?.dataset.morphWidth).toBe("80%");
    await expect.element(panel.getByRole("button", { name: "Connect CLIProxyAPI" })).toBeVisible();
    await userEvent.keyboard("{Home}");
    await expect.element(usage).toHaveFocus();
    await expect.element(page.getByRole("tabpanel", { name: "Usage", exact: true })).toBeVisible();
  } finally {
    await view.unmount();
  }
});
it("uses hourly periods, previews a scrubbed hour, and stays within a narrow width", async () => {
  seed();
  appAtomRegistry.set(usageTimeWindowAtom, "24h");
  const view = await render(
    <AppAtomRegistryProvider>
      <div style={{ width: 360 }}>
        <UsageTab />
      </div>
    </AppAtomRegistryProvider>,
  );
  try {
    const strip = page.getByRole("slider", { name: "Hourly token usage across 24 intervals" });
    await expect.element(strip).toBeVisible();
    await strip.element().focus();
    await userEvent.keyboard("{ArrowLeft}");
    await expect.element(strip).toHaveAttribute("aria-valuenow", "23");
    const dashboard = page.getByRole("region", { name: "Usage overview" }).element().parentElement!;
    expect(dashboard.scrollWidth).toBeLessThanOrEqual(360);
  } finally {
    await view.unmount();
  }
});
it("shows refresh failures alongside retained data", async () => {
  seed();
  appAtomRegistry.update(usageSummaryStateAtom, (state) => ({
    ...state,
    error: "Provider offline",
  }));
  const view = await render(
    <AppAtomRegistryProvider>
      <UsageTab />
    </AppAtomRegistryProvider>,
  );
  try {
    await expect.element(page.getByRole("alert")).toHaveTextContent("Provider offline");
    await expect.element(page.getByRole("region", { name: "Usage overview" })).toBeVisible();
  } finally {
    await view.unmount();
  }
});
it("switches the activity chart between bars and remembered lines", async () => {
  seed();
  const view = await render(
    <AppAtomRegistryProvider>
      <UsageTab />
    </AppAtomRegistryProvider>,
  );
  try {
    const plot = page.getByRole("slider");
    await expect.element(plot).toHaveAttribute("data-style", "bars");
    await page.getByRole("radio", { name: "Lines" }).click();
    await expect.element(plot).toHaveAttribute("data-style", "lines");
    expect(localStorage.getItem("tabs:usage-chart-style")).toBe("lines");
  } finally {
    await view.unmount();
    localStorage.removeItem("tabs:usage-chart-style");
  }
});
it("settles bars and lines fully visible under Strict Mode's double mount", async () => {
  seed();
  appAtomRegistry.set(usageTimeWindowAtom, "24h");
  const view = await render(
    <StrictMode>
      <AppAtomRegistryProvider>
        <UsageTab />
      </AppAtomRegistryProvider>
    </StrictMode>,
  );
  try {
    const stack = () =>
      document.querySelector<HTMLElement>(".usage-strip-stack[data-morph-height='100%']");
    await vi.waitFor(() => expect(stack()?.style.height).toBe("100%"));
    await page.getByRole("radio", { name: "Lines" }).click();
    await vi.waitFor(() => {
      const svg = document.querySelector<SVGSVGElement>(".usage-lines svg");
      expect(svg && getComputedStyle(svg).clipPath).toBe("none");
      const curve = document.querySelector<SVGPathElement>(".usage-lines-curve");
      expect(curve?.getAttribute("d")).toBe(curve?.dataset.d);
    });
    await page.getByRole("radio", { name: "API cost", exact: true }).click();
    await vi.waitFor(() => {
      const curve = document.querySelector<SVGPathElement>(".usage-lines-curve");
      expect(curve?.getAttribute("d")).toBe(curve?.dataset.d);
    });
  } finally {
    await view.unmount();
  }
});
