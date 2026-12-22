import "../index.css";
import { EnvironmentId, ProjectId, RunId, ThreadId } from "@tabs/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, test, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";
import BranchToolbar from "./BranchToolbar";
import { toastManager } from "./ui/toast";
import { appAtomRegistry, AppAtomRegistryProvider } from "../state/atomRegistry";
import { readModelStateAtom } from "../state/readModel";
import {
  createScopedComposerDraftActions,
  initializeComposerDraftsState,
  scopedComposerThreadId,
} from "../state/composerDrafts";
import { useComposerDraftStore } from "../composerDraftStore";
import type { Project, Thread } from "../types";

const fixtures = vi.hoisted(() => ({
  checkout: vi.fn(),
  createBranch: vi.fn(),
  createRef: vi.fn(),
  status: vi.fn(),
  branches: vi.fn(),
  dispatch: vi.fn(),
  submit: vi.fn(),
}));
vi.mock("@tanstack/react-router", async (original) => ({
  ...(await original<typeof import("@tanstack/react-router")>()),
  useParams: () => ({ environmentId: env, threadId: id }),
}));
vi.mock("../connection/environmentApiRegistry", async (original) => ({
  ...(await original<typeof import("../connection/environmentApiRegistry")>()),
  environmentApi: async () => ({
    git: {
      checkout: fixtures.checkout,
      createBranch: fixtures.createBranch,
      status: fixtures.status,
      listBranches: fixtures.branches,
    },
    vcs: { createRef: fixtures.createRef },
    orchestration: { dispatchCommand: fixtures.dispatch },
  }),
  connectedEnvironmentIds: () => ["machine-local"],
  environmentConfig: () => ({ environment: { environmentId: "machine-local", label: "This Mac" } }),
  onEnvironmentApiRegistryEvent: () => () => {},
}));
initializeComposerDraftsState();
const env = EnvironmentId.make("machine-local");
const id = ThreadId.make("draft-scoped-toolbar");
const project: Project = {
  id: ProjectId.make("toolbar-project"),
  environmentId: env,
  name: "Toolbar project",
  cwd: "/repo",
  defaultModelSelection: null,
  expanded: true,
  scripts: [],
};
async function mount(state: "draft" | "idle" | "running" = "draft", width = 900) {
  useComposerDraftStore.setState({
    draftsByThreadId: {},
    draftThreadsByThreadId: {},
    projectDraftThreadIdByProjectId: {},
  });
  createScopedComposerDraftActions(env).setProjectDraftThreadId(project.id, id);
  appAtomRegistry.set(readModelStateAtom, {
    projects: [project],
    threads:
      state !== "draft"
        ? [
            {
              id,
              environmentId: env,
              projectId: project.id,
              branch: "main",
              worktreePath: null,
              activeRunId: state === "running" ? RunId.make("active-run") : null,
            } as Thread,
          ]
        : [],
    threadsHydrated: true,
  });
  fixtures.status.mockResolvedValue({ branch: "main" });
  fixtures.branches.mockResolvedValue({
    isRepo: true,
    branches: [
      { name: "main", current: true, isDefault: true, worktreePath: "/repo" },
      { name: "feature/base", current: false, isDefault: false, worktreePath: null },
      { name: "feature/linked", current: false, isDefault: false, worktreePath: "/linked" },
      {
        name: "origin/main",
        current: false,
        isRemote: true,
        remoteName: "origin",
        isDefault: false,
        worktreePath: null,
      },
    ],
  });
  fixtures.checkout.mockResolvedValue(undefined);
  fixtures.createBranch.mockResolvedValue(undefined);
  fixtures.dispatch.mockResolvedValue(undefined);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const screen = await render(
    <AppAtomRegistryProvider>
      <QueryClientProvider client={client}>
        <form
          style={{ width }}
          onSubmit={(event) => {
            event.preventDefault();
            fixtures.submit();
          }}
        >
          <BranchToolbar
            threadId={id}
            environmentId={env}
            envLocked={false}
            onEnvModeChange={(mode) =>
              createScopedComposerDraftActions(env).setDraftThreadContext(id, { envMode: mode })
            }
          />
        </form>
      </QueryClientProvider>
    </AppAtomRegistryProvider>,
  );
  return { screen, client };
}

async function chooseExistingBranch(name = "feature/base") {
  await page.getByRole("combobox", { name: "Branch or worktree" }).click();
  await page.getByRole("option", { name }).click();
}

async function chooseNewBranch() {
  await page.getByRole("combobox", { name: "Branch or worktree" }).click();
  await page.getByPlaceholder("Search branches...").fill("feature/new");
  await page.getByRole("option", { name: 'Create new branch "feature/new"' }).click();
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.resetAllMocks();
  document.body.innerHTML = "";
});

test("hides the redundant local machine selector and keeps scoped Git controls", async () => {
  const { screen, client } = await mount();
  await expect.element(page.getByLabelText("Run on machine")).not.toBeInTheDocument();
  await expect.element(page.getByRole("combobox", { name: "Workspace mode" })).toBeVisible();
  await expect.element(page.getByRole("combobox", { name: "Branch or worktree" })).toBeVisible();
  await screen.unmount();
  client.clear();
});

test("selecting a base for a new worktree updates the owning draft without checking out the project", async () => {
  const { screen, client } = await mount();
  await page.getByRole("combobox", { name: "Workspace mode" }).click();
  await page.getByRole("option", { name: "New worktree", exact: true }).click();
  await chooseExistingBranch();
  await expect
    .poll(
      () =>
        useComposerDraftStore.getState().draftThreadsByThreadId[scopedComposerThreadId(env, id)]
          ?.branch,
    )
    .toBe("feature/base");
  expect(fixtures.submit).not.toHaveBeenCalled();
  expect(fixtures.checkout).not.toHaveBeenCalled();
  expect(fixtures.dispatch).not.toHaveBeenCalled();
  await screen.unmount();
  client.clear();
});

test.each([
  { target: "an existing branch", choose: () => chooseExistingBranch() },
  { target: "a new branch", choose: chooseNewBranch },
  { target: "a linked worktree", choose: () => chooseExistingBranch("feature/linked") },
])("keeps the active turn running when selecting $target", async ({ choose }) => {
  const { screen, client } = await mount("running");
  const add = vi.spyOn(toastManager, "add").mockReturnValue("active-turn");
  const originalDraft = createScopedComposerDraftActions(env).getDraftThread(id);
  await choose();
  const trigger = page.getByRole("combobox", { name: "Branch or worktree" });
  await expect.element(trigger).toBeEnabled();
  expect(fixtures.dispatch).not.toHaveBeenCalled();
  expect(fixtures.checkout).not.toHaveBeenCalled();
  expect(fixtures.createRef).not.toHaveBeenCalled();
  expect(fixtures.createBranch).not.toHaveBeenCalled();
  expect(fixtures.submit).not.toHaveBeenCalled();
  expect(add).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ type: "warning" }));
  const warning = add.mock.calls[0]?.[0];
  const message = [warning?.title, warning?.description].join(" ");
  expect(message).toMatch(/finish/i);
  expect(message).toMatch(/stop/i);
  expect(createScopedComposerDraftActions(env).getDraftThread(id)).toEqual(originalDraft);
  expect(appAtomRegistry.get(readModelStateAtom).threads[0]).toMatchObject({
    activeRunId: RunId.make("active-run"),
    branch: "main",
    worktreePath: null,
  });
  await expect.element(trigger).toHaveTextContent("main");
  await screen.unmount();
  client.clear();
});

test("guards a picker opened before the sidebar reported work without a run ID", async () => {
  const { screen, client } = await mount("idle");
  const add = vi.spyOn(toastManager, "add").mockReturnValue("waiting-for-tool");
  const trigger = page.getByRole("combobox", { name: "Branch or worktree" });
  await trigger.click();
  const target = page.getByRole("option", { name: "feature/base", exact: true });
  await expect.element(target).toBeVisible();
  appAtomRegistry.update(readModelStateAtom, (state) => ({
    ...state,
    threads: state.threads.map((thread) => ({
      ...thread,
      sidebarWork: {
        running: true,
        needsAttention: false,
        lastSentAt: null,
        lastCompletedAt: null,
      },
    })),
  }));
  await target.click();
  await expect.element(trigger).toBeEnabled();
  expect(add).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      type: "warning",
      description: expect.stringMatching(/finish.*stop/i),
    }),
  );
  expect(fixtures.dispatch).not.toHaveBeenCalled();
  expect(fixtures.checkout).not.toHaveBeenCalled();
  expect(appAtomRegistry.get(readModelStateAtom).threads[0]).toMatchObject({
    activeRunId: null,
    sidebarWork: { running: true },
    branch: "main",
    worktreePath: null,
  });
  await expect.element(trigger).toHaveTextContent("main");
  await screen.unmount();
  client.clear();
});

test("checks out an existing branch before updating an idle thread", async () => {
  const { screen, client } = await mount("idle");
  fixtures.checkout.mockImplementationOnce(async () => {
    fixtures.status.mockResolvedValue({ branch: "feature/base" });
  });
  await chooseExistingBranch();
  await expect
    .element(page.getByRole("combobox", { name: "Branch or worktree" }))
    .toHaveTextContent("feature/base");
  expect(fixtures.checkout).toHaveBeenCalledExactlyOnceWith({
    cwd: "/repo",
    branch: "feature/base",
  });
  expect(fixtures.dispatch).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      type: "thread.metadata.update",
      threadId: id,
      expectedWorktreePath: null,
      branch: "feature/base",
      worktreePath: null,
    }),
  );
  expect(fixtures.checkout.mock.invocationCallOrder[0]).toBeLessThan(
    fixtures.dispatch.mock.invocationCallOrder[0]!,
  );
  await screen.unmount();
  client.clear();
});

test("identifies the previous worktree when moving an idle thread between checkouts", async () => {
  const { screen, client } = await mount("idle");
  fixtures.status.mockImplementation(async ({ cwd }: { cwd: string }) => ({
    branch: cwd === "/linked" ? "feature/linked" : "main",
  }));
  await chooseExistingBranch("feature/linked");
  const trigger = page.getByRole("combobox", { name: "Branch or worktree" });
  await expect.element(trigger).toBeEnabled();
  await expect.element(trigger).toHaveTextContent("feature/linked");
  expect(fixtures.dispatch).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      type: "thread.metadata.update",
      threadId: id,
      expectedWorktreePath: null,
      branch: "feature/linked",
      worktreePath: "/linked",
    }),
  );
  await chooseExistingBranch("main");
  await expect.element(trigger).toBeEnabled();
  await expect.element(trigger).toHaveTextContent("main");
  expect(fixtures.dispatch).toHaveBeenCalledTimes(2);
  expect(fixtures.dispatch).toHaveBeenLastCalledWith(
    expect.objectContaining({
      type: "thread.metadata.update",
      threadId: id,
      expectedWorktreePath: "/linked",
      branch: "main",
      worktreePath: null,
    }),
  );
  expect(fixtures.checkout).not.toHaveBeenCalled();
  expect(fixtures.createRef).not.toHaveBeenCalled();
  await screen.unmount();
  client.clear();
});

test("waits for a single create-and-switch request before updating an idle thread", async () => {
  const { screen, client } = await mount("idle");
  let finishSwitch!: (result: { refName: string }) => void;
  fixtures.createRef.mockReturnValueOnce(
    new Promise<{ refName: string }>((resolve) => {
      finishSwitch = resolve;
    }),
  );
  await chooseNewBranch();
  const trigger = page.getByRole("combobox", { name: "Branch or worktree" });
  await expect.element(trigger).toBeDisabled();
  expect(fixtures.dispatch).not.toHaveBeenCalled();
  expect(fixtures.createRef).toHaveBeenCalledExactlyOnceWith({
    cwd: "/repo",
    refName: "feature/new",
    switchRef: true,
  });
  fixtures.status.mockResolvedValue({ branch: "feature/new" });
  finishSwitch({ refName: "feature/new" });
  await expect.element(trigger).toBeEnabled();
  await expect.element(trigger).toHaveTextContent("feature/new");
  expect(fixtures.createBranch).not.toHaveBeenCalled();
  expect(fixtures.checkout).not.toHaveBeenCalled();
  expect(fixtures.dispatch).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      type: "thread.metadata.update",
      threadId: id,
      expectedWorktreePath: null,
      branch: "feature/new",
      worktreePath: null,
    }),
  );
  expect(fixtures.createRef.mock.invocationCallOrder[0]).toBeLessThan(
    fixtures.dispatch.mock.invocationCallOrder[0]!,
  );
  await screen.unmount();
  client.clear();
});

test.each(["checkout", "createRef"] as const)(
  "restores the original branch and reports why %s was refused",
  async (operation) => {
    const { screen, client } = await mount("idle");
    const add = vi.spyOn(toastManager, "add").mockReturnValue("checkout-refused");
    const detail = "Another thread is still working in this checkout.";
    fixtures[operation].mockRejectedValueOnce({ detail });
    const originalDraft = createScopedComposerDraftActions(env).getDraftThread(id);
    if (operation === "createRef") await chooseNewBranch();
    else await chooseExistingBranch();

    await expect.poll(() => add.mock.calls.length).toBe(1);
    const trigger = page.getByRole("combobox", { name: "Branch or worktree" });
    await expect.element(trigger).toBeEnabled();
    await expect.element(trigger).toHaveTextContent("main");
    expect(add).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ type: "error", description: detail }),
    );
    expect(fixtures.dispatch).not.toHaveBeenCalled();
    expect(fixtures.createRef).toHaveBeenCalledTimes(operation === "createRef" ? 1 : 0);
    expect(fixtures.createBranch).not.toHaveBeenCalled();
    expect(fixtures.checkout).toHaveBeenCalledTimes(operation === "checkout" ? 1 : 0);
    expect(createScopedComposerDraftActions(env).getDraftThread(id)).toEqual(originalDraft);
    expect(appAtomRegistry.get(readModelStateAtom).threads[0]?.branch).toBe("main");
    await screen.unmount();
    client.clear();
  },
);

test("keeps workspace and branch targets separate in a narrow composer", async () => {
  const { screen, client } = await mount("draft", 340);
  await expect.element(page.getByRole("combobox", { name: "Branch or worktree" })).toBeVisible();
  const mode = document.querySelector('[aria-label="Workspace mode"]')!.getBoundingClientRect();
  const branch = document
    .querySelector('[aria-label="Branch or worktree"]')!
    .getBoundingClientRect();
  expect(mode.right <= branch.left || mode.bottom <= branch.top || branch.bottom <= mode.top).toBe(
    true,
  );
  await page.getByRole("combobox", { name: "Workspace mode" }).click();
  await expect
    .element(page.getByRole("option", { name: "New worktree", exact: true }))
    .toBeVisible();
  await page.getByRole("option", { name: "Current checkout", exact: true }).click();
  await screen.unmount();
  client.clear();
});

test("toggles the remote base without checking out the primary repository", async () => {
  const { screen, client } = await mount();
  await page.getByRole("combobox", { name: "Workspace mode" }).click();
  await page.getByRole("option", { name: "New worktree", exact: true }).click();
  await page.getByRole("combobox", { name: "Branch or worktree" }).click();
  const remote = page.getByRole("switch", { name: "Start from remote" });
  await remote.click();
  await expect
    .poll(() => createScopedComposerDraftActions(env).getDraftThread(id)?.branch)
    .toBe("refs/remotes/origin/main");
  await remote.click();
  await expect
    .poll(() => createScopedComposerDraftActions(env).getDraftThread(id)?.branch)
    .toBe("main");
  expect(fixtures.checkout).not.toHaveBeenCalled();
  expect(fixtures.createRef).not.toHaveBeenCalled();
  expect(fixtures.submit).not.toHaveBeenCalled();
  await screen.unmount();
  client.clear();
});
