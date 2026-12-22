// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";

import {
  createCustomerProfile,
  deleteCustomerProfile,
  switchCustomerProfile,
} from "~/connection/customerProfiles";
import { ManagedCloudConnections } from "./ManagedCloudConnections";

const actions = vi.hoisted(() => ({
  register: vi.fn(),
  connect: vi.fn(),
  remove: vi.fn(),
  notify: vi.fn(),
}));
vi.mock("@clerk/react", () => ({
  useAuth: () => ({ isLoaded: true, isSignedIn: true }),
  useClerk: () => ({}),
  UserButton: () => null,
}));
vi.mock("~/cloud/runtime", () => ({
  listManagedRelayEnvironments: async () =>
    ["Server A", "Server B"].map((label) => ({
      environment: { environmentId: label, label, endpoint: { providerKind: "cloud" } },
      status: { status: "online" },
    })),
  deregisterManagedRelayEnvironment: vi.fn(),
}));
vi.mock("~/connection/manualConnections", () => ({
  registerRelayConnection: actions.register,
  removeManualConnection: actions.remove,
}));
vi.mock("~/connection/environmentApiRegistry", () => ({ connectEnvironmentApi: actions.connect }));
vi.mock("~/components/ui/button", () => ({ Button: "button" }));
vi.mock("~/components/ui/toast", () => ({ toastManager: { add: actions.notify } }));
vi.mock("~/i18n/I18nProvider", () => ({ useT: () => (text: string) => text }));
vi.mock("./EnvironmentManagedPolicy", () => ({ ConnectedEnvironmentManagedPolicy: () => null }));
vi.mock("./ServerVersionStatus", () => ({ ServerVersionStatus: () => null }));

it("removes an excluded cloud row without deleting its saved connection on a late failure", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: vi.fn() });
  const profile = createCustomerProfile({
    name: "Client",
    machineIds: ["Server B"],
    localProjectIds: [],
  });
  const host = document.createElement("div");
  const root = createRoot(host);
  try {
    actions.connect.mockImplementationOnce(async () => {
      switchCustomerProfile(profile.id);
      throw new Error("Disconnected");
    });
    await act(async () => root.render(<ManagedCloudConnections />));
    expect(host.textContent).toContain("Server A");
    const connect = [...host.querySelectorAll("button")].find(
      (button) => button.textContent === "Connect",
    );
    await act(async () => connect?.click());
    expect(actions.connect).toHaveBeenCalledExactlyOnceWith("Server A");
    expect(actions.remove).not.toHaveBeenCalled();
    expect(actions.notify).not.toHaveBeenCalled();
    expect(host.textContent).not.toContain("Server A");
    expect(host.textContent).toContain("Server B");
  } finally {
    await act(async () => root.unmount());
    deleteCustomerProfile(profile.id);
    vi.unstubAllGlobals();
  }
});
