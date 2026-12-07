import "../../../index.css";
import { afterEach, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import type { Thread } from "~/types";

const fake = vi.hoisted(() => ({
  available: true,
  loading: false,
  isT3: true,
  machine: "build-box",
  branch: "t3/fix-tunnel",
  running: false,
  allowPullRequests: true,
  ahead: null,
  pushed: false,
  pr: null,
  onThisMac: false,
  fetchedTo: null,
  canFetchHere: true,
  fetchBlocker: "not-pushed",
  localProject: { name: "tabs", cwd: "/Users/me/tabs" },
  busy: null,
  problems: {
    push: {
      title: "build-box is not signed in to GitHub",
      fix: "Sign in on that machine.",
      command: "gh auth login",
    },
  },
  next: "push",
  start: async () => undefined,
  openPr: () => undefined,
  confirmDialog: null,
}));
const initial = { ...fake };
afterEach(() => void Object.assign(fake, initial));
vi.mock("./useGitHandoff", () => ({ useGitHandoff: () => fake }));

import GitNextStep from "./GitNextStep";

const props = { thread: { id: "t" } as unknown as Thread, environmentId: "env" };

it("shows the real next step and explains itself", async () => {
  await render(<GitNextStep {...props} />);
  await expect.element(page.getByRole("button", { name: /Retry push/ })).toBeVisible();
  await page.getByRole("button", { name: "Why this?" }).click();
  await expect.element(page.getByText("Next: push it so others can see it")).toBeVisible();
  await expect
    .element(page.getByText("build-box is not signed in to GitHub").first())
    .toBeVisible();
  await userEvent.keyboard("{Escape}");
});

it("states the real reasons for every state", async () => {
  Object.assign(fake, {
    pushed: true,
    ahead: 0,
    pr: { url: "https://github.com/o/r/pull/7", number: 7 },
    next: "fetch",
    running: true,
    problems: {},
    fetchBlocker: null,
  });
  const view = await render(<GitNextStep {...props} />);
  await expect.element(page.getByRole("button", { name: /Fetch to this Mac/ })).toBeDisabled();
  await page.getByRole("button", { name: "Why this?" }).click();
  await expect
    .element(page.getByText("build-box is still working", { exact: false }).first())
    .toBeVisible();
  await expect.element(page.getByText("Pull request #7 is linked to this branch.")).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await view.unmount();
  Object.assign(fake, { loading: true });
  await render(<GitNextStep {...props} />);
  await expect.element(page.getByLabelText("Reading Git state")).toBeVisible();
});

it("renders nothing without a worktree", async () => {
  Object.assign(fake, { available: false });
  const view = await render(<GitNextStep {...props} />);
  expect(view.container.querySelector("[data-slot='smart-handoff']")).toBeNull();
});
