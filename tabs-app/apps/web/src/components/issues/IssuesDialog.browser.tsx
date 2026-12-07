import "../../index.css";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  EnvironmentId,
  IssueTrackerAccountId,
  ProjectId,
  ThreadId,
  type IssueDetail,
  type IssueRef,
  type IssueTrackerBindProjectInput,
  type IssueTrackerConnection,
  type IssueTrackerConnectionList,
  type ServerConfig,
} from "@tabs/contracts";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import { useState } from "react";
import type { Thread } from "../../types";
import { IssueTrackerSettings } from "../settings/IssueTrackerSettings";
import { IssuesDialog as RealIssuesDialog, type IssuesLayoutOverride } from "./IssuesDialog";
import type { IssuesDialogProps } from "./useIssueWorkspace";
import { AppAtomRegistryProvider } from "../../state/atomRegistry";
import { mockFieldDictation } from "../../test/mockFieldDictation";
import { environmentApi } from "../../connection/environmentApiRegistry";

vi.mock("../../speech/browserVoiceInput", { spy: true });
vi.mock("../../speech/primaryVoiceConnection", { spy: true });

const api = vi.hoisted(() => ({
  issueTrackers: { list: vi.fn(), connect: vi.fn(), bindProject: vi.fn() },
  issues: {
    trackers: vi.fn(),
    list: vi.fn(),
    detail: vi.fn(),
    comments: vi.fn(),
    comment: vi.fn(),
    templates: vi.fn(),
    create: vi.fn(),
    connectLinear: vi.fn(),
    resolveUrl: vi.fn(),
    setState: vi.fn(),
    setReaction: vi.fn(),
    update: vi.fn(),
  },
}));
const environments = vi.hoisted(() => ({
  project: undefined as ServerConfig | undefined,
  primary: undefined as ServerConfig | undefined,
  remote: new Map<string, ServerConfig>(),
  remoteApi: { issueTrackers: { list: vi.fn(), connect: vi.fn(), bindProject: vi.fn() } },
}));
vi.mock("../../connection/environmentApiRegistry", async (importOriginal) => {
  const { Atom } = await import("@tabs/client-runtime/state");
  return {
    ...(await importOriginal<typeof import("../../connection/environmentApiRegistry")>()),
    environmentApi: vi.fn(async () => api),
    environmentConfig: () => environments.project,
    connectedEnvironmentApi: () => environments.remoteApi,
    remoteEnvironmentConfigsAtom: Atom.make(() => environments.remote),
  };
});
vi.mock("../../state/settings", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../state/settings")>()),
  useServerConfig: () => environments.primary ?? null,
}));
vi.mock("../../nativeApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../nativeApi")>()),
  readNativeApi: () => api,
}));

beforeEach(() => {
  localStorage.removeItem("tabs.issues.layout");
});

/** The Classic tests render the original layout through the test-only override. */
function IssuesDialog(props: IssuesDialogProps & { layoutOverride?: IssuesLayoutOverride }) {
  return <RealIssuesDialog layoutOverride="classic" {...props} />;
}

const environmentId = EnvironmentId.make("local-environment");
const projectId = ProjectId.make("issue-project");
const scope = { projectId, tracker: "github", host: "github.com", scope: "tabs/example" } as const;
const reference = { ...scope, key: "42" };
const issue: IssueDetail = {
  ...reference,
  displayKey: "#42",
  title: "Restore keyboard focus",
  url: "https://github.com/tabs/example/issues/42",
  state: { name: "Open", category: "open" },
  createdAt: "2026-11-25T10:00:00Z",
  updatedAt: "2026-11-25T10:00:00Z",
  labels: ["accessibility"],
  assignees: [],
  body: "Focus should return to the search field.",
  comments: [],
  nextCommentCursor: "older",
  states: [
    { name: "Open", category: "open" },
    { name: "Closed as completed", category: "closed" },
  ],
};

it("loads issues and comments, posts a comment, and links an existing conversation", async () => {
  const thread = {
    id: ThreadId.make("thread-1"),
    title: "Audit focus order",
    archivedAt: null,
  } as Thread;
  const onLinkThread = vi.fn(async () => {});
  const onStartAgent = vi.fn(async () => {});
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  api.issues.trackers.mockResolvedValue([scope]);
  api.issues.list.mockResolvedValue({ entries: [issue], errors: [], nextCursor: null });
  api.issues.detail.mockResolvedValue(issue);
  api.issues.comments.mockResolvedValue({
    comments: [
      {
        id: "older-comment",
        author: "Avery",
        body: "I reproduced this with Tab.",
        createdAt: issue.createdAt,
      },
    ],
    nextCursor: null,
  });
  api.issues.comment.mockResolvedValue(undefined);
  const view = await render(
    <QueryClientProvider client={client}>
      <IssuesDialog
        projectId={projectId}
        environmentId={environmentId}
        projectName="Tabs"
        initialIssue={null}
        threads={[{ ...thread, linkedIssue: { ...reference, key: "11" } }]}
        multipleThreadLinks
        onClose={() => {}}
        onStartAgent={onStartAgent}
        onOpenThread={async () => {}}
        onLinkThread={onLinkThread}
        onUnlinkThread={async () => {}}
      />
    </QueryClientProvider>,
  );
  try {
    await page.getByRole("button", { name: /Restore keyboard focus/ }).click();
    await expect.element(page.getByText(issue.body)).toBeVisible();
    expect(api.issues.detail).toHaveBeenCalledWith(reference);
    await page.getByRole("button", { name: "More comments" }).click();
    await expect.element(page.getByText("I reproduced this with Tab.")).toBeVisible();
    await page
      .getByRole("textbox", { name: "Write a comment" })
      .fill("Testing with a screen reader.");
    await page.getByRole("button", { name: "Post comment" }).click();
    expect(api.issues.comment).toHaveBeenCalledWith({
      ...reference,
      body: "Testing with a screen reader.",
    });
    await page.getByRole("button", { name: "Link conversation" }).click();
    await page.getByRole("button", { name: thread.title }).click();
    expect(onLinkThread).toHaveBeenCalledWith(thread.id, {
      ref: reference satisfies IssueRef,
      displayKey: issue.displayKey,
      title: issue.title,
    });
    await page.getByRole("button", { name: "Start agent work" }).click();
    expect(onStartAgent).toHaveBeenCalledWith(issue);
  } finally {
    await view.unmount();
    client.clear();
  }
});

it("replaces the selected issue comment text and posts the final transcript", async () => {
  const recording = mockFieldDictation();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  api.issues.trackers.mockResolvedValue([scope]);
  api.issues.detail.mockResolvedValue(issue);
  api.issues.list.mockResolvedValue({ entries: [issue], errors: [], nextCursor: null });
  api.issues.comment.mockClear();
  const view = await render(
    <AppAtomRegistryProvider>
      <QueryClientProvider client={client}>
        <IssuesDialog
          projectId={projectId}
          environmentId={environmentId}
          projectName="Tabs"
          initialIssue={reference}
          threads={[]}
          onClose={() => {}}
          onStartAgent={async () => {}}
          onOpenThread={async () => {}}
          onLinkThread={async () => {}}
          onUnlinkThread={async () => {}}
        />
      </QueryClientProvider>
    </AppAtomRegistryProvider>,
  );
  try {
    const textarea = page.getByRole("textbox", { name: "Write a comment" });
    await textarea.fill("Use arrows to focus");
    const field = textarea.element() as HTMLTextAreaElement;
    field.setSelectionRange(4, 10);
    await page
      .getByRole("group", { name: "Voice input for issue comment" })
      .getByRole("button", { name: /^Dictate/ })
      .click();
    await expect.element(textarea).toHaveAttribute("readonly");
    const submit = page.getByRole("button", { name: "Post comment" });
    await submit.click();
    await expect.poll(() => recording.transcribe.mock.calls.length).toBe(1);
    expect(api.issues.comment).not.toHaveBeenCalled();
    recording.finish("Tab");
    await expect
      .poll(() => api.issues.comment.mock.lastCall?.[0])
      .toEqual({
        ...reference,
        body: "Use Tab to focus",
      });
    expect(api.issues.comment).toHaveBeenCalledOnce();
  } finally {
    await view.unmount();
    client.clear();
    recording.restore();
  }
});

it("connects a Linear team and creates and updates an issue in the selected tracker", async () => {
  const linear = { projectId, tracker: "linear", host: "linear.app", scope: "TABS" } as const;
  const linearRef = { ...linear, key: "TABS-7" };
  const detail = {
    ...issue,
    ...linearRef,
    displayKey: "TABS-7",
    title: "Document the shortcut",
    url: "https://linear.app/tabs/issue/TABS-7",
    nextCommentCursor: null,
  };
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  api.issues.trackers.mockResolvedValue([scope]);
  api.issues.list.mockResolvedValue({ entries: [], errors: [], nextCursor: null });
  api.issues.detail.mockResolvedValue(detail);
  api.issues.templates.mockResolvedValue({ templates: [], blankIssuesEnabled: true });
  api.issues.create.mockResolvedValue({
    key: detail.key,
    displayKey: detail.displayKey,
    url: detail.url,
  });
  api.issues.update.mockResolvedValue(undefined);
  api.issues.setState.mockResolvedValue(undefined);
  api.issues.connectLinear.mockImplementation(async () => {
    api.issues.trackers.mockResolvedValue([scope, linear]);
  });
  const view = await render(
    <QueryClientProvider client={client}>
      <IssuesDialog
        projectId={projectId}
        environmentId={environmentId}
        projectName="Tabs"
        initialIssue={null}
        threads={[]}
        onClose={() => {}}
        onStartAgent={async () => {}}
        onOpenThread={async () => {}}
        onLinkThread={async () => {}}
        onUnlinkThread={async () => {}}
      />
    </QueryClientProvider>,
  );
  try {
    await page.getByRole("button", { name: "Connect Linear" }).click();
    await page.getByLabelText("Team key").fill("TABS");
    await page.getByLabelText("Linear API key").fill("fake-test-key");
    await page.getByRole("button", { name: "Save connection" }).click();
    expect(api.issues.connectLinear).toHaveBeenCalledWith({
      projectId,
      connection: { team: "TABS", token: "fake-test-key" },
    });

    await page.getByRole("combobox", { name: "Tracker", exact: true }).click();
    await page.getByRole("option", { name: "Linear", exact: true }).click();
    await page.getByRole("button", { name: "New issue" }).click();
    await page.getByLabelText("Title", { exact: true }).fill(detail.title);
    await page.getByRole("button", { name: "Create issue" }).click();
    expect(api.issues.create).toHaveBeenCalledWith({
      ...linear,
      title: detail.title,
      body: "",
      labels: [],
      assignees: [],
    });

    await expect.element(page.getByRole("heading", { name: detail.title })).toBeVisible();
    await page.getByRole("button", { name: "Edit", exact: true }).click();
    await page.getByLabelText("Title", { exact: true }).fill("Review shortcut documentation");
    await page.getByRole("button", { name: "Save changes" }).click();
    expect(api.issues.update).toHaveBeenCalledWith({
      ...linearRef,
      title: "Review shortcut documentation",
    });

    await page.getByRole("combobox", { name: "Issue status" }).click();
    await page.getByRole("option", { name: "Closed as completed" }).click();
    expect(api.issues.setState).toHaveBeenCalledWith({
      ...linearRef,
      state: "Closed as completed",
    });
  } finally {
    await view.unmount();
    client.clear();
  }
});

it("shows the empty tracker state and restores keyboard focus after Escape", async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  api.issues.trackers.mockResolvedValue([]);
  function Harness() {
    const [open, setOpen] = useState(false);
    return (
      <>
        <button type="button" onClick={() => setOpen(true)}>
          Project issues
        </button>
        {open && (
          <IssuesDialog
            projectId={projectId}
            environmentId={environmentId}
            projectName="Tabs"
            initialIssue={null}
            threads={[]}
            onClose={() => setOpen(false)}
            onStartAgent={async () => {}}
            onOpenThread={async () => {}}
            onLinkThread={async () => {}}
            onUnlinkThread={async () => {}}
          />
        )}
      </>
    );
  }
  const view = await render(
    <QueryClientProvider client={client}>
      <Harness />
    </QueryClientProvider>,
  );
  try {
    const trigger = page.getByRole("button", { name: "Project issues" });
    await trigger.click();
    await expect
      .element(
        page.getByText(
          "Add a GitHub, GitLab, Forgejo, Azure DevOps, or TanStack Source remote, or connect a Linear team.",
        ),
      )
      .toBeVisible();
    await userEvent.keyboard("{Escape}");
    await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
    await expect.element(trigger).toHaveFocus();
  } finally {
    await view.unmount();
    client.clear();
  }
});

const additionalId = IssueTrackerAccountId.make("6f37f294-e735-4322-9af2-750b8fe86510");
const remoteId = EnvironmentId.make("remote-issues");
const connectedAccount: IssueTrackerConnection = {
  tracker: "linear",
  host: "linear.app",
  displayName: "Linear",
  scopeNoun: "team",
  credential: { label: "Personal API key", helpUrl: null },
  connected: true,
  account: "Owner",
  detail: null,
  workspace: "Workspace One",
  scopes: [{ key: "WEB", name: "Frontend" }],
};
const additionalAccount: IssueTrackerConnection = {
  ...connectedAccount,
  accountId: additionalId,
  account: "Editor",
  workspace: "Workspace Two",
  scopes: [{ key: "INFRA", name: "Infrastructure" }],
};

function issueTrackerConfig(id: EnvironmentId, label: string) {
  return {
    environment: { environmentId: id, label, capabilities: { issueTrackerAccounts: true } },
  } as ServerConfig;
}

function accountList(accounts: readonly IssueTrackerConnection[]): IssueTrackerConnectionList {
  return { trackers: [connectedAccount], accounts, bindings: {}, accountBindings: {} };
}

it("binds a verified team and unbinds the expected account on the project environment", async () => {
  environments.project = issueTrackerConfig(remoteId, "Remote");
  let connections = accountList([additionalAccount]);
  api.issueTrackers.list.mockImplementation(async () => connections);
  api.issueTrackers.bindProject.mockClear();
  api.issueTrackers.bindProject.mockImplementation(async (input: IssueTrackerBindProjectInput) => {
    connections = {
      ...connections,
      accountBindings: input.binding ? { [projectId]: input.binding } : {},
    };
  });
  api.issues.trackers.mockResolvedValue([scope]);
  api.issues.list.mockResolvedValue({ entries: [], errors: [], nextCursor: null });
  const client = new QueryClient();
  const staleKey = ["issue-candidates", remoteId, projectId, "linear", "linear.app", "INFRA"];
  const otherKey = ["issue-candidates", environmentId, projectId, "linear", "linear.app", "INFRA"];
  client.setQueryData(staleKey, { labels: ["stale"] });
  client.setQueryData(otherKey, { labels: ["keep"] });
  const view = await render(
    <QueryClientProvider client={client}>
      <IssuesDialog
        projectId={projectId}
        environmentId={remoteId}
        projectName="Remote project"
        initialIssue={null}
        threads={[]}
        onClose={() => {}}
        onStartAgent={async () => {}}
        onOpenThread={async () => {}}
        onLinkThread={async () => {}}
        onUnlinkThread={async () => {}}
      />
    </QueryClientProvider>,
  );
  try {
    const settings = page.getByRole("button", { name: "Issue tracker settings" });
    await settings.click();
    expect(environmentApi).toHaveBeenCalledWith(remoteId);
    await expect
      .element(page.getByRole("heading", { name: "Issue tracker binding" }))
      .toHaveFocus();
    const account = page.getByRole("combobox", { name: "Issue tracker account" });
    const chooseTeam = page.getByRole("button", { name: "Save binding" });
    await expect.element(chooseTeam).toBeDisabled();
    // Use the Select primitive with a keyboard, including focus and option selection.
    await account.click();
    await userEvent.keyboard("{End}{Enter}");
    const team = page.getByRole("combobox", { name: "Issue tracker team" });
    await team.click();
    await userEvent.keyboard("{End}{Enter}");
    await chooseTeam.click();
    await expect
      .element(page.getByText(/Current binding: .*Workspace Two.*Infrastructure/))
      .toBeVisible();
    expect(api.issueTrackers.bindProject).toHaveBeenLastCalledWith({
      projectId,
      binding: { tracker: "linear", accountId: additionalId, scope: "INFRA" },
    });
    expect(client.getQueryData(staleKey)).toBeUndefined();
    expect(client.getQueryData(otherKey)).toEqual({ labels: ["keep"] });

    await page.getByRole("button", { name: "Unbind project" }).click();
    await expect
      .element(page.getByText("This project has no managed issue tracker binding."))
      .toBeVisible();
    expect(api.issueTrackers.bindProject).toHaveBeenLastCalledWith({
      projectId,
      binding: null,
      accountId: additionalId,
    });
    await page.getByRole("button", { name: "Done" }).click();
    await expect.element(settings).toHaveFocus();
    await expect.element(page.getByText("GitHub", { exact: true })).toBeVisible();
  } finally {
    environments.project = undefined;
    await view.unmount();
    client.clear();
  }
});

it("selects a connected environment, clears credential drafts, and confirms account removal", async () => {
  environments.primary = issueTrackerConfig(environmentId, "Local");
  environments.remote.set(remoteId, issueTrackerConfig(remoteId, "Remote"));
  const remote = environments.remoteApi.issueTrackers;
  const credential = "fixture-password";
  let connections = accountList([]);
  api.issueTrackers.list.mockResolvedValue(accountList([]));
  remote.list
    .mockRejectedValueOnce(new Error("Fixture list request failed"))
    .mockImplementation(async () => connections);
  remote.connect.mockClear();
  remote.connect
    .mockImplementationOnce(async () => {
      throw new Error(`raw failure for ${credential}`);
    })
    .mockImplementationOnce(async () => {
      connections = accountList([additionalAccount]);
      return additionalAccount;
    })
    .mockImplementationOnce(async () => {
      connections = accountList([]);
      return additionalAccount;
    })
    .mockRejectedValueOnce(
      Object.assign(new Error("Forbidden"), { requiredScope: "settings:write" }),
    );
  const client = new QueryClient();
  const view = await render(
    <QueryClientProvider client={client}>
      <IssueTrackerSettings />
    </QueryClientProvider>,
  );
  try {
    const environment = page.getByRole("combobox", { name: "Issue tracker environment" });
    await page.getByRole("button", { name: "Replace key" }).click();
    await page.getByLabelText("Personal API key").fill("discarded-draft");
    await environment.click();
    await page.getByRole("option", { name: "Remote" }).click();
    await expect.element(page.getByLabelText("Personal API key")).not.toBeInTheDocument();
    await expect
      .element(page.getByRole("alert"))
      .toHaveTextContent("Could not load issue tracker accounts.");
    await page.getByRole("button", { name: "Retry" }).click();

    const add = page.getByRole("button", { name: "Add account" });
    await add.click();
    const key = page.getByLabelText("API key for the new account");
    await expect.element(key).toHaveFocus();
    await key.fill(credential);
    await userEvent.keyboard("{Enter}");
    await expect
      .element(page.getByRole("alert"))
      .toHaveTextContent("Could not save the issue tracker account.");
    await expect.element(key).toHaveValue("");
    await expect.element(page.getByText(credential, { exact: false })).not.toBeInTheDocument();

    await key.fill(credential);
    await page.getByRole("button", { name: "Save account" }).click();
    await expect.element(page.getByText("Account saved.")).toBeVisible();
    await expect.element(key).not.toBeInTheDocument();
    await expect.element(add).toHaveFocus();
    expect(remote.connect).toHaveBeenCalledWith({
      tracker: "linear",
      addAccount: true,
      token: credential,
    });

    const remove = page.getByRole("button", { name: /Remove.*Workspace Two/ });
    await remove.click();
    await expect.element(page.getByRole("alertdialog")).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await expect.element(page.getByRole("alertdialog")).not.toBeInTheDocument();
    expect(remote.connect).toHaveBeenCalledTimes(2);
    await expect.element(remove).toHaveFocus();
    await remove.click();
    await page.getByRole("button", { name: "Confirm" }).click();
    await expect.element(page.getByText("Account removed.")).toBeVisible();
    await expect.element(remove).not.toBeInTheDocument();
    expect(remote.connect).toHaveBeenLastCalledWith({
      tracker: "linear",
      accountId: additionalId,
      token: null,
    });

    await add.click();
    await key.fill(credential);
    await page.getByRole("button", { name: "Save account" }).click();
    await expect
      .element(page.getByRole("alert"))
      .toHaveTextContent("This connection needs settings write permission");
    await expect.element(key).toHaveValue("");
    await expect.element(add).toBeDisabled();
  } finally {
    environments.primary = undefined;
    environments.remote.clear();
    await view.unmount();
    client.clear();
  }
});

it("saves and reapplies named issue filters after closing the project dialog", async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const storageKey = `tabs.issues.savedViews:${JSON.stringify([environmentId, projectId])}`;
  localStorage.removeItem(storageKey);
  api.issues.trackers.mockResolvedValue([scope]);
  api.issues.list.mockResolvedValue({ entries: [issue], errors: [], nextCursor: null });

  function Harness() {
    const [open, setOpen] = useState(true);
    return (
      <>
        <button type="button" onClick={() => setOpen(true)}>
          Open issues
        </button>
        {open && (
          <IssuesDialog
            projectId={projectId}
            environmentId={environmentId}
            projectName="Tabs"
            initialIssue={null}
            threads={[]}
            onClose={() => setOpen(false)}
            onStartAgent={async () => {}}
            onOpenThread={async () => {}}
            onLinkThread={async () => {}}
            onUnlinkThread={async () => {}}
          />
        )}
      </>
    );
  }

  const view = await render(
    <QueryClientProvider client={client}>
      <Harness />
    </QueryClientProvider>,
  );
  const savedViews = page.getByRole("button", { name: "Saved views" });
  const search = page.getByRole("searchbox", { name: "Search issues" });
  try {
    await search.fill("keyboard");
    await userEvent.keyboard("{Enter}");
    await page.getByRole("combobox", { name: "Filter by status" }).click();
    await page.getByRole("option", { name: "Closed" }).click();
    await page.getByRole("combobox", { name: "Sort issues" }).click();
    await page.getByRole("option", { name: "Newest" }).click();
    await savedViews.click();
    await page.getByRole("menuitem", { name: "Save current view…" }).click();

    const name = page.getByRole("textbox", { name: "View name" });
    await expect.element(name).toHaveFocus();
    await name.fill("Recent keyboard fixes");
    await userEvent.keyboard("{Enter}");
    await expect.element(savedViews).toHaveFocus();
    await userEvent.keyboard("{Escape}");
    await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();

    await page.getByRole("button", { name: "Open issues" }).click();
    await expect.element(search).toHaveValue("");
    await savedViews.click();
    await page.getByRole("menuitem", { name: "Recent keyboard fixes" }).click();
    await page.getByRole("menuitem", { name: "Apply view" }).click();
    await expect.element(search).toHaveValue("keyboard");
    await expect
      .poll(() => api.issues.list.mock.lastCall?.[0])
      .toEqual({
        projectId,
        tracker: "github",
        state: "closed",
        sort: "created",
        query: "keyboard",
      });

    await savedViews.click();
    await page.getByRole("menuitem", { name: "Recent keyboard fixes" }).click();
    await page.getByRole("menuitem", { name: "Rename view…" }).click();
    await name.fill("Keyboard history");
    await userEvent.keyboard("{Enter}");
    await savedViews.click();
    await page.getByRole("menuitem", { name: "Keyboard history" }).click();
    await page.getByRole("menuitem", { name: "Delete view" }).click();
    await savedViews.click();
    await expect
      .element(page.getByRole("menuitem", { name: "Keyboard history" }))
      .not.toBeInTheDocument();
  } finally {
    await view.unmount();
    client.clear();
    localStorage.removeItem(storageKey);
  }
});

it("creates a GitLab issue from a project template on the selected environment", async () => {
  const gitlab = {
    projectId,
    tracker: "gitlab",
    host: "gitlab.example",
    scope: "org/group/project",
  } as const;
  const createdIssue = {
    ...issue,
    ...gitlab,
    url: "https://gitlab.example/org/group/project/-/issues/42",
    title: "Group project regression",
    nextCommentCursor: null,
  };
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  api.issues.trackers.mockResolvedValue([gitlab]);
  api.issues.list.mockResolvedValue({ entries: [], errors: [], nextCursor: null });
  api.issues.detail.mockResolvedValue(createdIssue);
  api.issues.create.mockResolvedValue({ key: "42", displayKey: "#42", url: createdIssue.url });
  api.issues.templates.mockResolvedValue({
    blankIssuesEnabled: true,
    templates: [
      {
        key: "bug",
        name: "Bug report",
        about: "",
        title: "",
        body: "Steps to reproduce",
        labels: [],
        assignees: [],
      },
    ],
  });

  const view = await render(
    <QueryClientProvider client={client}>
      <IssuesDialog
        projectId={projectId}
        environmentId={environmentId}
        projectName="GitLab project"
        initialIssue={null}
        threads={[]}
        onClose={() => {}}
        onStartAgent={async () => {}}
        onOpenThread={async () => {}}
        onLinkThread={async () => {}}
        onUnlinkThread={async () => {}}
      />
    </QueryClientProvider>,
  );
  try {
    await page.getByRole("button", { name: "New issue" }).click();
    await page.getByRole("button", { name: "Bug report" }).click();
    const title = page.getByRole("textbox", { name: "Title" });
    await expect.element(title).toHaveFocus();
    await title.fill(createdIssue.title);
    await page.getByRole("button", { name: "Create issue" }).click();
    await expect.element(page.getByRole("heading", { name: createdIssue.title })).toBeVisible();
    expect(api.issues.templates).toHaveBeenCalledWith(gitlab);
    expect(api.issues.create).toHaveBeenCalledWith({
      ...gitlab,
      title: createdIssue.title,
      body: "Steps to reproduce",
      labels: [],
      assignees: [],
    });
    expect(api.issues.detail).toHaveBeenCalledWith({ ...gitlab, key: "42" });
  } finally {
    await view.unmount();
    client.clear();
  }
});

it("binds additional verified Linear teams and switches between bound teams in the dialog", async () => {
  const multiAccount: IssueTrackerConnection = {
    ...connectedAccount,
    scopes: [
      { key: "WEB", name: "Frontend" },
      { key: "OPS", name: "Operations" },
      { key: "DOCS", name: "Documentation" },
    ],
  };
  const webScope = { projectId, tracker: "linear", host: "linear.app", scope: "WEB" } as const;
  const opsScope = { projectId, tracker: "linear", host: "linear.app", scope: "OPS" } as const;
  const opsIssue: IssueDetail = {
    ...issue,
    ...opsScope,
    key: "OPS-9",
    displayKey: "OPS-9",
    title: "Scale incident queue",
    url: "https://linear.app/workspace-one/issue/OPS-9",
    nextCommentCursor: null,
  };
  let connections: IssueTrackerConnectionList = {
    trackers: [multiAccount],
    accounts: [],
    bindings: {},
    accountBindings: {},
  };
  let boundScopes = [scope];
  environments.project = issueTrackerConfig(environmentId, "Local");
  api.issueTrackers.list.mockImplementation(async () => connections);
  api.issueTrackers.bindProject.mockClear();
  api.issueTrackers.bindProject.mockImplementation(async (input: IssueTrackerBindProjectInput) => {
    connections = {
      ...connections,
      bindings: input.binding ? { [projectId]: input.binding } : {},
    };
    if (input.binding) {
      boundScopes = [
        scope,
        ...[input.binding.scope, ...(input.binding.additionalScopes ?? [])].map((team) => ({
          projectId,
          tracker: "linear" as const,
          host: "linear.app" as const,
          scope: team,
        })),
      ] as unknown as typeof boundScopes;
    } else {
      boundScopes = [scope];
    }
  });
  api.issues.trackers.mockImplementation(async () => boundScopes);
  api.issues.list.mockImplementation(async (input) => ({
    entries: input.scope === "OPS" ? [opsIssue] : [],
    errors: [],
    nextCursor: null,
  }));
  api.issues.detail.mockResolvedValue(opsIssue);
  api.issues.resolveUrl.mockResolvedValue({ ...opsScope, key: "OPS-9" });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });

  const view = await render(
    <QueryClientProvider client={client}>
      <IssuesDialog
        projectId={projectId}
        environmentId={environmentId}
        projectName="Multi-team project"
        initialIssue={null}
        threads={[]}
        onClose={() => {}}
        onStartAgent={async () => {}}
        onOpenThread={async () => {}}
        onLinkThread={async () => {}}
        onUnlinkThread={async () => {}}
      />
    </QueryClientProvider>,
  );
  try {
    await page.getByRole("button", { name: "Issue tracker settings" }).click();
    await page.getByRole("combobox", { name: "Issue tracker account" }).click();
    await page.getByRole("option", { name: /Linear/ }).click();
    await page.getByRole("combobox", { name: "Issue tracker team" }).click();
    await page.getByRole("option", { name: "Frontend (WEB)" }).click();

    await page.getByRole("checkbox", { name: "Operations (OPS)" }).click();
    await page.getByRole("button", { name: "Save binding" }).click();
    expect(api.issueTrackers.bindProject).toHaveBeenLastCalledWith({
      projectId,
      binding: { tracker: "linear", scope: "WEB", additionalScopes: ["OPS"] },
    });
    await expect
      .element(page.getByText(/Current binding: .*Workspace One.*Frontend, Operations/))
      .toBeVisible();

    await page.getByRole("button", { name: "Done" }).click();
    await page.getByRole("combobox", { name: "Tracker", exact: true }).click();
    await page.getByRole("option", { name: "Linear", exact: true }).click();
    const teamSelect = page.getByRole("combobox", { name: "Team", exact: true });
    await expect.element(teamSelect).toHaveTextContent("WEB");
    await teamSelect.click();
    await expect.element(page.getByRole("option", { name: "All teams" })).not.toBeInTheDocument();
    await page.getByRole("option", { name: "OPS", exact: true }).click();
    await expect
      .poll(() => api.issues.list.mock.lastCall?.[0])
      .toMatchObject({ projectId, tracker: "linear", scope: "OPS" });
    await expect.element(page.getByRole("button", { name: /Scale incident queue/ })).toBeVisible();

    await teamSelect.click();
    await page.getByRole("option", { name: "WEB", exact: true }).click();
    await page.getByRole("button", { name: "Open by URL" }).click();
    await page
      .getByRole("textbox", { name: "Issue URL" })
      .fill("https://linear.app/workspace-one/issue/OPS-9");
    await page.getByRole("button", { name: "Open issue" }).click();
    await expect.element(page.getByRole("heading", { name: opsIssue.title })).toBeVisible();
    await expect.element(teamSelect).toHaveTextContent("OPS");
    expect(webScope.scope).toBe("WEB");
  } finally {
    environments.project = undefined;
    await view.unmount();
    client.clear();
  }
});

it("browses all Linear teams and uses the selected issue or creation team for actions", async () => {
  const web = { projectId, tracker: "linear", host: "linear.app", scope: "WEB" } as const;
  const ops = { ...web, scope: "OPS" } as const;
  const webIssue = { ...issue, ...web, key: "WEB-1", displayKey: "WEB-1", title: "Web issue" };
  const opsIssue = {
    ...issue,
    ...ops,
    key: "OPS-2",
    displayKey: "OPS-2",
    title: "Operations issue",
  };
  const opsRef = { ...ops, key: opsIssue.key };
  environments.project = {
    environment: {
      environmentId,
      label: "Local",
      capabilities: { issueTrackerAccounts: true, linearAllTeams: true },
    },
  } as ServerConfig;
  api.issues.trackers.mockResolvedValue([web, ops]);
  api.issues.list.mockImplementation(async (input) => {
    if (!input.allLinearTeams) return { entries: [webIssue], errors: [], nextCursor: null };
    return input.cursor
      ? { entries: [opsIssue], errors: [], nextCursor: null }
      : { entries: [webIssue], errors: [], nextCursor: "all-next" };
  });
  api.issues.detail.mockResolvedValue(opsIssue);
  api.issues.templates.mockResolvedValue({ templates: [], blankIssuesEnabled: true });
  api.issues.templates.mockClear();
  api.issues.create.mockResolvedValue({ key: "OPS-3", displayKey: "OPS-3", url: opsIssue.url });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = await render(
    <QueryClientProvider client={client}>
      <IssuesDialog
        projectId={projectId}
        environmentId={environmentId}
        projectName="All teams"
        initialIssue={null}
        threads={[]}
        onClose={() => {}}
        onStartAgent={async () => {}}
        onOpenThread={async () => {}}
        onLinkThread={async () => {}}
        onUnlinkThread={async () => {}}
      />
    </QueryClientProvider>,
  );
  try {
    const teamSelect = page.getByRole("combobox", { name: "Team", exact: true });
    await expect.element(teamSelect).toHaveTextContent("WEB");
    await teamSelect.click();
    await userEvent.keyboard("{Home}{Enter}");
    await expect.element(teamSelect).toHaveTextContent("All teams");
    await expect.element(page.getByRole("button", { name: /Web issue/ })).toBeVisible();
    expect(api.issues.list.mock.lastCall?.[0]).toEqual({
      projectId,
      tracker: "linear",
      allLinearTeams: true,
      state: "open",
    });

    await page.getByRole("button", { name: "More issues" }).click();
    await page.getByRole("button", { name: /Operations issue/ }).click();
    await expect.element(page.getByRole("heading", { name: opsIssue.title })).toBeVisible();
    expect(api.issues.detail).toHaveBeenCalledWith(opsRef);
    expect(api.issues.list.mock.lastCall?.[0]).toMatchObject({
      allLinearTeams: true,
      cursor: "all-next",
    });

    await page.getByRole("button", { name: "New issue" }).click();
    await expect
      .element(page.getByRole("heading", { name: "Choose a team for the new issue" }))
      .toHaveFocus();
    expect(api.issues.templates).not.toHaveBeenCalled();
    await page.getByRole("combobox", { name: "New issue team" }).click();
    await page.getByRole("option", { name: "OPS", exact: true }).click();
    await page.getByRole("textbox", { name: "Title" }).fill("Another ops issue");
    await page.getByRole("button", { name: "Create issue" }).click();
    await expect
      .poll(() => api.issues.create.mock.lastCall?.[0])
      .toMatchObject({
        ...ops,
        title: "Another ops issue",
      });
    await expect.element(teamSelect).toHaveTextContent("All teams");

    await teamSelect.click();
    await page.getByRole("option", { name: "OPS", exact: true }).click();
    await expect.element(teamSelect).toHaveTextContent("OPS");
    await expect
      .poll(() => api.issues.list.mock.lastCall?.[0])
      .toEqual({
        projectId,
        tracker: "linear",
        scope: "OPS",
        state: "open",
      });
  } finally {
    environments.project = undefined;
    await view.unmount();
    client.clear();
  }
});

it("browses, creates, edits, comments on, and closes Forgejo issues in the dialog", async () => {
  const forgejo = {
    projectId,
    tracker: "forgejo",
    host: "codeberg.org",
    scope: "acme/web",
  } as const;
  const forgejoRef = { ...forgejo, key: "17" };
  const listedIssue: IssueDetail = {
    ...issue,
    ...forgejoRef,
    displayKey: "#17",
    title: "Restore Forgejo focus",
    url: "https://codeberg.org/acme/web/issues/17",
    states: [
      { name: "Open", category: "open" },
      { name: "Closed", category: "closed" },
    ],
    nextCommentCursor: null,
  };
  const createdIssue: IssueDetail = {
    ...listedIssue,
    key: "18",
    displayKey: "#18",
    title: "Created Forgejo issue",
    url: "https://codeberg.org/acme/web/issues/18",
    body: "Template body",
  };
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  api.issues.trackers.mockResolvedValue([forgejo]);
  api.issues.list.mockResolvedValue({ entries: [listedIssue], errors: [], nextCursor: null });
  api.issues.detail.mockResolvedValue(createdIssue);
  api.issues.templates.mockResolvedValue({
    blankIssuesEnabled: true,
    templates: [
      {
        key: "bug.md",
        name: "Bug report",
        about: "Report a bug",
        title: "",
        body: "Template body",
        labels: [],
        assignees: [],
      },
    ],
  });
  api.issues.create.mockResolvedValue({ key: "18", displayKey: "#18", url: createdIssue.url });
  api.issues.update.mockResolvedValue(undefined);
  api.issues.setState.mockResolvedValue(undefined);
  api.issues.comment.mockResolvedValue(undefined);

  const view = await render(
    <QueryClientProvider client={client}>
      <IssuesDialog
        projectId={projectId}
        environmentId={environmentId}
        projectName="Forgejo project"
        initialIssue={null}
        threads={[]}
        onClose={() => {}}
        onStartAgent={async () => {}}
        onOpenThread={async () => {}}
        onLinkThread={async () => {}}
        onUnlinkThread={async () => {}}
      />
    </QueryClientProvider>,
  );
  try {
    await expect.element(page.getByText("Forgejo", { exact: true })).toBeVisible();
    await expect.element(page.getByRole("button", { name: /Restore Forgejo focus/ })).toBeVisible();

    await page.getByRole("button", { name: "New issue" }).click();
    await page.getByRole("button", { name: /Bug report/ }).click();
    await page.getByRole("textbox", { name: "Title" }).fill("Created Forgejo issue");
    await page.getByRole("button", { name: "Create issue" }).click();
    await expect
      .element(page.getByRole("heading", { name: "Created Forgejo issue" }))
      .toBeVisible();
    expect(api.issues.create).toHaveBeenCalledWith({
      ...forgejo,
      title: "Created Forgejo issue",
      body: "Template body",
      labels: [],
      assignees: [],
    });

    await page.getByRole("button", { name: "Edit", exact: true }).click();
    await page.getByRole("textbox", { name: "Title" }).fill("Edited Forgejo issue");
    await page.getByRole("button", { name: "Save changes" }).click();
    expect(api.issues.update).toHaveBeenCalledWith({
      ...forgejo,
      key: "18",
      title: "Edited Forgejo issue",
    });

    await page.getByRole("combobox", { name: "Issue status" }).click();
    await page.getByRole("option", { name: "Closed" }).click();
    expect(api.issues.setState).toHaveBeenCalledWith({ ...forgejo, key: "18", state: "Closed" });

    await page.getByRole("textbox", { name: "Write a comment" }).fill("Confirmed on Forgejo.");
    await page.getByRole("button", { name: "Post comment" }).click();
    expect(api.issues.comment).toHaveBeenCalledWith({
      ...forgejo,
      key: "18",
      body: "Confirmed on Forgejo.",
    });
  } finally {
    await view.unmount();
    client.clear();
  }
});

it("prefills a Forgejo YAML issue form template when blank issues are disabled", async () => {
  const forgejo = {
    projectId,
    tracker: "forgejo",
    host: "codeberg.org",
    scope: "acme/web",
  } as const;
  const createdIssue: IssueDetail = {
    ...issue,
    ...forgejo,
    key: "23",
    displayKey: "#23",
    title: "[Bug]: Composer drops draft",
    url: "https://codeberg.org/acme/web/issues/23",
    labels: ["bug", "needs-triage"],
    assignees: ["theo"],
    body: "### Steps to reproduce\n\nRequired.",
    states: [
      { name: "Open", category: "open" },
      { name: "Closed", category: "closed" },
    ],
    nextCommentCursor: null,
  };
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  api.issues.trackers.mockResolvedValue([forgejo]);
  api.issues.list.mockResolvedValue({ entries: [], errors: [], nextCursor: null });
  api.issues.detail.mockResolvedValue(createdIssue);
  api.issues.templates.mockResolvedValue({
    blankIssuesEnabled: false,
    templates: [
      {
        key: "bug_report.yml",
        name: "Bug report",
        about: "Report broken behavior.",
        title: "[Bug]: ",
        body: "### Steps to reproduce\n\nRequired.",
        labels: ["bug", "needs-triage"],
        assignees: ["theo"],
      },
    ],
  });
  api.issues.create.mockResolvedValue({ key: "23", displayKey: "#23", url: createdIssue.url });

  const view = await render(
    <QueryClientProvider client={client}>
      <IssuesDialog
        projectId={projectId}
        environmentId={environmentId}
        projectName="Forgejo YAML project"
        initialIssue={null}
        threads={[]}
        onClose={() => {}}
        onStartAgent={async () => {}}
        onOpenThread={async () => {}}
        onLinkThread={async () => {}}
        onUnlinkThread={async () => {}}
      />
    </QueryClientProvider>,
  );
  try {
    await page.getByRole("button", { name: "New issue" }).click();
    await expect.element(page.getByRole("button", { name: "Blank issue" })).not.toBeInTheDocument();
    await page.getByRole("button", { name: /Bug report/ }).click();
    const title = page.getByRole("textbox", { name: "Title" });
    await expect.element(title).toHaveValue("[Bug]: ");
    await expect
      .element(page.getByRole("textbox", { name: "Description" }))
      .toHaveValue("### Steps to reproduce\n\nRequired.");
    await expect.element(page.getByLabelText("Labels")).toHaveValue("bug, needs-triage");
    await expect.element(page.getByLabelText("Assignees")).toHaveValue("theo");
    await title.fill("[Bug]: Composer drops draft");
    await page.getByRole("button", { name: "Create issue" }).click();
    await expect
      .element(page.getByRole("heading", { name: "[Bug]: Composer drops draft" }))
      .toBeVisible();
    expect(api.issues.create).toHaveBeenCalledWith({
      ...forgejo,
      title: "[Bug]: Composer drops draft",
      body: "### Steps to reproduce\n\nRequired.",
      labels: ["bug", "needs-triage"],
      assignees: ["theo"],
    });
  } finally {
    await view.unmount();
    client.clear();
  }
});

it("opens, edits, reacts to, and creates Azure Boards work items in the owning project", async () => {
  const azureScope = {
    projectId,
    tracker: "azure-devops",
    host: "dev.azure.com",
    scope: "examples/tools",
  } as const;
  const azureRef = { ...azureScope, key: "14" };
  const azureIssue: IssueDetail = {
    ...issue,
    ...azureRef,
    title: "Azure work item",
    url: "https://dev.azure.com/examples/tools/_workitems/edit/14",
    displayKey: "#14",
    states: [
      { name: "Active", category: "open" },
      { name: "Done", category: "closed" },
    ],
    state: { name: "Active", category: "open" },
    comments: [
      {
        id: "2",
        author: "Azure Member",
        body: "Confirmed",
        createdAt: issue.createdAt,
        reactions: [],
      },
    ],
    events: [
      {
        id: "update-2",
        actor: "Azure Member",
        kind: "labeled",
        detail: "confirmed",
        createdAt: issue.createdAt,
      },
    ],
    nextCommentCursor: null,
  };
  api.issues.trackers.mockResolvedValue([azureScope]);
  api.issues.list.mockResolvedValue({ entries: [azureIssue], nextCursor: null, errors: [] });
  api.issues.detail.mockResolvedValue(azureIssue);
  api.issues.setState.mockResolvedValue(undefined);
  api.issues.setReaction.mockResolvedValue(undefined);
  api.issues.update.mockResolvedValue(undefined);
  api.issues.templates.mockResolvedValue({ templates: [], blankIssuesEnabled: true });
  api.issues.create.mockResolvedValue({ key: "15", displayKey: "#15", url: azureIssue.url });
  api.issues.resolveUrl.mockResolvedValue(azureRef);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = await render(
    <QueryClientProvider client={client}>
      <IssuesDialog
        projectId={projectId}
        environmentId={environmentId}
        projectName="Azure Boards"
        initialIssue={null}
        threads={[]}
        onClose={() => {}}
        onStartAgent={async () => {}}
        onOpenThread={async () => {}}
        onLinkThread={async () => {}}
        onUnlinkThread={async () => {}}
      />
    </QueryClientProvider>,
  );
  try {
    await expect.element(page.getByRole("button", { name: /Azure work item/ })).toBeVisible();
    await expect.element(page.getByRole("button", { name: "New issue" })).toBeEnabled();
    await page.getByRole("button", { name: "Open by URL" }).click();
    const legacy = "https://examples.visualstudio.com/tools/_workitems/edit/14";
    await page.getByRole("textbox", { name: "Issue URL" }).fill(legacy);
    await page.getByRole("button", { name: "Open issue" }).click();
    await expect.element(page.getByRole("heading", { name: azureIssue.title })).toBeVisible();
    expect(api.issues.resolveUrl).toHaveBeenCalledWith({ projectId, url: legacy });
    expect(api.issues.detail).toHaveBeenCalledWith(azureRef);
    await expect.element(page.getByRole("button", { name: "Open in Azure DevOps" })).toBeVisible();
    await expect
      .element(page.getByText("added the confirmed label", { exact: false }))
      .toBeVisible();
    await page.getByRole("button", { name: "Edit", exact: true }).click();
    await page.getByRole("textbox", { name: "Title" }).fill("Updated Azure item");
    await page.getByRole("button", { name: "Save changes" }).click();
    await expect
      .poll(() => api.issues.update.mock.lastCall?.[0])
      .toEqual({
        ...azureRef,
        title: "Updated Azure item",
      });
    await page.getByRole("button", { name: "Add a reaction" }).click();
    await expect.element(page.getByRole("button", { name: "rocket" })).not.toBeInTheDocument();
    await page.getByRole("button", { name: "heart", exact: true }).click();
    await expect
      .poll(() => api.issues.setReaction.mock.lastCall?.[0])
      .toEqual({
        ...azureRef,
        subjectId: "2",
        content: "heart",
        reacted: true,
      });
    await page.getByRole("combobox", { name: "Issue status" }).click();
    await page.getByRole("option", { name: "Done", exact: true }).click();
    await expect
      .poll(() => api.issues.setState.mock.lastCall?.[0])
      .toEqual({
        ...azureRef,
        state: "Done",
      });

    await page.getByRole("button", { name: "New issue" }).click();
    await page.getByRole("textbox", { name: "Title" }).fill("Another Azure work item");
    await page.getByRole("button", { name: "Create issue" }).click();
    await expect
      .poll(() => api.issues.create.mock.lastCall?.[0])
      .toMatchObject({
        ...azureScope,
        title: "Another Azure work item",
      });
  } finally {
    await view.unmount();
    client.clear();
  }
});

describe("Folio layout", () => {
  const second = {
    ...issue,
    key: "43",
    displayKey: "#43",
    title: "Announce the new tab order",
    url: "https://github.com/tabs/example/issues/43",
    updatedAt: "2026-11-24T10:00:00Z",
  };
  async function renderFolio(entries: readonly IssueDetail[] = [issue, second]) {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    api.issues.trackers.mockResolvedValue([{ ...scope, scope: entries[0]?.scope ?? scope.scope }]);
    api.issues.list.mockClear();
    api.issues.list.mockResolvedValue({ entries, errors: [], nextCursor: null });
    api.issues.detail.mockImplementation(async (ref: IssueRef) => ({
      ...(entries.find((entry) => entry.key === ref.key) ?? issue),
      nextCommentCursor: null,
    }));
    api.issues.templates.mockResolvedValue({ templates: [], blankIssuesEnabled: true });
    const view = await render(
      <AppAtomRegistryProvider>
        <QueryClientProvider client={client}>
          <RealIssuesDialog
            projectId={projectId}
            environmentId={environmentId}
            projectName="Tabs"
            initialIssue={null}
            threads={[]}
            onClose={() => {}}
            onStartAgent={async () => {}}
            onOpenThread={async () => {}}
            onLinkThread={async () => {}}
            onUnlinkThread={async () => {}}
          />
        </QueryClientProvider>
      </AppAtomRegistryProvider>,
    );
    return {
      dispose: async () => {
        await view.unmount();
        client.clear();
      },
    };
  }

  it("shows the count, lists issues and opens the selected one", async () => {
    const folio = await renderFolio();
    try {
      await expect.element(page.getByRole("heading", { name: "2 open" })).toBeVisible();
      await page.getByRole("button", { name: /Restore keyboard focus/ }).click();
      await expect.element(page.getByRole("region", { name: "Issue details" })).toBeVisible();
      await expect
        .element(page.getByRole("heading", { name: "Restore keyboard focus" }))
        .toBeVisible();
      expect(api.issues.detail).toHaveBeenCalledWith(reference);
      await expect.element(page.getByRole("button", { name: "Start conversation" })).toBeVisible();
    } finally {
      await folio.dispose();
    }
  });

  it("keeps issue actions reachable beside long tracker metadata in a narrow dialog", async () => {
    const viewport = { width: window.innerWidth, height: window.innerHeight };
    const statusName = "AwaitingCrossEnvironmentVerification".repeat(8);
    const title = "RestoreKeyboardFocusAfterSwitchingProjects".repeat(5);
    const entry: IssueDetail = {
      ...issue,
      scope: `tabs/${"WorkspacePreparation".repeat(8)}`,
      title,
      state: { ...issue.state, name: statusName },
      states: [{ ...issue.state, name: statusName }, issue.states[1]!],
      assignees: ["ContributorWithALongAccountName".repeat(7)],
    };
    await page.viewport(400, 720);
    const folio = await renderFolio([entry]);
    try {
      const newIssue = page.getByRole("button", { name: "New issue", exact: true });
      await expect.element(page.getByText(entry.scope, { exact: true })).toBeVisible();
      await expect.element(newIssue).toBeEnabled();
      const folioHeader = newIssue.element().closest("header")!;
      expect(folioHeader.scrollWidth).toBeLessThanOrEqual(folioHeader.clientWidth);
      await page.getByRole("button", { name: new RegExp(title) }).click();
      const detail = page.getByRole("region", { name: "Issue details" });
      const heading = detail.getByRole("heading", { name: title });
      const status = detail.getByLabelText("Issue status", { exact: true });
      await expect.element(heading).toBeVisible();
      expect(detail.element().scrollWidth).toBeLessThanOrEqual(detail.element().clientWidth);
      expect(status.element().getBoundingClientRect().right).toBeLessThanOrEqual(
        detail.element().getBoundingClientRect().right,
      );
      await detail.getByRole("button", { name: "Edit", exact: true }).click();
      await expect.element(detail.getByRole("button", { name: "Save changes" })).toBeVisible();
    } finally {
      await folio.dispose();
      await page.viewport(viewport.width, viewport.height);
    }
  });

  it("changes the status filter and keeps the sort control", async () => {
    const folio = await renderFolio();
    try {
      await expect.element(page.getByRole("radio", { name: /^Open/ })).toBeChecked();
      await page.getByRole("radio", { name: "Closed" }).click();
      await expect
        .poll(() => api.issues.list.mock.lastCall?.[0])
        .toMatchObject({ state: "closed" });
      await expect.element(page.getByRole("radio", { name: /^Closed/ })).toBeChecked();
      await expect.element(page.getByRole("combobox", { name: "Sort issues" })).toBeVisible();
    } finally {
      await folio.dispose();
    }
  });

  it("submits the search on Enter", async () => {
    const folio = await renderFolio();
    try {
      await expect.element(page.getByRole("heading", { name: "2 open" })).toBeVisible();
      const search = page.getByRole("searchbox", { name: "Search issues" });
      await search.fill("focus");
      await userEvent.keyboard("{Enter}");
      await expect.poll(() => api.issues.list.mock.lastCall?.[0]).toMatchObject({ query: "focus" });
    } finally {
      await folio.dispose();
    }
  });

  it("opens the new issue form", async () => {
    const folio = await renderFolio();
    try {
      await page.getByRole("button", { name: "New issue" }).click();
      await expect.element(page.getByRole("heading", { name: "New GitHub issue" })).toBeVisible();
    } finally {
      await folio.dispose();
    }
  });

  it("opens an issue by URL from the overflow menu", async () => {
    const folio = await renderFolio();
    api.issues.resolveUrl.mockResolvedValue({ ...scope, key: "43" });
    try {
      await page.getByRole("button", { name: "More issue actions" }).click();
      await page.getByRole("menuitem", { name: "Open by URL" }).click();
      await page
        .getByRole("textbox", { name: "Issue URL" })
        .fill("https://github.com/tabs/example/issues/43");
      await page.getByRole("button", { name: "Open issue" }).click();
      await expect
        .element(page.getByRole("heading", { name: "Announce the new tab order" }))
        .toBeVisible();
    } finally {
      await folio.dispose();
    }
  });

  it("moves through the list with the keyboard", async () => {
    const folio = await renderFolio();
    try {
      const first = page.getByRole("button", { name: /Restore keyboard focus/ });
      await expect.element(first).toBeVisible();
      (first.element() as HTMLElement).focus();
      await userEvent.keyboard("j");
      await expect
        .element(page.getByRole("button", { name: /Announce the new tab order/ }))
        .toHaveFocus();
      await userEvent.keyboard("{Enter}");
      await expect
        .element(page.getByRole("heading", { name: "Announce the new tab order" }))
        .toBeVisible();
    } finally {
      await folio.dispose();
    }
  });

  it("persists the layout chosen in the overflow menu and offers only Folio and Triage", async () => {
    const folio = await renderFolio();
    try {
      await page.getByRole("button", { name: "More issue actions" }).click();
      await expect.element(page.getByRole("menuitemradio", { name: "Folio" })).toBeVisible();
      await expect
        .element(page.getByRole("menuitemradio", { name: "Classic" }))
        .not.toBeInTheDocument();
      await page.getByRole("menuitemradio", { name: "Triage" }).click();
      expect(localStorage.getItem("tabs.issues.layout")).toBe("triage");
    } finally {
      await folio.dispose();
    }
  });
});

describe("Triage layout", () => {
  const DAY = 86_400_000;
  const today = {
    ...issue,
    updatedAt: new Date(Date.now() - 60_000).toISOString(),
    labels: ["accessibility", "bug"],
    assignees: ["avery"],
  };
  const lastWeek = {
    ...issue,
    key: "43",
    displayKey: "#43",
    title: "Announce the new tab order",
    url: "https://github.com/tabs/example/issues/43",
    updatedAt: new Date(Date.now() - 3 * DAY - 3_600_000).toISOString(),
    labels: [],
  };
  const old = {
    ...issue,
    key: "44",
    displayKey: "#44",
    title: "Retire the legacy shortcuts",
    url: "https://github.com/tabs/example/issues/44",
    updatedAt: new Date(Date.now() - 40 * DAY).toISOString(),
    labels: [],
  };
  const entries = [today, lastWeek, old];

  async function renderTriage(onStartAgent: IssuesDialogProps["onStartAgent"] = async () => {}) {
    localStorage.setItem("tabs.issues.layout", "triage");
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    api.issues.trackers.mockResolvedValue([scope]);
    api.issues.list.mockClear();
    api.issues.list.mockResolvedValue({ entries, errors: [], nextCursor: null });
    api.issues.detail.mockImplementation(async (ref: IssueRef) => ({
      ...(entries.find((item) => item.key === ref.key) ?? today),
      nextCommentCursor: null,
    }));
    api.issues.templates.mockResolvedValue({ templates: [], blankIssuesEnabled: true });
    const view = await render(
      <AppAtomRegistryProvider>
        <QueryClientProvider client={client}>
          <RealIssuesDialog
            projectId={projectId}
            environmentId={environmentId}
            projectName="Tabs"
            initialIssue={null}
            threads={[]}
            onClose={() => {}}
            onStartAgent={onStartAgent}
            onOpenThread={async () => {}}
            onLinkThread={async () => {}}
            onUnlinkThread={async () => {}}
          />
        </QueryClientProvider>
      </AppAtomRegistryProvider>,
    );
    await expect
      .element(page.getByRole("button", { name: /Restore keyboard focus/ }))
      .toBeVisible();
    return {
      bar: page.getByRole("searchbox", { name: "Search issues" }),
      dispose: async () => {
        await view.unmount();
        client.clear();
      },
    };
  }
  const lastList = () => api.issues.list.mock.lastCall?.[0];

  it("groups issues by recency under Today, This week and Earlier", async () => {
    const triage = await renderTriage();
    try {
      await expect.element(page.getByRole("heading", { name: /^Today/ })).toBeVisible();
      await expect.element(page.getByRole("heading", { name: /^This week/ })).toBeVisible();
      await expect.element(page.getByRole("heading", { name: /^Earlier/ })).toBeVisible();
      await expect.element(page.getByText("3 open")).toBeVisible();
    } finally {
      await triage.dispose();
    }
  });

  it("turns command bar tokens into filters and writes them back as removable text", async () => {
    const triage = await renderTriage();
    try {
      await triage.bar.fill('is:closed label:"needs review" focus ring');
      await expect
        .poll(lastList)
        .toMatchObject({ state: "closed", labels: ["needs review"], query: "focus ring" });
      await expect
        .element(page.getByRole("button", { name: "Remove filter is:closed" }))
        .toBeVisible();
      await expect
        .element(page.getByRole("button", { name: 'Remove filter label:"needs review"' }))
        .toBeVisible();
      await page.getByRole("button", { name: "Remove filter is:closed" }).click();
      await expect.poll(lastList).toMatchObject({ state: "open", labels: ["needs review"] });
      await expect.element(triage.bar).toHaveValue('label:"needs review" focus ring');
    } finally {
      await triage.dispose();
    }
  });

  it("keeps a long filter removable on a narrow Triage layout", async () => {
    const viewport = { width: window.innerWidth, height: window.innerHeight };
    const label = "ReleaseBlockedByWorkspaceConfiguration".repeat(5);
    await page.viewport(360, 720);
    const triage = await renderTriage();
    try {
      await triage.bar.fill(`label:${label}`);
      const tokens = page.getByRole("group", { name: "Active filters" });
      const remove = tokens.getByRole("button", { name: `Remove filter label:${label}` });
      await expect.element(remove).toBeVisible();
      expect(tokens.element().scrollWidth).toBeLessThanOrEqual(tokens.element().clientWidth);
      await remove.click();
      await expect.element(triage.bar).toHaveValue("");
    } finally {
      await triage.dispose();
      await page.viewport(viewport.width, viewport.height);
    }
  });

  it("applies sort and assignee tokens and plain text search on Enter", async () => {
    const triage = await renderTriage();
    try {
      await triage.bar.fill("assignee:avery sort:new");
      await userEvent.keyboard("{Enter}");
      await expect.poll(lastList).toMatchObject({ assignee: "avery", sort: "created" });
      await triage.bar.fill("focus");
      await userEvent.keyboard("{Enter}");
      await expect.poll(lastList).toMatchObject({ query: "focus" });
      expect(lastList()).not.toHaveProperty("assignee");
    } finally {
      await triage.dispose();
    }
  });

  it("reflects filters changed elsewhere in the bar", async () => {
    const triage = await renderTriage();
    try {
      await page.getByRole("combobox", { name: "Filter by status" }).click();
      await page.getByRole("option", { name: "Closed" }).click();
      await expect.element(triage.bar).toHaveValue("is:closed");
      await expect.poll(lastList).toMatchObject({ state: "closed" });
    } finally {
      await triage.dispose();
    }
  });

  it("expands a row in place with Enter and collapses it with Escape", async () => {
    const triage = await renderTriage();
    try {
      const first = page.getByRole("button", { name: /Restore keyboard focus/ });
      (first.element() as HTMLElement).focus();
      await userEvent.keyboard("{Enter}");
      const details = page.getByRole("region", { name: "Issue details" });
      await expect.element(details).toBeVisible();
      await expect.element(first).toHaveAttribute("aria-expanded", "true");
      expect(api.issues.detail).toHaveBeenCalledWith(reference);
      // The expanded row stays open while focus moves on.
      await userEvent.keyboard("{ArrowDown}");
      await expect
        .element(page.getByRole("button", { name: /Announce the new tab order/ }))
        .toHaveFocus();
      await expect.element(details).toBeVisible();
      await userEvent.keyboard("{Escape}");
      await expect
        .element(page.getByRole("region", { name: "Issue details" }))
        .not.toBeInTheDocument();
      await expect.element(first).toHaveAttribute("aria-expanded", "false");
      // Escape was handled by the layout, so the dialog is still open.
      await expect.element(triage.bar).toBeVisible();
    } finally {
      await triage.dispose();
    }
  });

  it("opens one row at a time", async () => {
    const triage = await renderTriage();
    try {
      await page.getByRole("button", { name: /Restore keyboard focus/ }).click();
      await expect.element(page.getByRole("region", { name: "Issue details" })).toBeVisible();
      await page.getByRole("button", { name: /Announce the new tab order/ }).click();
      await expect
        .element(page.getByRole("heading", { name: "Announce the new tab order" }))
        .toBeVisible();
      await expect
        .poll(() => document.querySelectorAll('[aria-label="Issue details"]').length)
        .toBe(1);
    } finally {
      await triage.dispose();
    }
  });

  it("moves between rows with the arrow keys and back to the bar from the first row", async () => {
    const triage = await renderTriage();
    try {
      const first = page.getByRole("button", { name: /Restore keyboard focus/ });
      (first.element() as HTMLElement).focus();
      await userEvent.keyboard("{ArrowDown}");
      await expect
        .element(page.getByRole("button", { name: /Announce the new tab order/ }))
        .toHaveFocus();
      await userEvent.keyboard("{ArrowDown}");
      await expect
        .element(page.getByRole("button", { name: /Retire the legacy shortcuts/ }))
        .toHaveFocus();
      await userEvent.keyboard("{ArrowUp}{ArrowUp}");
      await expect.element(first).toHaveFocus();
      await userEvent.keyboard("{ArrowUp}");
      await expect.element(triage.bar).toHaveFocus();
    } finally {
      await triage.dispose();
    }
  });

  it("offers named row actions and starts a conversation from a row", async () => {
    const onStart = vi.fn(async (_issue: IssueDetail) => {});
    const triage = await renderTriage(onStart);
    try {
      await page.getByRole("button", { name: /Announce the new tab order/ }).hover();
      const actions = page.getByRole("group", { name: "Actions for #43" });
      await expect.element(actions.getByRole("button", { name: "Copy link" })).toBeVisible();
      await expect.element(actions.getByRole("button", { name: "Open in browser" })).toBeVisible();
      await actions.getByRole("button", { name: "Start conversation" }).click();
      await expect
        .poll(() => onStart.mock.calls[0]?.[0])
        .toMatchObject({ key: "43", title: "Announce the new tab order" });
    } finally {
      await triage.dispose();
    }
  });

  it("opens the new issue sheet and returns focus when Escape closes it", async () => {
    const triage = await renderTriage();
    try {
      await page.getByRole("button", { name: "New issue" }).click();
      await expect.element(page.getByRole("heading", { name: "New GitHub issue" })).toBeVisible();
      await userEvent.keyboard("{Escape}");
      await expect
        .element(page.getByRole("heading", { name: "New GitHub issue" }))
        .not.toBeInTheDocument();
      await expect.element(page.getByRole("button", { name: "New issue" })).toHaveFocus();
      // The shortcut opens it again.
      (triage.bar.element() as HTMLElement).blur();
      await userEvent.keyboard("n");
      await expect.element(page.getByRole("heading", { name: "New GitHub issue" })).toBeVisible();
    } finally {
      await triage.dispose();
    }
  });

  it("opens an issue by URL from the overflow menu", async () => {
    const triage = await renderTriage();
    api.issues.resolveUrl.mockResolvedValue({ ...scope, key: "43" });
    try {
      await page.getByRole("button", { name: "More issue actions" }).click();
      await page.getByRole("menuitem", { name: "Open by URL" }).click();
      await page
        .getByRole("textbox", { name: "Issue URL" })
        .fill("https://github.com/tabs/example/issues/43");
      await page.getByRole("button", { name: "Open issue" }).click();
      await expect
        .element(page.getByRole("heading", { name: "Announce the new tab order" }))
        .toBeVisible();
    } finally {
      await triage.dispose();
    }
  });

  it("switches back to Folio from the overflow menu", async () => {
    const triage = await renderTriage();
    try {
      await page.getByRole("button", { name: "More issue actions" }).click();
      await page.getByRole("menuitemradio", { name: "Folio" }).click();
      await expect
        .element(page.getByRole("radiogroup", { name: "Filter by status" }))
        .toBeVisible();
      expect(localStorage.getItem("tabs.issues.layout")).toBe("folio");
    } finally {
      await triage.dispose();
    }
  });

  it("shows the keyboard legend", async () => {
    const triage = await renderTriage();
    try {
      const legend = page.getByRole("contentinfo", { name: "Keyboard shortcuts" });
      await expect.element(legend).toBeVisible();
      await expect.element(legend).toHaveTextContent(/Move/);
      await expect.element(legend).toHaveTextContent(/Expand/);
      await expect.element(legend).toHaveTextContent(/Collapse/);
    } finally {
      await triage.dispose();
    }
  });
});
