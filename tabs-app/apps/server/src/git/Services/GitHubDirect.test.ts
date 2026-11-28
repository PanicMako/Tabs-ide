import { describe, expect, it, vi } from "vitest";

import {
  clearGitHubDirectCaches,
  directGraphqlFromGhArgs,
  GitHubDirectHostDisabledError,
  githubGraphql,
  parseGitHubRemote,
} from "./GitHubDirect.ts";

describe("parseGitHubRemote", () => {
  it.each([
    ["https://github.com/tabs/app.git", "github.com", "tabs", "app"],
    ["https://github.com/tabs/app", "github.com", "tabs", "app"],
    ["git@github.com:tabs/app.git", "github.com", "tabs", "app"],
    ["ssh://git@ghe.example.com/tabs/app.git", "ghe.example.com", "tabs", "app"],
  ])("reads %s", (url, host, owner, name) => {
    expect(parseGitHubRemote(url)).toEqual({ host, owner, name });
  });

  it("rejects what is not a remote", () => {
    expect(parseGitHubRemote("/local/path")).toBeNull();
  });
});

describe("resolveGitHubRepository", () => {
  const run = async (config: string, remoteUrl: string, env?: string) => {
    vi.resetModules();
    vi.doMock("../../processRunner", () => ({
      runProcess: vi.fn(async (_command: string, args: string[]) => ({
        stdout: args[0] === "config" ? config : remoteUrl,
        stderr: "",
        code: args[0] === "config" && config === "" ? 1 : 0,
        signal: null,
        timedOut: false,
      })),
    }));
    if (env === undefined) delete process.env.GH_REPO;
    else process.env.GH_REPO = env;
    const mod = await import("./GitHubDirect.ts");
    return mod.resolveGitHubRepository("/repo");
  };

  it("uses origin when gh has no default", async () => {
    expect(await run("", "git@github.com:me/fork.git\n")).toEqual({
      host: "github.com",
      owner: "me",
      name: "fork",
    });
  });

  it("follows `gh repo set-default` to another remote", async () => {
    expect(
      await run("remote.upstream.gh-resolved base\n", "https://github.com/org/app.git\n"),
    ).toEqual({ host: "github.com", owner: "org", name: "app" });
  });

  it("follows a default that names another repository", async () => {
    expect(
      await run("remote.origin.gh-resolved org/other\n", "https://github.com/me/fork.git\n"),
    ).toEqual({ host: "github.com", owner: "org", name: "other" });
  });

  it("lets GH_REPO win", async () => {
    expect(await run("", "https://github.com/me/fork.git\n", "acme/tool")).toEqual({
      host: "github.com",
      owner: "acme",
      name: "tool",
    });
    delete process.env.GH_REPO;
  });
});

describe("directGraphqlFromGhArgs", () => {
  const withFetch = async (run: () => Promise<unknown>, body: string, status = 200) => {
    process.env.TABS_FORCE_DIRECT_GRAPHQL = "1";
    const fetchMock = vi.fn(async () => new Response(body, { status }));
    vi.stubGlobal("fetch", fetchMock);
    try {
      return { result: await run(), fetchMock };
    } finally {
      delete process.env.TABS_FORCE_DIRECT_GRAPHQL;
      vi.unstubAllGlobals();
    }
  };

  it("sends -f/-F fields as typed variables with the pinned token", async () => {
    const { result, fetchMock } = await withFetch(
      () =>
        directGraphqlFromGhArgs({
          cwd: "/r",
          token: "tok",
          args: [
            "api",
            "graphql",
            "--hostname",
            "github.com",
            "-f",
            "query=query{x}",
            "-F",
            "n=7",
            "-f",
            "s=7",
          ],
        }),
      '{"data":{"x":1}}',
    );
    expect(result).toBe('{"data":{"x":1}}');
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toEqual({
      query: "query{x}",
      variables: { n: 7, s: "7" },
    });
    expect((init.headers as Record<string, string>).authorization).toBe("bearer tok");
  });

  it("keeps a resolved credential on its owning host for implicit GraphQL targets", async () => {
    const options = { cwd: "/r", token: "tok", targetHost: "ghe.example.com" };
    const { result, fetchMock } = await withFetch(
      () =>
        directGraphqlFromGhArgs({
          ...options,
          args: ["api", "graphql", "-f", "query=q"],
        }),
      '{"data":{}}',
    );
    expect(result).toBe('{"data":{}}');
    expect(fetchMock).toHaveBeenCalledWith(
      "https://ghe.example.com/api/graphql",
      expect.anything(),
    );
    const mismatch = await withFetch(
      () =>
        directGraphqlFromGhArgs({
          ...options,
          args: ["api", "graphql", "--hostname", "github.com", "-f", "query=q"],
        }),
      "{}",
    );
    expect(mismatch.result).toBeNull();
    expect(mismatch.fetchMock).not.toHaveBeenCalled();
  });

  it("requires a host before using a token for direct GraphQL", async () => {
    const { result, fetchMock } = await withFetch(
      () =>
        directGraphqlFromGhArgs({
          cwd: "/r",
          token: "tok",
          args: ["api", "graphql", "-f", "query=q"],
        }),
      '{"data":{}}',
    );
    expect(result).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("reads --input - documents from stdin", async () => {
    const { result, fetchMock } = await withFetch(
      () =>
        directGraphqlFromGhArgs({
          cwd: "/r",
          token: "tok",
          args: ["api", "graphql", "--hostname", "ghe.example.com", "--input", "-"],
          stdin: JSON.stringify({ query: "query{y}", variables: { a: "b" } }),
        }),
      '{"data":{}}',
    );
    expect(result).toBe('{"data":{}}');
    expect((fetchMock.mock.calls[0] as unknown as [string])[0]).toBe(
      "https://ghe.example.com/api/graphql",
    );
  });

  it("declines what it cannot reproduce, and GraphQL errors, so the CLI runs", async () => {
    const decline = (args: string[]) =>
      withFetch(() => directGraphqlFromGhArgs({ cwd: "/r", token: "t", args }), "{}");
    expect((await decline(["api", "--paginate", "graphql"])).result).toBeNull();
    expect(
      (await decline(["api", "graphql", "-F", "owner={owner}", "-f", "query=q"])).result,
    ).toBeNull();
    expect((await decline(["api", "graphql", "--jq", ".x", "-f", "query=q"])).result).toBeNull();
    expect(
      (
        await withFetch(
          () =>
            directGraphqlFromGhArgs({
              cwd: "/r",
              token: "t",
              args: ["api", "graphql", "-f", "query=q"],
            }),
          '{"errors":[{"message":"bad"}]}',
        )
      ).result,
    ).toBeNull();
  });

  it("refuses disabled or malformed hosts before network and honors pinned account fallback", async () => {
    clearGitHubDirectCaches();
    const fetchMock = vi.fn(async () => new Response('{"data":{}}', { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    try {
      await expect(
        githubGraphql({
          cwd: "/r",
          host: "evil.com#.ghe.com",
          query: "query{x}",
          variables: {},
        }),
      ).rejects.toThrow("Invalid GitHub host.");

      await expect(
        githubGraphql({
          cwd: "/r",
          host: "ghe.corp.com",
          settings: { hosts: { "ghe.corp.com": { enabled: false } } },
          token: "ghp_hidden",
          query: "query{x}",
          variables: {},
        }),
      ).rejects.toBeInstanceOf(GitHubDirectHostDisabledError);
      expect(fetchMock).not.toHaveBeenCalled();

      // Pinned account with active login fallback
      vi.resetModules();
      vi.doMock("../../processRunner", () => ({
        runProcess: vi.fn(async (_cmd: string, args: string[]) => ({
          stdout: args.includes("--user") ? "" : "gho_active_fallback\n",
          stderr: "",
          code: args.includes("--user") ? 1 : 0,
          signal: null,
          timedOut: false,
        })),
      }));
      const mod = await import("./GitHubDirect.ts");
      mod.clearGitHubDirectCaches();
      await mod.githubGraphql({
        cwd: "/r",
        host: "ghe.corp.com",
        settings: { hosts: { "ghe.corp.com": { account: "stale-pin" } } },
        query: "query{x}",
        variables: {},
      });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
      expect((init.headers as Record<string, string>).authorization).toBe(
        "bearer gho_active_fallback",
      );
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
