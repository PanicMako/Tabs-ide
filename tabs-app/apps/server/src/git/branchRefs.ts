import * as Effect from "effect/Effect";

// Adapted under MIT. Copyright (c) 2026 T3 Tools Inc.
// Qualify the starting revision only. Passing refs/heads/... as the branch
// to attach to an existing worktree would detach HEAD.
export function branchStartPoint<E>(
  cwd: string,
  name: string,
  exists: (cwd: string, branch: string) => Effect.Effect<boolean, E>,
): Effect.Effect<string, E> {
  if (
    name.startsWith("refs/") ||
    name === "HEAD" ||
    name === "@" ||
    name === "-" ||
    /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/iu.test(name)
  ) {
    return Effect.succeed(name);
  }
  return exists(cwd, name).pipe(Effect.map((found) => (found ? `refs/heads/${name}` : name)));
}

interface RemoteBranch {
  readonly remoteName: string;
  readonly remoteBranch: string;
}

function trackingRef({ remoteName, remoteBranch }: RemoteBranch) {
  return `refs/remotes/${remoteName}/${remoteBranch}`;
}

export function fetchTrackingBranchArgs(input: RemoteBranch) {
  return [
    "fetch",
    "--quiet",
    "--no-tags",
    "--",
    input.remoteName,
    `+refs/heads/${input.remoteBranch}:${trackingRef(input)}`,
  ];
}

export function materializeReviewBranchArgs(
  input: RemoteBranch & { readonly localBranch: string },
  alreadyExists: boolean,
) {
  return [
    "branch",
    ...(alreadyExists ? ["--force"] : []),
    "--",
    input.localBranch,
    trackingRef(input),
  ];
}

export function setBranchUpstreamArgs(input: RemoteBranch & { readonly branch: string }) {
  return ["branch", "--set-upstream-to", trackingRef(input), "--", input.branch];
}
