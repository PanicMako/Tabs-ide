import {
  BROWSER_RECORDING_CLIPBOARD_MINUTES,
  type DesktopBrowserCaptureExportInput,
  type DesktopBridge,
  type DesktopPreviewRecordingArtifact,
  type DesktopPreviewScreenshotArtifact,
} from "@tabs/contracts";
import { FolderOpen, Image, Video } from "lucide-react";
import { useId, useState } from "react";
import { useSettings, useUpdateSettings } from "../../hooks/useSettings";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { formatStorageBytes } from "../../lib/formatStorageBytes";
import { Input } from "../ui/input";
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toast";

type CaptureAction = "folder" | "copy" | "save";

const destinationRow =
  "grid items-center gap-x-4 gap-y-3 py-4 min-[540px]:grid-cols-[minmax(0,1fr)_9.75rem]";
const destinationButton = "min-h-10 w-full max-[539px]:min-h-11";

export function BrowserCaptureDialog({
  artifact,
  bridge,
  onClose,
}: {
  artifact: DesktopPreviewRecordingArtifact | DesktopPreviewScreenshotArtifact;
  bridge: Pick<DesktopBridge, "pickFolder" | "exportBrowserCapture" | "revealBrowserArtifact">;
  onClose: () => void;
}) {
  const screenshot = artifact.mimeType === "image/png";
  const media = screenshot ? "image" : "video";
  const captureName = screenshot ? "Screenshot" : "Recording";
  const folderSetting = screenshot ? "browserScreenshotFolder" : "browserRecordingFolder";
  const rememberedFolder = useSettings((settings) => settings[folderSetting]);
  const { updateSettings } = useUpdateSettings();
  const filename = artifact.path.split(/[\\/]/).at(-1) ?? "";
  const extension = filename.slice(filename.lastIndexOf("."));
  const defaultFolder = artifact.path.slice(0, artifact.path.length - filename.length);
  const [name, setName] = useState("");
  const [folder, setFolder] = useState(rememberedFolder ?? defaultFolder);
  const [rememberFolder, setRememberFolder] = useState(Boolean(rememberedFolder));
  const [action, setAction] = useState<CaptureAction | null>(null);
  const [error, setError] = useState<{ action: CaptureAction; message: string } | null>(null);
  const rememberId = useId();
  const rememberHelpId = useId();
  const fileNameId = useId();
  const fileFormatId = useId();
  const saveTitleId = useId();
  const saveHelpId = useId();
  const clipboardTitleId = useId();
  const clipboardHelpId = useId();
  const folderValueId = useId();
  const capturesTitleId = useId();
  const capturesHelpId = useId();
  const usingDefaultFolder = folder.replace(/[/\\]+$/, "") === defaultFolder.replace(/[/\\]+$/, "");
  const pending = action !== null;
  const rememberDisabled = pending || usingDefaultFolder;
  const format = screenshot ? "PNG" : artifact.mimeType.startsWith("video/mp4") ? "MP4" : "WebM";
  const FileIcon = screenshot ? Image : Video;

  const keepCapture = () => {
    toastManager.add({
      type: "success",
      title: `${captureName} kept in Browser captures`,
      description: "Find it in Settings → Worktrees & Storage.",
      actionProps: {
        children: "Show file",
        onClick: () => void bridge.revealBrowserArtifact(artifact.path),
      },
    });
    onClose();
  };

  const chooseFolder = async () => {
    setError(null);
    setAction("folder");
    try {
      const next = await bridge.pickFolder({ initialPath: folder });
      if (next && next !== folder) {
        setFolder(next);
        setRememberFolder(next === rememberedFolder);
      }
    } catch (cause) {
      setError({
        action: "folder",
        message: cause instanceof Error ? cause.message : "Could not choose a folder.",
      });
    } finally {
      setAction(null);
    }
  };

  const exportCapture = async (input: DesktopBrowserCaptureExportInput) => {
    setError(null);
    setAction(input.action);
    try {
      const result = await bridge.exportBrowserCapture(input);
      const nextPreference =
        input.action !== "save" || usingDefaultFolder
          ? rememberedFolder
          : rememberFolder
            ? input.folder
            : input.folder === rememberedFolder
              ? null
              : rememberedFolder;
      const remembered =
        nextPreference === rememberedFolder ||
        (await updateSettings({ [folderSetting]: nextPreference }).catch(() => false));
      const description =
        input.action === "save"
          ? result.path
          : screenshot
            ? "Paste the image into a message, document, or editor."
            : `Paste the recording within ${BROWSER_RECORDING_CLIPBOARD_MINUTES} minutes.`;
      toastManager.add({
        type: result.originalRetained || !remembered ? "warning" : "success",
        title: `${captureName} ${input.action === "copy" ? "copied" : "saved"}`,
        description: [
          description,
          result.originalRetained && "The original copy is still in Tabs.",
          result.trackingFailed && "Tabs could not list the saved copy in Browser captures.",
          !remembered && "Tabs could not remember the folder.",
        ]
          .filter(Boolean)
          .join(" "),
      });
      onClose();
    } catch (cause) {
      setError({
        action: input.action,
        message: cause instanceof Error ? cause.message : "Could not export the capture.",
      });
    } finally {
      setAction(null);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && !pending && keepCapture()}>
      <DialogPopup
        className="max-w-[35rem]"
        showCloseButton={false}
        bottomStickOnMobile={false}
        backdropClassName="backdrop-blur-[4px]"
      >
        <DialogHeader className="flex-row items-start gap-3.5 px-5 pt-5 pe-5 sm:px-7 sm:pt-6">
          <div className="grid size-11 shrink-0 place-items-center rounded-[var(--radius-tile)] border border-border bg-muted text-foreground">
            <FileIcon aria-hidden="true" className="size-5" />
          </div>
          <div className="min-w-0 space-y-1">
            <DialogTitle className="text-xl">
              {screenshot ? "Screenshot ready" : "Recording finished"}
            </DialogTitle>
            <DialogDescription>Choose where to keep this {media}.</DialogDescription>
            <p className="text-xs text-muted-foreground tabular-nums">
              {format} · {formatStorageBytes(artifact.sizeBytes)}
            </p>
          </div>
        </DialogHeader>
        <DialogPanel className="px-5 pt-2 pb-3 sm:px-7">
          <div className="divide-y divide-border border-t border-border">
            <section aria-labelledby={saveTitleId} className={destinationRow}>
              <div className="space-y-1 min-[540px]:col-span-2">
                <h3 id={saveTitleId} className="text-sm font-semibold">
                  Save to a folder
                </h3>
                <p id={saveHelpId} className="text-xs leading-relaxed text-muted-foreground">
                  {usingDefaultFolder
                    ? "Browser captures is the default."
                    : `Save the ${media} to this folder.`}
                </p>
              </div>
              <div className="min-w-0 space-y-1.5 min-[540px]:col-span-2">
                <label htmlFor={fileNameId} className="text-sm font-medium">
                  File name{" "}
                  <span className="text-xs font-normal text-muted-foreground">(optional)</span>
                </label>
                <div className="flex items-center gap-2">
                  <Input
                    id={fileNameId}
                    className="min-w-0 flex-1"
                    value={name}
                    placeholder={filename.slice(0, -extension.length)}
                    aria-describedby={fileFormatId}
                    disabled={pending}
                    onChange={(event) => setName(event.currentTarget.value)}
                  />
                  <span id={fileFormatId} className="text-sm text-muted-foreground">
                    {extension}
                  </span>
                </div>
              </div>
              <Button
                variant="outline"
                size="sm"
                className={`${destinationButton} min-w-0 justify-between gap-2`}
                disabled={pending}
                aria-labelledby={`${folderValueId}-action`}
                aria-describedby={folderValueId}
                title={folder ?? undefined}
                onClick={() => void chooseFolder()}
              >
                <FolderOpen aria-hidden="true" className="shrink-0 text-muted-foreground" />
                <span
                  id={folderValueId}
                  className="min-w-0 flex-1 truncate text-left font-normal text-muted-foreground"
                >
                  {usingDefaultFolder ? "Tabs browser captures" : folder}
                </span>
                <span id={`${folderValueId}-action`} className="shrink-0">
                  {action === "folder" ? "Choosing…" : "Change folder…"}
                </span>
              </Button>
              <label
                htmlFor={rememberId}
                className={`flex min-h-11 min-w-0 items-center justify-between gap-3 rounded-[var(--radius-tile)] px-3 py-1.5 min-[540px]:col-start-1 min-[540px]:row-start-4 ${rememberDisabled ? "text-muted-foreground" : "cursor-pointer bg-muted/40 hover:bg-muted/70"}`}
              >
                <span className="min-w-0">
                  <span id={`${rememberId}-label`} className="block text-sm leading-5 font-medium">
                    Remember this folder
                  </span>
                  <span
                    id={rememberHelpId}
                    className="block text-xs leading-4 text-muted-foreground"
                  >
                    {usingDefaultFolder
                      ? "Choose a custom folder to enable."
                      : `Use for future ${captureName.toLowerCase()}s.`}
                  </span>
                </span>
                <Switch
                  id={rememberId}
                  disabled={rememberDisabled}
                  checked={rememberFolder && !usingDefaultFolder}
                  aria-labelledby={`${rememberId}-label`}
                  aria-describedby={rememberHelpId}
                  onCheckedChange={setRememberFolder}
                />
              </label>
              <Button
                size="sm"
                className={`${destinationButton} min-[540px]:col-start-2 min-[540px]:row-start-3`}
                disabled={pending}
                aria-describedby={saveHelpId}
                onClick={() =>
                  void exportCapture({
                    path: artifact.path,
                    action: "save",
                    folder,
                    ...(name.trim() ? { name: name.trim() } : {}),
                  })
                }
              >
                {action === "save" ? "Saving…" : `Save ${captureName.toLowerCase()}`}
              </Button>
              {error && error.action !== "copy" ? (
                <p
                  role="alert"
                  className="min-w-0 wrap-anywhere text-sm text-destructive min-[540px]:col-span-2"
                >
                  {error.message}
                </p>
              ) : null}
            </section>
            <section aria-labelledby={clipboardTitleId} className={destinationRow}>
              <div className="min-w-0 space-y-1">
                <h3 id={clipboardTitleId} className="text-sm font-semibold">
                  Copy to clipboard
                </h3>
                <p id={clipboardHelpId} className="text-xs leading-relaxed text-muted-foreground">
                  {screenshot
                    ? "Paste the image into a message, document, or editor."
                    : `Paste the video file within ${BROWSER_RECORDING_CLIPBOARD_MINUTES} minutes.`}
                </p>
                {error?.action === "copy" ? (
                  <p role="alert" className="wrap-anywhere text-sm text-destructive">
                    {error.message}
                  </p>
                ) : null}
              </div>
              <Button
                size="sm"
                variant="outline"
                className={destinationButton}
                disabled={pending}
                aria-describedby={clipboardHelpId}
                onClick={() => void exportCapture({ path: artifact.path, action: "copy" })}
              >
                {action === "copy" ? "Copying…" : screenshot ? "Copy image" : "Copy temporarily"}
              </Button>
            </section>
            <section aria-labelledby={capturesTitleId} className={destinationRow}>
              <div className="min-w-0 space-y-1">
                <h3 id={capturesTitleId} className="text-sm font-semibold">
                  Browser captures
                </h3>
                <p id={capturesHelpId} className="text-xs leading-relaxed text-muted-foreground">
                  Find the {captureName.toLowerCase()} later in Settings → Worktrees &amp; Storage.
                </p>
              </div>
              <Button
                size="sm"
                variant="outline"
                className={destinationButton}
                disabled={pending}
                aria-describedby={capturesHelpId}
                onClick={keepCapture}
              >
                Keep this {media}
              </Button>
            </section>
          </div>
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}
