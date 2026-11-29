import type {
  GitListBranchesResult,
  GitStatusResult,
  NativeApi,
  SourceControlProviderDiscoveryItem,
} from "@tabs/contracts";
import { Option } from "effect";
import { describe, expect, it, vi } from "vitest";
import {
  executePublishRepository,
  publishableBranch,
  selectPublishProviders,
  validatePublishFields,
} from "./PublishRepositoryDialog.logic";

function provider(
  kind: SourceControlProviderDiscoveryItem["kind"],
  auth: SourceControlProviderDiscoveryItem["auth"]["status"] = "authenticated",
): SourceControlProviderDiscoveryItem {
  return {
    kind,
    label: kind,
    status: "available",
    installHint: "Install the provider CLI.",
    version: Option.none(),
    detail: Option.none(),
    auth: {
      status: auth,
      account: Option.some("test-owner"),
      host: Option.none(),
      detail: Option.none(),
    },
  };
}

const status: GitStatusResult = {
  branch: "main",
  hasWorkingTreeChanges: true,
  workingTree: { files: [], insertions: 0, deletions: 0 },
  hasUpstream: false,
  aheadCount: 0,
  behindCount: 0,
  operation: null,
  pr: null,
};
const branches: GitListBranchesResult = { isRepo: true, hasOriginRemote: false, branches: [] };
const target = { cwd: "/workspace/project", environmentId: "remote-test", branch: "main" };
const fields = {
  provider: "github",
  repository: "test-owner/project",
  visibility: "private",
} as const;

describe("publish repository", () => {
  it("uses discovered providers, honors overrides and preserves a ready selection", () => {
    const discovery = [
      provider("github"),
      provider("gitlab"),
      provider("bitbucket", "unauthenticated"),
      provider("unknown"),
    ];
    const legacy = selectPublishProviders(discovery, undefined, null);
    expect(legacy.options.map(({ kind }) => kind)).toEqual(["github", "gitlab", "bitbucket"]);
    expect(legacy.selection?.kind).toBe("github");
    expect(selectPublishProviders(discovery, undefined, "gitlab").selection?.kind).toBe("gitlab");
    const filtered = selectPublishProviders(discovery, { github: false }, "github");
    expect(filtered.selection?.kind).toBe("gitlab");
    expect(filtered.options.map(({ kind, ready }) => [kind, ready])).toEqual([
      ["gitlab", true],
      ["bitbucket", false],
    ]);
    expect(
      selectPublishProviders([provider("bitbucket", "unauthenticated")], undefined, null).selection,
    ).toBeUndefined();
    expect(
      selectPublishProviders([provider("tanstack-source")], undefined, null).selection?.kind,
    ).toBe("tanstack-source");
  });

  it("accepts an unborn checked-out branch and rejects unsuitable Git state", () => {
    expect(publishableBranch(target.cwd, status, branches)).toBe("main");
    expect(publishableBranch(null, status, branches)).toBeNull();
    expect(publishableBranch(target.cwd, { ...status, branch: null }, branches)).toBeNull();
    expect(publishableBranch(target.cwd, status, { ...branches, isRepo: false })).toBeNull();
    expect(
      publishableBranch(target.cwd, status, { ...branches, hasOriginRemote: true }),
    ).toBeNull();
  });

  it("validates provider path shape and Git remote names", () => {
    expect(validatePublishFields("gitlab", "group/team/project", "").repositoryError).toBeNull();
    expect(
      validatePublishFields("github", "group/team/project", "origin").repositoryError,
    ).toBeTruthy();
    expect(
      validatePublishFields("github", "https://host/user/project", "origin").repositoryError,
    ).toBeTruthy();
    expect(validatePublishFields("github", "owner/.github", "origin").repositoryError).toBeNull();
    expect(validatePublishFields("github", "owner/..", "origin").repositoryError).toBeTruthy();
    expect(validatePublishFields("github", "owner/", "origin").repositoryError).toBeTruthy();
    expect(
      validatePublishFields("azure-devops", "My Project/Test Repo", "company-upstream"),
    ).toEqual({ repositoryError: null, remoteError: null });
    expect(validatePublishFields("github", "owner/repo", "--flags").remoteError).toBeTruthy();
  });

  it("refuses a stale branch and translates a post-create failure into a recovery outcome", async () => {
    const publishRepository = vi.fn();
    const readStatus = vi
      .fn()
      .mockResolvedValueOnce({ ...status, branch: "changed" })
      .mockResolvedValue(status);
    const api = {
      git: { status: readStatus, listBranches: vi.fn().mockResolvedValue(branches) },
      sourceControl: { publishRepository },
    } as unknown as NativeApi;
    await expect(executePublishRepository(api, target, fields)).rejects.toMatchObject({
      stage: "validate",
    });
    expect(publishRepository).not.toHaveBeenCalled();
    publishRepository.mockRejectedValueOnce(
      Object.assign(new Error("Use Push to retry."), { operation: "publishRepository.push" }),
    );
    await expect(executePublishRepository(api, target, fields)).rejects.toMatchObject({
      stage: "created",
      message: "Use Push to retry.",
    });
    expect(publishRepository).toHaveBeenCalledExactlyOnceWith({
      ...fields,
      cwd: target.cwd,
      expectedBranch: target.branch,
    });
  });
});
