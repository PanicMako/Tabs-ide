import { EnvironmentId, ThreadId, type ThreadPullRequestLink } from "@tabs/contracts";
import * as Schema from "effect/Schema";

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

const isEnvironmentId = Schema.is(EnvironmentId);
const isThreadId = Schema.is(ThreadId);

export interface MarkdownConversationLink {
  readonly environmentId: EnvironmentId | null;
  readonly threadIds: readonly [ThreadId, ...ThreadId[]];
}

/** Tabs links encode each route segment. T3 links can already contain literal percent escapes. */
export function parseMarkdownConversationLink(href: string): MarkdownConversationLink | null {
  const tabs = /^\/([^/<>?#]+)\/([^/<>?#]+)#conversation$/.exec(href);
  try {
    if (tabs) {
      const environmentId = decodeURIComponent(tabs[1]!);
      const threadId = decodeURIComponent(tabs[2]!);
      return isEnvironmentId(environmentId) && isThreadId(threadId)
        ? { environmentId, threadIds: [threadId] }
        : null;
    }
    if (!href.startsWith("t3-thread://v") || /[\s<>]/.test(href)) return null;
    const v1 = href.startsWith("t3-thread://v1/");
    const v2 = v1 ? null : /^t3-thread:\/\/v2\/([^/]+)\/(.+)$/.exec(href);
    const environmentId = v2?.[1] ?? null;
    const written = v1 ? href.slice("t3-thread://v1/".length) : v2?.[2];
    if (!isThreadId(written) || (environmentId !== null && !isEnvironmentId(environmentId))) {
      return null;
    }
    let decoded: string;
    try {
      decoded = decodeURIComponent(written);
    } catch {
      return { environmentId, threadIds: [written] };
    }
    return {
      environmentId,
      threadIds: decoded !== written && isThreadId(decoded) ? [written, decoded] : [written],
    };
  } catch {
    return null;
  }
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
