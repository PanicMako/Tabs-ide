import "../../index.css";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  EnvironmentId,
  ProjectId,
  ThreadId,
  type IssueDetail,
  type IssueRef,
} from "@tabs/contracts";
import { expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import { useState } from "react";
import type { Thread } from "../../types";
import { IssuesDialog } from "./IssuesDialog";

const api = vi.hoisted(() => ({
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
    update: vi.fn(),
  },
}));
vi.mock("../../connection/environmentApiRegistry", () => ({ environmentApi: async () => api }));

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
      .element(page.getByText("Add a GitHub remote or connect a Linear team."))
      .toBeVisible();
    await userEvent.keyboard("{Escape}");
    await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
    await expect.element(trigger).toHaveFocus();
  } finally {
    await view.unmount();
    client.clear();
  }
});
