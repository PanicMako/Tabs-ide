import { FlaskConicalIcon } from "lucide-react";
import { useHideTestFilesStore } from "~/stores/hideTestFilesStore";
import { Toggle } from "./ui/toggle-group";

export function HideTestFilesToggle({
  testFileCount,
  hiddenFileCount,
}: {
  testFileCount: number;
  hiddenFileCount: number;
}) {
  const hidden = useHideTestFilesStore((state) => state.hidden);
  const setHidden = useHideTestFilesStore((state) => state.setHidden);
  if (testFileCount === 0) return null;

  return (
    <Toggle
      aria-label="Hide test files"
      title={hidden ? `Show test files (${hiddenFileCount} hidden)` : "Hide test files"}
      variant="outline"
      size="sm"
      pressed={hidden}
      onPressedChange={setHidden}
    >
      <FlaskConicalIcon className="size-3.5" />
    </Toggle>
  );
}
