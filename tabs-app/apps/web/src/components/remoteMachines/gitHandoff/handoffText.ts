import type { HandoffAction } from "./handoffModel";
import type { GitHandoff } from "./useGitHandoff";

export type StepState = "todo" | "busy" | "done" | "error" | "locked";

export const HANDOFF_ACTIONS = ["push", "pr", "fetch"] as const satisfies readonly HandoffAction[];

export const ACTION_LABEL: Record<HandoffAction, string> = {
  push: "Push branch",
  pr: "Open pull request",
  fetch: "Bring to this Mac",
};

function plural(count: number, word: string) {
  return `${count} ${word}${count === 1 ? "" : "s"}`;
}

export function stepState(h: GitHandoff, action: HandoffAction): StepState {
  if (h.busy === action) return "busy";
  if (h.problems[action]) return "error";
  if (action === "push") return h.pushed ? "done" : "todo";
  if (action === "pr") return h.pr ? "done" : h.pushed ? "todo" : "locked";
  if (h.onThisMac) return "done";
  return h.fetchBlocker === null ? "todo" : "locked";
}

export function fetchBlockerText(h: GitHandoff): string | null {
  switch (h.fetchBlocker) {
    case "tabs-remote":
      return "Fetching to this Mac is only available for T3 remote machines. Pull this branch from GitHub with Git once it is pushed.";
    case "no-local-project":
      return "Add this repository as a project on this Mac first. Tabs matches it by its GitHub address.";
    case "not-pushed":
      return "Push the branch first so this Mac can reach it.";
    case "local-changes":
      return "Commit or stash the changes in your local project first.";
    default:
      return null;
  }
}

export function stepSub(h: GitHandoff, action: HandoffAction): string {
  const state = stepState(h, action);
  if (action === "push") {
    if (state === "busy") return `Pushing from ${h.machine}`;
    if (h.pushed) return h.ahead ? `${h.ahead} commits not on GitHub yet` : "On GitHub";
    return `${h.branch} only exists on ${h.machine}`;
  }
  if (action === "pr") {
    if (state === "busy") return "Opening the pull request";
    if (h.pr) return h.pr.number ? `Pull request #${h.pr.number}` : "Pull request is open";
    return h.pushed ? "Ask for review on GitHub" : "Push the branch first";
  }
  if (state === "busy") return "Fetching to this Mac";
  if (h.onThisMac) return h.fetchedTo ? `In ${h.fetchedTo}` : "Already in your local project";
  return fetchBlockerText(h) ?? `Into ${h.localProject?.name ?? "your local project"}`;
}

/** Plain-words reasons, each tied to a real fact the controller read. */
export function whyThisStep(h: GitHandoff): { headline: string; lines: string[] } {
  const lines: string[] = [];
  if (h.running) lines.push(`${h.machine} is still working, so steps wait until it finishes.`);
  lines.push(
    h.pushed
      ? `${h.branch} is on GitHub.`
      : h.ahead
        ? `${plural(h.ahead, "commit")} on ${h.machine} ${h.ahead === 1 ? "is" : "are"} not on GitHub yet.`
        : `${h.branch} only exists on ${h.machine} so far.`,
  );
  lines.push(
    h.pr
      ? h.pr.number
        ? `Pull request #${h.pr.number} is linked to this branch.`
        : "A pull request is linked to this branch."
      : !h.allowPullRequests
        ? `${h.machine} cannot open pull requests from here.`
        : h.pushed
          ? "No pull request yet."
          : "A pull request needs the branch on GitHub first.",
  );
  if (!h.isT3) {
    lines.push(
      "Bringing a branch to this Mac works for machines paired through Tabs. For this one, pull it from GitHub with Git once it is pushed.",
    );
  } else if (!h.canFetchHere) {
    lines.push(
      "Only branches Tabs created for a remote conversation (t3/...) can be brought here.",
    );
  } else if (h.onThisMac) {
    lines.push(
      h.fetchedTo
        ? `The branch is now in ${h.fetchedTo} on this Mac.`
        : "The branch is already in your project on this Mac.",
    );
  } else {
    lines.push(fetchBlockerText(h) ?? "This Mac does not have the branch yet.");
  }
  const headline = !h.next
    ? "Everything is handed off"
    : h.next === "push"
      ? "Next: push it so others can see it"
      : h.next === "pr"
        ? "Next: ask for review"
        : "Next: bring it to this Mac";
  return { headline, lines };
}

/** Why a step cannot be clicked right now, in words, or null when it can. */
export function disabledReason(h: GitHandoff, action: HandoffAction): string | null {
  if (h.busy !== null) return null;
  if (h.running) return `${h.machine} is still working. Steps unlock when it finishes.`;
  if (stepState(h, action) !== "locked") return null;
  if (action === "fetch") return fetchBlockerText(h);
  if (action === "pr") return "Push the branch first.";
  return null;
}

/** The steps other than the highlighted next one that this machine can do at all. */
export function otherSteps(h: GitHandoff): HandoffAction[] {
  return HANDOFF_ACTIONS.filter(
    (a) =>
      a !== h.next && !(a === "pr" && !h.allowPullRequests) && !(a === "fetch" && !h.canFetchHere),
  );
}

export function failedAction(h: GitHandoff): HandoffAction | undefined {
  return HANDOFF_ACTIONS.find((a) => h.problems[a]);
}
