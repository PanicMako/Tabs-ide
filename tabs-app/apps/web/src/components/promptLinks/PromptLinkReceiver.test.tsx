// @vitest-environment happy-dom
import { act, StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { PromptLinkReceiver } from "./PromptLinkReceiver";
import { enqueuePromptLink, finishPromptLink, readPendingPromptLink } from "./promptLinkInbox";

const fixtures = vi.hoisted(() => ({
  ensureScratch: vi.fn(async () => ({ projectId: "scratch" })),
  navigate: vi.fn(async () => {}),
  newThread: vi.fn(async () => "new-thread"),
  model: vi.fn(),
  warn: vi.fn(),
  confirm: vi.fn(async () => false),
  projection: vi.fn(async () => ({ thread: { deletedAt: null } })),
  checkout: vi.fn(async () => ({ branch: "pr-7", worktreePath: "/wt", isOnPullRequestHead: true })),
  prThreads: vi.fn(async () => ({ threads: [] as unknown[] })),
  clone: vi.fn(async () => ({ cwd: "/cloned" })),
  dispatch: vi.fn(async () => ({ sequence: 1 })),
  setPrompt: vi.fn(),
  draft: { prompt: "Existing" },
  projects: [] as unknown[],
  threads: [] as unknown[],
  location: { pathname: "/", searchStr: "", hash: "", href: "/" },
  params: undefined as { environmentId: string; threadId: string } | undefined,
}));

vi.mock("@tanstack/react-router", () => ({
  useLocation: () => fixtures.location,
  useNavigate: () => fixtures.navigate,
  useParams: () => fixtures.params,
}));
vi.mock("../../hooks/useHandleNewThread", () => ({
  useHandleNewThread: () => ({ handleNewThread: fixtures.newThread }),
}));
vi.mock("../../i18n/I18nProvider", () => ({ useT: () => (text: string) => text }));
vi.mock("../../lib/customConfirm", () => ({ showCustomConfirm: fixtures.confirm }));
vi.mock("../../lib/settingsLayerStore", () => ({
  useSettingsLayerStore: { getState: () => ({ open: false }) },
}));
vi.mock("../../lib/utils", () => ({
  newCommandId: () => "command",
  newProjectId: () => "cloned-project",
}));
vi.mock("../../composerDraftStore", () => ({
  useComposerDraftStore: {
    getState: () => ({ draftsByThreadId: { "remote/thread": fixtures.draft } }),
  },
}));
vi.mock("../../state/composerDrafts", () => ({
  createScopedComposerDraftActions: (environmentId: string) => ({
    setPrompt: (threadId: string, prompt: string) =>
      fixtures.setPrompt(environmentId, threadId, prompt),
    setModelSelection: fixtures.model,
  }),
  scopedComposerThreadId: (environmentId: string, threadId: string) =>
    `${environmentId}/${threadId}`,
}));
vi.mock("../../state/threads", () => ({ projectsAtom: "projects", threadsAtom: "threads" }));
vi.mock("../../state/atomRegistry", () => ({
  appAtomRegistry: {
    get: (atom: string) => (atom === "projects" ? fixtures.projects : fixtures.threads),
  },
}));
vi.mock("../ui/toast", () => ({ toastManager: { add: fixtures.warn } }));
vi.mock("../ui/button", () => ({ Button: "button" }));
vi.mock("../ui/dialog", () => ({
  Dialog: ({ children }: { children: React.ReactNode }) => <div role="dialog">{children}</div>,
  DialogDescription: "p",
  DialogFooter: "footer",
  DialogHeader: "header",
  DialogPanel: "div",
  DialogPopup: "div",
  DialogTitle: "h1",
}));
vi.mock("../../connection/environmentApiRegistry", () => {
  const api = {
    git: { preparePullRequestThread: fixtures.checkout },
    orchestration: { getThreadProjection: fixtures.projection, dispatchCommand: fixtures.dispatch },
    projects: { ensureScratch: fixtures.ensureScratch },
    pullRequests: { linkedThreads: fixtures.prThreads },
    server: { cloneRepository: fixtures.clone },
  };
  return {
    connectedEnvironmentApi: (id: string) => (id === "primary" || id === "remote" ? api : null),
    getPrimaryEnvironmentId: () => "primary",
    environmentConfig: () => ({
      newProjectsRoot: "/projects",
      settings: {},
      providers: [
        {
          instanceId: "custom-codex",
          driver: "codex",
          enabled: true,
          installed: true,
          status: "ready",
          auth: { status: "authenticated" },
          models: [{ slug: "model-1", name: "Model One" }],
        },
      ],
    }),
  };
});

let div: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
  vi.clearAllMocks();
  fixtures.projects = [];
  fixtures.threads = [];
  fixtures.params = undefined;
  fixtures.location = { pathname: "/", searchStr: "", hash: "", href: "/" };
  fixtures.draft.prompt = "Existing";
  fixtures.confirm.mockResolvedValue(false);
  div = document.createElement("div");
  document.body.append(div);
  root = createRoot(div);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
});
afterEach(async () => {
  await act(async () => root.unmount());
  div.remove();
  for (let pending = readPendingPromptLink(); pending !== null; pending = readPendingPromptLink()) {
    finishPromptLink(pending);
  }
  vi.unstubAllGlobals();
});

const mount = (ready = true) =>
  act(async () =>
    root.render(
      <StrictMode>
        <PromptLinkReceiver ready={ready} />
      </StrictMode>,
    ),
  );
const submit = (url: string) =>
  act(async () => {
    expect(enqueuePromptLink(url)).toBe(true);
  });
const click = (label: string) =>
  act(async () => {
    const button = [...div.querySelectorAll("button")].find(
      (candidate) => candidate.textContent === label,
    );
    expect(button).toBeDefined();
    button?.click();
  });

it("waits for hydration and seeds one projectless draft with the cleaned text", async () => {
  await mount(false);
  await submit("tabs://new?prompt=read%E2%80%8B%20me");
  expect(fixtures.newThread).not.toHaveBeenCalled();
  await mount();
  expect(fixtures.ensureScratch).toHaveBeenCalledOnce();
  expect(fixtures.newThread).toHaveBeenCalledExactlyOnceWith("scratch", {
    environmentId: "primary",
    initialPrompt: "read me",
  });
  expect(fixtures.warn).toHaveBeenCalledWith(expect.objectContaining({ type: "warning" }));
});

it("opens the matching owning-environment project and selects its available model", async () => {
  fixtures.projects = [
    {
      id: "fork",
      environmentId: "primary",
      repositoryIdentity: {
        provider: "github",
        canonicalKey: "github.com/owner/repo",
        origin: { canonicalKey: "github.com/fork/repo" },
      },
      updatedAt: "2099-01-01T00:00:00.000Z",
    },
    {
      id: "match",
      environmentId: "remote",
      repositoryIdentity: { provider: "github", canonicalKey: "github.com/owner/repo" },
    },
  ];
  await mount();
  await submit(
    "https://buildwithtabs.com/new#prompt=Review&repo=Owner%2FRepo&provider=codex&model=Model%20One",
  );
  expect(fixtures.newThread).toHaveBeenCalledExactlyOnceWith("match", {
    environmentId: "remote",
    initialPrompt: "Review",
  });
  expect(fixtures.model).toHaveBeenCalledExactlyOnceWith("new-thread", {
    instanceId: "custom-codex",
    model: "model-1",
  });
});

it("matches a copied fork link to the checkout's own repository even with an older identity", async () => {
  fixtures.projects = [
    {
      id: "fork",
      environmentId: "primary",
      repositoryIdentity: {
        canonicalKey: "github.com/owner/repo",
        origin: { canonicalKey: "github.com/fork/repo" },
      },
    },
  ];
  await mount();
  await submit("tabs://new?prompt=Review&repo=fork%2Frepo");
  expect(fixtures.newThread).toHaveBeenCalledExactlyOnceWith("fork", {
    environmentId: "primary",
    initialPrompt: "Review",
  });
});

it("requires consent to replace the owning thread draft", async () => {
  await mount();
  const link = "tabs://threads/remote/thread?prompt=Replacement";
  await submit(link);
  expect(fixtures.confirm).toHaveBeenCalledOnce();
  expect(fixtures.setPrompt).not.toHaveBeenCalled();
  fixtures.confirm.mockResolvedValue(true);
  await submit(link);
  expect(fixtures.setPrompt).toHaveBeenCalledExactlyOnceWith("remote", "thread", "Replacement");
});

it("checks out a PR only after a separate explicit action", async () => {
  await mount();
  await submit("tabs://new?pr=owner%2Frepo%2F7&prompt=Review");
  expect(fixtures.clone).not.toHaveBeenCalled();
  await click("Clone repository");
  expect(fixtures.clone).toHaveBeenCalledOnce();
  expect(fixtures.checkout).not.toHaveBeenCalled();
  expect(fixtures.newThread).not.toHaveBeenCalled();
  await click("Create worktree");
  expect(fixtures.checkout).toHaveBeenCalledExactlyOnceWith({
    cwd: "/cloned",
    reference: "https://github.com/owner/repo/pull/7",
    mode: "worktree",
  });
  expect(fixtures.newThread).toHaveBeenCalledExactlyOnceWith("cloned-project", {
    environmentId: "primary",
    initialPrompt: "Review\n\nhttps://github.com/owner/repo/pull/7",
    branch: "pr-7",
    worktreePath: "/wt",
    envMode: "worktree",
  });
});

it("removes the scoped browser prompt from the address and replaces only after confirmation", async () => {
  fixtures.params = { environmentId: "remote", threadId: "thread" };
  fixtures.location = {
    pathname: "/remote/thread",
    searchStr: "?prompt=Replacement&diff=1",
    hash: "",
    href: "/remote/thread?prompt=Replacement&diff=1",
  };
  await mount();
  expect(fixtures.navigate).toHaveBeenCalledWith({ href: "/remote/thread?diff=1", replace: true });
  expect(fixtures.confirm).toHaveBeenCalledOnce();
  expect(fixtures.setPrompt).not.toHaveBeenCalled();
});

it("prefers an already linked thread on a connected environment over checking out the PR", async () => {
  fixtures.threads = [
    {
      id: "thread",
      environmentId: "remote",
      archivedAt: null,
      linkedPullRequest: { number: 7, url: "https://github.com/owner/repo/pull/7" },
    },
  ];
  await mount();
  await submit("tabs://new?pr=owner%2Frepo%2F7");
  expect(fixtures.navigate).toHaveBeenCalledWith({
    to: "/$environmentId/$threadId",
    params: { environmentId: "remote", threadId: "thread" },
  });
  expect(fixtures.checkout).not.toHaveBeenCalled();
  expect(fixtures.newThread).not.toHaveBeenCalled();
});
