import type { AuthSessionId, ThreadId } from "@tabs/contracts";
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
  onClose,
}: {
  readonly threadId: ThreadId;
  readonly title: string;
  readonly onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const queryKey = ["peer-thread-shares", threadId] as const;
  const access = useQuery({ queryKey, queryFn: () => listPeerThreadShares(threadId), retry: 0 });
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
          <DialogTitle>Share with linked environments</DialogTitle>
          <DialogDescription>Choose which environments can read “{title}”.</DialogDescription>
        </DialogHeader>
        <DialogPanel className="space-y-0" aria-busy={update.isPending}>
          {access.isPending && (
            <div role="status" className="dlg-state">
              <p className="dlg-state-title">Loading paired environments</p>
              <p className="dlg-state-line">Checking who is paired to this server.</p>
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
              <p className="dlg-state-title">No linked environments</p>
              <p className="dlg-state-line">
                Create a pairing code in Settings → Connections, then come back to share this
                thread.
              </p>
            </div>
          )}
          {access.data && access.data.length > 0 && (
            <ul className="dlg-list">
              {access.data.map((peer) => (
                <li key={peer.sessionId} className="dlg-row">
                  <div className="dlg-row-text">
                    <p className="dlg-row-title">{peer.label}</p>
                    <p className="dlg-row-meta">
                      {peer.owned ? "Started this thread" : peer.canRead ? "Can read" : "No access"}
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
