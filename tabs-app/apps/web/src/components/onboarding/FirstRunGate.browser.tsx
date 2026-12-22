import { expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";
import { manualOnboardingActiveAtom, openWelcomeWizard } from "../../onboarding/firstRun";
import { appAtomRegistry, AppAtomRegistryProvider } from "../../state/atomRegistry";
import { readModelStateAtom } from "../../state/readModel";
import { clientSettingsAtom } from "../../state/settings";
import { startCounting, stopCounting } from "../../test/renderCounter";
import { useWorkspaceShellStore } from "../../workspaceShellStore";
import { FirstRunGate } from "./FirstRunGate";

vi.mock("@tanstack/react-router", async (original) => ({
  ...(await original<typeof import("@tanstack/react-router")>()),
  useNavigate: () => () => {},
}));
vi.mock("./WelcomeWizard", () => ({ WelcomeWizard: () => <p>Setup wizard</p> }));

const nextFrame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

it("stops rendering on workspace updates after setup and still allows reopening the wizard", async () => {
  const session = useWorkspaceShellStore.getState().session;
  const settings = appAtomRegistry.get(clientSettingsAtom);
  const model = appAtomRegistry.get(readModelStateAtom);
  const manual = appAtomRegistry.get(manualOnboardingActiveAtom);
  useWorkspaceShellStore.setState({ session: { ...session, openProjectIds: [] } });
  appAtomRegistry.set(clientSettingsAtom, { ...settings, onboardingCompletedAt: null });
  appAtomRegistry.set(manualOnboardingActiveAtom, false);
  appAtomRegistry.set(readModelStateAtom, { projects: [], threads: [], threadsHydrated: false });
  const view = await render(
    <AppAtomRegistryProvider>
      <FirstRunGate>
        <p>Workspace ready</p>
      </FirstRunGate>
    </AppAtomRegistryProvider>,
  );
  try {
    const wizard = page.getByText("Setup wizard");
    await expect.element(wizard).not.toBeInTheDocument();
    appAtomRegistry.set(readModelStateAtom, { projects: [], threads: [], threadsHydrated: true });
    await expect.element(wizard).toBeVisible();
    appAtomRegistry.set(clientSettingsAtom, {
      ...settings,
      onboardingCompletedAt: "2026-12-18T10:00:00.000Z",
    });
    await expect.element(page.getByText("Workspace ready")).toBeVisible();
    await nextFrame();
    startCounting();
    for (let i = 0; i < 5; i++) {
      appAtomRegistry.set(readModelStateAtom, {
        projects: [],
        threads: [],
        threadsHydrated: i % 2 === 0,
      });
      await nextFrame();
    }
    const counts = stopCounting();
    expect(counts.components.FirstRunGate ?? 0).toBe(0);
    openWelcomeWizard();
    await expect.element(wizard).toBeVisible();
  } finally {
    await view.unmount();
    useWorkspaceShellStore.setState({ session });
    appAtomRegistry.set(clientSettingsAtom, settings);
    appAtomRegistry.set(readModelStateAtom, model);
    appAtomRegistry.set(manualOnboardingActiveAtom, manual);
  }
});
