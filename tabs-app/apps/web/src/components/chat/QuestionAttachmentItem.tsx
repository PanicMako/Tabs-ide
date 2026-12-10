import { FileTextIcon, RefreshCwIcon, XIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { useT } from "~/i18n/I18nProvider";
import { Button } from "../ui/button";
import { ExpandedImageDialog } from "./ExpandedImageDialog";

export function QuestionAttachmentItem({
  attachment,
  isResponding,
  onReplace,
  onRemove,
}: {
  attachment: { name: string; type: "image" | "file"; file: File };
  isResponding: boolean;
  onReplace: () => void;
  onRemove: () => void;
}) {
  const t = useT();
  const { name, type, file } = attachment;
  const [image, setImage] = useState<{ file: File; url: string } | null>(null);
  const [previewOpen, setPreviewOpen] = useState(false);
  const imageUrl = image?.file === file ? image.url : null;

  useEffect(() => {
    if (type !== "image") return;
    const url = URL.createObjectURL(file);
    setImage({ file, url });
    return () => URL.revokeObjectURL(url);
  }, [file, type]);

  const previewLabel = t("Preview {name}", { name });
  const replaceLabel = t("Replace {name}", { name });
  const removeLabel = t("Remove {name}", { name });

  return (
    <li className="flex min-w-0 max-w-full items-center gap-1 rounded-[var(--radius-joined)] border border-border bg-background p-1 text-xs">
      {imageUrl ? (
        <Button
          variant="ghost"
          className="h-auto min-w-0 max-w-60 shrink justify-start gap-2 p-0 pr-2 text-xs"
          aria-label={previewLabel}
          title={previewLabel}
          onClick={() => setPreviewOpen(true)}
        >
          <img
            src={imageUrl}
            alt=""
            draggable={false}
            className="size-8 shrink-0 rounded-[var(--radius-tile)] object-cover"
          />
          <span className="truncate">{name}</span>
        </Button>
      ) : (
        <span className="flex min-w-0 max-w-60 items-center gap-2 px-2" title={name}>
          <FileTextIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
          <span className="truncate">{name}</span>
        </span>
      )}
      <Button
        variant="ghost"
        size="icon-xs"
        aria-label={replaceLabel}
        title={replaceLabel}
        disabled={isResponding}
        onClick={onReplace}
      >
        <RefreshCwIcon aria-hidden="true" />
      </Button>
      <Button
        variant="ghost"
        size="icon-xs"
        aria-label={removeLabel}
        title={removeLabel}
        disabled={isResponding}
        onClick={onRemove}
      >
        <XIcon aria-hidden="true" />
      </Button>
      {previewOpen && imageUrl && (
        <ExpandedImageDialog
          preview={{ images: [{ src: imageUrl, name }], index: 0 }}
          onClose={() => setPreviewOpen(false)}
        />
      )}
    </li>
  );
}
