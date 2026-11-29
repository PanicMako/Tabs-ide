import type { WorktreeLayoutCommand } from "@tabs/contracts";
import { useEffect, useRef, useState } from "react";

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

export const WORKTREE_LAYOUT_CANCELLED = Symbol("worktree-layout-approval-cancelled");

export const WORKTREE_LAYOUT_COMMAND_TITLE = {
  create: "Create command",
  remove: "Remove command",
};

export function WorktreeLayoutCommandText({
  command,
}: {
  readonly command: WorktreeLayoutCommand;
}) {
  return (
    <pre
      className="max-h-48 overflow-auto whitespace-pre-wrap wrap-anywhere rounded-surface border border-border/70 bg-muted/35 px-3 py-2 font-mono text-xs"
      tabIndex={0}
      aria-label={WORKTREE_LAYOUT_COMMAND_TITLE[command.kind]}
    >
      {command.command}
    </pre>
  );
}

export function useWorktreeLayoutApproval() {
  type Commands = readonly WorktreeLayoutCommand[];
  const [request, setRequest] = useState<{ projectTitle: string; commands: Commands } | null>(null);
  const pending = useRef<((approved: boolean) => void) | null>(null);

  useEffect(
    () => () => {
      pending.current?.(false);
      pending.current = null;
    },
    [],
  );

  const confirm = (projectTitle: string, commands: Commands) => {
    pending.current?.(false);
    return new Promise<boolean>((resolve) => {
      pending.current = resolve;
      setRequest({ projectTitle, commands });
    });
  };

  const respond = (approved: boolean) => {
    const resolve = pending.current;
    pending.current = null;
    setRequest(null);
    resolve?.(approved);
  };

  const dialog = (
    <AlertDialog
      open={request !== null}
      onOpenChange={(open) => {
        if (!open) respond(false);
      }}
    >
      <AlertDialogPopup>
        <AlertDialogHeader>
          <AlertDialogTitle>Approve worktree layout commands</AlertDialogTitle>
          <AlertDialogDescription>
            {request?.projectTitle} declares commands that run with your permissions on its
            environment. Changes to the command text require a new approval.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <div className="min-h-0 space-y-3 overflow-auto px-5 pb-5">
          {request?.commands.map((command) => (
            <div className="space-y-1" key={command.kind}>
              <p className="text-sm font-medium">{WORKTREE_LAYOUT_COMMAND_TITLE[command.kind]}</p>
              <WorktreeLayoutCommandText command={command} />
            </div>
          ))}
        </div>
        <AlertDialogFooter>
          <AlertDialogClose render={<Button variant="outline" />}>Cancel</AlertDialogClose>
          <Button onClick={() => respond(true)}>Approve and continue</Button>
        </AlertDialogFooter>
      </AlertDialogPopup>
    </AlertDialog>
  );

  return { confirm, dialog };
}
