import type { EnvironmentId, ThreadId } from "@tabs/contracts";
import type { SelectedLineRange } from "@pierre/diffs";
import { MessageSquarePlus } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { ComposerPendingReviewComments } from "~/components/chat/ComposerPendingReviewComments";
import { DiffCommentAnnotation } from "~/components/diffs/DiffCommentAnnotation";
import { ReviewLineRangeForm } from "~/components/diffs/ReviewLineRangeForm";
import { Button } from "~/components/ui/button";
import { useComposerReviewComments } from "~/hooks/useComposerReviewComments";
import { randomUUID } from "~/lib/utils";
import { buildFileReviewComment, type ReviewCommentContext } from "~/reviewCommentContext";
import { fileReviewCommentRemapper } from "./remapFileReviewComments";

function currentSelection(editor: HTMLTextAreaElement): SelectedLineRange {
  const lineAt = (offset: number) => editor.value.slice(0, offset).split("\n").length;
  const start = editor.selectionStart;
  const last = Math.max(start, editor.selectionEnd - 1);
  return { start: lineAt(start), end: lineAt(last) };
}

export function CompanionSourceEditor({
  path,
  contents,
  savedContents,
  threadId,
  environmentId,
  onChange,
  onSave,
}: {
  path: string;
  contents: string;
  savedContents: string;
  threadId: ThreadId | null | undefined;
  environmentId: EnvironmentId | null;
  onChange: (contents: string) => void;
  onSave: () => void;
}) {
  const editorRef = useRef<HTMLTextAreaElement>(null);
  const { comments, addComment, removeComment, updateComments } = useComposerReviewComments(
    threadId,
    environmentId,
  );
  const fileComments = useMemo(
    () => comments.filter((entry) => entry.sectionId === `file:${path}`),
    [comments, path],
  );
  const [selection, setSelection] = useState<SelectedLineRange | null>(null);
  const [comment, setComment] = useState<ReviewCommentContext | null>(null);
  const [commentText, setCommentText] = useState("");
  const closeComment = () => {
    setSelection(null);
    setComment(null);
    setCommentText("");
    editorRef.current?.focus();
  };
  const chooseRange = (range: SelectedLineRange) => {
    const snapshot = editorRef.current?.value ?? contents;
    const lineCount = snapshot.split("\n").length;
    if (snapshot.length === 0 || Math.max(range.start, range.end) > lineCount) return false;
    const captured = buildFileReviewComment({
      id: randomUUID(),
      filePath: path,
      startLine: range.start,
      endLine: range.end,
      text: "",
      contents: snapshot,
    });
    setComment(
      contents === savedContents ? captured : { ...captured, sectionTitle: "Unsaved file comment" },
    );
    setSelection(null);
    return true;
  };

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
          {contents === savedContents ? "Saved" : "Unsaved changes"}
        </span>
        {threadId && (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            disabled={!contents || selection !== null || comment !== null}
            onClick={() => {
              const editor = editorRef.current;
              if (editor) setSelection(currentSelection(editor));
            }}
          >
            <MessageSquarePlus aria-hidden="true" />
            Comment on lines
          </Button>
        )}
      </div>
      {selection && (
        <ReviewLineRangeForm
          defaultRange={selection}
          invalidRangeMessage="Choose lines in the current file draft."
          onSubmit={chooseRange}
          onCancel={closeComment}
        />
      )}
      {comment && (
        <DiffCommentAnnotation
          kind="draft"
          rangeLabel={comment.rangeLabel}
          text={commentText}
          onTextChange={setCommentText}
          submitLabel="Add to composer"
          onCancel={closeComment}
          onComment={(value) => {
            addComment({ ...comment, text: value });
            closeComment();
          }}
        />
      )}
      <ComposerPendingReviewComments
        comments={fileComments}
        onRemove={removeComment}
        className="border-b border-border/60 p-2"
      />
      <div className="companion-source">
        <textarea
          ref={editorRef}
          aria-label={`Edit ${path}`}
          spellCheck={false}
          value={contents}
          onChange={(event) => {
            const { value, selectionEnd } = event.currentTarget;
            if (comment || fileComments.length > 0) {
              const remap = fileReviewCommentRemapper(path, contents, value, selectionEnd);
              if (comment) setComment(remap(comment));
              if (fileComments.length > 0) updateComments(remap);
            }
            onChange(value);
          }}
          onKeyDown={(event) => {
            if ((event.metaKey || event.ctrlKey) && event.key === "s") {
              event.preventDefault();
              onSave();
            }
          }}
        />
      </div>
    </div>
  );
}
