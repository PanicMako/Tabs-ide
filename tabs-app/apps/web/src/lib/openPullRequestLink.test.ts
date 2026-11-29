import { EnvironmentId, ProjectId } from "@tabs/contracts";
import { describe, expect, it } from "vitest";
import { resolvePullRequestLinkTarget } from "./openPullRequestLink";

const local = EnvironmentId.makeUnsafe("local");
const remote = EnvironmentId.makeUnsafe("remote");

function project(
  id: string,
  environmentId: EnvironmentId,
  provider: string,
  canonicalKey: string,
  displayName: string,
  remoteUrl = `https://${canonicalKey}.git`,
) {
  return {
    id: ProjectId.makeUnsafe(id),
    name: id,
    environmentId,
    repositoryIdentity: {
      provider,
      canonicalKey,
      displayName,
      locator: { remoteUrl, source: "git-remote" as const, remoteName: "origin" },
    },
  };
}

describe("resolvePullRequestLinkTarget", () => {
  const primary = project("primary", local, "github", "github.com/acme/tabs", "Acme/Tabs");
  const other = project("other", local, "github", "github.com/acme/cursor", "Acme/Cursor");
  const mirror = { ...primary, environmentId: remote };
  const sibling = { ...primary, id: ProjectId.makeUnsafe("sibling") };
  const url = "https://github.com/acme/tabs/pull/721/files#diff-123";

  it("uses the named PR and project even when the originating project differs", () => {
    expect(resolvePullRequestLinkTarget(url, [other, primary], other)).toEqual({
      url,
      environmentId: local,
      projectName: "primary",
      reference: {
        host: "github.com",
        repository: "Acme/Tabs",
        number: 721,
        projectId: primary.id,
      },
    });
  });

  it("uses the originating environment and prefers the originating matching checkout", () => {
    expect(
      resolvePullRequestLinkTarget(url, [mirror, primary, sibling], {
        environmentId: local,
        projectId: sibling.id,
      })?.reference.projectId,
    ).toBe(sibling.id);
    expect(resolvePullRequestLinkTarget(url, [mirror], { environmentId: local })).toBeNull();
  });

  it.each([
    "https://github.com/acme/another/pull/721",
    "https://example.com/acme/tabs/pull/721",
    "https://github.com/acme/tabs/issues/721",
    "https://github.com/acme/tabs/pulls/721",
    "https://github.com/acme/tabs/pull/0",
    "https://me:secret@github.com/acme/tabs/pull/721",
  ])("leaves %s to the regular router", (candidate) => {
    expect(resolvePullRequestLinkTarget(candidate, [primary])).toBeNull();
  });

  it("uses the registered provider for a custom host and keeps nested paths", () => {
    const enterprise = project("enterprise", local, "github", "code.acme.test/org/app", "org/app");
    const gitlab = project(
      "gitlab",
      local,
      "gitlab",
      "code.acme.test/org/nested/app",
      "org/nested/app",
    );
    expect(
      resolvePullRequestLinkTarget("https://code.acme.test/org/app/pull/5", [enterprise])?.reference
        .number,
    ).toBe(5);
    expect(
      resolvePullRequestLinkTarget("https://code.acme.test/org/nested/app/-/merge_requests/5", [
        gitlab,
      ])?.reference.repository,
    ).toBe("org/nested/app");
  });

  it("matches Azure aliases and uses the project's selector", () => {
    const azure = project(
      "azure",
      remote,
      "azure-devops",
      "dev.azure.com/acme/project/_git/app",
      "acme/project/_git/app",
    );
    expect(
      resolvePullRequestLinkTarget(
        "https://acme.visualstudio.com/project/_git/app/pullrequest/43",
        [azure],
      )?.reference,
    ).toEqual({ projectId: azure.id, number: 43, repository: "app", host: "dev.azure.com" });
  });

  it("preserves a Forgejo web port and ignores links on a different port", () => {
    const forgejo = project(
      "forgejo",
      local,
      "forgejo",
      "forge.acme.test/org/app",
      "org/app",
      "http://forge.acme.test:3000/org/app.git",
    );
    expect(
      resolvePullRequestLinkTarget("http://forge.acme.test:3000/org/app/pulls/43", [forgejo])
        ?.reference.host,
    ).toBe("forge.acme.test:3000");
    expect(
      resolvePullRequestLinkTarget("http://forge.acme.test:3001/org/app/pulls/43", [forgejo]),
    ).toBeNull();
  });

  it("matches Cursor's web URL to its Origin remote", () => {
    const cursor = project(
      "cursor",
      local,
      "cursor-origin",
      "origin.cursor.com/acme/app",
      "Acme/App",
    );
    expect(
      resolvePullRequestLinkTarget("https://cursor.com/codebase/acme/app/pull/9", [cursor])
        ?.reference.host,
    ).toBe("origin.cursor.com");
  });
});
