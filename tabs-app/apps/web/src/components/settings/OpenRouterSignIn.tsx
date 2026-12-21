import type { PreparedConnection } from "@tabs/client-runtime/connection";
import {
  cancelOpenRouterSignIn,
  finishOpenRouterSignIn,
  getOpenRouterSignInStatus,
  startOpenRouterSignIn,
} from "@tabs/client-runtime/voice-input";
import {
  OpenRouterSignInError,
  type EnvironmentId,
  type OpenRouterSignIn as Attempt,
} from "@tabs/contracts";
import { ArrowUpRightIcon, CircleAlertIcon } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ensureNativeApi } from "../../nativeApi";
import { runSpeech } from "../../speech/browserVoiceInput";
import { primaryVoiceConnection } from "../../speech/primaryVoiceConnection";
import {
  prepareRemoteVoiceConnection,
  requireRemoteVoiceConnection,
} from "../../speech/remoteVoiceDestination";
import { OpenRouterIcon } from "../Icons";
import { Button } from "../ui/button";
import { Input } from "../ui/input";

type Active = {
  controller: AbortController;
  remote?: ReturnType<typeof requireRemoteVoiceConnection>;
  stop?: () => void;
  session?: { prepared: PreparedConnection; attempt: Attempt };
  busy: boolean;
};

function release(active: Active, cancel = true) {
  active.controller.abort();
  active.stop?.();
  if (cancel && active.session && (!active.remote || active.remote.isCurrent())) {
    const { attempt, prepared } = active.session;
    void runSpeech(cancelOpenRouterSignIn(prepared, attempt.state)).catch(() => undefined);
  }
}

/** A sign-in owns its connection until the dialog closes. A newly selected
 * credential owner can never receive an earlier code. */
export function OpenRouterSignIn({
  owner,
  configured,
  disabled,
  onActive,
  onSaving,
  onSaved,
}: {
  owner: EnvironmentId | undefined;
  configured: boolean;
  disabled: boolean;
  onActive: (active: boolean) => void;
  onSaving: (active: boolean) => void;
  onSaved: () => void;
}) {
  const current = useRef<Active | null>(null);
  const [phase, setPhase] = useState<"idle" | "starting" | "code" | "waiting" | "saving">("idle");
  const [error, setError] = useState<string | null>(null);
  const saved = useRef(onSaved);
  saved.current = onSaved;
  useLayoutEffect(
    () => () => {
      if (current.current) release(current.current);
      current.current = null;
    },
    [owner],
  );
  const end = (active: Active, reason?: string) => {
    if (active !== current.current) return;
    current.current = null;
    release(active);
    onActive(false);
    onSaving(false);
    setPhase("idle");
    setError(reason ?? null);
  };
  const currentOwner = (active: Active) =>
    active === current.current &&
    !active.controller.signal.aborted &&
    (!active.remote || active.remote.isCurrent());

  const start = async (manual = false) => {
    if (disabled || current.current) return;
    const active: Active = { controller: new AbortController(), busy: false };
    current.current = active;
    onActive(true);
    setPhase("starting");
    setError(null);
    const { signal } = active.controller;
    try {
      let prepared: PreparedConnection;
      if (owner) {
        const remote = requireRemoteVoiceConnection(owner);
        active.remote = remote;
        active.stop = remote.onDisconnect(() =>
          end(active, "The machine disconnected. Reconnect to sign in."),
        );
        prepared = await prepareRemoteVoiceConnection(owner, remote, signal);
      } else prepared = await primaryVoiceConnection();
      if (!currentOwner(active)) return;
      const attempt = await runSpeech(
        startOpenRouterSignIn(prepared, !manual && !owner && !!window.desktopBridge),
        { signal },
      );
      if (!currentOwner(active)) return;
      active.session = { attempt, prepared };
      await ensureNativeApi().shell.openExternal(attempt.authorizationUrl);
      if (currentOwner(active)) setPhase(attempt.pasteCode ? "code" : "waiting");
    } catch {
      end(
        active,
        "Could not start OpenRouter sign-in. Check this machine’s access or paste a key.",
      );
    }
  };

  const finish = async (active: Active, code: string | null) => {
    if (!currentOwner(active) || active.busy || !active.session) return;
    active.busy = true;
    const { prepared, attempt } = active.session;
    const { signal } = active.controller;
    try {
      if (code === null) {
        const { status } = await runSpeech(getOpenRouterSignInStatus(prepared, attempt.state), {
          signal,
        });
        if (!currentOwner(active) || status === "pending") return;
        if (status === "expired" || status === "rejected" || status === "unavailable")
          throw new OpenRouterSignInError({ reason: status });
        if (status === "signed-in") {
          saved.current();
          return;
        }
      }
      setPhase("saving");
      onSaving(true);
      await runSpeech(finishOpenRouterSignIn(prepared, attempt.state, code), { signal });
      if (!currentOwner(active)) return;
      current.current = null;
      release(active, false);
      onActive(false);
      saved.current();
    } catch (cause) {
      end(
        active,
        cause instanceof OpenRouterSignInError
          ? cause.message
          : "Could not save this sign-in. Check your connection and try again.",
      );
    } finally {
      active.busy = false;
    }
  };

  useEffect(() => {
    const active = current.current;
    if (!active || (phase !== "waiting" && phase !== "code")) return;
    const timeout = window.setTimeout(
      () => end(active, "This sign-in expired. Sign in with OpenRouter again."),
      600000,
    );
    const check = () => {
      if (phase === "waiting" && document.visibilityState === "visible") void finish(active, null);
    };
    window.addEventListener("focus", check);
    document.addEventListener("visibilitychange", check);
    check();
    return () => {
      window.clearTimeout(timeout);
      window.removeEventListener("focus", check);
      document.removeEventListener("visibilitychange", check);
    };
  }, [phase]);

  return (
    <div className="grid gap-2 text-sm">
      {phase === "idle" ? (
        <>
          <Button type="button" variant="outline" disabled={disabled} onClick={() => void start()}>
            <OpenRouterIcon aria-hidden />{" "}
            {configured ? "Replace via OpenRouter" : "Sign in with OpenRouter"}{" "}
            <ArrowUpRightIcon aria-hidden />
          </Button>
          {error && (
            <p
              role="alert"
              className="flex items-start gap-2 text-xs leading-relaxed text-foreground"
            >
              <CircleAlertIcon aria-hidden className="mt-0.5 size-3.5 shrink-0 text-destructive" />
              {error}
            </p>
          )}
          <p className="flex items-center gap-2 py-1 text-xs text-muted-foreground before:h-px before:flex-1 before:bg-border after:h-px after:flex-1 after:bg-border">
            or paste an API key
          </p>
        </>
      ) : phase === "code" ? (
        <form
          className="grid gap-2"
          autoComplete="off"
          onSubmit={(event) => {
            event.preventDefault();
            const active = current.current;
            const code = String(new FormData(event.currentTarget).get("code") ?? "").trim();
            if (!active || !code) return;
            event.currentTarget.reset();
            void finish(active, code);
          }}
        >
          <label className="grid gap-1.5 text-xs font-medium">
            Code from OpenRouter
            <Input
              type="password"
              required
              autoComplete="off"
              spellCheck={false}
              name="code"
              maxLength={4096}
              placeholder="Paste your one-time code"
            />
          </label>
          <Button type="submit" className="w-fit" size="sm">
            Finish sign-in
          </Button>
        </form>
      ) : phase === "waiting" ? (
        <>
          <p role="status">Finish signing in with OpenRouter in your browser, then return here.</p>
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => {
                if (current.current) void finish(current.current, null);
              }}
            >
              Check again
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => {
                if (current.current) end(current.current);
                void start(true);
              }}
            >
              Use a code instead
            </Button>
          </div>
        </>
      ) : (
        <p role="status">{phase === "starting" ? "Opening OpenRouter…" : "Saving your key…"}</p>
      )}
      {(phase === "code" || phase === "waiting") && (
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className="w-fit"
          onClick={() => {
            if (current.current) end(current.current);
          }}
        >
          Use an API key
        </Button>
      )}
    </div>
  );
}
