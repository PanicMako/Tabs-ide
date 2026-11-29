import { ASSISTANT_CITATION_MAX_COMMENT_LENGTH, type AssistantCitation } from "@tabs/contracts";
import { useImperativeHandle, useState, type Ref } from "react";

import { Button } from "../ui/button";
import { useTextFieldSpeech } from "../../speech/useTextFieldSpeech";

export function AssistantCitationCommentEditor({
  citation,
  inputRef,
  onSubmit,
  onSubmitAndSend,
  onCancel,
}: {
  citation: AssistantCitation;
  inputRef?: Ref<HTMLTextAreaElement>;
  onSubmit: (comment: string) => boolean;
  onSubmitAndSend?: (comment: string) => boolean;
  onCancel: () => void;
}) {
  const [comment, setComment] = useState(citation.comment ?? "");
  const commentTooLong = comment.length > ASSISTANT_CITATION_MAX_COMMENT_LENGTH;
  const speech = useTextFieldSpeech({
    scope: JSON.stringify([
      citation.environmentId,
      citation.threadId,
      citation.messageId,
      citation.start,
      citation.end,
    ]),
    label: "citation comment",
    text: comment,
    onTextChange: setComment,
    maxLength: ASSISTANT_CITATION_MAX_COMMENT_LENGTH,
  });
  const { fieldRef } = speech;
  useImperativeHandle(inputRef, () => fieldRef.current!, [fieldRef]);
  const submit = async (send: boolean) => {
    const text = await speech.finish();
    if (text === null || text.length > ASSISTANT_CITATION_MAX_COMMENT_LENGTH) return;
    (send && onSubmitAndSend ? onSubmitAndSend : onSubmit)(text);
  };

  return (
    <div
      data-citation-comment-editor="true"
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.nativeEvent.isComposing || event.keyCode === 229) return;
        if (event.key === "Escape") {
          event.preventDefault();
          onCancel();
        }
      }}
    >
      <textarea
        ref={fieldRef}
        aria-label="Comment on selected text"
        aria-description="Enter to save the citation comment; Command/Ctrl+Enter to save and send; Shift+Enter for a new line."
        aria-invalid={commentTooLong || undefined}
        placeholder="Add an optional comment..."
        rows={2}
        className="field-sizing-content block max-h-40 min-h-16 w-full resize-none bg-transparent px-1 py-1.5 text-base outline-none placeholder:text-muted-foreground sm:text-sm"
        value={comment}
        readOnly={speech.readOnly}
        onChange={(event) => setComment(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (
            event.key === "Enter" &&
            !event.shiftKey &&
            !event.nativeEvent.isComposing &&
            event.keyCode !== 229
          ) {
            event.preventDefault();
            void submit(event.metaKey || event.ctrlKey);
          }
        }}
      />
      {commentTooLong ? (
        <p role="status" className="pt-1 text-xs text-destructive">
          Comments can contain up to {ASSISTANT_CITATION_MAX_COMMENT_LENGTH.toLocaleString()}{" "}
          characters.
        </p>
      ) : null}
      <div className="mt-2 flex items-center justify-end gap-2">
        {speech.controls}
        <Button
          variant="outline"
          size="xs"
          onPointerDown={(event) => event.preventDefault()}
          onClick={onCancel}
        >
          Cancel
        </Button>
        <Button
          size="xs"
          disabled={speech.preparing || (commentTooLong && !speech.readOnly)}
          onPointerDown={(event) => event.preventDefault()}
          onClick={() => void submit(false)}
        >
          {commentTooLong ? "Shorten comment" : "Save"}
        </Button>
      </div>
    </div>
  );
}
