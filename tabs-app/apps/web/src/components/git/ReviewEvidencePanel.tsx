import {
  REVIEW_EVIDENCE_MAX_BYTES,
  type NativeApi,
  type PullRequestRef,
  type ReviewEvidenceItem,
  type ReviewEvidenceWriteInput,
} from "@tabs/contracts";
import { useQuery } from "@tanstack/react-query";
import { CameraIcon, FileTextIcon, ImageIcon, UploadIcon } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { readFileAsDataUrl } from "../ChatView.logic";
import { Button } from "../ui/button";
import { useConfirm } from "../../hooks/useConfirm";

type Draft = Pick<ReviewEvidenceWriteInput, "id" | "kind" | "name" | "base64" | "expectedHeadSha">;

const mime = {
  screenshot: "image/png",
  "browser-capture": "image/jpeg",
  "test-log": "text/plain",
};
const extension = { screenshot: ".png", "browser-capture": ".jpg", "test-log": ".txt" };
const evidenceLabel = {
  screenshot: "Screenshot",
  "browser-capture": "Browser capture",
  "test-log": "Test log",
};

export function ReviewEvidencePanel({
  api,
  reference,
  environmentId,
  captureBrowser,
}: {
  readonly api: {
    readonly pullRequests: Pick<
      NativeApi["pullRequests"],
      "listReviewEvidence" | "readReviewEvidence" | "writeReviewEvidence" | "removeReviewEvidence"
    >;
  };
  readonly environmentId: string | undefined;
  readonly reference: PullRequestRef;
  readonly captureBrowser?: () => Promise<string | null>;
}) {
  const { confirm, confirmDialog } = useConfirm();
  const input = useRef<HTMLInputElement>(null);
  const fileButton = useRef<HTMLButtonElement>(null);
  const previewHeading = useRef<HTMLHeadingElement>(null);
  const working = useRef(false);
  const uploadHelpId = useId();
  const pasteHelpId = useId();
  const query = useQuery({
    queryKey: ["review-evidence", environmentId, reference],
    queryFn: () => api.pullRequests.listReviewEvidence(reference),
  });
  const [draft, setDraft] = useState<Draft | null>(null);
  const [pending, setPending] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const head = query.data?.currentHeadSha;
  const empty = query.data?.items.length === 0 && !draft;
  const draftId = draft?.id;
  const revisionChanged = Boolean(draft && head && draft.expectedHeadSha !== head);
  useEffect(() => {
    if (draftId) previewHeading.current?.focus();
  }, [draftId]);

  const closeDraft = () => {
    setDraft(null);
    // The file-picker button is enabled again when the pending operation ends.
    requestAnimationFrame(() => fileButton.current?.focus());
  };
  const perform = async (operation: () => Promise<void>) => {
    if (working.current) return;
    working.current = true;
    setPending(true);
    setError(null);
    try {
      await operation();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not update review evidence.");
    } finally {
      working.current = false;
      setPending(false);
    }
  };
  const prepare = (kind: Draft["kind"], name: string, dataUrl: string, expectedHeadSha: string) => {
    const base64 = dataUrl.split(",")[1];
    if (!base64 || base64.length > (REVIEW_EVIDENCE_MAX_BYTES * 4) / 3) {
      throw new Error("Choose evidence no larger than 768 KiB.");
    }
    setDraft({ id: crypto.randomUUID(), kind, name: name.slice(0, 180), base64, expectedHeadSha });
  };
  const prepareFiles = (files: ArrayLike<File>) => {
    if (!head || !files.length) return;
    void perform(async () => {
      if (files.length > 1) throw new Error("Choose one attachment at a time.");
      const file = files[0]!;
      if (file.size > REVIEW_EVIDENCE_MAX_BYTES) {
        throw new Error("Choose evidence no larger than 768 KiB.");
      }
      if (file.size === 0) throw new Error("Choose an attachment that isn't empty.");
      const screenshot = file.type === "image/png" || /\.png$/i.test(file.name);
      if (!screenshot && file.type !== "text/plain" && !/\.(txt|log)$/i.test(file.name)) {
        throw new Error("Choose a PNG screenshot or a plain-text test log.");
      }
      prepare(
        screenshot ? "screenshot" : "test-log",
        file.name,
        await readFileAsDataUrl(file),
        head,
      );
    });
  };
  const download = (item: ReviewEvidenceItem) =>
    perform(async () => {
      const artifact = await api.pullRequests.readReviewEvidence({ ...reference, id: item.id });
      const data = Uint8Array.from(atob(artifact.base64), (value) => value.charCodeAt(0));
      const url = URL.createObjectURL(new Blob([data], { type: mime[artifact.kind] }));
      const link = document.createElement("a");
      link.href = url;
      link.download = item.name.toLowerCase().endsWith(extension[item.kind])
        ? item.name
        : item.name + extension[item.kind];
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
    });

  return (
    <section aria-label="Review evidence" className="@container min-w-0 space-y-4">
      <header className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="min-w-0 space-y-1">
          <h3 className="git-pr-section-heading">Review evidence</h3>
          <p className="text-sm leading-relaxed text-muted-foreground">
            Attach screenshots or test logs to the revision you reviewed.
          </p>
        </div>
        <p className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          {head ? (
            <>
              Current revision{" "}
              <code className="select-all rounded border border-border/60 bg-muted/40 px-1.5 py-0.5 text-foreground">
                {head.slice(0, 12)}
              </code>
            </>
          ) : query.isPending ? null : (
            "The current revision is unavailable."
          )}
        </p>
      </header>
      <input
        ref={input}
        hidden
        type="file"
        accept=".png,.txt,.log,text/plain,image/png"
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (file) prepareFiles([file]);
        }}
      />
      <div
        role="group"
        aria-label="Add review evidence"
        aria-describedby={`${uploadHelpId} ${pasteHelpId}`}
        tabIndex={0}
        className="git-pr-evidence-drop-zone outline-none focus-visible:ring-2 focus-visible:ring-ring"
        data-dragging={dragging || undefined}
        onDragOver={(event) => {
          if (!event.dataTransfer.types.includes("Files")) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = head && !pending ? "copy" : "none";
          setDragging(Boolean(head) && !pending);
        }}
        onDragLeave={(event) => {
          if (
            !(
              event.relatedTarget instanceof Node &&
              event.currentTarget.contains(event.relatedTarget)
            )
          ) {
            setDragging(false);
          }
        }}
        onDrop={(event) => {
          if (!event.dataTransfer.types.includes("Files")) return;
          event.preventDefault();
          event.stopPropagation();
          setDragging(false);
          prepareFiles(event.dataTransfer.files);
        }}
        onPaste={(event) => {
          if (!head || pending) return;
          const { files } = event.clipboardData;
          const text = files.length ? "" : event.clipboardData.getData("text/plain");
          if (!files.length && !text.trim()) return;
          event.preventDefault();
          event.stopPropagation();
          prepareFiles(
            files.length
              ? files
              : [new File([text], "pasted-test-log.txt", { type: "text/plain" })],
          );
        }}
      >
        <div className="grid size-10 place-items-center rounded-[var(--radius-tile)] border border-border bg-muted">
          <UploadIcon aria-hidden="true" className="size-5 text-foreground" />
        </div>
        <div className="space-y-1">
          <p className="text-sm font-semibold">
            {dragging ? "Release to preview attachment" : "Drag and drop evidence here"}
          </p>
          <p id={uploadHelpId} className="text-xs leading-relaxed text-muted-foreground">
            PNG screenshots or text logs, up to 768 KiB.
          </p>
        </div>
        <div className="min-w-0 max-w-full space-y-2">
          <Button
            ref={fileButton}
            size="sm"
            variant="outline"
            className="h-auto min-h-8 max-w-full py-1.5 whitespace-normal sm:h-auto"
            disabled={!head || pending}
            aria-describedby={uploadHelpId}
            onClick={() => input.current?.click()}
          >
            {draft ? "Choose another file" : "Choose screenshot or test log"}
          </Button>
          <p id={pasteHelpId} className="text-xs leading-relaxed text-muted-foreground">
            You can also click this box and paste from your clipboard.
          </p>
        </div>
      </div>
      {empty || captureBrowser ? (
        <div className="flex flex-wrap items-center justify-end gap-2">
          {empty ? (
            <p className="mr-auto text-xs text-muted-foreground">No evidence attached yet.</p>
          ) : null}
          {captureBrowser ? (
            <Button
              size="sm"
              variant="outline"
              disabled={!head || pending}
              onClick={() => {
                if (head)
                  void perform(async () => {
                    const image = await captureBrowser();
                    if (!image?.startsWith("data:image/jpeg;base64,"))
                      throw new Error("Open a preview for this project first.");
                    prepare("browser-capture", "Browser capture", image, head);
                  });
              }}
            >
              <CameraIcon aria-hidden="true" />
              Capture browser preview
            </Button>
          ) : null}
        </div>
      ) : null}
      {draft ? (
        <div className="overflow-hidden rounded-surface border border-border/70 bg-card/45">
          <div className="grid @min-[38rem]:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
            <div className="grid min-h-36 min-w-0 place-items-center border-b border-border/60 bg-background/70 p-4 @min-[38rem]:border-r @min-[38rem]:border-b-0">
              {draft.kind === "test-log" ? (
                <div className="flex flex-col items-center gap-2 text-sm text-muted-foreground">
                  <FileTextIcon aria-hidden="true" className="size-6" />
                  Test log
                </div>
              ) : (
                <img
                  className="max-h-80 w-full object-contain"
                  alt="Evidence preview"
                  src={`data:${mime[draft.kind]};base64,${draft.base64}`}
                />
              )}
            </div>
            <div className="flex min-w-0 flex-col gap-4 p-4 sm:p-5">
              <div className="space-y-1">
                <h4
                  ref={previewHeading}
                  tabIndex={-1}
                  className="text-sm font-semibold outline-none"
                >
                  Review attachment
                </h4>
                <p className="wrap-anywhere text-sm" title={draft.name}>
                  {draft.name}
                </p>
              </div>
              <div className="space-y-2 text-xs leading-relaxed text-muted-foreground">
                <p>
                  Confirm it was produced from revision{" "}
                  <code className="text-foreground">{draft.expectedHeadSha.slice(0, 12)}</code>.
                </p>
                <p>Anyone with access to this project’s review can download it.</p>
                {revisionChanged ? (
                  <p role="status" className="text-warning">
                    The revision changed. Check the current revision and choose the evidence again.
                  </p>
                ) : null}
              </div>
              <div className="mt-auto flex flex-wrap items-center gap-2">
                <Button
                  size="sm"
                  disabled={pending || draft.expectedHeadSha !== head}
                  onClick={() =>
                    void perform(async () => {
                      try {
                        await api.pullRequests.writeReviewEvidence({ ...reference, ...draft });
                      } finally {
                        await query.refetch();
                      }
                      closeDraft();
                    })
                  }
                >
                  Attach to revision
                </Button>
                <Button size="sm" variant="ghost" disabled={pending} onClick={closeDraft}>
                  Cancel
                </Button>
              </div>
            </div>
          </div>
        </div>
      ) : null}
      {error || query.error ? (
        <p role="alert" className="wrap-anywhere text-xs text-destructive">
          {error ?? query.error?.message}
        </p>
      ) : null}
      {query.isPending ? (
        <p role="status" className="git-pr-empty">
          Loading attachments…
        </p>
      ) : null}
      {query.data?.items.length ? (
        <ul
          aria-label="Attached evidence"
          className="git-pr-review-list divide-y divide-border/60 border border-border/70"
        >
          {query.data.items.map((item) => {
            const Icon = item.kind === "test-log" ? FileTextIcon : ImageIcon;
            return (
              <li key={item.id} className="flex flex-wrap items-start gap-3 px-4 py-3">
                <Icon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
                <div className="min-w-0 flex-[1_1_10rem]">
                  <p className="wrap-anywhere text-sm font-medium">{item.name}</p>
                  <p className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
                    <span>{evidenceLabel[item.kind]}</span>
                    <code>{item.headSha.slice(0, 12)}</code>
                    {head && item.headSha !== head ? (
                      <span className="font-medium text-warning">Earlier revision</span>
                    ) : null}
                  </p>
                </div>
                <div className="ms-auto flex max-w-full flex-wrap justify-end gap-2 self-center">
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={pending}
                    aria-label={`Download ${item.name}`}
                    onClick={() => void download(item)}
                  >
                    Download
                  </Button>
                  <Button
                    size="xs"
                    variant="ghost"
                    disabled={pending}
                    aria-label={`Remove ${item.name}`}
                    onClick={() =>
                      void perform(async () => {
                        const approved = await confirm(`Remove ${item.name} from this review?`);
                        if (!approved) return;
                        await api.pullRequests.removeReviewEvidence({ ...reference, id: item.id });
                        await query.refetch();
                      })
                    }
                  >
                    Remove
                  </Button>
                </div>
              </li>
            );
          })}
        </ul>
      ) : null}
      {confirmDialog}
    </section>
  );
}
