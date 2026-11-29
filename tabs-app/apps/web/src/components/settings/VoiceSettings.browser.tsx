import "../../index.css";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";
import { DEFAULT_CLIENT_SETTINGS } from "@tabs/contracts/settings";

import { appAtomRegistry, AppAtomRegistryProvider } from "../../state/atomRegistry";
import { clientSettingsAtom } from "../../state/settings";
import VoiceSettings from "./VoiceSettings";

vi.mock("../../speech/primaryVoiceConnection", () => ({
  primaryVoiceConnection: async () => {
    throw new Error("No environment in this fixture");
  },
}));
vi.mock("./VoiceTranscriptionSettings", () => ({ VoiceTranscriptionSettings: () => null }));

it("keeps custom cleanup instructions when switching to the default prompt", async () => {
  const previous = appAtomRegistry.get(clientSettingsAtom);
  const storageKey = "tabs:client-settings:v1";
  const stored = localStorage.getItem(storageKey);
  appAtomRegistry.set(clientSettingsAtom, {
    ...DEFAULT_CLIENT_SETTINGS,
    speechCleanupEnabled: true,
  });
  const queryClient = new QueryClient();
  const view = await render(
    <QueryClientProvider client={queryClient}>
      <AppAtomRegistryProvider>
        <VoiceSettings />
      </AppAtomRegistryProvider>
    </QueryClientProvider>,
  );
  const select = page.getByRole("combobox", { name: "Cleanup instructions" });
  const instructions = page.getByRole("textbox", { name: "Custom cleanup instructions" });
  try {
    const language = page.getByRole("combobox", { name: "Dictation language" });
    await language.click();
    await page.getByRole("option", { name: "French", exact: true }).click();
    expect(appAtomRegistry.get(clientSettingsAtom).speechLanguage).toBe("fr");
    await select.click();
    await page.getByRole("option", { name: "Custom" }).click();
    await instructions.fill("Keep short code identifiers unchanged.");
    await select.click();
    await page.getByRole("option", { name: "Default" }).click();
    await expect.element(instructions).not.toBeInTheDocument();
    await select.click();
    await page.getByRole("option", { name: "Custom" }).click();
    await expect.element(instructions).toHaveValue("Keep short code identifiers unchanged.");
  } finally {
    await view.unmount();
    queryClient.clear();
    appAtomRegistry.set(clientSettingsAtom, previous);
    if (stored === null) localStorage.removeItem(storageKey);
    else localStorage.setItem(storageKey, stored);
  }
});
