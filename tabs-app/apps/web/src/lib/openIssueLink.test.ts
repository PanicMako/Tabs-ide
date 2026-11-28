import { EnvironmentId, ProjectId, type IssueRef } from "@tabs/contracts";
import { describe, expect, it, vi } from "vitest";

import type { Project } from "../types";
import { parseIssueLink, matchesIssueTracker, resolveIssueLink } from "./openIssueLink";

const environment = EnvironmentId.make("active");
const makeProject = (
  suffix: string,
  environmentId = environment,
): Project & { environmentId: EnvironmentId } => ({
  id: ProjectId.make(suffix),
  name: suffix,
  cwd: `/workspace/${suffix}`,
  environmentId,
  expanded: false,
  scripts: [],
  defaultModelSelection: null,
});

describe("issue link navigation", () => {
  it("recognizes GitHub, GitLab, and Linear issue links and rejects unsafe or unrelated URLs", () => {
    expect(
      parseIssueLink("https://github.example/acme/Repo/issues/42#issuecomment-10"),
    ).toMatchObject({
      tracker: "github",
      host: "github.example",
      scope: "acme/Repo",
    });
    expect(
      parseIssueLink("https://linear.app/workspace/issue/FRONT-END-409/issue-title"),
    ).toMatchObject({
      tracker: "linear",
      host: "linear.app",
      scope: "FRONT-END",
    });
    expect(parseIssueLink("https://gitlab.example:8443/Org/Team/Repo/-/issues/42")).toMatchObject({
      tracker: "gitlab",
      host: "gitlab.example:8443",
      scope: "Org/Team/Repo",
    });
    expect(parseIssueLink("https://codeberg.org/acme/Repo/issues/42")).toMatchObject({
      tracker: "forgejo",
      host: "codeberg.org",
      scope: "acme/Repo",
    });
    expect(parseIssueLink("https://forgejo.example:3000/acme/Repo/issues/42")).toMatchObject({
      tracker: "forgejo",
      host: "forgejo.example:3000",
      scope: "acme/Repo",
    });
    expect(parseIssueLink("http://git.acme.test:8443/forgejo/acme/Repo/issues/42")).toMatchObject({
      tracker: "forgejo",
      host: "git.acme.test:8443",
      scope: "acme/Repo",
    });
    expect(
      matchesIssueTracker(
        {
          projectId: ProjectId.make("fj"),
          tracker: "forgejo",
          host: "git.acme.test",
          scope: "acme/Repo",
        },
        parseIssueLink("https://git.acme.test/acme/Repo/issues/42")!,
      ),
    ).toBe(true);
    for (const url of [
      "https://gitlab.example/Org/Team/Repo/-/merge_requests/42",
      "https://gitlab.example/Org/Team/Repo/-/issues/42/edit",
      "http://github.com/acme/repo/issues/42",
      "https://user:secret@github.com/acme/repo/issues/42",
      "https://github.com:8080/acme/repo/issues/42",
      "https://github.com/acme/repo/pull/42",
      "https://github.com/acme/repo/issues/42/activity",
      "https://linear.app/workspace/team/TABS",
    ])
      expect(parseIssueLink(url)).toBeNull();
  });

  it("normalizes Azure Boards project links across legacy and modern hosts", () => {
    for (const url of [
      "https://dev.azure.com/tabs/Platform%20Tools/_workitems/edit/184",
      "https://tabs.visualstudio.com/DefaultCollection/Platform%20Tools/_workitems/edit/184",
    ]) {
      expect(parseIssueLink(url)).toMatchObject({
        tracker: "azure-devops",
        host: "dev.azure.com",
        scope: "tabs/Platform Tools",
      });
    }
    for (const url of [
      "http://dev.azure.com/tabs/Platform/_workitems/edit/184",
      "https://dev.azure.com/tabs/%40file/_workitems/edit/184",
      "https://dev.azure.com/tabs/Platform%2FTools/_workitems/edit/184",
      "https://dev.azure.com.evil.test/tabs/Platform/_workitems/edit/184",
    ]) {
      expect(parseIssueLink(url)).toBeNull();
    }
  });

  it("tries the clicked pane first and resolves another project only in the same environment", async () => {
    const target = parseIssueLink("https://github.com/acme/bugs/issues/42")!;
    const origin = makeProject("origin");
    const crossEnvironment = {
      ...makeProject("remote", EnvironmentId.make("remote")),
      repositoryIdentity: {
        canonicalKey: "github.com/acme/bugs",
        locator: {
          source: "git-remote" as const,
          remoteName: "origin",
          remoteUrl: "git@github.com:acme/bugs.git",
        },
      },
    };
    const sameEnvironment = { ...crossEnvironment, ...makeProject("local") };
    const issue = {
      projectId: sameEnvironment.id,
      tracker: "github",
      host: target.host,
      scope: target.scope,
      key: "42",
    } satisfies IssueRef;
    const resolve = vi.fn(async (project: Project) =>
      project.id === sameEnvironment.id ? issue : null,
    );
    await expect(
      resolveIssueLink(
        target,
        { environmentId: environment, projectId: origin.id },
        [crossEnvironment, sameEnvironment, origin],
        resolve,
        () => [],
      ),
    ).resolves.toEqual({ project: sameEnvironment, issue });
    expect(resolve.mock.calls.map(([project]) => project.id)).toEqual([
      origin.id,
      sameEnvironment.id,
    ]);
  });
});

it("recognizes fixed-host Source issue links and finds the matching repository in the same environment", async () => {
  const target = parseIssueLink("https://source.tanstack.com/%40TanStack/ai/issues/42#comment-2")!;
  expect(target).toMatchObject({
    tracker: "tanstack-source",
    host: "source.tanstack.com",
    scope: "TanStack/ai",
  });
  for (const value of [
    "http://source.tanstack.com/@TanStack/ai/issues/42",
    "https://source.tanstack.com:8080/@TanStack/ai/issues/42",
    "https://source.tanstack.com.evil.test/@TanStack/ai/issues/42",
    "https://token@source.tanstack.com/@TanStack/ai/issues/42",
    "https://source.tanstack.com/@TanStack/ai/pull/42",
    "https://source.tanstack.com/@TanStack/other%2Fai/issues/42",
    "https://source.tanstack.com/TanStack/ai/issues/42",
  ])
    expect(parseIssueLink(value)).toBeNull();

  const origin = makeProject("origin");
  const other = makeProject("other");
  const repo = {
    ...makeProject("source"),
    repositoryIdentity: {
      canonicalKey: "source.tanstack.com/tanstack/ai",
      locator: {
        source: "git-remote" as const,
        remoteName: "origin",
        remoteUrl: "https://source.tanstack.com/@tanstack/ai.git",
      },
    },
  };
  const issue = {
    projectId: repo.id,
    tracker: target.tracker,
    host: target.host,
    scope: target.scope,
    key: "42",
  } satisfies IssueRef;
  const resolve = vi.fn(async (project: Project) => (project.id === repo.id ? issue : null));
  await expect(
    resolveIssueLink(
      target,
      { environmentId: origin.environmentId, projectId: origin.id },
      [other, repo, origin],
      resolve,
      () => [],
    ),
  ).resolves.toEqual({ project: repo, issue });
  expect(resolve.mock.calls.map(([project]) => project.id)).toEqual([origin.id, repo.id]);
});
