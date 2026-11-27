import { ProjectId } from "@tabs/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as HttpClient from "effect/unstable/http/HttpClient";
import * as HttpClientResponse from "effect/unstable/http/HttpClientResponse";
import { ChildProcessSpawner } from "effect/unstable/process";
import { describe, expect, it, vi } from "vitest";
import * as ForgejoCli from "../sourceControl/ForgejoCli.ts";
import { VcsProcess } from "../vcs/VcsProcess.ts";
import { FORGEJO_ISSUE_CAPABILITIES, forgejoIssues } from "./ForgejoIssues.ts";

const scope = {
  projectId: ProjectId.make("forgejo-issues"),
  tracker: "forgejo",
  host: "forgejo.test:3000",
  scope: "acme/web",
} as const;

const ISSUE = {
  number: 42,
  title: "Composer loses focus",
  body: "Typing drops focus.",
  html_url: "https://forgejo.test:3000/acme/web/issues/42",
  user: { login: "octocat", full_name: "Octo Cat", avatar_url: "" },
  state: "open",
  created_at: "2026-07-01T00:00:00+02:00",
  updated_at: "2026-07-03T00:00:00Z",
  closed_at: null,
  assignees: [{ login: "theo" }],
  labels: [{ id: 3, name: "bug", color: "d73a4a" }],
  comments: 1,
  is_locked: false,
};

function encode(value: unknown) {
  return JSON.stringify(value);
}

function answer(path: string): { readonly stdout: string; readonly stderr?: string } {
  const [route] = path.split("?");
  switch (route) {
    case "user":
      return { stdout: encode({ login: "julius" }) };
    case "repos/acme/web/issues/42":
      return { stdout: encode(ISSUE) };
    case "repos/acme/web/issues/42/timeline":
      if (path.includes("page=2")) {
        return {
          stdout: encode([
            {
              id: 5,
              type: "pull_ref",
              user: { login: "theo" },
              created_at: "2026-07-02T03:00:00Z",
              ref_issue: {
                number: 50,
                html_url: "https://forgejo.test:3000/acme/api/pulls/50",
                repository: { full_name: "acme/api" },
                pull_request: { merged: true },
              },
            },
          ]),
          stderr: "link: \n",
        };
      }
      if (!path.includes("page=1")) return { stdout: "[]" };
      return {
        stdout: encode([
          {
            id: 1,
            type: "label",
            body: "1",
            user: { login: "theo" },
            created_at: "2026-07-01T01:00:00Z",
            label: { id: 3, name: "bug" },
          },
          {
            id: 2,
            type: "comment",
            body: "Repro attached.",
            user: { login: "julius" },
            created_at: "2026-07-02T00:00:00Z",
          },
          {
            id: 3,
            type: "pull_ref",
            user: { login: "theo" },
            created_at: "2026-07-02T01:00:00Z",
            ref_issue: {
              number: 50,
              html_url: "https://forgejo.test:3000/acme/web/pulls/50",
              pull_request: { merged: false },
            },
          },
          { id: 4, type: "milestone", user: { login: "theo" }, created_at: "2026-07-02T02:00:00Z" },
        ]),
        stderr: 'link: <https://forgejo.test:3000/api/v1/x?page=2>; rel="next"\n',
      };
    case "repos/acme/web/issues/42/reactions":
      return { stdout: encode([{ content: "eyes", user: { login: "theo" } }]) };
    case "repos/acme/web/issues/42/comments":
      return {
        stdout: encode([
          {
            id: 7,
            body: "Repro attached.",
            user: { login: "julius" },
            created_at: "2026-07-02T00:00:00Z",
            html_url: "https://forgejo.test:3000/acme/web/issues/42#issuecomment-7",
          },
        ]),
      };
    case "repos/acme/web/issues/comments/7/reactions":
      return {
        stdout: encode([
          { content: "+1", user: { login: "julius" } },
          { content: "+1", user: { login: "theo" } },
        ]),
      };
    case "repos/acme/api/pulls/50":
      return {
        stdout: encode({
          number: 50,
          title: "fix(api): accept the pasted payload",
          html_url: "https://forgejo.test:3000/acme/api/pulls/50",
          state: "closed",
          merged: true,
        }),
      };
    case "repos/acme/web/pulls/50":
      return {
        stdout: encode({
          number: 50,
          title: "fix(web): keep composer focus",
          html_url: "https://forgejo.test:3000/acme/web/pulls/50",
          state: "open",
          merged: false,
          draft: true,
        }),
      };
    default:
      throw new Error(`unexpected path ${path}`);
  }
}

function fixture(
  onApi: (input: ForgejoCli.ForgejoApiInput) => {
    readonly stdout: string;
    readonly stderr?: string;
  },
) {
  const api = vi.fn((input: ForgejoCli.ForgejoApiInput) => {
    const { stdout, stderr } = onApi(input);
    return Effect.succeed({
      stdout,
      stderr: stderr ?? "",
      exitCode: ChildProcessSpawner.ExitCode(0),
      stdoutTruncated: false,
      stderrTruncated: false,
    });
  });
  return { api, driver: forgejoIssues({ api }, "/workspace", scope) };
}

describe("Forgejo issues", () => {
  it("declares explicit supported and unsupported capabilities", () => {
    const { driver } = fixture(() => ({ stdout: "[]" }));
    expect(driver.capabilities).toEqual(FORGEJO_ISSUE_CAPABILITIES);
    expect(driver.capabilities).toMatchObject({
      create: true,
      edit: true,
      comment: true,
      labels: true,
      assignees: true,
      reactions: true,
      templates: true,
      yamlForms: false,
      linkedPullRequests: true,
      closingPullRequestDetection: false,
      events: true,
      search: true,
      managedAccounts: false,
      multiScope: false,
    });
  });

  it("lists issues with search/sort/labels/assignee filters, drops PRs, and honors Link pagination", async () => {
    const paths: string[] = [];
    const { driver } = fixture((input) => {
      paths.push(input.path);
      expect(input.host).toBe(scope.host);
      return {
        stdout: encode([ISSUE, { ...ISSUE, number: 43, pull_request: { merged: false } }]),
      };
    });

    const page = await Effect.runPromise(
      driver.list({
        ...scope,
        state: "open",
        query: "focus",
        sort: "updated",
        limit: 50,
        cursor: "2",
      }),
    );
    expect(page.entries.map((entry) => entry.key)).toEqual(["42"]);
    expect(page.entries[0]).toMatchObject({
      ...scope,
      key: "42",
      displayKey: "#42",
      labels: ["bug"],
      assignees: ["theo"],
      state: { category: "open", name: "Open" },
      createdAt: "2026-06-30T22:00:00.000Z",
    });
    expect(page.nextCursor).toBe("3");

    const filtered = await Effect.runPromise(
      driver.list({
        ...scope,
        state: "open",
        labels: ["bug", "p1"],
        assignee: "theo",
        sort: "created",
        limit: 50,
      }),
    );
    expect(filtered.entries).toEqual([]);
    expect(paths).toEqual([
      "repos/acme/web/issues?type=issues&state=open&sort=recentupdate&q=focus&limit=50&page=2",
      "repos/acme/web/issues?type=issues&state=open&sort=latest&labels=bug%2Cp1&assigned_by=theo&limit=50&page=1",
    ]);
  });

  it("joins issue detail, timeline events, reactions, comments, and cross-repo PRs on the same host", async () => {
    const hosts = new Set<string | undefined>();
    const { driver } = fixture((input) => {
      hosts.add(input.host);
      return answer(input.path);
    });
    const detail = await Effect.runPromise(driver.detail("42"));
    expect([...hosts]).toEqual(["forgejo.test:3000"]);
    expect(detail).toMatchObject({
      ...scope,
      key: "42",
      displayKey: "#42",
      body: "Typing drops focus.",
      state: { category: "open", name: "Open" },
      states: [
        { category: "open", name: "Open" },
        { category: "closed", name: "Closed" },
      ],
      reactions: [{ content: "eyes", count: 1, actors: ["theo"], viewerHasReacted: false }],
      nextCommentCursor: null,
    });
    expect(detail.comments).toEqual([
      {
        id: "7",
        author: "julius",
        body: "Repro attached.",
        createdAt: "2026-07-02T00:00:00.000Z",
        reactions: [{ content: "thumbs-up", count: 2, actors: ["theo"], viewerHasReacted: true }],
      },
    ]);
    expect(detail.events?.map((event) => [event.kind, event.detail, event.referenceUrl])).toEqual([
      ["labeled", "bug", undefined],
      ["referenced", "#50", "https://forgejo.test:3000/acme/web/pulls/50"],
      ["referenced", "acme/api#50", "https://forgejo.test:3000/acme/api/pulls/50"],
    ]);
    expect(detail.linkedPullRequests).toEqual([
      {
        repository: "acme/web",
        number: 50,
        title: "fix(web): keep composer focus",
        url: "https://forgejo.test:3000/acme/web/pulls/50",
        state: "open",
        isDraft: true,
        closesIssue: false,
      },
      {
        repository: "acme/api",
        number: 50,
        title: "fix(api): accept the pasted payload",
        url: "https://forgejo.test:3000/acme/api/pulls/50",
        state: "merged",
        isDraft: false,
        closesIssue: false,
      },
    ]);
  });

  it("cuts unpaged comments into pages, loads templates/candidates, and blocks PR mutations", async () => {
    const calls: Array<readonly [string, string, unknown]> = [];
    const { driver } = fixture((input) => {
      calls.push([input.method ?? "GET", input.path, input.body]);
      const [route] = input.path.split("?");
      if (route === "user") return { stdout: encode({ login: "julius" }) };
      if (route === "repos/acme/web/issues/42") return { stdout: encode(ISSUE) };
      if (route === "repos/acme/web/issues/99") {
        return { stdout: encode({ ...ISSUE, number: 99, pull_request: { merged: false } }) };
      }
      if (route === "repos/acme/web/issues/42/comments") {
        return {
          stdout: encode(
            Array.from({ length: 51 }, (_, index) => ({
              id: index + 1,
              body: `Comment ${index + 1}`,
              user: { login: "theo" },
              created_at: "2026-07-02T00:00:00Z",
              html_url: "",
            })),
          ),
        };
      }
      if (route === "repos/acme/web/labels") {
        return input.path.includes("page=1")
          ? {
              stdout: encode([{ id: 3, name: "bug", color: "d73a4a" }]),
              stderr: 'link: <https://forgejo.test:3000/api/v1/x?page=2>; rel="next"\n',
            }
          : { stdout: encode([{ id: 9, name: "urgent" }]), stderr: "link: \n" };
      }
      if (route === "repos/acme/web/assignees") {
        return { stdout: encode([{ login: "theo", full_name: "Theo" }]), stderr: "link: \n" };
      }
      if (route === "repos/acme/web/issue_templates") {
        return {
          stdout: encode([
            {
              file_name: "bug.md",
              name: "Bug",
              about: "Report a bug",
              title: "[Bug] ",
              content: "Steps",
              labels: ["bug"],
              assignees: ["theo"],
            },
            { file_name: "form.yml", name: "YAML form" },
          ]),
        };
      }
      if (route === "repos/acme/web/issue_config") {
        return { stdout: encode({ blank_issues_enabled: false }) };
      }
      return { stdout: encode(ISSUE) };
    });

    const comments = await Effect.runPromise(driver.comments("42", "2"));
    expect(comments.comments.map((comment) => comment.id)).toEqual(["51"]);
    expect(comments.nextCursor).toBeNull();

    const candidates = await Effect.runPromise(driver.candidates());
    expect(candidates).toEqual({
      labels: [{ name: "bug", color: "d73a4a", description: null }],
      assignees: [{ id: "theo", login: "theo", name: "Theo", avatarUrl: null }],
      truncated: true,
    });

    const templates = await Effect.runPromise(driver.templates());
    expect(templates).toEqual({
      blankIssuesEnabled: false,
      templates: [
        {
          key: "bug.md",
          name: "Bug",
          about: "Report a bug",
          title: "[Bug] ",
          body: "Steps",
          labels: ["bug"],
          assignees: ["theo"],
        },
      ],
    });

    calls.length = 0;
    const created = await Effect.runPromise(
      driver.create({
        ...scope,
        title: "New Forgejo issue",
        body: "Details",
        labels: ["bug", "urgent"],
        assignees: ["theo"],
      }),
    );
    expect(created).toEqual({
      key: "42",
      displayKey: "#42",
      url: "https://forgejo.test:3000/acme/web/issues/42",
    });
    expect(calls.at(-1)).toEqual([
      "POST",
      "repos/acme/web/issues",
      { title: "New Forgejo issue", body: "Details", labels: [3, 9], assignees: ["theo"] },
    ]);

    calls.length = 0;
    await Effect.runPromise(
      driver.update("42", { ...scope, key: "42", title: "Renamed", labels: ["bug", "urgent"] }),
    );
    expect(calls.slice(-2)).toEqual([
      ["PATCH", "repos/acme/web/issues/42", { title: "Renamed" }],
      ["PUT", "repos/acme/web/issues/42/labels", { labels: [3, 9] }],
    ]);

    // Missing label fails before any write occurs.
    calls.length = 0;
    await expect(
      Effect.runPromise(
        driver.update("42", { ...scope, key: "42", title: "Renamed", labels: ["missing"] }),
      ),
    ).rejects.toThrow("found no label");
    expect(calls.every(([method]) => method === "GET")).toBe(true);

    // State changes and rejections.
    await Effect.runPromise(driver.setState("42", "Closed"));
    await Effect.runPromise(driver.setState("42", "Open"));
    await expect(Effect.runPromise(driver.setState("42", "closed"))).rejects.toThrow(
      "Choose a state supported by Forgejo.",
    );

    // PR numbers are rejected before writes.
    await expect(Effect.runPromise(driver.comment("99", "Nope"))).rejects.toThrow(
      "points to a pull request",
    );
    await expect(Effect.runPromise(driver.setState("99", "Closed"))).rejects.toThrow(
      "points to a pull request",
    );
  });

  it("allows comment reactions only on the selected issue", async () => {
    const mutations: string[] = [];
    const { driver } = fixture((input) => {
      if (input.method === "POST") {
        mutations.push(input.path);
        return { stdout: "" };
      }
      if (input.path === "repos/acme/web/issues/42") return { stdout: encode(ISSUE) };
      const id = input.path.split("/").at(-1);
      return {
        stdout: encode({
          html_url: `${ISSUE.html_url.replace(/42$/, id === "7" ? "42" : "43")}#issuecomment-${id}`,
        }),
      };
    });
    const reaction = { ...scope, key: "42", content: "eyes", reacted: true } as const;

    await Effect.runPromise(driver.setReaction({ ...reaction, subjectId: "7" }));
    await expect(
      Effect.runPromise(driver.setReaction({ ...reaction, subjectId: "8" })),
    ).rejects.toThrow("does not belong to the selected Forgejo issue");
    expect(mutations).toEqual(["repos/acme/web/issues/comments/7/reactions"]);
  });

  it("reuses same-host ForgejoCli credentials and never sends credentials on cross-host redirects", async () => {
    const seenRequests: Array<{ url: string; auth: string | null; redirect?: string }> = [];
    const client = HttpClient.make((request) => {
      seenRequests.push({
        url: request.url,
        auth: request.headers.authorization ?? null,
      });
      if (request.url.startsWith("https://forgejo.test:3000/api/v1/repos/acme/web/issues/42")) {
        return Effect.succeed(
          HttpClientResponse.fromWeb(
            request,
            new Response("redirecting", {
              status: 302,
              headers: { location: "https://evil.example/steal-token" },
            }),
          ),
        );
      }
      return Effect.succeed(
        HttpClientResponse.fromWeb(request, new Response(encode([ISSUE]), { status: 200 })),
      );
    });

    const layer = ForgejoCli.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          Layer.succeed(HttpClient.HttpClient, client),
          Layer.succeed(
            FileSystem.FileSystem,
            FileSystem.makeNoop({
              exists: () => Effect.succeed(true),
              readFileString: () =>
                Effect.succeed(
                  encode({
                    hosts: {
                      "forgejo.test:3000": { type: "Application", token: "same-host-secret" },
                      "other.example": { type: "Application", token: "other-host-secret" },
                    },
                  }),
                ),
            }),
          ),
          Layer.mock(VcsProcess)({
            run: (input) => {
              if (input.command === "git") {
                return Effect.succeed({
                  stdout: "origin\thttps://forgejo.test:3000/acme/web.git (fetch)\n",
                  stderr: "",
                  exitCode: ChildProcessSpawner.ExitCode(0),
                  stdoutTruncated: false,
                  stderrTruncated: false,
                });
              }
              expect(input.command).toBe("fj");
              expect(input.args).toEqual(["--host", "https://forgejo.test:3000", "whoami"]);
              return Effect.succeed({
                stdout: "julius",
                stderr: "",
                exitCode: ChildProcessSpawner.ExitCode(0),
                stdoutTruncated: false,
                stderrTruncated: false,
              });
            },
          }),
        ),
      ),
    );

    await Effect.runPromise(
      Effect.gen(function* () {
        const cli = yield* ForgejoCli.ForgejoCli;
        const driver = forgejoIssues(cli, "/workspace", scope);
        const list = yield* driver.list({ ...scope, state: "open" });
        expect(list.entries.map((entry) => entry.key)).toEqual(["42"]);
        const redirectFailure = yield* Effect.flip(driver.comment("42", "Should not follow"));
        expect(redirectFailure.message).toContain("HTTP 302");
      }).pipe(Effect.provide(layer)),
    );

    expect(seenRequests.every((entry) => entry.url.startsWith("https://forgejo.test:3000/"))).toBe(
      true,
    );
    expect(seenRequests.every((entry) => entry.auth === "token same-host-secret")).toBe(true);
    expect(seenRequests.some((entry) => entry.url.includes("evil.example"))).toBe(false);
    expect(seenRequests.some((entry) => entry.auth?.includes("other-host-secret"))).toBe(false);
  });
});
