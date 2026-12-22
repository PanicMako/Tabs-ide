import "../../index.css";
import { type ModelSlug } from "@tabs/contracts";
import { DEFAULT_UNIFIED_SETTINGS } from "@tabs/contracts/settings";
import gsap from "gsap";
import { expect, test, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import { restoreThemeSnapshot, snapshotThemeState } from "../../hooks/useTheme";
import { ProviderUsageRing } from "./ProviderUsageRing";
import { applyTestColorScheme, resetTestColorScheme } from "../../test/colorScheme";
import { FusedModelPicker } from "./FusedModelPicker";
import { makeTestServerProvider } from "../../test/serverProviderFixture";

test("routes Copilot Auto to Copilot when the current selection belongs to Claude", async () => {
  const select = vi.fn();
  const screen = await render(
    <FusedModelPicker
      provider="claudeAgent"
      lockedProvider={null}
      model="claude-model"
      providers={[
        makeTestServerProvider({
          instanceId: "claudeAgent",
          models: [
            { slug: "claude-model", name: "Claude model", isCustom: false, capabilities: {} },
          ],
        }),
        makeTestServerProvider({
          instanceId: "copilot",
          models: [{ slug: "auto", name: "Auto", isCustom: false, capabilities: {} }],
        }),
      ]}
      prompt=""
      onPromptChange={vi.fn()}
      onProviderModelChange={select}
      onModelOptionsChange={vi.fn()}
    />,
  );
  await page.getByRole("button", { name: "Claude model" }).click();
  await page.getByRole("button", { name: "GitHub Copilot", exact: true }).click();
  await page.getByText("Auto", { exact: true }).click();
  expect(select).toHaveBeenCalledWith("copilot", "auto", undefined);
  await screen.unmount();
});

const mockedSettings = vi.hoisted(() => ({
  value: null as unknown,
  environmentId: undefined as string | undefined,
  savePreferences: vi.fn(),
}));
vi.mock("../../hooks/useEnvironmentModelPreferences", () => ({
  useEnvironmentModelPreferences: (environmentId?: string) =>
    environmentId === mockedSettings.environmentId
      ? (mockedSettings.value ?? DEFAULT_UNIFIED_SETTINGS)
      : DEFAULT_UNIFIED_SETTINGS,
  useUpdateEnvironmentModelPreferences: (environmentId?: string) => (update: unknown) =>
    mockedSettings.savePreferences(environmentId, update),
}));
vi.mock("../../hooks/useSettings", () => ({
  useSettings: () => mockedSettings.value ?? DEFAULT_UNIFIED_SETTINGS,
  useUpdateSettings: () => ({ updateSettings: vi.fn() }),
}));

test("searches the current machine by account and slug, deduplicates and respects visibility", async () => {
  const onSelect = vi.fn();
  const onToggleModel = vi.fn();
  const shared = {
    slug: "local:org/model",
    name: "Caf\u00e9 Pro",
    capabilities: null,
    isCustom: false,
  };
  const alternate = { ...shared, slug: "local:org/other", name: "Caf\u00e9 Small" };
  const providers = [
    makeTestServerProvider({ models: [shared, shared] }),
    makeTestServerProvider({
      instanceId: "codex_work",
      driver: "codex",
      displayName: "Studio",
      models: [shared, alternate],
    }),
    makeTestServerProvider({
      instanceId: "codex_empty",
      driver: "codex",
      displayName: "Blocked",
      auth: { status: "unauthenticated" },
      models: [shared],
    }),
  ];
  mockedSettings.value = {
    ...DEFAULT_UNIFIED_SETTINGS,
    providerModelPreferences: {
      codex: { hiddenModels: [shared.slug], modelOrder: [] },
      codex_work: { hiddenModels: [shared.slug], modelOrder: [] },
    },
    pinnedModels: [
      { provider: "codex_work", model: shared.slug },
      { provider: "codex_empty", model: shared.slug },
    ],
  };
  const view = await render(
    <FusedModelPicker
      provider="codex"
      lockedProvider={null}
      model={shared.slug}
      providers={providers}
      prompt=""
      onPromptChange={vi.fn()}
      onProviderModelChange={onSelect}
      onToggleModel={onToggleModel}
      onModelOptionsChange={vi.fn()}
    />,
  );
  try {
    await page.getByRole("button", { name: /Café Pro/ }).click();
    const pinned = page.getByRole("button", { name: "Pinned Models" });
    await pinned.click();
    await expect.element(page.getByText("No Pinned Models Yet")).toBeVisible();
    await userEvent.keyboard("local:org/model");
    const input = page.getByRole("textbox", { name: "Search models" });
    await expect.element(input).toHaveValue("local:org/model");
    await expect
      .element(page.getByRole("menuitemcheckbox", { name: /Café Pro.*Codex 1/ }))
      .toBeVisible();
    expect(document.querySelectorAll("[data-picker-result]")).toHaveLength(1);
    await input.fill("studio Cafe\u0301");
    await expect
      .element(page.getByRole("menuitemcheckbox", { name: /Café Small.*Studio 2/ }))
      .toBeVisible();
    await userEvent.keyboard("{Shift>}{Enter}{/Shift}");
    expect(onToggleModel).toHaveBeenCalledExactlyOnceWith("codex_work", alternate.slug);
    expect(onSelect).not.toHaveBeenCalled();
    await userEvent.keyboard("{ArrowDown}{Enter}");
    expect(onSelect).toHaveBeenCalledExactlyOnceWith("codex_work", alternate.slug, undefined);
  } finally {
    await view.unmount();
    mockedSettings.value = null;
  }
});

test("moves focus across accounts, search and results and jumps by visible order", async () => {
  const onSelect = vi.fn();
  const model = { slug: "base", name: "Base", capabilities: null, isCustom: false };
  const providers = [
    makeTestServerProvider({ models: [model] }),
    makeTestServerProvider({ instanceId: "claudeAgent", installed: false, models: [model] }),
    makeTestServerProvider({
      instanceId: "codex_work",
      driver: "codex",
      displayName: "Studio",
      models: [
        { ...model, subProvider: "First" },
        { ...model, slug: "b", name: "Beta", subProvider: "Second" },
        { ...model, slug: "c", name: "Gamma", subProvider: "First" },
      ],
    }),
  ];
  const view = await render(
    <FusedModelPicker
      provider="codex"
      lockedProvider={null}
      model="base"
      providers={providers}
      prompt=""
      onPromptChange={vi.fn()}
      onProviderModelChange={onSelect}
      onModelOptionsChange={vi.fn()}
    />,
  );
  try {
    await page.getByRole("button", { name: /Base/ }).click();
    await userEvent.keyboard("{ArrowRight}");
    const input = page.getByRole("textbox", { name: "Search models" });
    await expect.element(input).toHaveFocus();
    await userEvent.keyboard("{ArrowLeft}");
    await expect.element(page.getByRole("button", { name: "Codex 1", exact: true })).toHaveFocus();
    await userEvent.keyboard("{ArrowDown}");
    const studio = page.getByRole("button", { name: "Studio 2", exact: true });
    await expect.element(studio).toHaveFocus();
    await userEvent.keyboard("{Enter}{ArrowRight}{Shift>}{Tab}{/Shift}");
    await expect.element(studio).toHaveFocus();
    await userEvent.keyboard("{ArrowRight}beta{ArrowLeft}");
    await expect.element(input).toHaveFocus();
    expect((input.element() as HTMLInputElement).selectionStart).toBe(3);
    const mod = /Mac/i.test(navigator.platform) ? "Meta" : "Control";
    await userEvent.keyboard(`{${mod}>}{Shift>}{ArrowDown}{/Shift}{/${mod}}`);
    await expect.element(page.getByRole("heading", { name: "Codex 1" })).toBeVisible();
    await userEvent.keyboard(`{${mod}>}{Shift>}{ArrowDown}{/Shift}{/${mod}}`);
    await expect.element(studio).toHaveAttribute("aria-pressed", "true");
    await userEvent.keyboard(`{${mod}>}2{/${mod}}`);
    expect(onSelect).toHaveBeenCalledExactlyOnceWith("codex_work", "c", undefined);
  } finally {
    await view.unmount();
  }
});

test("keeps a locked extra account isolated, even with an unavailable current selection", async () => {
  const onSelect = vi.fn();
  const model = { slug: "base", name: "Base", capabilities: null, isCustom: false };
  const locked = "codex_work" as import("../../session-logic").ProviderPickerKind;
  const view = await render(
    <FusedModelPicker
      provider={locked}
      lockedProvider={locked}
      model="retired-id"
      providers={[
        makeTestServerProvider({ models: [model] }),
        makeTestServerProvider({
          instanceId: locked,
          driver: "codex",
          displayName: "Studio",
          availability: "unavailable",
          unavailableReason: "Admin policy",
          models: [model],
        }),
      ]}
      prompt=""
      onPromptChange={vi.fn()}
      onProviderModelChange={onSelect}
      onModelOptionsChange={vi.fn()}
    />,
  );
  try {
    await page.getByRole("button", { name: /retired-id/ }).click();
    await expect.element(page.getByText("Admin policy")).toBeVisible();
    await userEvent.keyboard("base{Enter}");
    await expect.element(page.getByText("No matching models found")).toBeVisible();
    expect(onSelect).not.toHaveBeenCalled();
  } finally {
    await view.unmount();
  }
});

test("returns the Fast Mode pull cord with a spring after activation and a canceled drag", async () => {
  const changeOptions = vi.fn();
  const tween = vi.spyOn(gsap, "to");
  const screen = await render(
    <FusedModelPicker
      provider="claudeAgent"
      lockedProvider={null}
      model="fast-model"
      providers={[
        makeTestServerProvider({
          instanceId: "claudeAgent",
          models: [
            {
              slug: "fast-model",
              name: "Fast model",
              isCustom: false,
              capabilities: {
                optionDescriptors: [
                  { id: "fastMode", label: "Fast mode", type: "boolean", currentValue: false },
                ],
              },
            },
          ],
        }),
      ]}
      prompt=""
      onPromptChange={vi.fn()}
      onProviderModelChange={vi.fn()}
      onModelOptionsChange={changeOptions}
    />,
  );
  try {
    await page.getByRole("button", { name: "Fast model", exact: true }).click();
    const pullCord = page.getByRole("switch", { name: "Fast mode pull cord toggle" }).element();
    pullCord.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(changeOptions).toHaveBeenCalledExactlyOnceWith([{ id: "fastMode", value: true }]);
    expect(tween).toHaveBeenCalledWith(
      expect.any(HTMLElement),
      expect.objectContaining({ y: 0, ease: "elastic.out(1.3, 0.3)" }),
    );

    pullCord.dispatchEvent(new MouseEvent("mousedown", { clientY: 0, bubbles: true }));
    document.dispatchEvent(new MouseEvent("mousemove", { clientY: 7 }));
    document.dispatchEvent(new MouseEvent("mouseup", { clientY: 7 }));
    expect(changeOptions).toHaveBeenCalledTimes(1);
    expect(tween).toHaveBeenCalledWith(
      expect.any(HTMLElement),
      expect.objectContaining({ y: 0, ease: "elastic.out(1.2, 0.3)" }),
    );
  } finally {
    tween.mockRestore();
    await screen.unmount();
  }
});

test("groups native thinking models and dispatches exact IDs without a fabricated option", async () => {
  const select = vi.fn();
  const providers = [
    makeTestServerProvider({
      instanceId: "antigravity",
      models: ["high", "medium", "low"].map((level) => ({
        slug: `gemini-3.8-flash-${level}`,
        name: `Gemini 3.8 Flash (${level[0]!.toUpperCase() + level.slice(1)})`,
        isCustom: false,
        capabilities: {},
      })),
    }),
  ];
  const screen = await render(
    <FusedModelPicker
      provider="antigravity"
      lockedProvider="antigravity"
      model={"gemini-3.8-flash-high" as ModelSlug}
      providers={providers}
      prompt=""
      onPromptChange={vi.fn()}
      onProviderModelChange={select}
      onModelOptionsChange={vi.fn()}
    />,
  );
  await page.getByRole("button", { name: "Gemini 3.8 Flash (High)" }).click();
  const slider = page.getByRole("slider", { name: "Gemini 3.8 Flash thinking level" });
  await expect.element(slider).toBeVisible();
  expect(document.querySelectorAll('[role="slider"]')).toHaveLength(1);
  const keyTests: readonly [string, string][] = [
    ["Home", "low"],
    ["ArrowLeft", "medium"],
    ["End", "high"],
  ];
  for (const [key, level] of keyTests) {
    slider.element().dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
    expect(select).toHaveBeenLastCalledWith("antigravity", `gemini-3.8-flash-${level}`, undefined);
  }
  await screen.unmount();
});

test("shows every server-enabled provider despite different local preference defaults", async () => {
  const enabled = new Set(["codex", "copilot", "grok", "opencode", "antigravity"]);
  const ids = [
    "codex",
    "claudeAgent",
    "cursor",
    "copilot",
    "grok",
    "opencode",
    "kilo",
    "droid",
    "antigravity",
    "openrouter",
  ];
  const providers = ids.map((id) =>
    makeTestServerProvider({
      instanceId: id,
      enabled: enabled.has(id),
      models: [{ slug: `${id}-model`, name: `${id} model`, isCustom: false, capabilities: {} }],
    }),
  );
  const screen = await render(
    <FusedModelPicker
      provider="codex"
      lockedProvider={null}
      model="codex-model"
      providers={providers}
      prompt=""
      onPromptChange={vi.fn()}
      onProviderModelChange={vi.fn()}
      onModelOptionsChange={vi.fn()}
    />,
  );
  await page.getByRole("button", { name: "codex model" }).click();
  for (const name of ["Codex", "GitHub Copilot", "Grok", "OpenCode", "Antigravity"]) {
    await expect.element(page.getByRole("button", { name, exact: true })).toBeVisible();
  }
  await expect
    .element(page.getByRole("button", { name: "Claude", exact: true }))
    .not.toBeInTheDocument();
  await screen.unmount();
});

test("shows all ten providers, permits a live retry after a status error, and labels text-only capability", async () => {
  const ids = [
    "codex",
    "claudeAgent",
    "cursor",
    "copilot",
    "grok",
    "opencode",
    "kilo",
    "droid",
    "antigravity",
    "openrouter",
  ];
  const providers = ids.map((instanceId) =>
    makeTestServerProvider({
      instanceId,
      enabled: true,
      ...(instanceId === "codex"
        ? { status: "error", message: "Timed out while checking Codex app-server provider status." }
        : {}),
      ...(instanceId === "openrouter"
        ? {
            capabilities: {
              modelDiscovery: "runtime",
              agentSessions: "unsupported",
              textGeneration: "supported",
              structuredGeneration: "supported",
              nativeReview: "unsupported",
              login: "supported",
              logout: "supported",
              accountSwitch: "supported",
              installation: "unsupported",
            },
          }
        : {}),
      models: [
        {
          slug: `${instanceId}-model`,
          name: `${instanceId} model`,
          isCustom: false,
          capabilities: {},
        },
      ],
    }),
  );
  const screen = await render(
    <FusedModelPicker
      provider="codex"
      lockedProvider={null}
      model="codex-model"
      providers={providers}
      prompt=""
      onPromptChange={vi.fn()}
      onProviderModelChange={vi.fn()}
      onModelOptionsChange={vi.fn()}
    />,
  );
  await page.getByRole("button", { name: "codex model" }).click();
  for (const name of [
    "Codex",
    "Claude",
    "Cursor",
    "GitHub Copilot",
    "Grok",
    "OpenCode",
    "Kilo",
    "Factory Droid",
    "Antigravity",
    "OpenRouter",
  ]) {
    await expect.element(page.getByRole("button", { name, exact: true })).toBeVisible();
  }
  await expect.element(page.getByRole("button", { name: "Codex", exact: true })).toBeEnabled();
  const textOnly = page.getByRole("button", { name: "OpenRouter", exact: true });
  await expect.element(textOnly).toBeDisabled();
  await expect
    .element(textOnly)
    .toHaveAttribute("aria-description", expect.stringContaining("Text generation only"));
  await expect.element(textOnly).not.toHaveAttribute("title");
  await screen.unmount();
});

function UsagePicker({ resetAt }: { resetAt?: number }) {
  const checkedAt = new Date().toISOString();
  const models = [{ slug: "gpt", name: "Usage model", isCustom: false, capabilities: {} }];
  return (
    <FusedModelPicker
      provider="codex"
      lockedProvider={null}
      model="gpt"
      availableProviders={["codex", "claudeAgent"]}
      providers={[
        makeTestServerProvider({
          models,
          usageLimits: {
            checkedAt,
            windows: [
              {
                id: "primary",
                kind: "session",
                label: "Session",
                windowDurationMins: 300,
                usedPercent: 30,
                resetsAt: new Date(resetAt ?? Date.now() + 8_070_000).toISOString(),
              },
              { id: "secondary", kind: "weekly", label: "Weekly", usedPercent: 88 },
            ],
          },
        }),
        makeTestServerProvider({ instanceId: "claudeAgent", models }),
        makeTestServerProvider({
          instanceId: "work",
          driver: "codex",
          displayName: "Work",
          models,
          usageLimits: {
            checkedAt,
            windows: [{ id: "primary", kind: "monthly", label: "Monthly", usedPercent: 46 }],
          },
        }),
      ]}
      prompt=""
      onPromptChange={vi.fn()}
      onProviderModelChange={vi.fn()}
      onModelOptionsChange={vi.fn()}
    />
  );
}

test("reveals current account limits together without moving the provider buttons", async () => {
  const view = await render(<UsagePicker />);
  try {
    await page.getByRole("button", { name: "Usage model" }).click();
    const codex = page.getByRole("button", { name: "Codex 1", exact: true });
    const work = page.getByRole("button", { name: "Work 2", exact: true });
    const claude = page.getByRole("button", { name: "Claude", exact: true });
    await expect.element(codex).toBeVisible();
    await expect.element(codex).not.toHaveAttribute("title");
    await expect
      .element(codex)
      .toHaveAttribute("aria-description", "Weekly 12% left. 5 hours 70% left, resets in 2h 14m.");
    await expect.element(work).toHaveAttribute("aria-description", "Monthly 54% left.");
    expect(claude.element().querySelector("[data-provider-meter]")).toBeNull();
    const meter = codex.element().querySelector('[data-provider-meter="ring"]')!;
    const other = work.element().querySelector('[data-provider-meter="ring"]')!;
    const buttonSize = () => [codex.element().clientWidth, codex.element().clientHeight];
    const before = buttonSize();
    expect(meter.querySelectorAll("circle")).toHaveLength(2);
    expect(meter.querySelector("[stroke-dasharray]")?.getAttribute("stroke-dasharray")).toBe(
      "12 100",
    );
    expect(other.querySelector("[stroke-dasharray]")?.getAttribute("stroke-dasharray")).toBe(
      "54 100",
    );
    expect(getComputedStyle(meter).opacity).toBe("0");
    await codex.hover();
    await expect.poll(() => getComputedStyle(meter).opacity).toBe("1");
    await expect.poll(() => getComputedStyle(other).opacity).toBe("1");
    expect(buttonSize()).toEqual(before);
    const details = page.getByRole("tooltip");
    await expect
      .element(details)
      .toHaveTextContent(/Codex 1.*Remaining.*Weekly.*12%.*5 hours.*70%.*resets in 2h 14m/i);
    const popup = details.element();
    const values = popup.querySelector("[data-usage-tone]")!.getBoundingClientRect();
    const frame = popup.getBoundingClientRect();
    expect(values.right).toBeLessThan(frame.right);
    expect(values.left).toBeGreaterThan(frame.left);
    expect(frame.right).toBeLessThanOrEqual(window.innerWidth);
    await work.hover();
    await expect.element(details).toHaveTextContent(/Work 2.*Monthly.*54%/);
    await expect.element(details).not.toHaveTextContent("Weekly");
    await page.getByRole("button", { name: "Usage model" }).hover();
    await expect.poll(() => getComputedStyle(meter).opacity).toBe("0");
  } finally {
    await view.unmount();
  }
});

test("previews a newly added account with its accent and closes before setup", async () => {
  const add = vi.fn();
  const choose = vi.fn();
  const models = [{ slug: "local", name: "Local", isCustom: false, capabilities: null }];
  const view = await render(
    <FusedModelPicker
      provider="codex"
      lockedProvider={null}
      model="local"
      providers={[
        makeTestServerProvider({ models }),
        makeTestServerProvider({
          instanceId: "team",
          driver: "codex",
          displayName: "Studio",
          accentColor: "#8465d6",
          models,
        }),
      ]}
      browseAccount={"team" as import("../../session-logic").ProviderPickerKind}
      onAddProvider={add}
      prompt=""
      onPromptChange={vi.fn()}
      onProviderModelChange={choose}
      onModelOptionsChange={vi.fn()}
    />,
  );
  try {
    await page.getByRole("button", { name: /Local/ }).click();
    await expect.element(page.getByRole("heading", { name: "Studio 2" })).toBeVisible();
    const item = page.getByRole("button", { name: "Studio 2", exact: true });
    expect(
      getComputedStyle(item.element().querySelector("[data-account-accent]")!).backgroundColor,
    ).toBe("rgb(132, 101, 214)");
    const action = page.getByRole("button", { name: "Add provider" });
    await action.click();
    expect(add).toHaveBeenCalledOnce();
    expect(choose).not.toHaveBeenCalled();
    await expect.element(action).not.toBeInTheDocument();
  } finally {
    await view.unmount();
  }
});

test("keeps a long, right-to-left default account name within the heading", async () => {
  const displayName = "فريق العمل " + "Studio ".repeat(24).trim();
  const view = await render(
    <FusedModelPicker
      provider="codex"
      lockedProvider={null}
      model="local"
      providers={[
        makeTestServerProvider({
          displayName,
          models: [{ slug: "local", name: "Local", isCustom: false, capabilities: {} }],
        }),
      ]}
      prompt=""
      onPromptChange={vi.fn()}
      onProviderModelChange={vi.fn()}
      onModelOptionsChange={vi.fn()}
    />,
  );
  try {
    await page.getByRole("button", { name: "Local", exact: true }).click();
    const heading = page.getByRole("heading", { name: displayName, exact: true });
    await expect.element(heading).toBeVisible();
    const el = heading.element();
    expect(getComputedStyle(el).direction).toBe("rtl");
    expect(el.scrollWidth).toBeGreaterThan(el.clientWidth);
    expect(getComputedStyle(el).textOverflow).toBe("ellipsis");
    await expect.element(page.getByRole("button", { name: "Search", exact: true })).toBeVisible();
  } finally {
    await view.unmount();
  }
});

test("shows a capitalized provider heading with an unboxed logo and quiet model-default metadata", async () => {
  const themeSnapshot = snapshotThemeState();
  const storedTheme = localStorage.getItem("tabs:theme");
  localStorage.setItem("tabs:theme", "tabs-monotone-light");
  restoreThemeSnapshot({ ...themeSnapshot, theme: "tabs-monotone-light" });
  const screen = await render(
    <FusedModelPicker
      provider="openrouter"
      lockedProvider="openrouter"
      model="example/default"
      providers={[
        makeTestServerProvider({
          instanceId: "openrouter",
          models: [
            { slug: "example/default", name: "Example default", isCustom: false, capabilities: {} },
          ],
        }),
      ]}
      prompt=""
      onPromptChange={vi.fn()}
      onProviderModelChange={vi.fn()}
      onModelOptionsChange={vi.fn()}
    />,
  );
  try {
    await page.getByRole("button", { name: "Example default", exact: true }).click();
    const heading = page.getByRole("heading", { name: "OpenRouter", exact: true });
    await expect.element(heading).toBeVisible();
    const headingElement = heading.element() as HTMLElement;
    expect(headingElement.previousElementSibling?.tagName.toLowerCase()).toBe("svg");
    headingElement.style.setProperty("--font-section", "serif");
    headingElement.style.setProperty("--font-section-style", "normal");
    expect(getComputedStyle(headingElement).fontFamily).toBe("serif");
    expect(getComputedStyle(headingElement).fontStyle).toBe("normal");
    const status = page.getByText("Model default", { exact: true });
    await expect.element(status).toBeVisible();
    expect(status.element().querySelector("svg")).toBeNull();
    expect(status.element().children).toHaveLength(0);
    expect(getComputedStyle(status.element()).borderTopWidth).toBe("0px");
    expect(getComputedStyle(document.querySelector('span[title="Example default"]')!).color).toBe(
      "rgb(36, 36, 36)",
    );
  } finally {
    await screen.unmount();
    if (storedTheme === null) localStorage.removeItem("tabs:theme");
    else localStorage.setItem("tabs:theme", storedTheme);
    restoreThemeSnapshot(themeSnapshot);
  }
});

test("keeps the provider heading inside a short viewport with a long provider rail", async () => {
  await page.viewport(1280, 720);
  const providerIds = [
    "codex",
    "claudeAgent",
    "cursor",
    "copilot",
    "grok",
    "opencode",
    "kilo",
    "droid",
    "antigravity",
    "openrouter",
  ];
  const screen = await render(
    <div style={{ position: "fixed", left: 100, bottom: 180 }}>
      <FusedModelPicker
        provider="openrouter"
        lockedProvider={null}
        model="example/viewport"
        providers={providerIds.map((instanceId) =>
          makeTestServerProvider({
            instanceId,
            models: [
              {
                slug: "example/viewport",
                name: "Viewport model",
                isCustom: false,
                capabilities: {},
              },
            ],
          }),
        )}
        prompt=""
        onPromptChange={vi.fn()}
        onProviderModelChange={vi.fn()}
        onModelOptionsChange={vi.fn()}
      />
    </div>,
  );
  try {
    await page.getByRole("button", { name: "Viewport model", exact: true }).click();
    const heading = page.getByRole("heading", { name: "OpenRouter", exact: true });
    await expect.element(heading).toBeVisible();
    await expect
      .poll(() => document.querySelector("[data-fused-picker-panel]")!.getBoundingClientRect().top)
      .toBeGreaterThanOrEqual(0);
    expect(heading.element().getBoundingClientRect().top).toBeGreaterThanOrEqual(0);
    expect(
      document.querySelector("[data-fused-picker-panel]")!.getBoundingClientRect().bottom,
    ).toBeLessThanOrEqual(720);
  } finally {
    await screen.unmount();
  }
});

test("uses the available model-list height beside a long provider rail", async () => {
  await page.viewport(1280, 1100);
  const ids = [
    "codex",
    "claudeAgent",
    "cursor",
    "copilot",
    "grok",
    "opencode",
    "kilo",
    "droid",
    "antigravity",
    "openrouter",
  ];
  const screen = await render(
    <div style={{ position: "fixed", left: 100, bottom: 30 }}>
      <FusedModelPicker
        provider="openrouter"
        lockedProvider={null}
        model="example/0"
        providers={ids.map((instanceId) =>
          makeTestServerProvider({
            instanceId,
            models: Array.from({ length: 40 }, (_, index) => ({
              slug: `example/${index}`,
              name: `Height model ${index}`,
              isCustom: false,
              capabilities: {},
            })),
          }),
        )}
        prompt=""
        onPromptChange={vi.fn()}
        onProviderModelChange={vi.fn()}
        onModelOptionsChange={vi.fn()}
      />
    </div>,
  );
  try {
    await page.getByRole("button", { name: "Height model 0", exact: true }).click();
    await expect
      .poll(() => document.querySelector<HTMLElement>("[data-fused-model-list]")?.clientHeight ?? 0)
      .toBeGreaterThan(380);
    const showMore = page.getByRole("button", { name: /Show \d+ more/i });
    if (await showMore.query()) {
      await showMore.click();
    }
    const panel = document.querySelector<HTMLElement>("[data-fused-picker-panel]")!;
    expect(panel.getBoundingClientRect().height).toBeLessThanOrEqual(560);
    const list = panel.querySelector<HTMLElement>("[data-fused-model-list]")!;
    expect(list.scrollHeight).toBeGreaterThan(list.clientHeight);
    list.scrollTop = list.scrollHeight;
    expect(list.scrollTop).toBeGreaterThan(0);
    await expect.element(page.getByText("Height model 39", { exact: true })).toBeVisible();
    await page.screenshot({ path: "__screenshots__/model-picker/capped-list.png" });
    expect(panel.getBoundingClientRect().bottom).toBeLessThanOrEqual(1100);
    await page.viewport(1280, 640);
    await expect.poll(() => panel.getBoundingClientRect().top).toBeGreaterThanOrEqual(0);
    await expect.poll(() => panel.getBoundingClientRect().bottom).toBeLessThanOrEqual(640);
  } finally {
    await screen.unmount();
  }
});

test("lists a provider's favorites first only when its Favorites first switch is on", async () => {
  const environmentId = "remote-environment";
  mockedSettings.environmentId = environmentId;
  const providers = [
    makeTestServerProvider({
      instanceId: "codex",
      models: ["Alpha", "Bravo", "Charlie", "Delta", "Echo", "Foxtrot", "Golf", "Hotel"].map(
        (name) => ({ slug: name.toLowerCase(), name, isCustom: false, capabilities: {} }),
      ),
    }),
  ];
  const renderPicker = () =>
    render(
      <FusedModelPicker
        environmentId={environmentId}
        provider="codex"
        lockedProvider="codex"
        model={"alpha" as ModelSlug}
        providers={providers}
        prompt=""
        onPromptChange={vi.fn()}
        onProviderModelChange={vi.fn()}
        onModelOptionsChange={vi.fn()}
      />,
    );
  const withPrefs = (prefs: Record<string, unknown>) => ({
    ...DEFAULT_UNIFIED_SETTINGS,
    providerModelPreferences: { codex: { hiddenModels: [], modelOrder: [], ...prefs } },
  });

  // Favorites saved, switch off (the default): the picker is unchanged and offers no stars.
  mockedSettings.value = withPrefs({ favoriteModels: ["foxtrot", "charlie"] });
  let screen = await renderPicker();
  try {
    await page.getByRole("button", { name: "Alpha" }).click();
    await expect
      .element(page.getByRole("button", { name: "Add Bravo to favorites" }))
      .not.toBeInTheDocument();
  } finally {
    await screen.unmount();
  }

  mockedSettings.value = withPrefs({
    favoritesFirst: true,
    favoriteModels: ["foxtrot", "charlie"],
  });
  screen = await renderPicker();
  try {
    await page.getByRole("button", { name: "Alpha" }).click();
    const list = () => document.querySelector<HTMLElement>("[data-fused-model-list]")!;
    const order = (names: string[]) =>
      names
        .map((name) => ({ name, at: list().textContent!.indexOf(name) }))
        .filter((entry) => entry.at >= 0)
        .sort((a, b) => a.at - b.at)
        .map((entry) => entry.name);
    // Favorites in provider order, then the selected model; the rest are folded.
    await expect
      .poll(() => order(["Alpha", "Charlie", "Foxtrot", "Bravo"]))
      .toEqual(["Charlie", "Foxtrot", "Alpha"]);
    await expect
      .element(page.getByRole("button", { name: "Remove Charlie from favorites" }))
      .toHaveAttribute("aria-pressed", "true");
    await page.getByRole("button", { name: "Remove Charlie from favorites" }).click();
    expect(mockedSettings.savePreferences).toHaveBeenCalledWith(
      environmentId,
      expect.any(Function),
    );
    await page.getByRole("button", { name: "Show 5 more models" }).click();
    await expect
      .poll(() => order(["Alpha", "Bravo", "Charlie", "Foxtrot"]))
      .toEqual(["Charlie", "Foxtrot", "Alpha", "Bravo"]);
    await page.getByRole("button", { name: "Show favorites only" }).click();
    await expect.poll(() => order(["Bravo"])).toEqual([]);
  } finally {
    await screen.unmount();
    mockedSettings.value = null;
    mockedSettings.environmentId = undefined;
    mockedSettings.savePreferences.mockClear();
  }
});

test("shows Antigravity's thought_level as inline dots on Gemini 3.8 Flash only", async () => {
  const onOptions = vi.fn();
  const none = { slug: "", name: "", isCustom: false, capabilities: {} } as const;
  const providers = [
    makeTestServerProvider({
      instanceId: "antigravity",
      models: [
        { ...none, slug: "claude-opus-4-6-thinking", name: "Claude Opus 4.6 (Thinking)" },
        { ...none, slug: "claude-sonnet-4-6", name: "Claude Sonnet 4.6 (Thinking)" },
        { ...none, slug: "gpt-oss-120b-medium", name: "GPT-OSS 120B (Medium)" },
        {
          ...none,
          slug: "gemini-3.8-flash",
          name: "Gemini 3.8 Flash",
          capabilities: {
            optionDescriptors: [
              {
                id: "thought_level",
                label: "Thinking Level",
                type: "select",
                role: "reasoning",
                currentValue: "high",
                options: [
                  { id: "low", label: "Low" },
                  { id: "medium", label: "Medium" },
                  { id: "high", label: "High" },
                ],
              },
            ],
          },
        },
      ],
    }),
  ];
  const screen = await render(
    <FusedModelPicker
      provider="antigravity"
      lockedProvider="antigravity"
      model={"gemini-3.8-flash" as ModelSlug}
      providers={providers}
      prompt=""
      onPromptChange={vi.fn()}
      onProviderModelChange={vi.fn()}
      onModelOptionsChange={onOptions}
    />,
  );
  await page.getByRole("button", { name: "Gemini 3.8 Flash" }).click();
  const slider = page.getByRole("slider", { name: "Gemini 3.8 Flash thinking level" });
  await expect.element(slider).toBeVisible();
  // One dots control, on the Gemini row only, and no separate right-column control.
  expect(document.querySelectorAll('[role="slider"]')).toHaveLength(1);
  expect(document.body.textContent).not.toContain("Thinking Level");
  slider.element().dispatchEvent(new KeyboardEvent("keydown", { key: "Home", bubbles: true }));
  expect(onOptions).toHaveBeenLastCalledWith([{ id: "thought_level", value: "low" }]);
  await page.screenshot({
    path: "/private/tmp/claude-501/-Users-rushil-dev--claude-spares-spare-klKeXi/502dcd60-00d5-40af-bc34-d75f2ff8878d/scratchpad/antigravity-dots.png",
  });
  await screen.unmount();
});

test("shows Gemini 3.8 Flash's seeded level dots while another model is selected", async () => {
  const onOptions = vi.fn();
  const none = { slug: "", name: "", isCustom: false, capabilities: {} } as const;
  const providers = [
    makeTestServerProvider({
      instanceId: "antigravity",
      models: [
        { ...none, slug: "claude-opus-4-6-thinking", name: "Claude Opus 4.6 (Thinking)" },
        { ...none, slug: "claude-sonnet-4-6", name: "Claude Sonnet 4.6 (Thinking)" },
        { ...none, slug: "gpt-oss-120b-medium", name: "GPT-OSS 120B (Medium)" },
        {
          ...none,
          slug: "gemini-3.8-flash",
          name: "Gemini 3.8 Flash",
          capabilities: {
            optionDescriptors: [
              {
                id: "thought_level",
                label: "Thinking Level",
                type: "select",
                role: "reasoning",
                currentValue: "high",
                options: [
                  { id: "low", label: "Low" },
                  { id: "medium", label: "Medium" },
                  { id: "high", label: "High" },
                ],
              },
            ],
          },
        },
      ],
    }),
  ];
  const screen = await render(
    <FusedModelPicker
      provider="antigravity"
      lockedProvider="antigravity"
      model={"claude-sonnet-4-6" as ModelSlug}
      providers={providers}
      prompt=""
      onPromptChange={vi.fn()}
      onProviderModelChange={vi.fn()}
      onModelOptionsChange={onOptions}
    />,
  );
  await page.getByRole("button", { name: "Claude Sonnet 4.6 (Thinking)" }).click();
  const slider = page.getByRole("slider", { name: "Gemini 3.8 Flash thinking level" });
  await expect.element(slider).toBeVisible();
  // One dots control, on the Gemini row only, and no separate right-column control.
  expect(document.querySelectorAll('[role="slider"]')).toHaveLength(1);
  expect(document.body.textContent).not.toContain("Thinking Level");
  await page.screenshot({
    path: "/private/tmp/claude-501/-Users-rushil-dev--claude-spares-spare-klKeXi/502dcd60-00d5-40af-bc34-d75f2ff8878d/scratchpad/antigravity-dots-unselected.png",
  });
  await screen.unmount();
});

test("Antigravity shows level dots only for models that report thought_level", async () => {
  const thoughtLevel = {
    id: "thought_level",
    label: "Thinking Level",
    type: "select" as const,
    role: "reasoning" as const,
    currentValue: "high",
    options: [
      { id: "low", label: "Low" },
      { id: "medium", label: "Medium" },
      { id: "high", label: "High", isDefault: true },
    ],
  };
  const model = (slug: string, name: string, optionDescriptors: object[] = []) => ({
    slug,
    name,
    isCustom: false,
    capabilities: { optionDescriptors },
  });
  const screen = await render(
    <FusedModelPicker
      provider="antigravity"
      lockedProvider="antigravity"
      model={"gemini-3.8-flash" as ModelSlug}
      providers={[
        makeTestServerProvider({
          instanceId: "antigravity",
          models: [
            model("gemini-3.8-flash", "Gemini 3.8 Flash", [thoughtLevel]),
            model("claude-sonnet-4-6", "Claude Sonnet 4.6 (Thinking)"),
            model("claude-opus-4-6-thinking", "Claude Opus 4.6 (Thinking)"),
            model("gpt-oss-120b-medium", "GPT-OSS 120B (Medium)"),
          ] as never,
        }),
      ]}
      prompt=""
      onPromptChange={vi.fn()}
      onProviderModelChange={vi.fn()}
      onModelOptionsChange={vi.fn()}
    />,
  );
  await page.getByRole("button", { name: "Gemini 3.8 Flash" }).click();
  await expect
    .element(page.getByRole("slider", { name: "Gemini 3.8 Flash thinking level" }))
    .toBeVisible();
  // One slider for Gemini; Claude and GPT-OSS get the plain "no levels" row, not a second control.
  expect(document.querySelectorAll('[role="slider"]')).toHaveLength(1);
  expect(document.querySelectorAll('[data-model-reasoning-status="true"]')).toHaveLength(3);
  expect(document.body.textContent).not.toContain("Thinking Level");
  expect(document.body.textContent).not.toContain("Built-in thinking");
  await screen.unmount();
});

test("a role-less thought_level from an older snapshot still gets the inline dots", async () => {
  const thoughtLevel = {
    id: "thought_level",
    label: "Thinking Level",
    type: "select" as const,
    currentValue: "high",
    options: [
      { id: "low", label: "Low" },
      { id: "medium", label: "Medium" },
      { id: "high", label: "High", isDefault: true },
    ],
  };
  const model = (slug: string, name: string, optionDescriptors: object[] = []) => ({
    slug,
    name,
    isCustom: false,
    capabilities: { optionDescriptors },
  });
  const screen = await render(
    <FusedModelPicker
      provider="antigravity"
      lockedProvider={null}
      modelOptions={[{ id: "thought_level", value: "medium" }] as never}
      model={"gemini-3.8-flash" as ModelSlug}
      providers={[
        makeTestServerProvider({
          instanceId: "codex",
          models: [
            { slug: "gpt-5.6-luna", name: "GPT-5.6-Luna", isCustom: false, capabilities: {} },
          ] as never,
        }),
        makeTestServerProvider({
          instanceId: "antigravity",
          models: [
            model("gemini-3.8-flash", "Gemini 3.8 Flash", [thoughtLevel]),
            model("claude-sonnet-4-6", "Claude Sonnet 4.6 (Thinking)"),
            model("claude-opus-4-6-thinking", "Claude Opus 4.6 (Thinking)"),
            model("gpt-oss-120b-medium", "GPT-OSS 120B (Medium)"),
          ] as never,
        }),
      ]}
      prompt=""
      onPromptChange={vi.fn()}
      onProviderModelChange={vi.fn()}
      onModelOptionsChange={vi.fn()}
    />,
  );
  await page.getByRole("button", { name: "Gemini 3.8 Flash" }).click();
  await expect
    .element(page.getByRole("slider", { name: "Gemini 3.8 Flash thinking level" }))
    .toBeVisible();
  // One slider for Gemini; Claude and GPT-OSS get the plain "no levels" row, not a second control.
  expect(document.querySelectorAll('[role="slider"]')).toHaveLength(1);
  expect(document.querySelectorAll('[data-model-reasoning-status="true"]')).toHaveLength(3);
  expect(document.body.textContent).not.toContain("Thinking Level");
  expect(document.body.textContent).not.toContain("Built-in thinking");
  await screen.unmount();
});

test("shows limits with keyboard focus, including a monthly-only account", async () => {
  applyTestColorScheme("dark");
  const view = await render(<UsagePicker />);
  try {
    await page.getByRole("button", { name: "Usage model" }).click();
    const work = page.getByRole("button", { name: "Work 2", exact: true });
    await expect.element(work).toBeVisible();
    // The menu opens on Pinned models, followed by Codex, Claude and Work.
    await userEvent.keyboard("{Tab}{Tab}{Tab}");
    await expect.element(work).toHaveFocus();
    const meter = work.element().querySelector("[data-provider-meter]")!;
    await expect.poll(() => getComputedStyle(meter).opacity).toBe("1");
    await expect.element(page.getByRole("tooltip")).toHaveTextContent(/Work 2.*Monthly.*54%/);
    await userEvent.keyboard("{Escape}");
    await expect.poll(() => document.querySelector(".provider-usage-details")).toBeNull();
  } finally {
    await view.unmount();
    resetTestColorScheme();
  }
});

test("paints exactly one ring for the limiting window and no arc at zero", async () => {
  const view = await render(<ProviderUsageRing usage={{ remaining: 0, tone: "danger" }} />);
  try {
    const circles = () => document.querySelectorAll('[data-provider-meter="ring"] circle');
    expect(circles()).toHaveLength(1);
    await view.rerender(<ProviderUsageRing usage={{ remaining: 1, tone: "danger" }} />);
    expect(circles()).toHaveLength(2);
    expect(circles()[1]?.getAttribute("stroke-dasharray")).toBe("1 100");
    await view.rerender(<ProviderUsageRing usage={{ remaining: 100, tone: "healthy" }} />);
    expect(circles()[1]?.getAttribute("stroke-dasharray")).toBe("100 100");
  } finally {
    await view.unmount();
  }
});

test("drops an expired window while the provider menu remains open", async () => {
  const view = await render(<UsagePicker />);
  try {
    await page.getByRole("button", { name: "Usage model" }).click();
    const codex = page.getByRole("button", { name: "Codex 1", exact: true });
    await expect.element(codex).toBeVisible();
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    try {
      await view.rerender(<UsagePicker resetAt={Date.now() + 20_000} />);
      expect(codex.element().getAttribute("aria-description")).toContain("5 hours");
      await vi.advanceTimersByTimeAsync(20_000);
    } finally {
      vi.useRealTimers();
    }
    await expect.element(codex).toHaveAttribute("aria-description", "Weekly 12% left.");
  } finally {
    await view.unmount();
  }
});
