import type { EnvironmentId, ThreadId } from "@tabs/contracts";
import { useAtomValue } from "@effect/atom-react";
import { useMemo } from "react";
import {
  ADD_REVIEW_COMMENT_TO_ANSWER_EVENT,
  type AddReviewCommentToAnswerDetail,
  type ReviewCommentContext,
} from "../reviewCommentContext";
import {
  composerDraftActions,
  composerDraftsAtom,
  createScopedComposerDraftActions,
  scopedComposerThreadId,
} from "../state/composerDrafts";

const emptyComments: readonly ReviewCommentContext[] = [];

export function useComposerReviewComments(
  threadId: ThreadId | null | undefined,
  environmentId: EnvironmentId | null | undefined,
) {
  const comments = useAtomValue(composerDraftsAtom, (state) => {
    if (!threadId) return emptyComments;
    const scoped = environmentId
      ? state.draftsByThreadId[scopedComposerThreadId(environmentId, threadId)]
      : undefined;
    return (scoped ?? state.draftsByThreadId[threadId])?.reviewComments ?? emptyComments;
  });

  const handlers = useMemo(() => {
    const actions = environmentId
      ? createScopedComposerDraftActions(environmentId)
      : composerDraftActions;
    return {
      addComment(comment: ReviewCommentContext) {
        if (!threadId) return;
        if (environmentId) {
          const event = new CustomEvent<AddReviewCommentToAnswerDetail>(
            ADD_REVIEW_COMMENT_TO_ANSWER_EVENT,
            { cancelable: true, detail: { environmentId, threadId, comment } },
          );
          if (!window.dispatchEvent(event)) return;
        }
        actions.addReviewComment(threadId, comment);
      },
      removeComment(commentId: string) {
        if (threadId) actions.removeReviewComment(threadId, commentId);
      },
      updateComments(update: (comment: ReviewCommentContext) => ReviewCommentContext) {
        if (!threadId) return;
        actions.setReviewComments(threadId, (current) => {
          const next = current.map(update);
          return next.some((comment, index) => comment !== current[index]) ? next : current;
        });
      },
    };
  }, [environmentId, threadId]);

  return { comments, ...handlers };
}
