import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Button } from "../ui/button";

export function CheckpointRewindDialog({
  open,
  fileRestore,
  onClose,
  onConfirm,
}: {
  open: boolean;
  fileRestore: "files" | "repositories" | null;
  onClose: () => void;
  onConfirm: (restoreFiles: boolean) => void;
}) {
  return (
    <AlertDialog open={open} onOpenChange={(open) => !open && onClose()}>
      <AlertDialogPopup>
        <AlertDialogHeader>
          <AlertDialogTitle>Edit from here?</AlertDialogTitle>
          <AlertDialogDescription>
            Rewind the conversation to before this message and return its prompt and attachments to
            the composer.
            {fileRestore === "repositories"
              ? " Reverting the repository worktrees also discards your own edits in those checkouts."
              : fileRestore === "files"
                ? " Reverting the worktree also discards your own edits there."
                : " The workspace files will be kept."}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogClose render={<Button variant="outline" />}>Cancel</AlertDialogClose>
          {fileRestore && (
            <Button variant="destructive-outline" onClick={() => onConfirm(true)}>
              {fileRestore === "repositories" ? "Revert repositories too" : "Revert files too"}
            </Button>
          )}
          <Button onClick={() => onConfirm(false)}>Rewind and keep files</Button>
        </AlertDialogFooter>
      </AlertDialogPopup>
    </AlertDialog>
  );
}
