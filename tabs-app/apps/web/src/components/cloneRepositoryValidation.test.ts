import { describe, expect, it } from "vitest";

import {
  defaultCloneParent,
  suggestCloneDestination,
  validateCloneSource,
} from "./cloneRepositoryValidation";

describe("validateCloneSource", () => {
  it.each([
    "https://github.com/tabs/repository.git",
    "ssh://git@github.com/tabs/repository.git",
    "git@github.com:tabs/repository.git",
    "../local-repository",
    "C:\\work\\repository",
  ])("accepts Git clone source %s", (source) => {
    expect(validateCloneSource(source)).toBeNull();
  });

  it.each(["", "--upload-pack=malicious", "repository", "javascript:alert(1)", "bad\nurl"])(
    "rejects unsafe or incomplete source %s",
    (source) => expect(validateCloneSource(source)).not.toBeNull(),
  );
});

describe("clone destination suggestions", () => {
  it.each([
    "https://user@GITLAB.example/team/group/repo.git?token=example",
    "ssh://git@gitlab.example:2222/team/group/repo.git",
    "git@gitlab.example:team/group/repo.git",
  ])("uses the host and namespace of %s", (remote) => {
    expect(suggestCloneDestination("~/projects", remote, true)).toBe(
      "~/projects/gitlab.example/team/group/repo",
    );
    expect(suggestCloneDestination("C:\\projects\\", remote, true)).toBe(
      "C:\\projects\\gitlab.example\\team\\group\\repo",
    );
  });

  it.each([
    "https://example.com/%2e%2e/owner/repo.git",
    "https://example.com/owner/nul/repo.git",
    "git@example.com:owner/../repo.git",
    "file:///tmp/owner/repo.git",
    "../owner/repo.git",
    "C:\\owner\\repo.git",
  ])("falls back to a leaf folder for %s", (remote) => {
    expect(suggestCloneDestination("/projects", remote, true)).toBe("/projects/repo");
  });

  it("uses the configured base and retains the flat layout by default", () => {
    expect(defaultCloneParent("")).toBe("~/projects");
    expect(defaultCloneParent("Desktop/dev")).toBe("~/Desktop/dev");
    expect(defaultCloneParent("C:\\dev")).toBe("C:\\dev");
    expect(
      suggestCloneDestination(
        "/projects",
        "git@github.com:owner/repo.git",
        false,
        "owner/actual-name",
      ),
    ).toBe("/projects/actual-name");
  });
});
