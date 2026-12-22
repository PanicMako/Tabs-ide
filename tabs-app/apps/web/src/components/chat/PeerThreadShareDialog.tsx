import type { AuthSessionId, RuntimeMode, ThreadId } from "@tabs/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { changePeerThreadShare, listPeerThreadShares } from "~/connection/peerLinks";
import { Button } from "../ui/button";
import "../dialog-parts.css";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogPanel,
  DialogTitle,
} from "../ui/dialog";

function errorText(error: Error) {
  return error.message || "Try again.";
}

export function PeerThreadShareDialog({
  threadId,
  title,
  runtimeMode,
  onClose,
}: {
  readonly threadId: ThreadId;
  readonly title: string;
  readonly runtimeMode: RuntimeMode;
  readonly onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const queryKey = ["peer-thread-shares", threadId] as const;
  const access = useQuery({ queryKey, queryFn: () => listPeerThreadShares(threadId), retry: 0 });
  const hasPhone = access.data?.some((peer) => peer.phone);
  const hasReader = access.data?.some((peer) => !peer.phone && !peer.owned);
  const update = useMutation({
    mutationFn: ({ sessionId, enabled }: { sessionId: AuthSessionId; enabled: boolean }) =>
      changePeerThreadShare({ threadId, sessionId, enabled }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey }),
  });
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !update.isPending) onClose();
      }}
    >
      <DialogContent showCloseButton={!update.isPending}>
        <DialogHeader>
          <DialogTitle>Share with device</DialogTitle>
          <DialogDescription>
            Choose who can access “{title}”. This shares only this conversation.
          </DialogDescription>
        </DialogHeader>
        <DialogPanel className="space-y-0" aria-busy={update.isPending}>
          {access.isPending && (
            <div role="status" className="dlg-state">
              <p className="dlg-state-title">Loading paired devices…</p>
            </div>
          )}
          {access.error && (
            <div role="alert" className="dlg-state" data-tone="error">
              <p className="dlg-state-title">Could not load sharing</p>
              <p className="dlg-state-line">{errorText(access.error)}</p>
              <Button
                className="dlg-state-action"
                variant="outline"
                size="sm"
                onClick={() => void access.refetch()}
              >
                Retry
              </Button>
            </div>
          )}
          {access.data?.length === 0 && (
            <div className="dlg-state">
              <p className="dlg-state-title">No paired devices for sharing</p>
              <p className="dlg-state-line">
                Go to Settings → Remote Machines → Pair a phone, or link another Tabs machine. Then
                return here to share this thread.
              </p>
            </div>
          )}
          {hasPhone && (
            <p className="dlg-state-line pb-2">
              {runtimeMode === "approval-required"
                ? "A shared phone can read and stop work, send messages, answer questions and approve requests."
                : "A shared phone can read and stop work. Switch this thread to Supervised to send messages, answer questions and approve requests from the phone."}
            </p>
          )}
          {hasReader && (
            <p className="dlg-state-line pb-2">
              Linked machines can only read threads shared with them.
            </p>
          )}
          {access.data && access.data.length > 0 && (
            <ul className="dlg-list">
              {access.data.map((peer) => (
                <li key={peer.sessionId} className="dlg-row">
                  <div className="dlg-row-text">
                    <p className="dlg-row-title">{peer.label}</p>
                    <p className="dlg-row-meta">
                      {peer.phone ? "Phone" : "Linked machine"} ·{" "}
                      {peer.owned
                        ? "Started this thread"
                        : !peer.canRead
                          ? "No access"
                          : peer.phone
                            ? runtimeMode === "approval-required"
                              ? "Can read and respond"
                              : "Can read and stop"
                            : "Read only"}
                    </p>
                  </div>
                  {!peer.owned && (
                    <Button
                      variant={peer.canRead ? "ghost" : "outline"}
                      size="sm"
                      disabled={update.isPending}
                      aria-label={
                        peer.canRead ? `Remove ${peer.label}'s access` : `Share with ${peer.label}`
                      }
                      onClick={() =>
                        update.mutate({ sessionId: peer.sessionId, enabled: !peer.canRead })
                      }
                    >
                      {peer.canRead ? "Remove access" : "Share"}
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          )}
          {update.error && (
            <p role="alert" className="dlg-state-line pt-3 text-destructive-foreground">
              {errorText(update.error)}
            </p>
          )}
        </DialogPanel>
      </DialogContent>
    </Dialog>
  );
}
