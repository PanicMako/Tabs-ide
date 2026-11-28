import { describe, expect, it, vi } from "vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { ChildProcessSpawner } from "effect/unstable/process";
import { FetchHttpClient } from "effect/unstable/http";
import { HostProcessEnvironment } from "@tabs/shared/hostProcess";
import { ProjectId } from "@tabs/contracts";
import { SecretResolver } from "../secrets/SecretResolverCore.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as TanStackSourceApi from "../sourceControl/TanStackSourceApi.ts";
import { VcsProcess } from "../vcs/VcsProcess.ts";
import { tanStackSourceIssues } from "./TanStackSourceIssues.ts";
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

const sourceIssueRow = (number: number, state = "open") => ({
  number,
  title: `Issue #${number}`,
  state,
  labels: ["bug", "desktop"],
  assignees: [{ username: "alice" }],
  createdAt: 1_000 * number,
});

describe("TanStack Source issue driver", () => {
  const source = {
    projectId,
    tracker: "tanstack-source",
    host: "source.tanstack.com",
    scope: "Acme/Example",
  } as const;
  const path = "/repos/Acme/Example/issues";
  const detail = {
    ...sourceIssueRow(42),
    kind: "issue",
    body: "Test issue body",
    timeline: [
      { event: "labeled", actor: "alice", at: 43_000 },
      { id: 5, author: "alice", comment: "Visible", at: 44_000 },
      { id: 6, author: "bob", comment: "Held", at: 45_000, moderation: "quarantined" },
    ],
    next: "next/comments?other=https://elsewhere.test",
    fixedBy: [{ number: 45, title: "Fix this issue", state: "merged" }],
  };

  it("merges state listings across cursors and applies remaining label filters", async () => {
    const routes = new Map<string, unknown>([
      [
        `${path}?query=example&assignee=alice&label=bug&state=open`,
        {
          items: [sourceIssueRow(3), { ...sourceIssueRow(2), labels: ["bug"] }],
          next: "o/2?tag=5",
        },
      ],
      [
        `${path}?query=example&assignee=alice&label=bug&state=closed`,
        {
          items: [sourceIssueRow(4, "closed")],
          next: null,
        },
      ],
      [
        `${path}?query=example&assignee=alice&label=bug&state=open&cursor=o%2F2%3Ftag%3D5`,
        {
          items: [sourceIssueRow(1)],
          next: null,
        },
      ],
    ]);
    const request = vi.fn((input: string | TanStackSourceApi.TanStackSourceApiRequest) => {
      expect(typeof input).toBe("string");
      const url = String(input);
      expect(routes.has(url)).toBe(true);
      return Effect.succeed(JSON.stringify(routes.get(url)));
    });
    const driver = tanStackSourceIssues({ request }, source);
    const input = {
      projectId,
      state: "all",
      query: "example",
      assignee: "alice",
      labels: ["bug", "desktop"],
      limit: 2,
    } as const;
    const first = await Effect.runPromise(driver.list(input));
    expect(first.entries.map((entry) => [entry.key, entry.state.category])).toEqual([
      ["4", "closed"],
      ["3", "open"],
    ]);
    expect(first.entries[0]?.url).toBe("https://source.tanstack.com/@Acme/Example/issues/4");
    expect(first.nextCursor).not.toBeNull();
    const next = await Effect.runPromise(driver.list({ ...input, cursor: first.nextCursor! }));
    expect(next.entries.map(({ key }) => key)).toEqual(["1"]);
    expect(next.nextCursor).toBeNull();
    expect(request.mock.calls.filter(([url]) => String(url).includes("state=closed"))).toHaveLength(
      1,
    );
  });

  it("reads the issue timeline, filters moderated entries and constructs repository-local links", async () => {
    const request = vi.fn((input: string | TanStackSourceApi.TanStackSourceApiRequest) =>
      Effect.succeed(
        JSON.stringify(
          String(input).includes("?")
            ? { ...detail, timeline: [{ id: 8, comment: "Older", at: 42_000 }], next: null }
            : detail,
        ),
      ),
    );
    const driver = tanStackSourceIssues({ request }, source);
    const issue = await Effect.runPromise(driver.detail("42"));
    expect(issue).toMatchObject({
      key: "42",
      body: "Test issue body",
      assignees: ["alice"],
      updatedAt: "1970-01-01T00:00:45.000Z",
      events: [{ kind: "labeled", actor: "alice" }],
      comments: [{ id: "5", author: "alice", body: "Visible" }],
      linkedPullRequests: [
        {
          repository: source.scope,
          number: 45,
          url: "https://source.tanstack.com/@Acme/Example/pull/45",
          state: "merged",
          closesIssue: true,
        },
      ],
    });
    expect(issue.comments).toHaveLength(1);
    const page = await Effect.runPromise(driver.comments("42", issue.nextCommentCursor!));
    expect(page.comments).toMatchObject([{ id: "8", body: "Older" }]);
    expect(page.nextCursor).toBeNull();
    expect(request).toHaveBeenLastCalledWith(
      `${path}/42?cursor=next%2Fcomments%3Fother%3Dhttps%3A%2F%2Felsewhere.test`,
    );
  });

  it("blocks invalid, mismatched, pull request, and locked comment targets before posting", async () => {
    const request = vi.fn((input: string | TanStackSourceApi.TanStackSourceApiRequest) =>
      Effect.succeed(
        JSON.stringify(
          String(input).endsWith("/42")
            ? { ...detail, kind: "pull" }
            : { ...detail, number: 43, locked: true },
        ),
      ),
    );
    const driver = tanStackSourceIssues({ request }, source);
    for (const key of ["42", "43", "44", "../pulls/42"]) {
      await Effect.runPromise(Effect.flip(driver.comment(key, "Comment")));
    }
    const foreignHost = tanStackSourceIssues({ request }, { ...source, host: "elsewhere.test" });
    await Effect.runPromise(Effect.flip(foreignHost.detail("42")));
    expect(request.mock.calls).toEqual([[`${path}/42`], [`${path}/43`], [`${path}/44`]]);
  });

  it("uses fixed-host authenticated JSON writes with redirects disabled", async () => {
    const writes: Array<{ path: string; method: string; body: unknown }> = [];
    const fakeFetch = async (...[input, init]: Parameters<typeof globalThis.fetch>) => {
      const url = new URL(String(input));
      expect(url.origin).toBe("https://source.tanstack.com");
      expect(new Headers(init?.headers).get("authorization")).toBe("Bearer source-test-token");
      expect(init?.redirect).toBe("error");
      const route = url.pathname.slice("/api/v1".length);
      const method = init?.method ?? "GET";
      if (method === "GET") return Response.json(detail);
      expect(new Headers(init?.headers).get("content-type")).toContain("application/json");
      const body = JSON.parse(new TextDecoder().decode(init?.body as Uint8Array)) as {
        body?: string;
      };
      writes.push({ path: route, method, body });
      if (route === path) return Response.json({ number: 42 }, { status: 201 });
      if (route.endsWith("/comments") && body.body === "Redirect") {
        return Response.json(
          { message: "source-test-token" },
          { status: 302, headers: { location: "https://elsewhere.test" } },
        );
      }
      return new Response(null, { status: 204 });
    };
    await Effect.runPromise(
      Effect.gen(function* () {
        const api = yield* TanStackSourceApi.make;
        const driver = tanStackSourceIssues(api, source);
        expect(
          yield* driver.create({
            ...source,
            title: "New issue",
            body: "",
            labels: ["bug"],
            assignees: [],
          }),
        ).toEqual({
          key: "42",
          displayKey: "#42",
          url: "https://source.tanstack.com/@Acme/Example/issues/42",
        });
        yield* driver.update("42", {
          ...source,
          key: "42",
          body: "",
          labels: [],
          assignees: ["alice"],
        });
        yield* driver.setState("42", "Closed");
        yield* driver.comment("42", "Follow-up");
        const error = yield* Effect.flip(driver.comment("42", "Redirect"));
        expect(error.message).toBe("TanStack Source could not complete the issue request.");
      }).pipe(
        Effect.provideService(
          FetchHttpClient.Fetch,
          Object.assign(fakeFetch, { preconnect: () => undefined }),
        ),
        Effect.provide(FetchHttpClient.layer),
        Effect.provide(Layer.mock(SecretResolver)({})),
        Effect.provide(ServerSettings.layerTest()),
        Effect.provideService(HostProcessEnvironment, { SRC_TOKEN: "source-test-token" }),
        Effect.provideService(
          VcsProcess,
          VcsProcess.of({
            run: () => Effect.die("Expected the environment credential."),
          }),
        ),
      ),
    );
    expect(writes).toEqual([
      { path, method: "POST", body: { title: "New issue" } },
      { path: `${path}/42/labels`, method: "PUT", body: { labels: ["bug"] } },
      { path: `${path}/42`, method: "PATCH", body: { body: "" } },
      { path: `${path}/42/labels`, method: "PUT", body: { labels: [] } },
      { path: `${path}/42/assignees`, method: "PUT", body: { assignees: ["alice"] } },
      { path: `${path}/42`, method: "PATCH", body: { state: "closed" } },
      { path: `${path}/42/comments`, method: "POST", body: { body: "Follow-up" } },
      { path: `${path}/42/comments`, method: "POST", body: { body: "Redirect" } },
    ]);
  });

  it("returns the created issue if a metadata request fails", async () => {
    const request = vi.fn((input: TanStackSourceApi.TanStackSourceApiRequest | string) => {
      if (typeof input !== "string" && input.method === "POST") {
        return Effect.succeed(JSON.stringify({ number: 42 }));
      }
      return Effect.fail(
        new TanStackSourceApi.TanStackSourceApiError({
          reason: "failed",
          detail: "opaque-upstream-error",
        }),
      );
    });
    const driver = tanStackSourceIssues({ request }, source);
    const result = await Effect.runPromise(
      driver.create({ ...source, title: "New issue", body: "", labels: ["bug"], assignees: [] }),
    );
    expect(result).toMatchObject({
      key: "42",
      warning: expect.stringContaining("labels or assignees"),
    });
    expect(result.warning).not.toContain("opaque-upstream-error");
    expect(request).toHaveBeenCalledTimes(2);
  });
});
