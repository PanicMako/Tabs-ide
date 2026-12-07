import type { DesktopBrowserCaptureFile } from "@tabs/contracts";
import { useQuery } from "@tanstack/react-query";
import { ArrowUpRight, Camera, Folder, Video } from "lucide-react";
import { useState, type RefObject } from "react";
import { Button } from "../ui/button";
import { formatStorageBytes } from "../../lib/formatStorageBytes";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";

export function BrowserCapturePreviewDialog({
  file,
  location,
  opener,
  load,
  openFile,
  onClose,
}: {
  file: DesktopBrowserCaptureFile;
  location: string;
  opener: RefObject<HTMLButtonElement | null>;
  load: () => Promise<string>;
  openFile: () => Promise<void>;
  onClose: () => void;
}) {
  const preview = useQuery({
    queryKey: ["browser-capture-preview", file.exportId ?? file.name],
    queryFn: load,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
  });
  const [mediaError, setMediaError] = useState(false);
  const [openError, setOpenError] = useState<string | null>(null);
  const markMediaError = () => setMediaError(true);
  const recording = file.kind === "recording";
  const MediaIcon = recording ? Video : Camera;
  const created = new Date(file.createdAt).toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  });
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogPopup
        className="max-w-5xl overflow-hidden"
        finalFocus={opener}
        bottomStickOnMobile={false}
        backdropClassName="backdrop-blur-[4px]"
      >
        <DialogHeader className="flex-row items-center gap-3 px-5 pt-4 pb-4 pe-14 in-[[data-slot=dialog-popup]:has([data-slot=dialog-panel])]:pb-4">
          <span className="grid size-10 shrink-0 place-items-center rounded-[var(--radius-tile)] border border-border bg-muted text-foreground">
            <MediaIcon aria-hidden="true" className="size-5" />
          </span>
          <div className="min-w-0 space-y-1">
            <DialogTitle className="truncate" title={file.name}>
              {file.name}
            </DialogTitle>
            <DialogDescription className="text-xs tabular-nums">
              {recording ? "Recording" : "Screenshot"} ·{" "}
              <time dateTime={file.createdAt}>{created}</time> ·{" "}
              {formatStorageBytes(file.sizeBytes)}
            </DialogDescription>
          </div>
        </DialogHeader>
        <DialogPanel className="p-0" scrollFade={false}>
          <div className="grid min-h-48 place-items-center border-t border-border bg-black">
            {preview.isPending ? (
              <p role="status" className="p-5 text-sm text-neutral-300">
                Loading preview…
              </p>
            ) : preview.isError || mediaError ? (
              <p role="alert" className="p-5 text-center text-sm text-neutral-300">
                This capture couldn’t be previewed. Try opening the file.
              </p>
            ) : file.kind === "screenshot" ? (
              <img
                src={preview.data}
                alt={`Preview of ${file.name}`}
                onError={markMediaError}
                className="block max-h-[62dvh] w-full object-contain"
              />
            ) : (
              <video
                src={preview.data}
                controls
                playsInline
                preload="metadata"
                aria-label={`Preview of ${file.name}`}
                onError={markMediaError}
                className="block max-h-[62dvh] w-full"
              />
            )}
          </div>
          {openError ? (
            <p role="alert" className="wrap-anywhere px-5 py-3 text-sm text-destructive">
              {openError}
            </p>
          ) : null}
        </DialogPanel>
        <DialogFooter className="flex-row flex-wrap items-center justify-between gap-3 px-5 sm:justify-between">
          <div className="flex min-w-0 flex-[1_1_10rem] items-center gap-2 text-xs text-muted-foreground">
            <Folder aria-hidden="true" className="size-4 shrink-0" />
            <span className="truncate" title={location}>
              {location}
            </span>
          </div>
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              setOpenError(null);
              void openFile().catch((cause) =>
                setOpenError(
                  cause instanceof Error ? cause.message : "Could not open this capture.",
                ),
              );
            }}
          >
            Open file <ArrowUpRight aria-hidden="true" />
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
