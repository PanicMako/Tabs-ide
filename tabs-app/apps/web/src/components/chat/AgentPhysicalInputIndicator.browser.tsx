import "../../index.css";
import { EnvironmentId, ThreadId, type NativeComputerCommand } from "@tabs/contracts";
import { expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import { OPEN_THREAD_EVENT } from "~/lib/agentControl";
import { publishPhysicalInput, usePhysicalInputStore } from "~/lib/agentPhysicalInputStore";
import { AppAtomRegistryProvider, appAtomRegistry } from "~/state/atomRegistry";
import { readModelStateAtom } from "~/state/readModel";
import type { Thread } from "~/types";
import { AgentPhysicalInputIndicator } from "./AgentPhysicalInputIndicator";
import { toastManager } from "../ui/toast";

it("announces physical input separately from the button that opens its exact conversation", async () => {
  const original = appAtomRegistry.get(readModelStateAtom);
  const previous = usePhysicalInputStore.getState();
  const location = {
    environmentId: EnvironmentId.make("owning-environment"),
    projectId: "owning-project",
    threadId: ThreadId.make("thread:with:colons"),
  };
  const owner = {
    id: location.threadId,
    projectId: location.projectId,
    environmentId: location.environmentId,
    title: "Review the export",
  } as Thread;
  const grant = {
    selector: "window:private",
    mode: "agent",
    foreground: true,
    window: {
      id: "window",
      pid: 10,
      app: "Editor",
      title: "Private document",
      frame: { x: 0, y: 0, width: 400, height: 300 },
    },
  } as const;
  const open = vi.fn((event: Event) => (event as CustomEvent).detail);
  const read = vi.fn(async (command: NativeComputerCommand) => ({
    grant: command.op === "revoke" ? null : grant,
  }));
  const toast = vi.spyOn(toastManager, "add").mockReturnValue("alert");
  const visible = { visible: true, available: true, running: true };
  appAtomRegistry.set(readModelStateAtom, {
    ...original,
    threads: [
      { ...owner, environmentId: EnvironmentId.make("remote"), title: "Wrong environment" },
      owner,
    ],
  });
  window.addEventListener(OPEN_THREAD_EVENT, open);
  const view = await render(
    <AppAtomRegistryProvider>
      <AgentPhysicalInputIndicator />
    </AppAtomRegistryProvider>,
  );
  try {
    const status = page.getByRole("status");
    const button = page.getByRole("button", { name: /Open conversation/ });
    const region = status.element();
    await expect.element(button).not.toBeInTheDocument();
    publishPhysicalInput(location, { grant, activity: "checking_foreground" }, read, visible);
    await expect.element(status).toHaveTextContent("Checking window focus · Review the export");
    await expect.element(button).toHaveAccessibleName(/Checking window focus.*Open conversation/);
    await userEvent.tab();
    await expect.element(button).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    expect(open).toHaveReturnedWith(location);
    publishPhysicalInput(location, { grant, activity: "needs_foreground" }, read, visible);
    await expect.element(status).toHaveTextContent("Bring window to front");
    publishPhysicalInput(
      location,
      {
        grant,
        activity: "foreground",
        lastAction: { operation: "click", state: "verified" },
      },
      read,
      visible,
    );
    await expect.element(status).toHaveTextContent("Used physical input · Review the export");
    expect(status.element()).toBe(region);
    expect(view.container.textContent).not.toMatch(
      /Wrong environment|Private document|window:private/,
    );
    await expect.element(button).toHaveFocus();
    await button.click();
    expect(open).toHaveReturnedTimes(2);
    expect(open).toHaveLastReturnedWith(location);
    expect(read).not.toHaveBeenCalled();
    const stop = page.getByRole("button", { name: /Stop agent.*Review the export/ });
    view.container.style.width = "148px";
    const bounds = view.container.getBoundingClientRect();
    const stopBounds = stop.element().getBoundingClientRect();
    expect(stopBounds.right).toBeLessThanOrEqual(bounds.right);
    expect(stopBounds.width).toBeGreaterThanOrEqual(24);
    expect(button.element().getBoundingClientRect().right).toBeLessThanOrEqual(stopBounds.left);
    await userEvent.tab();
    await expect.element(stop).toHaveFocus();
    read.mockRejectedValueOnce(new Error("Private document detail"));
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => toast.mock.calls.at(-1)?.[0].type).toBe("warning");
    await expect.element(stop).toBeEnabled();
    expect(read).toHaveBeenNthCalledWith(1, {
      op: "revoke",
      threadId: location.threadId,
      selector: grant.selector,
    });
    expect(read).toHaveBeenNthCalledWith(2, { op: "status", threadId: location.threadId });
    await stop.click();
    await expect.element(button).not.toBeInTheDocument();
    await expect.element(stop).not.toBeInTheDocument();
    await expect.element(status).toBeEmptyDOMElement();
    expect(open).toHaveReturnedTimes(2);
    expect(toast).toHaveBeenLastCalledWith({
      type: "success",
      title: "Desktop window access ended",
    });
    expect(JSON.stringify(toast.mock.calls)).not.toMatch(/Private document|window:private/);
  } finally {
    toast.mockRestore();
    window.removeEventListener(OPEN_THREAD_EVENT, open);
    await view.unmount();
    usePhysicalInputStore.setState(previous);
    appAtomRegistry.set(readModelStateAtom, original);
  }
});
