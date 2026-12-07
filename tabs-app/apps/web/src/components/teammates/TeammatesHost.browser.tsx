import "../../index.css";
import {
  Outlet,
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from "@tanstack/react-router";
import type { ReactNode } from "react";
import { expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";
import { TeammatesHost } from "./TeammatesHost";
import { rememberEnvironmentKind } from "~/connection/environmentKind";
import { AppAtomRegistryProvider } from "~/state/atomRegistry";
import { makeActivity, makeTeammate } from "./teammates.testkit";
import { useTeammatesStore, useTeammatesUiStore } from "./teammatesStore";

const hostApi = vi.hoisted(() => ({ subscribe: vi.fn(() => () => {}) }));
vi.mock("./teammatesActions", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./teammatesActions")>()),
  teammatesApi: () => hostApi,
}));
vi.mock("./useTeammates", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./useTeammates")>()),
  useTeammatesEnabled: () => true,
}));

function mount(ui: ReactNode) {
  const root = createRootRoute({
    component: () => (
      <>
        {ui}
        <Outlet />
      </>
    ),
  });
  const index = createRoute({ getParentRoute: () => root, path: "/", component: () => null });
  const router = createRouter({
    routeTree: root.addChildren([index]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  return render(<RouterProvider router={router} />);
}

it.each(["tabs", "t3"] as const)("shows Notch only on a Tabs environment (%s)", async (kind) => {
  const environmentId = `notch-host-${kind}`;
  rememberEnvironmentKind(environmentId, kind);
  const notched = makeTeammate({ id: "tm-notch", name: "Notch" });
  const initial = useTeammatesStore.getState();
  useTeammatesStore.setState({
    snapshot: {
      teammates: [notched],
      activity: [makeActivity(notched.id)],
      items: [],
      notices: [],
      suggestions: [],
      hiddenThreadIds: [],
    },
  });
  useTeammatesUiStore.getState().setCornerHidden(false);
  hostApi.subscribe.mockClear();
  const view = await mount(
    <AppAtomRegistryProvider>
      <TeammatesHost environmentId={environmentId} />
      <span data-testid="teammates-host-ready" />
    </AppAtomRegistryProvider>,
  );
  try {
    const avatar = page.getByRole("button", { name: /^Notch:/ });
    if (kind === "tabs") {
      await expect.element(avatar).toBeVisible();
      expect(hostApi.subscribe).toHaveBeenCalledOnce();
    } else {
      await expect.element(page.getByTestId("teammates-host-ready")).toBeInTheDocument();
      await expect.element(avatar).not.toBeInTheDocument();
      expect(hostApi.subscribe).not.toHaveBeenCalled();
    }
  } finally {
    await view.unmount();
    useTeammatesStore.setState(initial);
  }
});
