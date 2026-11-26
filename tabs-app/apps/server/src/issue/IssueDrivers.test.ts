import { describe, expect, it, vi } from "vitest";
import * as Effect from "effect/Effect";
import { ChildProcessSpawner } from "effect/unstable/process";
import { ProjectId } from "@tabs/contracts";
import { githubIssues } from "./GitHubIssues.ts";
import { findLinearTeam, linearIssues } from "./LinearIssues.ts";

const projectId = ProjectId.make("issue-drivers");
const github = { projectId, tracker: "github", host: "github.com", scope: "tabs/example" } as const;
const githubIssue = {
  number: 42,
  title: "Restore focus after closing search",
  body: "Return focus to the trigger.",
  html_url: "https://github.com/tabs/example/issues/42",
  state: "open",
  created_at: "2026-11-25T10:00:00Z",
  updated_at: "2026-11-25T10:00:00Z",
  labels: [{ name: "accessibility" }],
  assignees: [],
};

describe("GitHub issue driver", () => {
  it("keeps pagination over mixed issue and pull request pages and blocks writes to PRs", async () => {
    const pullRequest = { ...githubIssue, number: 43, pull_request: {} };
    const execute = vi.fn(({ args }: { args: readonly string[] }) =>
      Effect.succeed({
        stdout: JSON.stringify(args[5]?.includes("?") ? [githubIssue, pullRequest] : pullRequest),
        stderr: "",
        exitCode: ChildProcessSpawner.ExitCode(0),
        stdoutTruncated: false,
        stderrTruncated: false,
      }),
    );
    const driver = githubIssues({ execute }, "/project", github);
    const list = await Effect.runPromise(driver.list({ ...github, state: "open", limit: 2 }));
    expect(list.entries.map(({ key }) => key)).toEqual(["42"]);
    expect(list.nextCursor).toBe("2");
    expect(execute).toHaveBeenCalledWith(
      expect.objectContaining({
        args: expect.arrayContaining([
          "--hostname",
          "github.com",
          "repos/tabs/example/issues?per_page=2&page=1&direction=desc&sort=updated&state=open",
        ]),
      }),
    );

    const result = await Effect.runPromise(
      Effect.flip(driver.setState("43", "Closed as completed")),
    );
    expect(result.message).toContain("points to a pull request");
    expect(execute).toHaveBeenCalledTimes(2);
  });

  it("passes state changes through JSON stdin", async () => {
    const execute = vi.fn(() =>
      Effect.succeed({
        stdout: JSON.stringify(githubIssue),
        stderr: "",
        exitCode: ChildProcessSpawner.ExitCode(0),
        stdoutTruncated: false,
        stderrTruncated: false,
      }),
    );
    const driver = githubIssues({ execute }, "/project", github);
    await Effect.runPromise(driver.setState("42", "Closed as not planned"));
    expect(execute).toHaveBeenLastCalledWith(
      expect.objectContaining({
        args: [
          "api",
          "--hostname",
          "github.com",
          "--method",
          "PATCH",
          "repos/tabs/example/issues/42",
          "--input",
          "-",
        ],
        stdin: JSON.stringify({ state: "closed", state_reason: "not_planned" }),
      }),
    );
  });
});

describe("Linear issue driver", () => {
  it("scopes reads to the connected team and stops cross-team mutations", async () => {
    const fetch = vi.fn(async (_url: string, request: RequestInit) => {
      const { query } = JSON.parse(String(request.body)) as { query: string };
      const data = query.includes("TabsTeam")
        ? { teams: { nodes: [{ id: "team-1", key: "TABS" }] } }
        : { issue: { id: "issue-1", team: { key: "OTHER" } } };
      return Response.json({ data });
    });
    vi.stubGlobal("fetch", fetch);
    try {
      const team = await Effect.runPromise(findLinearTeam("test-key", "TABS"));
      expect(team).toEqual({ id: "team-1", key: "TABS" });
      const driver = linearIssues("test-key", {
        projectId,
        tracker: "linear",
        host: "linear.app",
        scope: "TABS",
      });
      const failure = await Effect.runPromise(Effect.flip(driver.comment("TABS-42", "Comment")));
      expect(failure.message).toContain("does not belong to the project's team");
      expect(fetch).toHaveBeenCalledTimes(2);
      expect(fetch).toHaveBeenLastCalledWith(
        "https://api.linear.app/graphql",
        expect.objectContaining({
          redirect: "error",
          headers: { authorization: "test-key", "content-type": "application/json" },
        }),
      );
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
