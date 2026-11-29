import type { EnvironmentId, ThreadId } from "@tabs/contracts";
import type { LineAnnotation, SelectedLineRange } from "@pierre/diffs";
import { File as SourceFile } from "@pierre/diffs/react";
import { MessageSquarePlus } from "lucide-react";
import { useCallback, useMemo, useRef, useState } from "react";
import { DiffCommentAnnotation } from "~/components/diffs/DiffCommentAnnotation";
import { ReviewLineRangeForm } from "~/components/diffs/ReviewLineRangeForm";
import { Button } from "~/components/ui/button";
import { useComposerReviewComments } from "~/hooks/useComposerReviewComments";
import { randomUUID } from "~/lib/utils";
import { buildFileReviewComment, type ReviewCommentContext } from "~/reviewCommentContext";

type Draft = { contents: string; range: SelectedLineRange; comment: ReviewCommentContext };
type Annotation = { kind: "comment" | "draft"; comment: ReviewCommentContext };

export function CompanionSourceFile({
  path,
  contents,
  truncated,
  dark,
  threadId,
  environmentId,
}: {
  path: string;
  contents: string;
  truncated: boolean;
  dark: boolean;
  threadId: ThreadId | null | undefined;
  environmentId: EnvironmentId | null;
}) {
  const { comments, addComment, removeComment } = useComposerReviewComments(
    threadId,
    environmentId,
  );
  const commentButtonRef = useRef<HTMLButtonElement>(null);
  const [choosingLines, setChoosingLines] = useState(false);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [text, setText] = useState("");
  if (draft && draft.contents !== contents) {
    setDraft(null);
    setText("");
  }
  const activeDraft = draft?.contents === contents ? draft : null;
  const lines = useMemo(() => contents.split("\n"), [contents]);
  const lineCount =
    contents.length === 0 ? 0 : lines.length - Number(truncated || contents.endsWith("\n"));
  const canComment = Boolean(threadId && lineCount > 0);

  const annotations = useMemo(() => {
    const byLine = new Map<number, LineAnnotation<Annotation[]>>();
    const add = (kind: Annotation["kind"], comment: ReviewCommentContext) => {
      const lineNumber = comment.endIndex + 1;
      const group = byLine.get(lineNumber);
      if (group) group.metadata.push({ kind, comment });
      else byLine.set(lineNumber, { lineNumber, metadata: [{ kind, comment }] });
    };
    for (const comment of comments) {
      if (
        comment.sectionId === `file:${path}` &&
        comment.endIndex < lineCount &&
        lines
          .slice(comment.startIndex, comment.endIndex + 1)
          .map((line) => line.replace(/\r$/, ""))
          .join("\n") === comment.diff.replace(/\r(?=\n|$)/g, "")
      ) {
        add("comment", comment);
      }
    }
    if (activeDraft) add("draft", activeDraft.comment);
    return [...byLine.values()];
  }, [activeDraft, comments, lineCount, lines, path]);

  const beginComment = useCallback(
    (range: SelectedLineRange) => {
      const start = Math.min(range.start, range.end);
      const end = Math.max(range.start, range.end);
      if (start < 1 || end > lineCount) return false;
      setChoosingLines(false);
      setText("");
      setDraft({
        contents,
        range,
        comment: buildFileReviewComment({
          id: randomUUID(),
          filePath: path,
          startLine: start,
          endLine: end,
          text: "",
          contents,
        }),
      });
      return true;
    },
    [contents, lineCount, path],
  );
  const closeComment = () => {
    setDraft(null);
    setText("");
    setChoosingLines(false);
    window.requestAnimationFrame(() => commentButtonRef.current?.focus());
  };
  const canSelectLines = canComment && !choosingLines && !activeDraft;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex min-h-9 shrink-0 items-center gap-3 border-b border-border/60 px-3 py-1.5">
        <span
          className="min-w-0 flex-1 truncate font-mono text-xs text-foreground"
          dir="rtl"
          title={path}
        >
          <bdi>{path}</bdi>
        </span>
        <span className="shrink-0 text-[11px] text-muted-foreground/70">
          {lineCount === 1 ? "1 line" : `${lineCount} lines`}
          {truncated ? " · truncated" : ""}
        </span>
        {canComment && (
          <Button
            ref={commentButtonRef}
            type="button"
            size="xs"
            variant="ghost"
            disabled={!canSelectLines}
            onClick={() => setChoosingLines(true)}
          >
            <MessageSquarePlus aria-hidden="true" />
            Comment on lines
          </Button>
        )}
      </div>
      {choosingLines && (
        <ReviewLineRangeForm
          invalidRangeMessage="Choose lines visible in this preview."
          onSubmit={beginComment}
          onCancel={closeComment}
        />
      )}
      <div className="min-h-0 flex-1 overflow-auto" aria-label={`Contents of ${path}`}>
        {annotations.length === 0 && <pre className="sr-only">{contents}</pre>}
        <div aria-hidden={annotations.length === 0 || undefined}>
          <SourceFile<Annotation[]>
            file={{ name: path, contents }}
            options={{
              theme: dark ? "github-dark" : "github-light",
              disableFileHeader: true,
              overflow: "scroll",
              enableLineSelection: canSelectLines,
              enableGutterUtility: canSelectLines,
              onGutterUtilityClick: beginComment,
            }}
            disableWorkerPool
            lineAnnotations={annotations}
            selectedLines={activeDraft?.range ?? null}
            renderAnnotation={(annotation) =>
              annotation.metadata.map(({ kind, comment }) => (
                <DiffCommentAnnotation
                  key={comment.id}
                  kind={kind}
                  rangeLabel={comment.rangeLabel}
                  text={kind === "draft" ? text : comment.text}
                  onTextChange={setText}
                  submitLabel="Add to composer"
                  onCancel={closeComment}
                  onComment={(value) => {
                    addComment({ ...comment, text: value });
                    closeComment();
                  }}
                  onDelete={() => removeComment(comment.id)}
                />
              ))
            }
          />
        </div>
      </div>
    </div>
  );
}
