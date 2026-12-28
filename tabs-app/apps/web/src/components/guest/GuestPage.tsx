import { GuestShareId, GUEST_MESSAGE_MAX_LENGTH, GUEST_NAME_MAX_LENGTH } from "@tabs/contracts";
import * as Schema from "effect/Schema";
import { useEffect, useState, type FormEvent } from "react";

import { Button } from "../ui/button";
import { Input } from "../ui/input";
import {
  checkGuestShareSession,
  GuestShareClientError,
  readGuestShare,
  redeemGuestShare,
  submitGuestMessage,
} from "./guestShareClient";

type GuestAccess = "checking" | "name" | "session" | "invalid";

const GUEST_REFRESH_INTERVAL_MS = 2_000;
const GUEST_HIDDEN_REFRESH_INTERVAL_MS = 15_000;
const GUEST_RETRY_INTERVAL_MS = 5_000;

function readEntry() {
  const credential = (() => {
    try {
      return decodeURIComponent(window.location.hash.slice(1)).trim();
    } catch {
      return "";
    }
  })();
  const shareValue = credential
    ? credential.split(".")[0]
    : new URLSearchParams(location.search).get("share");
  const shareId = shareValue && Schema.is(GuestShareId)(shareValue) ? shareValue : null;
  // Keep the invite secret out of browser history and referrers after reading it.
  history.replaceState(
    history.state,
    "",
    shareId ? `/guest?share=${encodeURIComponent(shareId)}` : "/guest",
  );
  return { credential: credential || null, shareId };
}

export function GuestPage() {
  const [{ credential, shareId }] = useState(readEntry);
  const [access, setAccess] = useState<GuestAccess>(shareId ? "checking" : "invalid");
  const [name, setName] = useState("");
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [snapshot, setSnapshot] = useState<Awaited<ReturnType<typeof readGuestShare>> | null>(null);

  useEffect(() => {
    if (!shareId) return;
    let current = true;
    void checkGuestShareSession(shareId)
      .then(() => {
        if (current) setAccess("session");
      })
      .catch((error: unknown) => {
        if (current) setAccess(credential ? "name" : "invalid");
        if (current && error instanceof GuestShareClientError && error.status >= 500) {
          setNotice(error.message);
        }
      });
    return () => {
      current = false;
    };
  }, [credential, shareId]);

  // Each refresh is a bounded authoritative snapshot. Replacing the view makes reconnects safe
  // and avoids trying to merge partial transcript state in the guest client.
  useEffect(() => {
    if (!shareId || access !== "session") return;
    let current = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const refresh = async () => {
      try {
        const next = await readGuestShare(shareId);
        if (!current) return;
        if (Date.parse(next.expiresAt) <= Date.now()) {
          setSnapshot(null);
          setAccess("invalid");
          return;
        }
        setSnapshot(next);
        setNotice(null);
        timer = setTimeout(
          refresh,
          document.visibilityState === "hidden"
            ? GUEST_HIDDEN_REFRESH_INTERVAL_MS
            : GUEST_REFRESH_INTERVAL_MS,
        );
      } catch (error) {
        if (!current) return;
        if (error instanceof GuestShareClientError && error.status >= 400 && error.status < 500) {
          setSnapshot(null);
          setAccess("invalid");
          setNotice(error.message);
          return;
        }
        if (error instanceof Error) setNotice(error.message);
        timer = setTimeout(refresh, GUEST_RETRY_INTERVAL_MS);
      }
    };
    const onVisibilityChange = () => {
      if (document.visibilityState !== "visible") return;
      if (timer !== undefined) clearTimeout(timer);
      timer = setTimeout(refresh, 0);
    };
    void refresh();
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      current = false;
      if (timer !== undefined) clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [access, shareId]);

  useEffect(() => {
    if (access !== "session" || !snapshot) return;
    const remaining = Date.parse(snapshot.expiresAt) - Date.now();
    const timer = setTimeout(
      () => {
        setSnapshot(null);
        setAccess("invalid");
      },
      Math.max(0, remaining),
    );
    return () => clearTimeout(timer);
  }, [access, snapshot?.expiresAt]);

  const join = async (event: FormEvent) => {
    event.preventDefault();
    if (!credential || !name.trim() || busy) return;
    setBusy(true);
    setNotice(null);
    try {
      await redeemGuestShare({ credential, name: name.trim() });
      setAccess("session");
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Could not join this thread.");
    } finally {
      setBusy(false);
    }
  };

  const send = async (event: FormEvent) => {
    event.preventDefault();
    if (!shareId || !text.trim() || busy) return;
    setBusy(true);
    setNotice(null);
    try {
      await submitGuestMessage({ shareId, text: text.trim() });
      setText("");
      setNotice("Message sent to the owner for approval.");
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Could not send your message.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="flex min-h-dvh items-center justify-center bg-background px-4 py-8 text-foreground">
      <section className="w-full max-w-md rounded-surface border border-border bg-card p-6">
        <p className="text-xs text-muted-foreground">Tabs guest access</p>
        {access === "checking" ? (
          <h1 className="mt-2 text-lg font-medium" role="status">
            Connecting…
          </h1>
        ) : access === "name" ? (
          <form className="mt-4 flex flex-col gap-3" onSubmit={join}>
            <h1 className="text-lg font-medium">Join a shared thread</h1>
            <label className="flex flex-col gap-1.5 text-sm" htmlFor="guest-name">
              Your name
              <Input
                id="guest-name"
                autoFocus
                autoComplete="name"
                maxLength={GUEST_NAME_MAX_LENGTH}
                value={name}
                onChange={(event) => setName(event.target.value)}
              />
            </label>
            <p className="text-xs text-muted-foreground">
              The owner approves each message before it reaches the agent.
            </p>
            <Button type="submit" disabled={busy || !name.trim()}>
              {busy ? "Joining…" : "Join"}
            </Button>
          </form>
        ) : access === "session" ? (
          <div className="mt-4 flex flex-col gap-4">
            <div>
              <h1 className="text-lg font-medium">{snapshot?.title ?? "Shared thread"}</h1>
              <p className="mt-1 text-sm text-muted-foreground">
                {snapshot
                  ? `You joined as ${snapshot.guestName}. ${snapshot.model.name}`
                  : "Loading the shared conversation…"}
              </p>
            </div>
            <section
              aria-label="Shared conversation"
              className="max-h-[50dvh] space-y-3 overflow-y-auto rounded-control border border-border bg-background p-3"
            >
              {snapshot?.transcript.map((item) => (
                <article
                  key={item.id}
                  className="border-b border-border/60 pb-3 last:border-0 last:pb-0"
                >
                  <p className="text-xs text-muted-foreground">
                    {item.role === "assistant"
                      ? snapshot.model.name
                      : item.role === "guest"
                        ? snapshot.guestName
                        : "Owner"}
                  </p>
                  <p className="mt-1 whitespace-pre-wrap text-sm">{item.text}</p>
                </article>
              ))}
              {snapshot?.messages
                .filter((message) => message.status === "pending")
                .map((message) => (
                  <article key={message.id} className="rounded-control border border-border p-3">
                    <p className="text-xs text-muted-foreground">Waiting for owner approval</p>
                    <p className="mt-1 whitespace-pre-wrap text-sm">{message.text}</p>
                  </article>
                ))}
            </section>
            <form className="flex flex-col gap-3" onSubmit={send}>
              <p className="text-sm text-muted-foreground">
                Your message will wait for the owner’s approval.
              </p>
              <label className="sr-only" htmlFor="guest-message">
                Message
              </label>
              <textarea
                id="guest-message"
                rows={5}
                maxLength={GUEST_MESSAGE_MAX_LENGTH}
                value={text}
                onChange={(event) => setText(event.target.value)}
                placeholder="Write a message…"
                className="min-h-28 w-full resize-y rounded-control border border-border bg-background p-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
              />
              <Button type="submit" disabled={busy || !text.trim()}>
                {busy ? "Sending…" : "Send for approval"}
              </Button>
            </form>
          </div>
        ) : (
          <div className="mt-4">
            <h1 className="text-lg font-medium">This link is invalid or has ended</h1>
            <p className="mt-2 text-sm text-muted-foreground">
              Ask the thread owner for a new guest link.
            </p>
          </div>
        )}
        {notice ? (
          <p className="mt-3 text-sm text-muted-foreground" role="status">
            {notice}
          </p>
        ) : null}
      </section>
    </main>
  );
}
