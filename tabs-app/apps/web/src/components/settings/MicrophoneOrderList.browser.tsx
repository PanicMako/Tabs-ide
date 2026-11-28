import "../../index.css";

import { useState } from "react";
import { expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";

import type { MicrophoneEntry } from "../../speech/microphoneOrder";
import { MicrophoneOrderList } from "./MicrophoneOrderList";

const { updateOrder } = vi.hoisted(() => ({ updateOrder: vi.fn() }));

vi.mock("../../speech/browserMicrophones", () => ({
  updateMicrophoneOrder: updateOrder,
}));

it("changes the active microphone using the saved order and skips disconnected entries", async () => {
  const initial: ReadonlyArray<MicrophoneEntry> = [
    { kind: "device", deviceId: "headset", label: "Headset" },
    { kind: "default" },
    { kind: "device", deviceId: "desk", label: "Desk mic" },
  ];

  function Fixture() {
    const [order, setOrder] = useState(initial);
    updateOrder.mockImplementation((change) => setOrder(change));
    return (
      <MicrophoneOrderList order={order} devices={[{ deviceId: "desk", label: "Desk mic" }]} />
    );
  }

  const view = await render(<Fixture />);
  const list = page.getByRole("list", { name: "Microphones, preferred first" });
  const items = list.getByRole("listitem");
  try {
    await expect.element(items.nth(0)).toHaveTextContent("Not connected");
    await expect.element(items.nth(1)).toHaveTextContent("In use");
    await list.getByRole("button", { name: "Move Desk mic up" }).click();
    await expect.element(items.nth(1)).toHaveTextContent("Desk mic");
    await expect.element(items.nth(1)).toHaveTextContent("In use");
    await list.getByRole("button", { name: "Forget Headset" }).click();
    await expect.element(items.nth(0)).toHaveTextContent("Desk mic");
    await expect.element(list.getByText("Headset")).not.toBeInTheDocument();
  } finally {
    await view.unmount();
    updateOrder.mockReset();
  }
});
