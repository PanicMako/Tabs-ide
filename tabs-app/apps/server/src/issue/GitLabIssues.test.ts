import { ProjectId } from "@tabs/contracts";
import * as Effect from "effect/Effect";
import { ChildProcessSpawner } from "effect/unstable/process";
import { describe, expect, it, vi } from "vitest";
import type { GitLabCli } from "../sourceControl/GitLabCli.ts";
import { gitlabIssues } from "./GitLabIssues.ts";

const scope = {
  projectId: ProjectId.make("gitlab-issues"),
  tracker: "gitlab",
  host: "gitlab.example.com",
  scope: "org/team/repo",
} as const;
const path = "projects/org%2Fteam%2Frepo/issues";
const timestamp = "2026-11-25T10:00:00Z";
const issue = {
  iid: 42,
  title: "Restore focus",
  web_url: "https://gitlab.example.com/org/team/repo/-/issues/42",
  state: "opened",
  created_at: timestamp,
  updated_at: timestamp,
  description: "Return focus to the trigger.",
  assignees: [{ id: 5, username: "alice" }],
  labels: ["a11y"],
};
const note = {
  id: 1,
  author: { id: 5, username: "alice" },
  body: "Please confirm.",
  system: false,
  created_at: timestamp,
};

function fixture(respond: (path: string) => unknown) {
  const execute = vi.fn<GitLabCli["Service"]["execute"]>(({ args }) => {
    const response = respond(args[3] ?? "");
    return Effect.succeed({
      stdout: typeof response === "string" ? response : JSON.stringify(response),
      stderr: "",
      exitCode: ChildProcessSpawner.ExitCode(0),
      stdoutTruncated: false,
      stderrTruncated: false,
    });
  });
  return { execute, driver: gitlabIssues({ execute }, "/workspace", scope) };
}

function page(rows: readonly unknown[], next: string) {
  return `HTTP/2 200 OK\r\nX-Next-Page: ${next}\r\n\r\n${JSON.stringify(rows)}`;
}

describe("GitLab issues", () => {
  it("passes project, search, sort, labels, and assignee filters and reads pagination headers", async () => {
    const { driver, execute } = fixture(() => page([issue], "5"));
    const result = await Effect.runPromise(
      driver.list({
        ...scope,
        state: "open",
        query: "focus & restore",
        labels: ["a11y", "needs review"],
        assignee: "alice",
        sort: "created",
        cursor: "4",
      }),
    );
    expect(result.entries).toMatchObject([
      { ...scope, key: "42", displayKey: "#42", state: { category: "open", name: "Open" } },
    ]);
    expect(result.nextCursor).toBe("5");
    expect(execute).toHaveBeenCalledWith({
      cwd: "/workspace",
      args: [
        "api",
        "--hostname",
        scope.host,
        `${path}?scope=all&order_by=created_at&sort=desc&state=opened&search=focus+%26+restore&in=title%2Cdescription&labels=a11y%2Cneeds+review&assignee_username=alice&page=4&per_page=30`,
        "--include",
      ],
    });
  });

  it("pages notes even when GitLab returns a page containing only system notes", async () => {
    const { driver, execute } = fixture((endpoint) => {
      if (endpoint.includes("/notes?")) {
        return endpoint.includes("page=1")
          ? page([{ ...note, system: true }], "2")
          : page([note], "");
      }
      return issue;
    });
    const result = await Effect.runPromise(driver.detail("42"));
    expect(result).toMatchObject({
      body: issue.description,
      comments: [],
      nextCommentCursor: "2",
      states: [
        { category: "open", name: "Open" },
        { category: "closed", name: "Closed" },
      ],
    });
    await expect(Effect.runPromise(driver.comments("42", "2"))).resolves.toEqual({
      comments: [{ id: "1", author: "alice", body: note.body, createdAt: timestamp }],
      nextCursor: null,
    });
    await expect(Effect.runPromise(driver.comments("42", "https://example.org"))).rejects.toThrow(
      "Invalid GitLab page cursor",
    );
    expect(execute.mock.calls.filter(([{ args }]) => args[3]?.includes("/notes?"))).toHaveLength(3);
  });

  it("projects GitLab system notes and labels as issue history while paging comments", async () => {
    const { driver } = fixture((endpoint) => {
      if (endpoint.includes("/notes?")) {
        return endpoint.includes("page=1")
          ? page([{ ...note, body: "reopened", system: true }], "2")
          : page([{ ...note, id: 2, body: "mentioned in merge request !7", system: true }], "");
      }
      if (endpoint.includes("resource_label_events?")) {
        return page(
          [
            {
              id: 10,
              action: "add",
              created_at: timestamp,
              user: { id: 5, username: "alice" },
              label: { name: "a11y" },
            },
          ],
          "",
        );
      }
      return issue;
    });
    await expect(Effect.runPromise(driver.detail("42"))).resolves.toMatchObject({
      comments: [],
      nextCommentCursor: "2",
      events: [
        { id: "note-1", kind: "reopened" },
        {
          id: "note-2",
          kind: "referenced",
          referenceUrl: "https://gitlab.example.com/org/team/repo/-/merge_requests/7",
        },
        { id: "label-10", kind: "labeled", detail: "a11y" },
      ],
    });
  });

  it("shows issue and comment reactions and uses the viewer's own award ID when removing one", async () => {
    const issueAwards = `${path}/42/award_emoji`;
    const noteAwards = `${path}/42/notes/1/award_emoji`;
    const { driver, execute } = fixture((endpoint) => {
      if (endpoint === "user") return { username: "alice" };
      if (endpoint.startsWith(`${issueAwards}?`)) {
        return page([{ id: 10, name: "eyes", user: { username: "ci" } }], "");
      }
      if (endpoint.startsWith(`${noteAwards}?`)) {
        return page(
          [
            { id: 5, name: "thumbsup", user: { username: "reviewer" } },
            { id: 6, name: "thumbsup", user: { username: "Alice" } },
          ],
          "",
        );
      }
      if (endpoint.endsWith("/notes?order_by=created_at&sort=asc&page=1&per_page=30")) {
        return page([note], "");
      }
      if (endpoint === "graphql") {
        return {
          data: {
            currentUser: { username: "alice" },
            project: {
              mergeRequest: {
                notes: {
                  nodes: [
                    {
                      id: "gid://gitlab/Note/1",
                      awardEmoji: { nodes: [{ name: "thumbsup", user: { username: "alice" } }] },
                    },
                  ],
                },
              },
            },
          },
        };
      }
      return issue;
    });
    await expect(Effect.runPromise(driver.detail("42"))).resolves.toMatchObject({
      reactions: [{ content: "eyes", count: 1, actors: ["ci"], viewerHasReacted: false }],
      comments: [{ reactions: [{ content: "thumbs-up", viewerHasReacted: true }] }],
    });
    await Effect.runPromise(
      driver.setReaction({ ...scope, key: "42", content: "rocket", reacted: true }),
    );
    await Effect.runPromise(
      driver.setReaction({
        ...scope,
        key: "42",
        subjectId: "1",
        content: "thumbs-up",
        reacted: false,
      }),
    );
    expect(execute.mock.calls.map(([{ args }]) => args.slice(3))).toContainEqual([
      `${issueAwards}?name=rocket`,
      "--method",
      "POST",
    ]);
    expect(execute.mock.lastCall?.[0].args.slice(3)).toEqual([
      `${noteAwards}/6`,
      "--method",
      "DELETE",
    ]);
  });

  it("loads project issue templates from the workspace's configured host", async () => {
    const templatesPath = "projects/org%2Fteam%2Frepo/templates/issues";
    const { driver, execute } = fixture((endpoint) =>
      endpoint === templatesPath
        ? [{ key: "Bug report", name: "Report a bug" }, { key: ".." }]
        : { content: "Describe the steps to reproduce." },
    );

    await expect(Effect.runPromise(driver.templates())).resolves.toEqual({
      blankIssuesEnabled: true,
      templates: [
        {
          key: "Bug report",
          name: "Report a bug",
          about: "",
          title: "",
          body: "Describe the steps to reproduce.",
          labels: [],
          assignees: [],
        },
      ],
    });
    expect(execute.mock.calls.map(([{ args }]) => args.slice(1))).toEqual([
      ["--hostname", scope.host, templatesPath],
      ["--hostname", scope.host, `${templatesPath}/Bug%20report`],
    ]);
  });

  it("loads candidates and writes JSON over stdin, including explicit clears and state changes", async () => {
    const { driver, execute } = fixture((endpoint) => {
      if (endpoint.startsWith("users?")) return [{ id: 5, username: "alice" }];
      if (endpoint.startsWith("projects/org%2Fteam%2Frepo/labels?")) {
        return page([{ name: "a11y" }], "");
      }
      if (endpoint.startsWith("projects/org%2Fteam%2Frepo/members/all?")) {
        return page([{ id: 5, username: "alice" }], "2");
      }
      return issue;
    });
    await expect(Effect.runPromise(driver.candidates())).resolves.toMatchObject({
      labels: [{ name: "a11y" }],
      assignees: [{ id: "5", login: "alice" }],
      truncated: true,
    });
    await expect(
      Effect.runPromise(
        driver.create({
          ...scope,
          title: "Restore focus",
          body: "Private issue description",
          labels: ["a11y"],
          assignees: ["alice", "5"],
        }),
      ),
    ).resolves.toMatchObject({ key: "42", displayKey: "#42", url: issue.web_url });

    await Effect.runPromise(
      driver.update("42", { ...scope, key: "42", body: "", labels: [], assignees: [] }),
    );
    await Effect.runPromise(driver.comment("42", "Private note"));
    await Effect.runPromise(driver.setState("42", "Closed"));
    await Effect.runPromise(driver.setState("42", "Open"));
    const writes = execute.mock.calls.flatMap(([call]) =>
      call.stdin === undefined
        ? []
        : [
            {
              path: call.args[3],
              method: call.args[5],
              body: JSON.parse(call.stdin),
              args: call.args.slice(6),
            },
          ],
    );
    expect(writes.map(({ path, method, body }) => ({ path, method, body }))).toEqual([
      {
        path,
        method: "POST",
        body: {
          title: "Restore focus",
          description: "Private issue description",
          labels: "a11y",
          assignee_ids: [5],
        },
      },
      {
        path: `${path}/42`,
        method: "PUT",
        body: { description: "", labels: "", assignee_ids: [] },
      },
      { path: `${path}/42/notes`, method: "POST", body: { body: "Private note" } },
      { path: `${path}/42`, method: "PUT", body: { state_event: "close" } },
      { path: `${path}/42`, method: "PUT", body: { state_event: "reopen" } },
    ]);
    expect(
      writes.every(
        ({ args }) => args.join(" ") === "--input - --header Content-Type: application/json",
      ),
    ).toBe(true);
  });

  it("refuses invalid references before calling glab", async () => {
    const { driver, execute } = fixture(() => issue);
    await expect(
      Effect.runPromise(
        driver.setReaction({
          ...scope,
          key: "42",
          subjectId: "1/notes",
          content: "eyes",
          reacted: false,
        }),
      ),
    ).rejects.toThrow("Invalid GitLab comment reference.");
    await expect(Effect.runPromise(driver.setState("42", "Merged"))).rejects.toThrow(
      "Choose a state",
    );
    expect(execute).not.toHaveBeenCalled();
  });
});
