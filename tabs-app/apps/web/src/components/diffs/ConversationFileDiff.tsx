import {
  type DiffLineAnnotation,
  type FileDiffOptions,
  type SelectedLineRange,
  type SelectionSide,
} from "@pierre/diffs";
import { FileDiff, type FileDiffMetadata } from "@pierre/diffs/react";
import { MessageSquarePlusIcon } from "lucide-react";
import { useCallback, useId, useMemo, useRef, useState, type FormEvent } from "react";
import { randomUUID } from "~/lib/utils";
import {
  buildDiffReviewComment,
  restoreDiffReviewCommentRange,
  type ReviewCommentContext,
} from "~/reviewCommentContext";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { DiffCommentAnnotation } from "./DiffCommentAnnotation";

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
  options: FileDiffOptions<CommentEntry[]>;
}) {
  const commentButtonRef = useRef<HTMLButtonElement>(null);
  const rangeErrorId = useId();
  const [draft, setDraft] = useState<ReviewCommentContext | null>(null);
  const [text, setText] = useState("");
  const [choosingLines, setChoosingLines] = useState(false);
  const [rangeError, setRangeError] = useState<string | null>(null);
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
    setRangeError(null);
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
      setRangeError(null);
      setDraft(comment);
      setText("");
      return true;
    },
    [fileDiff, filePath, sectionId, sectionTitle],
  );
  const chooseRange = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const side: SelectionSide = data.get("side") === "deletions" ? "deletions" : "additions";
    const start = Number(data.get("start"));
    const end = data.get("end") ? Number(data.get("end")) : start;
    if (!beginComment({ start, end, side })) {
      setRangeError("Choose lines shown in this diff on the selected side.");
    }
  };
  const hasAdditions = fileDiff.hunks.some((hunk) => hunk.additionCount > 0);
  const hasDeletions = fileDiff.hunks.some((hunk) => hunk.deletionCount > 0);

  return (
    <>
      {choosingLines && (
        <form
          className="flex flex-wrap items-end gap-2 border-b border-border/60 p-2"
          noValidate
          onSubmit={chooseRange}
          onKeyDown={(event) => {
            if (event.key !== "Escape") return;
            event.stopPropagation();
            resetDraft();
          }}
        >
          <fieldset className="flex gap-2 text-xs">
            <legend className="mb-1">Side</legend>
            {hasAdditions && (
              <label className="flex items-center gap-1">
                <input type="radio" name="side" value="additions" defaultChecked />
                After changes
              </label>
            )}
            {hasDeletions && (
              <label className="flex items-center gap-1">
                <input type="radio" name="side" value="deletions" defaultChecked={!hasAdditions} />
                Before changes
              </label>
            )}
          </fieldset>
          <label className="grid gap-1 text-xs">
            First line
            <Input
              name="start"
              type="number"
              min={1}
              required
              autoFocus
              aria-describedby={rangeError ? rangeErrorId : undefined}
              className="h-7 w-20"
            />
          </label>
          <label className="grid gap-1 text-xs">
            Last line
            <Input
              name="end"
              type="number"
              min={1}
              aria-describedby={rangeError ? rangeErrorId : undefined}
              className="h-7 w-20"
            />
          </label>
          <Button type="submit" size="xs">
            Continue
          </Button>
          <Button type="button" size="xs" variant="ghost" onClick={resetDraft}>
            Cancel
          </Button>
          {rangeError && (
            <p id={rangeErrorId} role="alert" className="basis-full text-xs">
              {rangeError}
            </p>
          )}
        </form>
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
