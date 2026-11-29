import { expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";
import {
  ConnectedEnvironmentManagedPolicy,
  PrimaryEnvironmentManagedPolicy,
} from "./EnvironmentManagedPolicy";

const { config, primary, subscribe } = vi.hoisted(() => ({
  config: vi.fn(),
  primary: vi.fn(),
  subscribe: vi.fn(() => () => {}),
}));

vi.mock("~/connection/environmentApiRegistry", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/connection/environmentApiRegistry")>()),
  environmentConfig: config,
  onEnvironmentApiRegistryEvent: subscribe,
}));

vi.mock("~/state/settings", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/state/settings")>()),
  useServerConfig: primary,
}));

it("shows only the matching environment's policy and safe support link", async () => {
  primary.mockReturnValue({
    managedPolicy: { organization: "Primary IT", lockedSettings: [] },
  });
  const environments = new Map([
    [
      "remote",
      {
        managedPolicy: {
          organization: "Remote IT",
          supportUrl: "https://help.example/tabs",
          lockedSettings: ["defaultAutoPull"],
        },
      },
    ],
    [
      "unsafe-support",
      {
        managedPolicy: {
          organization: "Other IT",
          supportUrl: "javascript:alert(1)",
          lockedSettings: [],
        },
      },
    ],
  ]);
  config.mockImplementation((id: string) => environments.get(id) ?? null);
  const view = await render(
    <>
      <section aria-label="Primary">
        <PrimaryEnvironmentManagedPolicy />
      </section>
      <section aria-label="Remote">
        <ConnectedEnvironmentManagedPolicy environmentId="remote" />
      </section>
      <section aria-label="Offline">
        <ConnectedEnvironmentManagedPolicy environmentId="offline" />
      </section>
      <section aria-label="Other">
        <ConnectedEnvironmentManagedPolicy environmentId="unsafe-support" />
      </section>
    </>,
  );
  try {
    const primarySection = page.getByRole("region", { name: "Primary", exact: true });
    await expect
      .element(primarySection)
      .toHaveTextContent("This environment is managed by Primary IT.");
    const remoteSection = page.getByRole("region", { name: "Remote", exact: true });
    await expect
      .element(remoteSection)
      .toHaveTextContent("This environment is managed by Remote IT.");
    await expect
      .element(remoteSection.getByRole("link", { name: "Get help from Remote IT" }))
      .toHaveAttribute("href", "https://help.example/tabs");
    await expect
      .element(page.getByRole("region", { name: "Offline", exact: true }))
      .toBeEmptyDOMElement();
    const otherSection = page.getByRole("region", { name: "Other", exact: true });
    await expect
      .element(otherSection)
      .toHaveTextContent("This environment is managed by Other IT.");
    await expect.element(otherSection.getByRole("link")).not.toBeInTheDocument();
  } finally {
    await view.unmount();
  }
});
