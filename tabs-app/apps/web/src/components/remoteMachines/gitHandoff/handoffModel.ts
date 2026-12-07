import type { RepositoryIdentity } from "@tabs/contracts";

export type HandoffAction = "push" | "pr" | "fetch";

/** A failure turned into words a first-time user can act on. */
export interface HandoffProblem {
  readonly title: string;
  readonly fix: string;
  /** A shell command the user can run on the machine, shown in monospace. */
  readonly command?: string;
}

export function repositoryRemoteUrls(identity: RepositoryIdentity | null | undefined) {
  return {
    origin:
      identity?.origin?.remoteUrl ??
      (identity?.locator.remoteName === "origin" ? identity.locator.remoteUrl : null),
    upstream: identity?.locator.remoteName === "upstream" ? identity.locator.remoteUrl : null,
  };
}

const AUTH_PATTERN =
  /authentication_failed|authentication failed|permission denied \(publickey\)|could not read username|terminal prompts disabled|not authenticated/i;

function isAuthenticationFailure(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return (
    (typeof error === "object" &&
      error !== null &&
      "reason" in error &&
      error.reason === "authentication_failed") ||
    AUTH_PATTERN.test(message)
  );
}

/**
 * Maps the real failures from the push, pull request and fetch paths (including the server's
 * fetchBranchHandoff messages) to a plain explanation and a next step.
 */
export function explainHandoffError(
  action: HandoffAction,
  error: unknown,
  machine: string,
  branch: string,
): HandoffProblem {
  const message = error instanceof Error ? error.message : String(error);
  if (isAuthenticationFailure(error)) {
    return {
      title: `${machine} is not signed in to GitHub`,
      fix: `${machine} needs permission to push before it can share this branch. Sign in on that machine, then try again.`,
      command: "gh auth login",
    };
  }
  if (/same origin or upstream/i.test(message)) {
    return {
      title: "This Mac's project points at a different repository",
      fix: "The project on this Mac must use the same GitHub address (origin or upstream) as the project on the other machine. Open the matching project here, or fix its remote.",
      command: "git remote -v",
    };
  }
  if (/needs an origin or upstream remote/i.test(message)) {
    return {
      title: "This branch has no origin or upstream remote",
      fix: `Add a GitHub remote to the project on ${machine}, then push again.`,
      command: "git remote add origin <repository-url>",
    };
  }
  if (/commit or stash the local changes/i.test(message)) {
    return {
      title: "This Mac has uncommitted changes",
      fix: "Fetching only updates Git's record of the branch, but it waits until your local project is clean. Commit or stash your changes, then try again.",
      command: "git stash --include-untracked",
    };
  }
  if (/no longer on this branch/i.test(message)) {
    return {
      title: `${machine} moved to a different branch`,
      fix: `The working copy on ${machine} no longer has ${branch} checked out, so there is nothing to hand off. Switch back to it on that machine.`,
    };
  }
  if (/tracks a different branch/i.test(message)) {
    return {
      title: "The remote branch has another name",
      fix: `On ${machine} this branch tracks a different name on GitHub, so it cannot be fetched under ${branch}.`,
    };
  }
  if (/has diverged/i.test(message)) {
    return {
      title: "This Mac already has a different version",
      fix: "The copy of this branch on this Mac has commits GitHub does not have. Rename or delete that local copy, then fetch again.",
    };
  }
  if (/could not fetch this branch/i.test(message)) {
    return {
      title: "Git could not reach the branch",
      fix: "Push the branch first, and check that this Mac can open the repository on GitHub.",
    };
  }
  if (/changed during fetch/i.test(message)) {
    return { title: "The branch changed while fetching", fix: "Try the fetch again." };
  }
  if (/invalid/i.test(message) && action === "fetch") {
    return {
      title: "This branch name cannot be fetched",
      fix: "Only branches Tabs created for a remote T3 thread (names that start with t3/) can be fetched this way.",
    };
  }
  return {
    title:
      action === "fetch"
        ? "Could not fetch the branch"
        : action === "push"
          ? "Could not push the branch"
          : "Could not open a pull request",
    fix: message,
  };
}

export function pullRequestNumber(url: string): number | null {
  const match = /\/(?:pull|pulls|merge_requests|pull-requests)\/(\d+)/.exec(url);
  return match ? Number(match[1]) : null;
}
