import { expect, test, vi } from "vitest";
import { render } from "vitest-browser-react";
import { ServerVersionStatus } from "./ServerVersionStatus";

const registry = vi.hoisted(() => ({
  primary: "primary",
  versions: new Map<string, string>(),
  listeners: new Set<() => void>(),
}));
vi.mock("~/connection/environmentApiRegistry", () => ({
  environmentConfig: (id: string) => {
    const serverVersion = registry.versions.get(id);
    return serverVersion ? { environment: { serverVersion } } : null;
  },
  getPrimaryEnvironmentId: () => registry.primary,
  onEnvironmentApiRegistryEvent: (listener: () => void) => {
    registry.listeners.add(listener);
    return () => registry.listeners.delete(listener);
  },
}));

test("shows the reported version for each server and handles an unavailable connection", async () => {
  registry.versions.set("primary", "2.10.0");
  const screen = await render(
    <>
      <ServerVersionStatus />
      <ServerVersionStatus environmentId="remote" />
    </>,
  );
  await expect.element(screen.getByText("Last reported server version 2.10.0")).toBeVisible();
  await expect.element(screen.getByText("Server version unavailable")).toBeVisible();

  registry.versions.set("remote", "2.4.0");
  for (const listener of registry.listeners) listener();
  await expect.element(screen.getByText("Last reported server version 2.4.0")).toBeVisible();

  registry.versions.delete("remote");
  for (const listener of registry.listeners) listener();
  await expect.element(screen.getByText("Server version unavailable")).toBeVisible();
});
