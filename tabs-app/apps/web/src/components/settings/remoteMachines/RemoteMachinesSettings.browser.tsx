import "../../../index.css";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";

import { AppAtomRegistryProvider } from "../../../state/atomRegistry";
import { RemoteMachinesSettings } from "./RemoteMachinesSettings";

vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useNavigate: () => vi.fn(),
}));
vi.mock("~/speech/primaryVoiceConnection", () => ({
  primaryVoiceConnection: async () => ({
    httpBaseUrl: "http://127.0.0.1:1",
    httpAuthorization: null,
  }),
}));

function renderPage() {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <AppAtomRegistryProvider>
        <RemoteMachinesSettings />
      </AppAtomRegistryProvider>
    </QueryClientProvider>,
  );
}

it("starts on the machines and moves between sections", async () => {
  await renderPage();
  await expect
    .element(page.getByRole("tab", { name: "Machines" }))
    .toHaveAttribute("aria-selected", "true");
  await expect.element(page.getByText(/only this mac for now/i)).toBeVisible();

  await page.getByRole("tab", { name: "Add a machine" }).click();
  await expect
    .element(page.getByRole("button", { name: /Enter an address and code/ }))
    .toBeVisible();

  await page.getByRole("tab", { name: "This Mac" }).click();
  await expect.element(page.getByRole("tab", { name: /This network/ })).toBeVisible();

  const status = page.getByRole("tab", { name: "Status & balance" });
  await status.click();
  await expect.element(page.getByText("Only this Mac so far").first()).toBeVisible();
  const tab = status.element();
  const underline = getComputedStyle(tab, "::after");
  expect(Number.parseFloat(underline.width) / tab.getBoundingClientRect().width).toBeCloseTo(1.2);
  expect(underline.left).toBe(underline.right);

  await page.getByRole("tab", { name: "More" }).click();
  await expect.element(page.getByText("How connections work").first()).toBeVisible();
});

it("the add card on the overview opens the add flow", async () => {
  await renderPage();
  await page.getByRole("button", { name: "Add a machine", exact: true }).first().click();
  await expect
    .element(page.getByRole("tab", { name: "Add a machine" }))
    .toHaveAttribute("aria-selected", "true");
});

it("the phone shortcut opens this machine with shared access selected and no automatic pairing", async () => {
  const setServe = vi.fn();
  vi.stubGlobal("desktopBridge", {
    setTheme: async () => undefined,
    onSshPasswordPrompt: () => () => {},
    getTailscaleStatus: async () => ({
      available: true,
      running: true,
      magicDnsName: null,
      ipv4: null,
    }),
    setTailscaleServeEnabled: setServe,
  });
  const view = await renderPage();
  try {
    await page.getByRole("button", { name: "Pair a phone" }).click();
    await expect
      .element(page.getByRole("tab", { name: "This Mac" }))
      .toHaveAttribute("aria-selected", "true");
    await expect
      .element(page.getByRole("radio", { name: "Shared threads only" }))
      .toHaveAttribute("aria-checked", "true");
    await expect.element(page.getByRole("button", { name: "Enable private access" })).toBeVisible();
    page.getByRole("tab", { name: "This Mac" }).element().focus();
    await userEvent.keyboard("{ArrowLeft}{ArrowRight}");
    await expect
      .element(page.getByRole("radio", { name: "Computer" }))
      .toHaveAttribute("aria-checked", "true");
    expect(setServe).not.toHaveBeenCalled();
  } finally {
    await view.unmount();
    vi.unstubAllGlobals();
  }
});
