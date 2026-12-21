import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";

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

// Git's short forms can grow a "heads/" or "remotes/" prefix when a
// different namespace contains the same name. Strip only known full refs.
export function branchNameFromHeadRef(value: string): string | null {
  const ref = value.trim();
  return ref.startsWith("refs/heads/") ? ref.slice("refs/heads/".length) || null : null;
}

export function upstreamDisplayName(value: string): string | null {
  const ref = value.trim();
  return ref.startsWith("refs/remotes/")
    ? ref.slice("refs/remotes/".length) || null
    : branchNameFromHeadRef(ref);
}

function trackingBranchArgs() {
  return ["for-each-ref", "--format=%(refname:lstrip=2)%09%(upstream)", "refs/heads"];
}

function localBranchTrackingRemote(stdout: string, shortRemoteRef: string): string | null {
  const remoteRef = `refs/remotes/${shortRemoteRef}`;
  for (const line of stdout.split(/\r?\n/u)) {
    const [branch, upstream] = line.split("\t");
    if (branch && upstream === remoteRef) return branch;
  }
  return null;
}

export function upstreamMetadataArgs(headRef: string) {
  return [
    "for-each-ref",
    "--format=%(upstream)%09%(upstream:remotename)%09%(upstream:remoteref)",
    "--",
    headRef,
  ];
}

// Remote names and branch names can both contain slashes. Ask Git for the
// actual remote and merge target instead of splitting the displayed name.
export function parseUpstreamMetadata(stdout: string) {
  const [ref = "", remote = "", target = ""] = stdout.trimEnd().split("\t");
  const upstreamRef = upstreamDisplayName(ref);
  if (!upstreamRef || /[\r\n]/u.test(stdout.trimEnd())) return null;
  const branchName = branchNameFromHeadRef(target) ?? branchNameFromHeadRef(ref);
  const remoteName = ref.startsWith("refs/remotes/") && remote && remote !== "." ? remote : null;
  return { upstreamRef, remoteName, branchName };
}

interface GitFailure {
  readonly reason?: string | undefined;
  readonly detail: string;
}

export function retryWhileConfigLocked<A, E extends GitFailure>(operation: Effect.Effect<A, E>) {
  return operation.pipe(
    Effect.retry({
      while: (error) =>
        error.reason === "config_locked" ||
        /could not lock config file .+: File exists/i.test(error.detail),
      times: 10,
      schedule: Schedule.spaced("50 millis"),
    }),
  );
}

export function remoteCheckoutTarget<E extends GitFailure>(
  shortRef: string,
  git: (operation: string, args: string[]) => Effect.Effect<{ readonly stdout: string }, E>,
  branchExists: (name: string) => Effect.Effect<boolean, E>,
) {
  return Effect.gen(function* () {
    const localBranches = yield* git("localTrackingBranch", trackingBranchArgs());
    const existing = localBranchTrackingRemote(localBranches.stdout, shortRef);
    if (existing) return existing;

    const startRef = `refs/remotes/${shortRef}`;
    // Match the local alias git checkout --track would give a remote
    // containing slashes. The upstream still uses the full tracking ref.
    const separator = shortRef.indexOf("/");
    const name = separator > 0 ? shortRef.slice(separator + 1) : null;
    // An unrelated local branch already owns the short name. Leave it alone.
    if (!name || name.startsWith("-") || (yield* branchExists(name))) return startRef;

    // Pin the tip before creating the branch. Only the subsequent config
    // write can safely be repeated, even if a concurrent fetch moves the ref.
    const tip = yield* git("resolveStartPoint", [
      "rev-parse",
      "--verify",
      "--end-of-options",
      `${startRef}^{commit}`,
    ]);
    const commit = tip.stdout.trim();
    yield* git("createTrackingBranch", ["branch", "--no-track", "--", name, commit]);
    yield* git("trackRemote", ["branch", `--set-upstream-to=${startRef}`, "--", name]).pipe(
      retryWhileConfigLocked,
      Effect.tapError(() =>
        Effect.gen(function* () {
          // Roll back only a branch still unused at exactly the tip we created.
          const branchRef = `refs/heads/${name}`;
          const usage = yield* git("checkUntrackedBranch", [
            "for-each-ref",
            "--format=%(worktreepath)%(upstream)%(symref)",
            "--",
            branchRef,
          ]);
          if (!/^\r?\n$/u.test(usage.stdout)) return;
          yield* git("removeUntrackedBranch", [
            "update-ref",
            "--no-deref",
            "-d",
            branchRef,
            commit,
          ]);
        }).pipe(Effect.ignore),
      ),
    );
    return name;
  });
}
