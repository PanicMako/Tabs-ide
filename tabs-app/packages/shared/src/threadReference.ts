import type { EnvironmentId, ThreadId, ThreadPullRequestLink } from "@tabs/contracts";

import { resolveThreadCurrentPullRequestLink } from "./threadPullRequests.ts";

export interface ThreadReferenceCopyTarget {
  readonly kind: "pull-request" | "thread";
  readonly value: string;
  readonly clipboardTarget: string;
  readonly successTitle: string;
  readonly failureTitle: string;
}

export function resolveThreadReferenceCopyTarget(input: {
  readonly threadId: string;
  /** Undefined means no PR panel; null means its URL is not available yet. */
  readonly openPanelPullRequestUrl?: string | null | undefined;
  readonly pullRequests?: ReadonlyArray<ThreadPullRequestLink> | undefined;
  readonly linkedPullRequestUrl?: string | null;
}): ThreadReferenceCopyTarget | null {
  if (input.openPanelPullRequestUrl === null) return null;
  const pullRequestUrl =
    input.openPanelPullRequestUrl ??
    resolveThreadCurrentPullRequestLink(input.pullRequests ?? [])?.url ??
    input.linkedPullRequestUrl;
  return pullRequestUrl
    ? {
        kind: "pull-request",
        value: pullRequestUrl,
        clipboardTarget: "pull request link",
        successTitle: "PR link copied",
        failureTitle: "Failed to copy PR link",
      }
    : {
        kind: "thread",
        value: input.threadId,
        clipboardTarget: "thread ID",
        successTitle: "Thread ID copied",
        failureTitle: "Failed to copy thread ID",
      };
}

const threadReferencePattern = /\[([^\[\]\r\n]+)\]\(<\/([^/<>?#]+)\/([^/<>?#]+)#conversation>\)/g;

export function composerThreadReference(
  environmentId: EnvironmentId,
  threadId: ThreadId,
  title: string,
): string {
  const label = title
    .replace(/[[\]\\\r\n]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const path = `/${encodeURIComponent(environmentId)}/${encodeURIComponent(threadId)}`;
  return `[${label || "Conversation"}](<${path}#conversation>)`;
}

export function* composerThreadReferences(text: string) {
  for (const match of text.matchAll(threadReferencePattern)) {
    const [source, title, environment, thread] = match;
    if (!title || !environment || !thread) continue;
    try {
      yield {
        start: match.index,
        end: match.index + source.length,
        source,
        title,
        environmentId: decodeURIComponent(environment),
        threadId: decodeURIComponent(thread),
      };
    } catch {
      // Keep malformed references as text.
    }
  }
}
