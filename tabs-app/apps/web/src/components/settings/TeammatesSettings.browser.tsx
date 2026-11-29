import "../../index.css";
import { expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import { createFakeTeammatesApi, makeTeammate } from "../teammates/teammates.testkit";
import { useTeammatesStore } from "../teammates/teammatesStore";
import TeammatesSettings from "./TeammatesSettings";

vi.mock("~/hooks/useSettings", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/hooks/useSettings")>()),
  useSettings: (select: (settings: { teammatesEnabled: boolean }) => unknown) =>
    select({ teammatesEnabled: true }),
  useUpdateSettings: () => ({ updateSettings: vi.fn() }),
}));

it("cancels a teammate rename with Escape and saves it with Enter", async () => {
  const fake = createFakeTeammatesApi({
    teammates: [makeTeammate({ id: "tm-notch", name: "Notch" })],
  });
  fake.install();
  const view = await render(<TeammatesSettings />);
  try {
    await expect.element(page.getByRole("button", { name: "Open Teammates" })).toBeVisible();
    const name = page.getByRole("textbox", { name: "Name of Notch" });
    await name.fill("Discarded");
    await userEvent.keyboard("{Escape}{Tab}");
    await expect.element(name).toHaveValue("Notch");
    expect(fake.api.update).not.toHaveBeenCalled();

    await name.fill("  Reviewer  ");
    await userEvent.keyboard("{Enter}");
    await expect
      .element(page.getByRole("textbox", { name: "Name of Reviewer" }))
      .toHaveValue("Reviewer");
    expect(fake.api.update).toHaveBeenCalledExactlyOnceWith({
      id: "tm-notch",
      patch: { name: "Reviewer" },
    });
  } finally {
    await view.unmount();
    useTeammatesStore.getState().setSnapshot(null);
  }
});
