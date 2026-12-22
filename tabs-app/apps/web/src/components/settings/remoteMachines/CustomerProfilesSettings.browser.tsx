import "../../../index.css";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { EnvironmentId, ProjectId } from "@tabs/contracts";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";

import {
  activeCustomerProfile,
  createCustomerProfile,
  deleteCustomerProfile,
  getCustomerProfiles,
  machineAllowed,
  PERSONAL_PROFILE_ID,
  switchCustomerProfile,
} from "~/connection/customerProfiles";
import {
  appAtomRegistry,
  AppAtomRegistryProvider,
  resetAppAtomRegistryForTests,
} from "~/state/atomRegistry";
import { environmentTagPreferencesAtom } from "~/state/environmentTags";
import { readModelStateAtom } from "~/state/readModel";
import { projectsAtom } from "~/state/threads";
import type { Project } from "~/types";
import { RemoteMachinesSettings } from "./RemoteMachinesSettings";

vi.mock("@tanstack/react-router", async (original) => ({
  ...(await original<typeof import("@tanstack/react-router")>()),
  useNavigate: () => vi.fn(),
}));
vi.mock("~/connection/manualConnections", async (original) => {
  const saved = [
    { environmentId: "north", label: "Studio", kind: "ssh" },
    { environmentId: "south", label: "Build server", kind: "remote" },
  ];
  return {
    ...(await original<typeof import("~/connection/manualConnections")>()),
    listAllManualConnections: async () => saved,
    listManualConnections: async () =>
      saved.filter(({ environmentId }) => machineAllowed(environmentId)),
  };
});

function project(environmentId: string, name: string): Project {
  return {
    id: ProjectId.make(name),
    environmentId: EnvironmentId.make(environmentId),
    name,
    cwd: `/Users/dev/${name}`,
    defaultModelSelection: null,
    expanded: false,
    scripts: [],
  };
}

beforeEach(() => {
  resetAppAtomRegistryForTests();
  appAtomRegistry.set(environmentTagPreferencesAtom, {
    primaryEnvironmentId: "home",
    remoteTags: new Map(),
  });
  appAtomRegistry.set(readModelStateAtom, {
    projects: [
      project("home", "Invoices"),
      project("home", "Website"),
      project("north", "Console"),
      project("south", "Release"),
    ],
    threads: [],
    threadsHydrated: true,
  });
});

afterEach(() => {
  switchCustomerProfile(PERSONAL_PROFILE_ID);
  for (const profile of getCustomerProfiles().profiles) {
    if (profile.id !== PERSONAL_PROFILE_ID) deleteCustomerProfile(profile.id);
  }
  resetAppAtomRegistryForTests();
});

function renderPage(width = 740) {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <AppAtomRegistryProvider>
        <div
          className="bg-background p-4 text-foreground"
          style={{ width, maxWidth: "100%" }}
          data-testid="profile-page"
        >
          <RemoteMachinesSettings />
        </div>
      </AppAtomRegistryProvider>
    </QueryClientProvider>,
  );
}

it("creates a customer, isolates cached machines, then edits and deletes without touching Personal", async () => {
  const view = await renderPage();
  try {
    await expect.element(page.getByRole("group", { name: "Studio" })).toBeVisible();
    await expect.element(page.getByRole("group", { name: "Build server" })).toBeVisible();
    await expect
      .element(page.getByRole("combobox", { name: /Switch profile/ }))
      .not.toBeInTheDocument();
    await page.getByRole("tab", { name: "Profiles" }).click();
    await page.getByRole("button", { name: "New profile" }).click();
    await page.getByRole("textbox", { name: "Profile name" }).fill("Acme");
    await page.getByRole("switch", { name: "Studio" }).click();
    await page.getByRole("switch", { name: "Website" }).click();
    await expect.element(page.getByRole("switch", { name: "Release" })).not.toBeInTheDocument();
    await page.getByRole("button", { name: "Create and switch" }).click();
    await expect
      .element(page.getByRole("button", { name: "Switch to Acme" }))
      .toHaveAttribute("aria-pressed", "true");
    expect(activeCustomerProfile()).toMatchObject({
      name: "Acme",
      machineIds: ["north"],
      localProjectIds: ["Website"],
    });
    expect(appAtomRegistry.get(projectsAtom).map((row) => row.name)).toEqual([
      "Website",
      "Console",
    ]);
    await expect.element(page.getByRole("tab", { name: "Add a machine" })).not.toBeInTheDocument();
    await expect.element(page.getByRole("tab", { name: "This Mac" })).not.toBeInTheDocument();
    await page.getByRole("tab", { name: "Machines" }).click();
    await expect.element(page.getByRole("group", { name: "Studio" })).toBeVisible();
    await expect.element(page.getByRole("group", { name: "Build server" })).not.toBeInTheDocument();
    await expect
      .element(page.getByRole("button", { name: "Add a machine" }))
      .not.toBeInTheDocument();
    await page.getByRole("combobox", { name: /Switch profile, currently Acme/ }).click();
    await page.getByRole("option", { name: "Personal" }).click();
    await expect.element(page.getByRole("group", { name: "Build server" })).toBeVisible();
    await page.getByRole("tab", { name: "Profiles" }).click();
    await page.getByRole("button", { name: "Edit Acme" }).click();
    await page.getByRole("textbox", { name: "Profile name" }).fill("Personal");
    await page.getByRole("button", { name: "Save changes" }).click();
    await expect.element(page.getByRole("alert")).toHaveTextContent("already exists");
    await page.getByRole("textbox", { name: "Profile name" }).fill("West");
    await page.getByRole("switch", { name: "Studio" }).click();
    await page.getByRole("button", { name: "Save changes" }).click();
    await page.getByRole("button", { name: "Switch to West" }).click();
    expect(machineAllowed("north")).toBe(false);
    await page.getByRole("button", { name: "Edit West" }).click();
    await page.getByRole("button", { name: "Delete profile" }).click();
    await page.getByRole("button", { name: "Cancel" }).last().click();
    expect(activeCustomerProfile().name).toBe("West");
    await page.getByRole("button", { name: "Delete profile" }).click();
    await page.getByRole("button", { name: "Confirm" }).click();
    await expect
      .element(page.getByRole("button", { name: "Switch to Personal" }))
      .toHaveAttribute("aria-pressed", "true");
    expect(getCustomerProfiles().profiles).toHaveLength(1);
    expect(appAtomRegistry.get(projectsAtom)).toHaveLength(4);
  } finally {
    await view.unmount();
  }
});

it("keeps the narrow editor usable and supports selecting an empty profile by keyboard", async () => {
  const profile = createCustomerProfile({
    name: "A long but realistic organization account name for work",
    machineIds: [],
    localProjectIds: [],
  });
  const view = await renderPage(338);
  try {
    const button = page.getByRole("combobox", { name: /currently Personal/ });
    await expect.element(button).toBeVisible();
    button.element().focus();
    await userEvent.keyboard("{Enter}{ArrowDown}{Enter}");
    await expect.poll(() => getCustomerProfiles().activeId).toBe(profile.id);
    await page.getByRole("tab", { name: "Profiles" }).click();
    const pane = page.getByTestId("profile-page").element();
    expect(pane.scrollWidth).toBeLessThanOrEqual(pane.clientWidth);
    await page.getByRole("button", { name: /Edit A long/ }).click();
    await expect
      .element(page.getByRole("switch", { name: "Studio" }))
      .toHaveAttribute("aria-checked", "false");
    expect(pane.scrollWidth).toBeLessThanOrEqual(pane.clientWidth);
    const cancel = page.getByRole("button", { name: "Cancel" });
    const save = page.getByRole("button", { name: "Save changes" });
    expect(cancel.element().getBoundingClientRect().top).toBeCloseTo(
      save.element().getBoundingClientRect().top,
    );
    await cancel.click();
    expect(getCustomerProfiles().activeId).toBe(profile.id);
    expect(appAtomRegistry.get(projectsAtom)).toHaveLength(0);
  } finally {
    await view.unmount();
  }
});
