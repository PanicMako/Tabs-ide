import "~/index.css";

import { ProjectId } from "@tabs/contracts";
import { expect, it } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import ChatMarkdown from "~/components/ChatMarkdown";
import { useWorkspaceShellStore } from "~/workspaceShellStore";
import { DockPresetProposalCard } from "./DockPresetProposalCard";

const project = { id: ProjectId.make("dock-review-fixture"), cwd: "/project", name: "Example" };
const fence = [
  "```dock-presets",
  JSON.stringify({
    presets: [
      { label: "Frontend", command: "bun run dev", cwd: "apps/web" },
      { label: "Tests", command: "bun test" },
    ],
  }),
  "```",
].join("\n");

it("reviews one preset at a time and saves only explicit choices after confirmation", async () => {
  const view = await render(
    <ChatMarkdown text={fence} cwd={project.cwd} dockPresetProject={project} isStreaming />,
  );
  const review = page.getByRole("button", { name: "Review presets" });
  try {
    await expect.element(review).not.toBeInTheDocument();
    await view.rerender(<ChatMarkdown text={fence} cwd={project.cwd} />);
    await expect.element(review).not.toBeInTheDocument();
    await view.rerender(
      <ChatMarkdown text={fence} cwd={project.cwd} dockPresetProject={project} />,
    );
    await review.click();
    const dialog = page.getByRole("dialog", { name: "Review Dock presets" });
    await userEvent.keyboard("{Escape}");
    await expect.element(dialog).not.toBeInTheDocument();
    await expect.element(review).toHaveFocus();

    await review.click();
    const steps = (label: string) => dialog.getByRole("heading", { name: label, exact: true });
    const keep = dialog.getByRole("button", { name: "Keep preset", exact: true });
    const skip = dialog.getByRole("button", { name: "Skip preset", exact: true });
    const back = dialog.getByRole("button", { name: "Back", exact: true });
    const currentPresets = () =>
      useWorkspaceShellStore.getState().projectSettingsByProjectId[project.id]?.serverPresets ?? [];
    await expect.element(steps("Add Frontend")).toHaveFocus();
    await expect.element(steps("Add Tests")).not.toBeInTheDocument();
    await dialog.getByRole("textbox", { name: "Name", exact: true }).fill("Web");
    await dialog.getByRole("textbox", { name: "Command", exact: true }).fill("bun run preview");
    await keep.click();
    await expect.element(steps("Add Tests")).toHaveFocus();
    expect(currentPresets()).toEqual([]);

    await back.click();
    await expect.element(steps("Add Frontend")).toHaveFocus();
    await expect
      .element(dialog.getByRole("textbox", { name: "Name", exact: true }))
      .toHaveValue("Web");
    await keep.click();
    await skip.click();
    await expect.element(steps("Ready to save")).toHaveFocus();
    expect(currentPresets()).toEqual([]);
    await dialog.getByRole("button", { name: "Review Tests", exact: true }).click();
    await expect.element(steps("Add Tests")).toHaveFocus();
    await skip.click();
    await dialog.getByRole("button", { name: "Save to Dock (1)", exact: true }).click();
    await expect.element(page.getByRole("status")).toHaveTextContent("Saved to Dock (1)");
    expect(currentPresets()).toEqual([
      expect.objectContaining({
        label: "Web",
        commands: ["bun run preview"],
        cwd: "/project/apps/web",
        autoStart: false,
      }),
    ]);
  } finally {
    await view.unmount();
    useWorkspaceShellStore.getState().upsertProjectSettings(project.id, { serverPresets: [] });
  }
});

it("fits a long command and keeps the decisions reachable in a narrow, short window", async () => {
  await page.viewport(390, 480);
  const command = `bun run dev -- ${"long-argument".repeat(145)}`;
  const proposal = `\`\`\`dock-presets\n${JSON.stringify({ presets: [{ label: "Run locally", command }] })}\n\`\`\``;
  const view = await render(
    <ChatMarkdown text={proposal} cwd={project.cwd} dockPresetProject={project} />,
  );
  try {
    await page.getByRole("button", { name: "Review presets" }).click();
    const dialog = page.getByRole("dialog", { name: "Review Dock presets" });
    const field = dialog.getByRole("textbox", { name: "Command", exact: true });
    const keep = dialog.getByRole("button", { name: "Keep preset", exact: true });
    const skip = dialog.getByRole("button", { name: "Skip preset", exact: true });
    await expect.element(field).toHaveValue(command);
    const textarea = field.element() as HTMLTextAreaElement;
    const shell = textarea.closest('[data-slot="textarea-control"]')!;
    expect(getComputedStyle(shell).borderTopLeftRadius).toBe(
      getComputedStyle(document.documentElement).getPropertyValue("--radius-joined").trim(),
    );
    expect(textarea.scrollWidth).toBeLessThanOrEqual(textarea.clientWidth + 1);
    expect(keep.element().getBoundingClientRect().bottom).toBeLessThanOrEqual(window.innerHeight);
    await skip.click();
    await expect.element(dialog.getByRole("heading", { name: "No presets kept" })).toBeVisible();
    await expect
      .element(dialog.getByRole("button", { name: /^Save to Dock/ }))
      .not.toBeInTheDocument();
    await dialog.getByRole("button", { name: "Done", exact: true }).click();
    await expect.element(dialog).not.toBeInTheDocument();
  } finally {
    await view.unmount();
  }
});

it("keeps a newer saved preset when a reviewed update has gone stale", async () => {
  const store = useWorkspaceShellStore.getState();
  const current = {
    id: "backend",
    label: "Backend",
    commands: ["bun run server"],
    cwd: "/project/api",
    env: {},
    autoStart: true,
  };
  store.upsertProjectSettings(project.id, { serverPresets: [current] });
  const view = await render(
    <DockPresetProposalCard
      project={project}
      presets={[
        { label: "Backend", command: "bun run dev", updateLabel: "Backend" },
        { label: "Frontend", command: "bun run dev", cwd: "web" },
      ]}
    />,
  );
  try {
    await page.getByRole("button", { name: "Review presets" }).click();
    const dialog = page.getByRole("dialog", { name: "Review Dock presets" });
    const keep = dialog.getByRole("button", { name: "Keep preset", exact: true });
    await expect.element(dialog.getByText("bun run server", { exact: true })).toBeVisible();
    await expect.element(dialog.getByText("Current folder /project/api")).toBeVisible();
    await expect
      .element(dialog.getByText("Saving this change turns off auto-start for this preset."))
      .toBeVisible();
    await keep.click();
    await keep.click();
    const revised = { ...current, commands: ["bun run new-server"] };
    store.upsertProjectSettings(project.id, { serverPresets: [revised] });
    await dialog.getByRole("button", { name: "Save to Dock (2)", exact: true }).click();
    await expect
      .element(dialog.getByRole("alert"))
      .toHaveTextContent("Backend changed during review");

    await dialog.getByRole("button", { name: "Review Backend", exact: true }).click();
    await dialog.getByRole("button", { name: "Skip preset", exact: true }).click();
    await dialog.getByRole("button", { name: "Save to Dock (1)", exact: true }).click();
    expect(
      useWorkspaceShellStore.getState().projectSettingsByProjectId[project.id]?.serverPresets,
    ).toEqual([revised, expect.objectContaining({ label: "Frontend", cwd: "/project/web" })]);
  } finally {
    await view.unmount();
    useWorkspaceShellStore.getState().upsertProjectSettings(project.id, { serverPresets: [] });
  }
});
