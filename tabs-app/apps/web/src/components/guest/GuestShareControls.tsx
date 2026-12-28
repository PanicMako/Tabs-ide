import type { OrchestrationV2Command, ThreadGuestShare, ThreadId } from "@tabs/contracts";
import { CheckIcon, CopyIcon, UserRoundIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "../ui/button";
import { closeGuestShare, createGuestShare, resolveGuestMessage } from "./guestShareClient";

export function GuestShareControls({
  threadId,
  share,
}: {
  readonly threadId: ThreadId;
  readonly share: ThreadGuestShare | null;
  /** Kept for callers that also dispatch orchestration commands; stopping uses the owner HTTP flow. */
  readonly dispatchCommand?: (command: OrchestrationV2Command) => Promise<unknown>;
}) {
  const [busy, setBusy] = useState(false);
  const [url, setUrl] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const create = async () => {
    setBusy(true);
    setError(null);
    try {
      const created = await createGuestShare({ threadId });
      setUrl(created.url);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Guest sharing is unavailable.");
    } finally {
      setBusy(false);
    }
  };

  const stop = async () => {
    setBusy(true);
    setError(null);
    try {
      await closeGuestShare(threadId);
      setUrl(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not stop guest sharing.");
    } finally {
      setBusy(false);
    }
  };

  const resolve = async (messageId: string, accept: boolean) => {
    setBusy(true);
    setError(null);
    try {
      await resolveGuestMessage({ threadId, messageId, accept });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not resolve the guest message.");
    } finally {
      setBusy(false);
    }
  };

  const pending = share?.messages.filter((message) => message.status === "pending") ?? [];
  return (
    <section
      className="mx-3 mb-2 rounded-control border border-border bg-card/70 px-3 py-2"
      aria-label="Guest sharing"
    >
      <div className="flex min-h-8 items-center gap-2">
        <UserRoundIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        {share ? (
          <>
            <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
              {Date.parse(share.expiresAt) <= Date.now()
                ? "Guest link expired"
                : share.guestName
                  ? `${share.guestName} joined`
                  : "Guest link active"}
              {pending.length ? ` · ${pending.length} waiting` : ""}
            </span>
            {url ? (
              <>
                <a
                  className="max-w-48 truncate text-xs underline underline-offset-2"
                  href={url}
                  onClick={(event) => event.preventDefault()}
                >
                  {url}
                </a>
                <Button
                  size="xs"
                  variant="ghost"
                  onClick={() =>
                    void navigator.clipboard
                      .writeText(url)
                      .then(() => setCopied(true))
                      .catch(() => setError("Clipboard access is unavailable."))
                  }
                >
                  {copied ? <CheckIcon /> : <CopyIcon />}
                  {copied ? "Copied" : "Copy link"}
                </Button>
              </>
            ) : null}
            <Button size="xs" variant="ghost" disabled={busy} onClick={() => void stop()}>
              Stop sharing
            </Button>
          </>
        ) : (
          <>
            <span className="min-w-0 flex-1 text-xs text-muted-foreground">
              {url
                ? "Guest link ready"
                : "Share this thread with one guest. Messages wait for your approval."}
            </span>
            {url ? (
              <>
                <span className="max-w-48 truncate text-xs">{url}</span>
                <Button
                  size="xs"
                  variant="ghost"
                  onClick={() =>
                    void navigator.clipboard
                      .writeText(url)
                      .then(() => setCopied(true))
                      .catch(() => setError("Clipboard access is unavailable."))
                  }
                >
                  {copied ? <CheckIcon /> : <CopyIcon />}
                  {copied ? "Copied" : "Copy link"}
                </Button>
              </>
            ) : (
              <Button size="xs" disabled={busy} onClick={() => void create()}>
                {busy ? "Creating…" : "Create guest link"}
              </Button>
            )}
          </>
        )}
      </div>
      {pending.map((message) => (
        <div key={message.id} className="mt-2 border-t border-border pt-2">
          {message.text ? <p className="whitespace-pre-wrap text-sm">{message.text}</p> : null}
          <div className="mt-1 flex justify-end gap-1">
            <Button
              size="xs"
              variant="ghost"
              disabled={busy}
              onClick={() => void resolve(message.id, false)}
            >
              Dismiss
            </Button>
            <Button size="xs" disabled={busy} onClick={() => void resolve(message.id, true)}>
              Send to agent
            </Button>
          </div>
        </div>
      ))}
      {error ? (
        <p role="alert" className="mt-2 text-xs text-destructive">
          {error}
        </p>
      ) : null}
    </section>
  );
}
