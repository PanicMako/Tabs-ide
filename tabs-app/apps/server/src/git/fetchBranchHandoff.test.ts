import * as Effect from "effect/Effect";
import { describe, expect, it, vi } from "vitest";

import type { ExecuteGitInput } from "./Services/GitCore.ts";
import { fetchBranchHandoff } from "./fetchBranchHandoff.ts";

const cwd = "/local/checkout";
const branch = "t3/example";
const remoteUrl = "ssh://git@code.example/org/repo.git";
const targetRef = `refs/remotes/origin/${branch}`;
const previous = "0000000000000000000000000000000000000001";
const next = "0000000000000000000000000000000000000002";

function git(options: { origin?: string; dirty?: boolean; diverged?: boolean } = {}) {
  return vi.fn(({ args }: ExecuteGitInput) => {
    const result = (stdout: string, code = 0) => Effect.succeed({ stdout, code, stderr: "" });
    switch (args[0]) {
      case "remote":
        return args[3] === "origin" ? result(`${options.origin ?? remoteUrl}\n`) : result("", 2);
      case "status":
        return result(options.dirty ? "?? untracked.txt\n" : "");
      case "rev-parse":
        return result(`${args.includes("-q") ? previous : next}\n`);
      case "merge-base":
        return result("", options.diverged ? 1 : 0);
      default:
        return result("");
    }
  });
}

describe("fetchBranchHandoff", () => {
  it("refuses to fetch when the local project has a different repository URL", async () => {
    const execute = git({ origin: "ssh://git@code.example/other/repo.git" });
    await expect(
      Effect.runPromise(fetchBranchHandoff(execute, cwd, { branch, remoteUrl })),
    ).rejects.toThrow("This project does not have the same origin or upstream as the T3 project.");
    expect(execute.mock.calls.some(([input]) => input.args[0] === "fetch")).toBe(false);
  });

  it("refuses to fetch into a dirty local project", async () => {
    const execute = git({ dirty: true });
    await expect(
      Effect.runPromise(fetchBranchHandoff(execute, cwd, { branch, remoteUrl })),
    ).rejects.toThrow("Commit or stash the local changes before fetching this branch.");
    expect(execute.mock.calls.some(([input]) => input.args[0] === "fetch")).toBe(false);
  });

  it("fetches exactly the requested branch and advances only its remote-tracking ref", async () => {
    const execute = git();
    await Effect.runPromise(fetchBranchHandoff(execute, cwd, { branch, remoteUrl }));
    const calls = execute.mock.calls.map(([input]) => input.args);
    const fetch = calls.find(([command]) => command === "fetch");
    const tempRef = fetch?.at(-1)?.split(":")[1];
    expect(tempRef).toMatch(/^refs\/tabs\/handoff\/[0-9a-f-]+$/);
    expect(fetch).toEqual([
      "fetch",
      "--no-tags",
      "--no-prune",
      "--no-recurse-submodules",
      "--no-write-fetch-head",
      "--refmap=",
      "--",
      "origin",
      `refs/heads/${branch}:${tempRef}`,
    ]);
    expect(calls).toContainEqual(["merge-base", "--is-ancestor", previous, next]);
    expect(calls).toContainEqual(["update-ref", "--no-deref", targetRef, next, previous]);
    expect(calls.at(-1)).toEqual(["update-ref", "-d", tempRef]);
    expect(execute.mock.calls.every(([input]) => input.cwd === cwd)).toBe(true);
  });

  it("leaves a diverged tracking ref in place and removes the temporary ref", async () => {
    const execute = git({ diverged: true });
    await expect(
      Effect.runPromise(fetchBranchHandoff(execute, cwd, { branch, remoteUrl })),
    ).rejects.toThrow("The remote branch has diverged from its local tracking branch.");
    const calls = execute.mock.calls.map(([input]) => input.args);
    expect(calls.some((args) => args.includes("--no-deref"))).toBe(false);
    expect(calls.at(-1)).toEqual([
      "update-ref",
      "-d",
      expect.stringMatching(/^refs\/tabs\/handoff\//),
    ]);
  });
});
