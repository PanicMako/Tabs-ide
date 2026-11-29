import { randomUUID } from "node:crypto";
import { WorkspaceCompatibilityError, type GitFetchInput } from "@tabs/contracts";
import * as Effect from "effect/Effect";

import type { GitCoreShape } from "./Services/GitCore.ts";

const remoteNames = ["origin", "upstream"] as const;

function handoffError(detail: string) {
  return new WorkspaceCompatibilityError({ operation: "Fetch branch locally", detail });
}

export function fetchBranchHandoff(
  execute: GitCoreShape["execute"],
  cwd: string,
  { branch, remoteUrl }: NonNullable<GitFetchInput["branchHandoff"]>,
) {
  const run = (args: ReadonlyArray<string>, allowNonZeroExit = false) =>
    Effect.suspend(() =>
      execute({
        operation: "git.fetch.branchHandoff",
        cwd,
        args,
        env: { GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never", GIT_OPTIONAL_LOCKS: "0" },
        allowNonZeroExit,
      }),
    );

  return Effect.gen(function* () {
    const head = `refs/heads/${branch}`;
    if (!branch.startsWith("t3/") || (yield* run(["check-ref-format", head], true)).code !== 0) {
      return yield* handoffError("The T3 branch name is invalid.");
    }

    // A path on the remote machine cannot identify the same repository on this machine.
    const networkUrl =
      /^(?:https?|ssh|git):\/\/[^/]+\/.+$/i.test(remoteUrl) ||
      /^[^@\s/]+@[^:\s/]+:.+$/u.test(remoteUrl);
    const remotes = networkUrl
      ? yield* Effect.forEach(remoteNames, (name) =>
          run(["remote", "get-url", "--all", name], true).pipe(
            Effect.map((result) =>
              result.code === 0 && result.stdout.trim() === remoteUrl ? name : null,
            ),
          ),
        )
      : [];
    const remote = remotes.find((name) => name !== null);
    if (!remote) {
      return yield* handoffError(
        "This project does not have the same origin or upstream as the T3 project.",
      );
    }

    const status = yield* run([
      "status",
      "--porcelain=v1",
      "--untracked-files=all",
      "--ignore-submodules=none",
    ]);
    if (status.stdout.length > 0) {
      return yield* handoffError("Commit or stash the local changes before fetching this branch.");
    }

    const temporaryRef = `refs/tabs/handoff/${randomUUID()}`;
    const trackingRef = `refs/remotes/${remote}/${branch}`;
    // Git permits non-fast-forward fetches directly to refs/remotes even without `+`.
    // Fetch only the requested branch, then advance the tracking ref with a compare-and-swap.
    yield* Effect.gen(function* () {
      const fetched = yield* run(
        [
          "fetch",
          "--no-tags",
          "--no-prune",
          "--no-recurse-submodules",
          "--no-write-fetch-head",
          "--refmap=",
          "--",
          remote,
          `${head}:${temporaryRef}`,
        ],
        true,
      );
      if (fetched.code !== 0) {
        return yield* handoffError(
          "Git could not fetch this branch. Check that it was pushed and that this machine can access the repository.",
        );
      }
      const newCommit = (yield* run([
        "rev-parse",
        "--verify",
        `${temporaryRef}^{commit}`,
      ])).stdout.trim();
      const existing = yield* run(["rev-parse", "--verify", "-q", `${trackingRef}^{commit}`], true);
      if (existing.code !== 0 && existing.code !== 1) {
        return yield* handoffError("Git could not read the local tracking branch.");
      }
      const previous = existing.code === 0 ? existing.stdout.trim() : "";
      if (
        previous &&
        (yield* run(["merge-base", "--is-ancestor", previous, newCommit], true)).code !== 0
      ) {
        return yield* handoffError(
          "The remote branch has diverged from its local tracking branch.",
        );
      }
      const updated = yield* run(
        ["update-ref", "--no-deref", trackingRef, newCommit, previous],
        true,
      );
      if (updated.code !== 0) {
        return yield* handoffError("The local tracking branch changed during fetch. Try again.");
      }
    }).pipe(
      Effect.ensuring(run(["update-ref", "-d", temporaryRef]).pipe(Effect.ignore({ log: true }))),
    );
  }).pipe(Effect.asVoid);
}
