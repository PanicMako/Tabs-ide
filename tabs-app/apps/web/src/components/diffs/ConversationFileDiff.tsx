import {
  type DiffLineAnnotation,
  type FileDiffOptions,
  type SelectedLineRange,
} from "@pierre/diffs";
import { FileDiff, type FileDiffMetadata } from "@pierre/diffs/react";
import { MessageSquarePlusIcon } from "lucide-react";
import { useCallback, useMemo, useRef, useState } from "react";
import { randomUUID } from "~/lib/utils";
import {
  buildDiffReviewComment,
  restoreDiffReviewCommentRange,
  type ReviewCommentContext,
} from "~/reviewCommentContext";
import { Button } from "../ui/button";
import { DiffCommentAnnotation } from "./DiffCommentAnnotation";
import { ReviewLineRangeForm } from "./ReviewLineRangeForm";

type CommentEntry = {
  kind: "draft" | "comment";
  comment: ReviewCommentContext;
};

export function ConversationFileDiff({
  fileDiff,
  filePath,
  sectionId,
  sectionTitle,
  comments,
  onAddComment,
  onRemoveComment,
  options,
}: {
  fileDiff: FileDiffMetadata;
  filePath: string;
  sectionId: string;
  sectionTitle: string;
  comments: readonly ReviewCommentContext[];
  onAddComment: (comment: ReviewCommentContext) => void;
  onRemoveComment: (commentId: string) => void;
  options: FileDiffOptions<CommentEntry[], undefined>;
}) {
  const commentButtonRef = useRef<HTMLButtonElement>(null);
  const [draft, setDraft] = useState<ReviewCommentContext | null>(null);
  const [text, setText] = useState("");
  const [choosingLines, setChoosingLines] = useState(false);
  const annotations = useMemo(() => {
    const byLine = new Map<string, DiffLineAnnotation<CommentEntry[]>>();
    const addAnnotation = (kind: CommentEntry["kind"], comment: ReviewCommentContext) => {
      const range = restoreDiffReviewCommentRange(fileDiff, comment);
      if (!range) return;
      const side = range.endSide ?? range.side ?? "additions";
      const key = `${side}:${range.end}`;
      const existing = byLine.get(key);
      if (existing) existing.metadata.push({ kind, comment });
      else byLine.set(key, { lineNumber: range.end, side, metadata: [{ kind, comment }] });
    };
    for (const comment of comments) {
      if (comment.sectionId === sectionId && comment.filePath === filePath) {
        addAnnotation("comment", comment);
      }
    }
    if (draft) addAnnotation("draft", draft);
    return [...byLine.values()];
  }, [comments, draft, fileDiff, filePath, sectionId]);

  const resetDraft = () => {
    setDraft(null);
    setText("");
    setChoosingLines(false);
    window.requestAnimationFrame(() => commentButtonRef.current?.focus());
  };
  const beginComment = useCallback(
    (range: SelectedLineRange) => {
      const comment = buildDiffReviewComment({
        id: randomUUID(),
        sectionId,
        sectionTitle,
        filePath,
        fileDiff,
        range,
        text: "",
      });
      if (!comment) return false;
      setChoosingLines(false);
      setDraft(comment);
      setText("");
      return true;
    },
    [fileDiff, filePath, sectionId, sectionTitle],
  );
  const hasAdditions = fileDiff.hunks.some((hunk) => hunk.additionCount > 0);
  const hasDeletions = fileDiff.hunks.some((hunk) => hunk.deletionCount > 0);

  return (
    <>
      {choosingLines && (
        <ReviewLineRangeForm
          sides={{ additions: hasAdditions, deletions: hasDeletions }}
          invalidRangeMessage="Choose lines shown in this diff on the selected side."
          onSubmit={beginComment}
          onCancel={resetDraft}
        />
      )}
      <FileDiff<CommentEntry[]>
        fileDiff={fileDiff}
        lineAnnotations={annotations}
        selectedLines={draft ? restoreDiffReviewCommentRange(fileDiff, draft) : null}
        options={{
          ...options,
          enableLineSelection: !draft && !choosingLines,
          enableGutterUtility: !draft && !choosingLines,
          onGutterUtilityClick: beginComment,
        }}
        renderHeaderFilenameSuffix={() =>
          hasAdditions || hasDeletions ? (
            <Button
              ref={commentButtonRef}
              type="button"
              variant="ghost"
              size="xs"
              data-diff-comment-action
              disabled={Boolean(draft) || choosingLines}
              onClick={() => setChoosingLines(true)}
            >
              <MessageSquarePlusIcon aria-hidden="true" />
              Comment on lines
            </Button>
          ) : null
        }
        renderAnnotation={(annotation) =>
          annotation.metadata.map(({ comment, kind }) => (
            <DiffCommentAnnotation
              key={comment.id}
              kind={kind}
              rangeLabel={comment.rangeLabel}
              text={kind === "draft" ? text : comment.text}
              onTextChange={setText}
              submitLabel="Add to composer"
              onCancel={resetDraft}
              onComment={(value) => {
                onAddComment({ ...comment, text: value });
                resetDraft();
              }}
              onDelete={() => onRemoveComment(comment.id)}
            />
          ))
        }
      />
    </>
  );
}
