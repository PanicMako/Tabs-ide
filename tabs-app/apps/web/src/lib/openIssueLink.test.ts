import { EnvironmentId, ProjectId, type IssueRef } from "@tabs/contracts";
import { describe, expect, it, vi } from "vitest";

import type { Project } from "../types";
import { parseIssueLink, resolveIssueLink } from "./openIssueLink";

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
