import "../../index.css";

import type { ModelSlug, ServerProvider } from "@tabs/contracts";
import { createModelCapabilities } from "@tabs/shared/model";
import { page, userEvent } from "vitest/browser";
import { describe, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";

import { makeTestServerProvider } from "../../test/serverProviderFixture";
import { CompactModelPicker } from "./CompactModelPicker";

const effort = (defaultId: string) =>
  createModelCapabilities({
    optionDescriptors: [
      {
        id: "effort",
        label: "Thinking",
        type: "select",
        options: [
          { id: "low", label: "Low", ...(defaultId === "low" ? { isDefault: true } : {}) },
          { id: "medium", label: "Medium", ...(defaultId === "medium" ? { isDefault: true } : {}) },
          { id: "high", label: "High", ...(defaultId === "high" ? { isDefault: true } : {}) },
        ],
        promptInjectedValues: [],
      },
    ],
  });

const PROVIDERS: ReadonlyArray<ServerProvider> = [
  makeTestServerProvider({
    instanceId: "claudeAgent",
    version: "0.1.0",
    checkedAt: "2026-01-01T00:00:00.000Z",
    models: [
      {
        slug: "claude-opus-4-6",
        name: "Claude Opus 4.6",
        isCustom: false,
        capabilities: effort("high"),
      },
      {
        slug: "claude-haiku-4-5",
        name: "Claude Haiku 4.5",
        isCustom: false,
        capabilities: createModelCapabilities({ optionDescriptors: [] }),
      },
    ],
  }),
];
const OPTIONS = {
  claudeAgent: [
    { slug: "claude-opus-4-6", name: "Claude Opus 4.6" },
    { slug: "claude-haiku-4-5", name: "Claude Haiku 4.5" },
  ],
};

function mount(onModel = vi.fn(), onOptions = vi.fn()) {
  return render(
    <CompactModelPicker
      provider="claudeAgent"
      model={"claude-opus-4-6" as ModelSlug}
      lockedProvider="claudeAgent"
      providers={PROVIDERS}
      modelOptionsByProvider={OPTIONS}
      onProviderModelChange={onModel}
      onModelOptionsChange={onOptions}
    />,
  );
}

describe("CompactModelPicker", () => {
  it("opens setup from the end of the account rail without selecting a model", async () => {
    const add = vi.fn();
    const choose = vi.fn();
    await render(
      <CompactModelPicker
        provider="claudeAgent"
        model="claude-opus-4-6"
        lockedProvider={null}
        providers={PROVIDERS}
        modelOptionsByProvider={OPTIONS}
        onProviderModelChange={choose}
        onAddProvider={add}
      />,
    );
    await page.getByRole("button", { name: /Claude Opus/ }).click();
    await userEvent.keyboard("{Shift>}{Tab}{/Shift}{End}");
    const action = page.getByRole("button", { name: "Add provider" });
    await expect.element(action).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    expect(add).toHaveBeenCalledOnce();
    expect(choose).not.toHaveBeenCalled();
    await expect.element(action).not.toBeInTheDocument();
  });

  it("finds the only account by its saved name and keeps the full label accessible", async () => {
    await render(
      <CompactModelPicker
        provider="claudeAgent"
        model="claude-opus-4-6"
        lockedProvider={null}
        providers={[{ ...PROVIDERS[0]!, displayName: "Personal" }]}
        modelOptionsByProvider={OPTIONS}
        onProviderModelChange={vi.fn()}
      />,
    );
    await page.getByRole("button", { name: /Claude Opus/ }).click();
    await page.getByRole("textbox", { name: "Search models" }).fill("personal haiku");
    await expect.element(page.getByRole("option", { name: /Haiku.*Personal/ })).toBeVisible();
  });

  it("moves between search, the account rail and model rows without committing a composition", async () => {
    const choose = vi.fn();
    const extra = makeTestServerProvider({
      instanceId: "team",
      driver: "claudeAgent",
      displayName: "Studio",
      models: PROVIDERS[0]!.models,
    });
    await render(
      <CompactModelPicker
        provider="claudeAgent"
        model="claude-opus-4-6"
        lockedProvider={null}
        providers={[...PROVIDERS, extra]}
        modelOptionsByProvider={{ ...OPTIONS, [extra.instanceId]: OPTIONS.claudeAgent }}
        onProviderModelChange={choose}
      />,
    );
    await page.getByRole("button", { name: /Claude Opus/ }).click();
    const input = page.getByRole("textbox", { name: "Search models" });
    await expect.element(input).toHaveFocus();
    await userEvent.keyboard("{Shift>}{Tab}{/Shift}{ArrowRight}");
    const studio = page.getByRole("tab", { name: "Studio 2" });
    await expect.element(studio).toHaveFocus();
    await userEvent.keyboard("{Enter}{ArrowDown}");
    await expect.element(input).toHaveFocus();
    await expect.element(studio).toHaveAttribute("aria-selected", "true");
    await input.fill("studio haiku");
    input.element().dispatchEvent(
      new KeyboardEvent("keydown", {
        bubbles: true,
        cancelable: true,
        key: "Enter",
        isComposing: true,
      }),
    );
    expect(choose).not.toHaveBeenCalled();
    await userEvent.keyboard("{ArrowDown}");
    await expect.element(page.getByRole("option", { name: /Haiku.*Studio 2/ })).toHaveFocus();
    await userEvent.keyboard("{ArrowUp}");
    await expect.element(input).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    expect(choose).toHaveBeenCalledExactlyOnceWith("team", "claude-haiku-4-5");
  });

  it("extends a new draft from search without replacing the active account", async () => {
    const onToggleModel = vi.fn();
    const onModel = vi.fn();
    await render(
      <CompactModelPicker
        provider="claudeAgent"
        model="claude-opus-4-6"
        lockedProvider={null}
        providers={PROVIDERS}
        modelOptionsByProvider={OPTIONS}
        onProviderModelChange={onModel}
        onToggleModel={onToggleModel}
      />,
    );
    await page.getByRole("button", { name: /Claude Opus 4.6/ }).click();
    await page.getByRole("textbox", { name: "Search models" }).fill("haiku");
    await userEvent.keyboard("{Shift>}{Enter}{/Shift}");
    expect(onToggleModel).toHaveBeenCalledExactlyOnceWith("claudeAgent", "claude-haiku-4-5");
    expect(onModel).not.toHaveBeenCalled();
    await expect.element(page.getByRole("listbox", { name: "Models" })).toBeVisible();
  });

  it("distinguishes identical model slugs across accounts in a narrow composer", async () => {
    const onModel = vi.fn();
    const extra = makeTestServerProvider({
      instanceId: "claude-team",
      driver: "claudeAgent",
      displayName: "Studio",
      models: PROVIDERS[0]!.models,
    });
    await render(
      <CompactModelPicker
        provider={"claude-team" as import("../../session-logic").ProviderPickerKind}
        model={"claude-opus-4-6" as ModelSlug}
        lockedProvider={null}
        providers={[...PROVIDERS, extra]}
        modelOptionsByProvider={{ ...OPTIONS, [extra.instanceId]: OPTIONS.claudeAgent }}
        onProviderModelChange={onModel}
      />,
    );
    await page.getByRole("button", { name: /Claude Opus/ }).click();
    await expect
      .element(page.getByRole("tab", { name: "Studio 2" }))
      .toHaveAttribute("aria-selected", "true");
    await page.getByRole("textbox", { name: "Search models" }).fill("Haiku");
    await page.getByRole("option", { name: /Haiku.*Studio 2/ }).click();
    expect(onModel).toHaveBeenCalledWith("claude-team", "claude-haiku-4-5");
  });

  it("shows the chosen model and sets its thinking level in the same panel", async () => {
    const onOptions = vi.fn();
    await mount(vi.fn(), onOptions);
    await page.getByRole("button", { name: /Claude Opus 4.6/ }).click();
    const row = page.getByRole("option", { name: /Claude Haiku 4.5/ });
    await expect.element(row).toBeVisible();
    expect(getComputedStyle(row.element()).paddingInlineStart).toBe("14px");
    await page.getByRole("radio", { name: "Low" }).click();
    expect(onOptions).toHaveBeenCalledWith([{ id: "effort", value: "low" }]);
  });

  it("filters by search and picks a model, closing when it has no thinking levels", async () => {
    const onModel = vi.fn();
    await mount(onModel);
    await page.getByRole("button", { name: /Claude Opus 4.6/ }).click();
    await page.getByRole("textbox", { name: "Search models" }).fill("haiku");
    await expect.element(page.getByRole("option", { name: /Opus/ })).not.toBeInTheDocument();
    await page.getByRole("option", { name: /Haiku/ }).click();
    expect(onModel).toHaveBeenCalledWith("claudeAgent", "claude-haiku-4-5");
    await expect.element(page.getByRole("listbox", { name: "Models" })).not.toBeInTheDocument();
  });
});
