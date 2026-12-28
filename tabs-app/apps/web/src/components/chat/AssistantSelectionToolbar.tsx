import {
  ASSISTANT_CITATION_MAX_TEXT_LENGTH,
  MessageId,
  type AssistantCitation,
  type ScopedThreadRef,
} from "@tabs/contracts";
import { QuoteIcon, Volume2Icon } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  captureAssistantTextSelection,
  type AssistantCitationSourceAnchor,
} from "~/lib/assistantTextSelection";
import {
  observeSelectionActions,
  resolveSelectionActionPosition,
  type SelectionActionPoint,
} from "~/lib/selectionActions";
import { Button } from "../ui/button";

export interface AssistantSelectionReadAloud {
  readonly canRead: (messageId: MessageId) => boolean;
  readonly readSelection: (
    messageId: MessageId,
    selection: { readonly text: string; readonly prefix: string; readonly suffix: string },
  ) => void;
  readonly readFromSelection: (
    messageId: MessageId,
    selection: { readonly text: string; readonly prefix: string; readonly suffix: string },
  ) => void;
}

export function AssistantSelectionToolbar({
  viewport,
  threadRef,
  onCite,
  readAloud,
}: {
  viewport: HTMLElement | null;
  threadRef: ScopedThreadRef;
  onCite?: (citation: AssistantCitation, sourceAnchor: AssistantCitationSourceAnchor) => boolean;
  readAloud?: AssistantSelectionReadAloud | undefined;
}) {
  const [selection, setSelection] = useState<{
    citation: AssistantCitation;
    position: SelectionActionPoint;
    sourceAnchor: AssistantCitationSourceAnchor;
  } | null>(null);
  const toolbarRef = useRef<HTMLDivElement>(null);
  const actionsRef = useRef<ReturnType<typeof observeSelectionActions> | null>(null);

  useLayoutEffect(() => {
    const toolbar = toolbarRef.current;
    if (!toolbar || !selection) return;
    const rect = toolbar.getBoundingClientRect();
    toolbar.style.left = `${Math.max(8, Math.min(selection.position.x, window.innerWidth - rect.width - 8))}px`;
    toolbar.style.top = `${Math.max(8, Math.min(selection.position.y, window.innerHeight - rect.height - 8))}px`;
  }, [selection]);

  useEffect(() => {
    if (!viewport) return;
    const clear = () => setSelection(null);
    const update = (pointer: SelectionActionPoint | null) => {
      const nativeSelection = window.getSelection();
      const captured = captureAssistantTextSelection(viewport, nativeSelection);
      const messageId = captured?.source.dataset.assistantCitationSource;
      if (!captured || !messageId) {
        clear();
        return;
      }
      const rect = captured.range.getBoundingClientRect();
      const viewportRect = viewport.getBoundingClientRect();
      if (rect.bottom < viewportRect.top || rect.top > viewportRect.bottom || rect.width === 0) {
        clear();
        return;
      }
      const rects = captured.range.getClientRects();
      setSelection({
        sourceAnchor: { source: captured.source, range: captured.range, viewport },
        citation: {
          version: 1,
          ...threadRef,
          messageId: MessageId.make(messageId),
          ...captured.selector,
        },
        position: resolveSelectionActionPosition({
          bounds: viewportRect,
          selectionRect: rects.item(rects.length - 1) ?? rect,
          pointer,
          viewport: { width: window.innerWidth, height: window.innerHeight },
        }),
      });
    };
    const actions = observeSelectionActions({
      element: viewport,
      getActionElement: () => toolbarRef.current,
      onSelection: update,
      onDismiss: clear,
    });
    actionsRef.current = actions;
    const focusActions = (event: KeyboardEvent) => {
      const toolbar = toolbarRef.current;
      if (
        event.key !== "Tab" ||
        event.shiftKey ||
        event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        event.isComposing ||
        event.defaultPrevented ||
        !toolbar ||
        toolbar.contains(event.target as Node)
      ) {
        return;
      }
      const firstAction = toolbar.querySelector<HTMLButtonElement>("button:enabled");
      if (!firstAction) return;
      event.preventDefault();
      event.stopPropagation();
      firstAction.focus({ preventScroll: true });
    };
    document.addEventListener("keydown", focusActions, true);
    document.addEventListener("selectionchange", actions.selectionChanged);
    return () => {
      document.removeEventListener("keydown", focusActions, true);
      document.removeEventListener("selectionchange", actions.selectionChanged);
      actions.dispose();
      actionsRef.current = null;
    };
  }, [threadRef, viewport]);

  if (!selection) return null;
  const tooLong = selection.citation.text.length > ASSISTANT_CITATION_MAX_TEXT_LENGTH;
  const { messageId } = selection.citation;
  const canRead = readAloud?.canRead(messageId) === true;
  if (!onCite && !canRead) return null;

  const selectionPayload = {
    text: selection.citation.text,
    prefix: selection.citation.prefix,
    suffix: selection.citation.suffix,
  };
  const dismiss = () => {
    actionsRef.current?.cancel();
    setSelection(null);
  };
  const cite = () => {
    if (!onCite || tooLong || !onCite(selection.citation, selection.sourceAnchor)) return false;
    window.getSelection()?.removeAllRanges();
    dismiss();
    return true;
  };
  const readSelection = () => {
    readAloud?.readSelection(messageId, selectionPayload);
    window.getSelection()?.removeAllRanges();
    dismiss();
  };
  const readFromSelection = () => {
    readAloud?.readFromSelection(messageId, selectionPayload);
    window.getSelection()?.removeAllRanges();
    dismiss();
  };
  return createPortal(
    <div
      ref={toolbarRef}
      role="toolbar"
      aria-label="Selection actions"
      tabIndex={-1}
      className="fixed z-50 flex max-w-[calc(100vw-1rem)] flex-wrap items-center gap-0.5 rounded-full border border-border bg-popover p-0.5 text-popover-foreground shadow-lg"
      style={{ left: selection.position.x, top: selection.position.y }}
      onPointerDown={(event) => event.preventDefault()}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key === "Escape" && !event.nativeEvent.isComposing) {
          event.preventDefault();
          dismiss();
          return;
        }
        const toolbar = toolbarRef.current;
        if (!toolbar) return;
        const buttons = Array.from(toolbar.querySelectorAll<HTMLButtonElement>("button:enabled"));
        const index = buttons.indexOf(event.target as HTMLButtonElement);
        if (index === -1 || buttons.length === 0) return;
        if (event.key === "ArrowRight") {
          event.preventDefault();
          buttons[(index + 1) % buttons.length]?.focus({ preventScroll: true });
        } else if (event.key === "ArrowLeft") {
          event.preventDefault();
          buttons[(index - 1 + buttons.length) % buttons.length]?.focus({ preventScroll: true });
        } else if (event.key === "Home") {
          event.preventDefault();
          buttons[0]?.focus({ preventScroll: true });
        } else if (event.key === "End") {
          event.preventDefault();
          buttons[buttons.length - 1]?.focus({ preventScroll: true });
        }
      }}
    >
      {onCite ? (
        <Button
          type="button"
          size="xs"
          variant="ghost"
          disabled={tooLong}
          data-assistant-cite-action={tooLong ? "disabled" : "enabled"}
          aria-label={tooLong ? "Selection is too long to cite" : "Cite selection in composer"}
          className="rounded-full px-2.5"
          onClick={cite}
        >
          <QuoteIcon aria-hidden="true" className="size-3.5" />
          {tooLong ? "Shorten selection" : "Cite"}
        </Button>
      ) : null}
      {canRead ? (
        <>
          <Button
            type="button"
            size="xs"
            variant="ghost"
            aria-label="Read selected text aloud"
            className="rounded-full px-2.5"
            onClick={readSelection}
          >
            <Volume2Icon aria-hidden="true" className="size-3.5" />
            Read selection
          </Button>
          <Button
            type="button"
            size="xs"
            variant="ghost"
            aria-label="Read aloud from selection"
            className="rounded-full px-2.5"
            onClick={readFromSelection}
          >
            Read from here
          </Button>
        </>
      ) : null}
    </div>,
    document.body,
  );
}
