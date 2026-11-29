import type { EnvironmentId, ThreadId } from "@tabs/contracts";
import { useAtomValue } from "@effect/atom-react";
import { MessageSquareMoreIcon } from "lucide-react";
import { useMemo } from "react";

import { threadsAtom } from "~/state/threads";
import "./workspace-actions.css";
import { openPreferredSideThread, sideThreadAlternate } from "./useSideChat";

/** Thread details: the side chats asked about this thread, each reopening as a right-panel tab. */
export function WorkspaceSideChats(props: {
  readonly threadId: ThreadId;
  readonly environmentId?: string | undefined;
  readonly onNavigate?: ((threadId: ThreadId) => void) | undefined;
}) {
  const threads = useAtomValue(threadsAtom);
  const sideChats = useMemo(
    () =>
      threads
        .filter(
          (thread) =>
            thread.isSideChat === true &&
            thread.parentThreadId === props.threadId &&
            (thread.environmentId === undefined ||
              props.environmentId === undefined ||
              thread.environmentId === props.environmentId) &&
            thread.archivedAt === null,
        )
        .toSorted((left, right) => right.createdAt.localeCompare(left.createdAt)),
    [threads, props.threadId, props.environmentId],
  );
  if (sideChats.length === 0) return null;
  const openThread = (thread: (typeof sideChats)[number], alternate: boolean) =>
    openPreferredSideThread({
      environmentId: props.environmentId,
      parentThreadId: props.threadId,
      threadId: thread.id,
      title: thread.title,
      navigate: props.onNavigate,
      alternate,
    });
  return (
    <section aria-label="Side chats" className="ws-list">
      <h3 className="ws-heading">Side chats</h3>
      {sideChats.map((sideChat) => (
        <button
          key={sideChat.id}
          type="button"
          className="ws-row"
          onClick={(event) => openThread(sideChat, sideThreadAlternate(event))}
          onAuxClick={(event) => {
            if (event.button === 1) {
              event.preventDefault();
              openThread(sideChat, true);
            }
          }}
        >
          <MessageSquareMoreIcon aria-hidden="true" className="ws-row-icon size-3.5" />
          <span className="ws-row-name">{sideChat.title}</span>
        </button>
      ))}
    </section>
  );
}
