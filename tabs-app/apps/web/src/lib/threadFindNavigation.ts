import type {
  EnvironmentId,
  MessageId,
  OrchestrationThreadSearchMatch,
  ThreadId,
  TurnItemId,
} from "@tabs/contracts";
import type { HistoryState } from "@tanstack/react-router";
import { randomUUID } from "./utils";

export interface ThreadFindTarget {
  query: string;
  messageId?: MessageId;
  sourceItemId?: TurnItemId;
  snippet: string;
  role: "user" | "assistant";
}

interface ThreadFindNavigationRequest {
  key: string;
  environmentId: EnvironmentId;
  threadId: ThreadId;
  target: ThreadFindTarget;
}

declare module "@tanstack/react-router" {
  interface HistoryState {
    threadFindRequest?: ThreadFindNavigationRequest;
  }
}

export function threadFindNavigationState(
  environmentId: EnvironmentId,
  match: OrchestrationThreadSearchMatch,
  query: string,
): Pick<HistoryState, "threadFindRequest"> {
  return {
    threadFindRequest: {
      key: randomUUID(),
      environmentId,
      threadId: match.threadId,
      target: {
        query,
        ...(match.messageId === undefined ? {} : { messageId: match.messageId }),
        ...(match.sourceItemId === undefined ? {} : { sourceItemId: match.sourceItemId }),
        snippet: match.snippet,
        role: match.source,
      },
    },
  };
}
