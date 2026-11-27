import type { AuthSessionId, ThreadId } from "@tabs/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { changePeerThreadShare, listPeerThreadShares } from "~/connection/peerLinks";
import { Button } from "../ui/button";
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
        <DialogPanel className="space-y-2" aria-busy={update.isPending}>
          {access.isPending && (
            <p role="status" className="text-sm text-muted-foreground">
              Loading paired clients…
            </p>
          )}
          {access.error && (
            <div role="alert" className="space-y-2 text-sm">
              <p>{errorText(access.error)}</p>
              <Button variant="outline" size="sm" onClick={() => void access.refetch()}>
                Retry
              </Button>
            </div>
          )}
          {access.data?.length === 0 && (
            <p className="text-sm text-muted-foreground">
              No environment is paired to this server. Create a pairing code in Settings →
              Connections.
            </p>
          )}
          {access.data?.map((peer) => (
            <div
              key={peer.sessionId}
              className="flex items-center justify-between gap-2 border-t border-border py-2"
            >
              <div className="min-w-0">
                <p className="truncate text-sm font-medium">{peer.label}</p>
                <p className="text-xs text-muted-foreground">
                  {peer.owned ? "Started this thread" : peer.canRead ? "Can read" : "No access"}
                </p>
              </div>
              {!peer.owned && (
                <Button
                  variant="outline"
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
            </div>
          ))}
          {update.error && (
            <p role="alert" className="text-sm text-destructive">
              {errorText(update.error)}
            </p>
          )}
        </DialogPanel>
      </DialogContent>
    </Dialog>
  );
}
