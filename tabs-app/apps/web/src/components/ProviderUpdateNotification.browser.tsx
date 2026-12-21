import "../index.css";
import { EnvironmentId, type ServerConfig, type ServerProviderUpdateStatus } from "@tabs/contracts";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";
import { clearNotificationHistory, getNotificationEntries } from "../stores/notificationStore";
import { makeTestServerProvider } from "../test/serverProviderFixture";
import { ProviderUpdateNotification } from "./ProviderUpdateNotification";
import { ToastProvider, toastManager } from "./ui/toast";
import { useUpdateEverythingStore } from "./updateEverythingStore";

const fixture = vi.hoisted(() => ({
  primary: null as ServerConfig | null,
  visible: [] as ServerConfig[],
  dismissed: [] as string[],
  save: vi.fn(),
}));

vi.mock("./settings/ProviderUpdateSettings", () => ({
  useProviderMaintenanceHosts: () => ({ primary: fixture.primary, visible: [...fixture.visible] }),
}));
vi.mock("../hooks/useSettings", () => ({
  useSettings: () => fixture.dismissed,
  useUpdateSettings: () => ({ updateSettings: fixture.save }),
}));
vi.mock("@tanstack/react-router", async (original) => ({
  ...(await original<typeof import("@tanstack/react-router")>()),
  useParams: () => null,
}));

function host(
  label = "Office",
  status: ServerProviderUpdateStatus = "idle",
  latestVersion = "1.1.0",
  checkedAt = "2026-12-01T00:00:00.000Z",
  installedVersion = "1.0.0",
) {
  const done = status === "succeeded";
  const currentVersion = done ? latestVersion : installedVersion;
  const provider = makeTestServerProvider({
    version: currentVersion,
    checkedAt,
    versionAdvisory: {
      status: done ? "current" : "behind_latest",
      currentVersion,
      latestVersion,
      installationId: "shared",
      canUpdate: true,
      checkedAt,
      updateCommand: "private command",
      message: null,
    },
    updateState: {
      status,
      startedAt: checkedAt,
      finishedAt: status === "running" ? null : checkedAt,
      message: "private error",
      output: "private output",
    },
  });
  return {
    environment: {
      environmentId: EnvironmentId.make(label),
      label,
      capabilities: { verifiedProviderUpdates: true },
    },
    canManageProviders: true,
    settings: { enableProviderUpdateChecks: true },
    providerAccountVersions: { codex: "revision" },
    providers: [provider],
  } as unknown as ServerConfig;
}

beforeEach(() => {
  fixture.primary = null;
  fixture.visible = [];
  fixture.dismissed = [];
  fixture.save.mockReset();
  clearNotificationHistory();
});
afterEach(() => {
  useUpdateEverythingStore.getState().setOpen(false);
  clearNotificationHistory();
  vi.restoreAllMocks();
});

function Notices() {
  return (
    <ToastProvider>
      <ProviderUpdateNotification />
    </ToastProvider>
  );
}
const offer = page.getByText("Codex update available", { exact: true });
const dismiss = page.getByRole("button", { name: "Dismiss notification" });

it("updates one toast for machine changes, ignores polling and only persists explicit release dismissals", async () => {
  const add = vi.spyOn(toastManager, "add");
  const update = vi.spyOn(toastManager, "update");
  fixture.primary = host();
  const view = await render(<Notices />);
  try {
    await expect.element(offer).toBeVisible();
    expect(add.mock.calls[0]?.[0].data?.dismissAfterVisibleMs).toBe(0);
    fixture.primary = host("Office", "idle", "1.1.0", "2026-12-02T00:00:00.000Z");
    fixture.dismissed = ["older:0.1.0"];
    await view.rerender(<Notices />);
    expect(add).toHaveBeenCalledOnce();
    expect(update).not.toHaveBeenCalled();
    fixture.visible = [host("Studio")];
    await view.rerender(<Notices />);
    await expect.element(page.getByText("2 provider updates available")).toBeVisible();
    expect(update).toHaveBeenCalledOnce();
    expect(getNotificationEntries()).toMatchObject([{ title: "2 provider updates available" }]);
    add.mock.calls[0]?.[0].data?.onClose?.();
    expect(fixture.save).not.toHaveBeenCalled();
    await dismiss.click();
    expect(fixture.save).toHaveBeenCalledOnce();
    const saved = fixture.save.mock.calls[0]![0].dismissedProviderUpdateNotificationKeys;
    expect(saved).toHaveLength(3);
    expect(saved).toEqual(
      expect.arrayContaining([
        "older:0.1.0",
        expect.stringContaining("Office"),
        expect.stringContaining("Studio"),
      ]),
    );
    fixture.dismissed = saved;
    fixture.visible = [host("Studio", "idle", "1.2.0")];
    await view.rerender(<Notices />);
    await expect.element(page.getByText("Studio · 1.0.0 → 1.2.0")).toBeVisible();
  } finally {
    await view.unmount();
  }
  expect(fixture.save).toHaveBeenCalledOnce();
});

it("withdraws disconnected updates and opens review without saving a dismissal", async () => {
  fixture.visible = [host("Studio")];
  const view = await render(<Notices />);
  try {
    await expect.element(offer).toBeVisible();
    fixture.visible = [];
    await view.rerender(<Notices />);
    await expect.element(offer).not.toBeInTheDocument();
    fixture.visible = [host("Studio")];
    await view.rerender(<Notices />);
    await page.getByRole("button", { name: "Review updates" }).click();
    await expect.poll(() => useUpdateEverythingStore.getState().open).toBe(true);
    await expect.element(offer).not.toBeInTheDocument();
    useUpdateEverythingStore.getState().setOpen(false);
    await view.rerender(<Notices />);
    await expect.element(offer).not.toBeInTheDocument();
  } finally {
    await view.unmount();
  }
  expect(fixture.save).not.toHaveBeenCalled();
});

it("keeps a release that arrived during installation eligible after closing review", async () => {
  fixture.primary = host();
  const view = await render(<Notices />);
  try {
    await page.getByRole("button", { name: "Review updates" }).click();
    await expect.element(offer).not.toBeInTheDocument();
    fixture.primary = host("Office", "running");
    await view.rerender(<Notices />);
    fixture.primary = host("Office", "succeeded");
    await view.rerender(<Notices />);
    fixture.primary = host("Office", "idle", "1.2.0", undefined, "1.1.0");
    await view.rerender(<Notices />);
    await expect.element(offer).not.toBeInTheDocument();
    useUpdateEverythingStore.getState().setOpen(false);
    await view.rerender(<Notices />);
    await expect.element(page.getByText("Office · 1.1.0 → 1.2.0")).toBeVisible();
    expect(fixture.save).not.toHaveBeenCalled();
  } finally {
    await view.unmount();
  }
});

it("replaces progress with safe failure details, then briefly shows confirmed success", async () => {
  const add = vi.spyOn(toastManager, "add");
  fixture.primary = host("Office", "running");
  const view = await render(<Notices />);
  try {
    await expect.element(page.getByText("Updating Codex")).toBeVisible();
    fixture.primary = host("Office", "failed");
    await view.rerender(<Notices />);
    await expect.element(page.getByText("Codex update failed")).toBeVisible();
    await expect.element(offer).not.toBeInTheDocument();
    expect(JSON.stringify(getNotificationEntries())).not.toContain("private");
    await dismiss.click();
    await view.rerender(<Notices />);
    await expect.element(page.getByText("Codex update failed")).not.toBeInTheDocument();
    fixture.primary = host("Office", "succeeded");
    await view.rerender(<Notices />);
    const success = page.getByText("Codex updated", { exact: true });
    await expect.element(success).toBeVisible();
    expect(add.mock.calls.at(-1)?.[0].data?.dismissAfterVisibleMs).toBe(3_000);
    await expect.element(success).not.toBeInTheDocument();
    await view.rerender(<Notices />);
    await expect.element(success).not.toBeInTheDocument();
    expect(add).toHaveBeenCalledTimes(3);
  } finally {
    await view.unmount();
  }
  expect(fixture.save).not.toHaveBeenCalled();
});
