import { useAtomValue } from "@effect/atom-react";
import { EnvironmentId, type ThreadId } from "@tabs/contracts";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { MarkdownConversationLink } from "@tabs/shared/threadReference";
import { useMemo, type ReactNode } from "react";
import { environmentConfig } from "../../connection/environmentApiRegistry";
import {
  listPeerLinkNames,
  openLinkedThread,
  type LinkedThreadOpenTarget,
} from "../../connection/peerLinks";
import {
  useThreadEnvironmentConnected,
  useThreadTitleLookup,
} from "../../hooks/useThreadTitleLookup";
import { threadsAtom } from "../../state/threads";

export function MarkdownThreadLink({
  link,
  sourceEnvironmentId,
  linkedThreadSource,
  lookupIds,
  sourceMarkdown,
  label,
  children,
}: {
  readonly link: MarkdownConversationLink;
  readonly sourceEnvironmentId: string | undefined;
  readonly linkedThreadSource: Pick<LinkedThreadOpenTarget, "viaEnvironmentId"> | undefined;
  readonly lookupIds: ReadonlySet<ThreadId> | undefined;
  readonly sourceMarkdown: string | undefined;
  readonly label: string;
  readonly children: ReactNode;
}) {
  const environmentId = link.environmentId ?? sourceEnvironmentId;
  const connected = useThreadEnvironmentConnected(environmentId);
  const sourceConnected = useThreadEnvironmentConnected(sourceEnvironmentId);
  const threads = useAtomValue(threadsAtom);
  const shells = useMemo(
    () =>
      new Map(
        threads
          .filter(
            (thread) =>
              thread.environmentId === environmentId &&
              (lookupIds?.has(thread.id) || link.threadIds.includes(thread.id)),
          )
          .map((thread) => [thread.id, thread.title]),
      ),
    [environmentId, link.threadIds, lookupIds, threads],
  );
  const missing = lookupIds ? [...lookupIds].filter((id) => !shells.has(id)).toSorted() : [];
  const lookup = useThreadTitleLookup(environmentId, connected, missing);
  const hasTitle = (id: ThreadId) =>
    shells.has(id) || (lookup.data !== undefined && Object.hasOwn(lookup.data, id));
  const confirmedMissing = (id: ThreadId) =>
    lookup.isSuccess && missing.includes(id) && !hasTitle(id);

  // Prefer the ID as written. Try a decoded spelling once the original is confirmed absent.
  const match =
    connected &&
    link.threadIds.find(
      (id, index) => hasTitle(id) && (index === 0 || confirmedMissing(link.threadIds[0])),
    );
  const missingInOwner = connected && link.threadIds.every(confirmedMissing);
  // An unscoped link can fall back only after its source confirms the miss, and only
  // when exactly one visible thread on a connected environment matches.
  const alternatives =
    missingInOwner && link.environmentId === null
      ? threads.filter(
          (thread) =>
            thread.environmentId &&
            thread.environmentId !== environmentId &&
            environmentConfig(thread.environmentId) !== null &&
            link.threadIds.includes(thread.id),
        )
      : [];
  const alternative = alternatives.length === 1 ? alternatives[0] : undefined;

  const viaEnvironmentId = linkedThreadSource
    ? linkedThreadSource.viaEnvironmentId
    : sourceConnected && sourceEnvironmentId
      ? EnvironmentId.makeUnsafe(sourceEnvironmentId)
      : undefined;
  const isViewerEnvironment =
    linkedThreadSource !== undefined && environmentId === sourceEnvironmentId;
  const directory = useQuery({
    queryKey: ["linked-environment-names", viaEnvironmentId],
    queryFn: () => listPeerLinkNames(viaEnvironmentId),
    enabled: !connected && link.environmentId !== null && !isViewerEnvironment,
    retry: false,
    staleTime: 30_000,
  });
  const linked =
    isViewerEnvironment || directory.data?.some((peer) => peer.environmentId === environmentId);
  const title = (
    alternative?.title ?? (match ? (shells.get(match) ?? lookup.data?.[match]) : undefined)
  )?.trim();
  const fallback = label ? children : "Conversation";
  const content = title || fallback;
  const threadId = alternative?.id ?? (match || link.threadIds[0]);
  const targetEnvironmentId = alternative?.environmentId ?? environmentId;
  const copy = { "data-markdown-copy": sourceMarkdown, "data-conversation-link": "" };
  if (targetEnvironmentId && (alternative || (connected && !missingInOwner))) {
    return (
      <Link
        {...copy}
        to="/$environmentId/$threadId"
        params={{ environmentId: targetEnvironmentId, threadId }}
        data-chat-find-saved-label={title && label && title !== label ? label : undefined}
      >
        {content}
      </Link>
    );
  }
  if (targetEnvironmentId && !connected && linked) {
    return (
      <button
        {...copy}
        type="button"
        className="cursor-pointer text-primary underline underline-offset-2"
        onClick={() =>
          openLinkedThread({
            environmentId: EnvironmentId.makeUnsafe(targetEnvironmentId),
            threadId,
            viaEnvironmentId,
          })
        }
      >
        {fallback}
      </button>
    );
  }
  return (
    <span {...copy} title="Conversation unavailable">
      {fallback}
    </span>
  );
}
