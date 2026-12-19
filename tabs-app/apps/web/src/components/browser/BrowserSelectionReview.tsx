import { revealHiddenCharacters } from "@tabs/shared/promptLinks";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";

export type SelectionResult = { text: string } | { error: string };

export function SelectionReview({
  selection,
  origin,
  profile,
  returnFocus,
  onApprove,
  onClose,
}: {
  selection: Promise<SelectionResult>;
  origin: string;
  /** Browser selections include their profile. Desktop excerpts are plain text. */
  profile?: string;
  returnFocus: RefObject<HTMLButtonElement | null>;
  onApprove: (text: string, isOpen: () => boolean) => Promise<void>;
  onClose: () => void;
}) {
  const browser = profile !== undefined;
  const [result, setResult] = useState<SelectionResult>();
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string>();
  const open = useRef(true);
  const approving = useRef(false);
  useLayoutEffect(() => {
    open.current = true;
    return () => {
      open.current = false;
    };
  }, []);
  useEffect(() => {
    let current = true;
    void selection.then((next) => {
      if (current && open.current) setResult(next);
    });
    return () => {
      current = false;
    };
  }, [selection]);

  function close() {
    open.current = false;
    onClose();
  }

  async function approve(text: string) {
    if (!open.current || approving.current) return;
    approving.current = true;
    setChecking(true);
    try {
      await onApprove(text, () => open.current);
      if (open.current) close();
    } catch (failure) {
      if (!open.current) return;
      setChecking(false);
      setError(failure instanceof Error ? failure.message : "Could not add the excerpt.");
    }
  }

  const text = result && "text" in result ? result.text : undefined;
  const preview = useMemo(() => text && revealHiddenCharacters(text), [text]);
  const failure = error ?? (result && "error" in result ? result.error : undefined);
  return (
    <Dialog open onOpenChange={(next) => !next && close()}>
      <DialogPopup
        showCloseButton={false}
        finalFocus={returnFocus}
        className="max-sm:max-h-[calc(100dvh-3rem)]"
      >
        <DialogHeader className="shrink-0 gap-1 pe-5 pb-3">
          <DialogTitle>{browser ? "Review browser selection" : "Review selected text"}</DialogTitle>
          <DialogDescription
            className="line-clamp-2 wrap-anywhere text-xs"
            title={origin}
            dir="auto"
          >
            {browser ? `${origin} · ${profile} profile` : origin}
          </DialogDescription>
        </DialogHeader>
        {text !== undefined && (
          <>
            <p className="mb-3 shrink-0 px-5 text-sm text-muted-foreground">
              {browser
                ? "This excerpt will be shared with the agent when you send the draft."
                : "Attach a copy without granting window access. The agent sees it when you send."}
              {preview !== text && (
                <span className="mt-1 block text-xs text-foreground">
                  Hidden characters are marked ⟦U+…⟧ here. The attachment keeps them.
                </span>
              )}
            </p>
            <pre
              role="region"
              aria-label={browser ? "Selected browser text" : "Selected window text"}
              dir="auto"
              tabIndex={0}
              className="mx-5 mb-4 max-h-80 min-h-0 overflow-auto overscroll-contain whitespace-pre-wrap wrap-anywhere rounded-[var(--radius-control)] border border-border/60 px-4 py-3 text-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
            >
              {preview}
            </pre>
          </>
        )}
        {(!result || failure) && (
          <DialogPanel className="pt-0">
            {!result && (
              <p role="status" className="text-sm">
                Reading selection…
              </p>
            )}
            {failure && (
              <p role="alert" className="mt-2 text-sm">
                {failure}
              </p>
            )}
          </DialogPanel>
        )}
        <DialogFooter className="shrink-0 flex-row justify-end">
          <Button type="button" variant="ghost" onClick={close}>
            Cancel
          </Button>
          <Button
            type="button"
            disabled={text === undefined || checking || Boolean(error)}
            onClick={() => text !== undefined && void approve(text)}
          >
            {checking ? (browser ? "Checking page…" : "Adding…") : "Add to draft"}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
