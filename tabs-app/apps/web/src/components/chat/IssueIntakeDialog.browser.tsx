import "../../index.css";
import { EnvironmentId, ProjectId, ThreadId } from "@tabs/contracts";
import { afterEach, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import { useComposerDraftStore } from "../../composerDraftStore";
import { composerDraftActions, scopedComposerThreadId } from "../../state/composerDrafts";
import { applyTestColorScheme, resetTestColorScheme } from "../../test/colorScheme";
import { IssueIntakeDialog } from "./IssueIntakeDialog";

const { handleNewThread } = vi.hoisted(() => ({ handleNewThread: vi.fn() }));
vi.mock("../../hooks/useHandleNewThread", () => ({
  useHandleNewThread: () => ({ handleNewThread }),
}));

const project = {
  id: ProjectId.make("catalog"),
  environmentId: EnvironmentId.make("local"),
  name: "Catalog",
};

afterEach(() => {
  handleNewThread.mockReset();
  resetTestColorScheme();
});

it.each([
  { theme: "light", width: 960, height: 760 },
  { theme: "dark", width: 360, height: 440 },
] as const)(
  "keeps the footer inside the dialog in $theme mode",
  async ({ theme, width, height }) => {
    applyTestColorScheme(theme);
    await page.viewport(width, height);
    const onClose = vi.fn();
    const view = await render(<IssueIntakeDialog project={project} onClose={onClose} />);
    try {
      const dialog = page.getByRole("dialog", { name: "Start from an issue" });
      const issueLink = dialog.getByLabelText("Issue link");
      const openDraft = dialog.getByRole("button", { name: "Open plan draft" });
      await expect.element(issueLink).toHaveFocus();
      await expect.element(openDraft).toBeInViewport();
      await expect
        .poll(() => {
          const shell = dialog.element().getBoundingClientRect();
          const button = openDraft.element().getBoundingClientRect();
          return (
            button.bottom <= shell.bottom &&
            button.top >= shell.top &&
            button.left >= shell.left &&
            button.right <= shell.right
          );
        })
        .toBe(true);

      await userEvent.keyboard("{Tab}");
      await expect.element(dialog.getByLabelText("Issue title")).toHaveFocus();
      await userEvent.keyboard("{Tab}");
      const criteria = dialog.getByLabelText("Acceptance criteria");
      await expect.element(criteria).toHaveFocus();
      await expect.element(criteria).toBeInViewport();

      await userEvent.keyboard("{Escape}");
      expect(onClose).toHaveBeenCalledOnce();
    } finally {
      await view.unmount();
    }
  },
);

it("helps the user correct the link and opens an editable plan draft", async () => {
  const threadId = ThreadId.make("issue-draft-browser-test");
  const key = scopedComposerThreadId(project.environmentId, threadId);
  composerDraftActions.setPrompt(key, "Existing draft");
  handleNewThread.mockResolvedValue(threadId);
  const onClose = vi.fn();
  const view = await render(<IssueIntakeDialog project={project} onClose={onClose} />);
  try {
    const dialog = page.getByRole("dialog", { name: "Start from an issue" });
    const issueLink = dialog.getByLabelText("Issue link");
    const openDraft = dialog.getByRole("button", { name: "Open plan draft" });
    await issueLink.fill("http://example.com/issue/42");
    await openDraft.click();
    await expect.element(dialog.getByRole("alert")).toHaveTextContent("Enter a valid HTTPS link");
    await expect.element(issueLink).toHaveFocus();
    expect(handleNewThread).not.toHaveBeenCalled();

    await issueLink.fill("https://example.com/issue/42");
    await openDraft.click();
    const title = dialog.getByLabelText("Issue title");
    await expect.element(title).toHaveFocus();
    await title.fill("Keep the selected folder");
    await dialog
      .getByLabelText("Acceptance criteria")
      .fill("The folder stays selected on restart.");
    await openDraft.click();
    await expect.poll(() => onClose.mock.calls.length).toBe(1);
    expect(handleNewThread).toHaveBeenCalledExactlyOnceWith(project.id, {
      environmentId: project.environmentId,
    });
    const draft = useComposerDraftStore.getState().draftsByThreadId[key];
    expect(draft?.prompt).toContain("Existing draft\n\nIssue: Keep the selected folder");
    expect(draft?.prompt).toContain("The folder stays selected on restart.");
    expect(draft?.interactionMode).toBe("plan");
  } finally {
    await view.unmount();
    composerDraftActions.clearDraftThread(key);
  }
});
