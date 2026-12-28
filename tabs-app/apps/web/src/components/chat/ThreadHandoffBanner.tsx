import type {
  EnvironmentId,
  ThreadHandoffState,
  ThreadId,
  ThreadLinkOrigin,
} from "@tabs/contracts";
import {
  linkOriginIsFenced,
  resolveMovedThreadNavigationTarget,
  threadHandoffClosesComposer,
} from "@tabs/shared/threadHandoff";
import { useAtomValue } from "@effect/atom-react";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";

import { openLinkedThread } from "~/connection/peerLinks";
import { useT } from "~/i18n/I18nProvider";
import {
  adoptThreadHandoff,
  cancelThreadHandoff,
  dismissFailedThreadHandoff,
  dismissedFailedHandoffsAtom,
  handoffDismissKey,
  openThreadHandoffDialog,
} from "~/state/threadHandoff";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";

/** Non-null when composer input must stay closed because the thread is moving or waiting for adoption. */
export function threadHandoffSendBlockReason(input: {
  readonly handoff?: ThreadHandoffState | null | undefined;
  readonly linkOrigin?: ThreadLinkOrigin | null | undefined;
}): string | null {
  if (input.linkOrigin !== undefined && linkOriginIsFenced(input.linkOrigin)) {
    return "Adopt this moved thread before sending a message here.";
  }
  if (threadHandoffClosesComposer(input.handoff)) {
    switch (input.handoff?.state) {
      case "departing":
        return `Moving thread to ${input.handoff.label}...`;
      case "departed":
        return `Thread moved to ${input.handoff.label}.`;
    }
  }
  return null;
}

export function ThreadHandoffFollower({
  threadId,
  sourceEnvironmentId,
  handoff,
  connectedEnvironmentIds,
}: {
  readonly threadId: ThreadId;
  readonly sourceEnvironmentId?: EnvironmentId;
  readonly handoff?: ThreadHandoffState | null;
  readonly connectedEnvironmentIds: ReadonlySet<EnvironmentId>;
}) {
  const navigate = useNavigate();
  const prevStateRef = useRef<ThreadHandoffState["state"] | null>(handoff?.state ?? null);

  useEffect(() => {
    const previous = prevStateRef.current;
    const current = handoff?.state ?? null;
    prevStateRef.current = current;
    if (
      previous !== "departing" ||
      handoff?.state !== "departed" ||
      sourceEnvironmentId === undefined
    ) {
      return;
    }
    const target = resolveMovedThreadNavigationTarget({
      sourceEnvironmentId,
      handoff,
      connectedEnvironmentIds: Array.from(connectedEnvironmentIds),
    });
    if (target.kind === "direct") {
      void navigate({
        to: "/$environmentId/$threadId",
        params: { environmentId: target.environmentId, threadId: target.threadId },
      });
    } else {
      openLinkedThread({
        environmentId: target.environmentId,
        threadId: target.threadId,
        viaEnvironmentId: sourceEnvironmentId,
      });
    }
  }, [connectedEnvironmentIds, handoff, navigate, sourceEnvironmentId, threadId]);

  return null;
}

export function ThreadHandoffBanner({
  threadId,
  environmentId,
  handoff,
  linkOrigin,
  onOpenMovedThread,
}: {
  readonly threadId: ThreadId;
  readonly environmentId?: EnvironmentId | undefined;
  readonly handoff?: ThreadHandoffState | null | undefined;
  readonly linkOrigin?: ThreadLinkOrigin | null | undefined;
  readonly onOpenMovedThread?: (target: {
    readonly environmentId: EnvironmentId;
    readonly threadId: ThreadId;
  }) => void;
}) {
  const t = useT();
  const dismissed = useAtomValue(dismissedFailedHandoffsAtom);
  const [busy, setBusy] = useState(false);

  const runAction = async (fn: () => Promise<void>, errorTitle: string) => {
    if (busy) return;
    setBusy(true);
    try {
      await fn();
    } catch (error) {
      toastManager.add({
        type: "error",
        title: errorTitle,
        description: error instanceof Error ? error.message : t("Try again in a moment."),
      });
    } finally {
      setBusy(false);
    }
  };

  if (linkOrigin != null && linkOriginIsFenced(linkOrigin)) {
    return (
      <div
        role="region"
        aria-label={t("Moved thread notice")}
        className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-border/70 bg-card px-3.5 py-2.5 text-sm"
      >
        <div className="min-w-0 flex-1 space-y-0.5">
          <div className="font-medium text-foreground">
            {t("Moved here from {label}", { label: linkOrigin.label })}
          </div>
          <div className="text-xs text-muted-foreground">
            {t("Limited to approval-required mode until you adopt this thread locally.")}
          </div>
        </div>
        <Button
          type="button"
          size="sm"
          disabled={busy}
          onClick={() =>
            void runAction(
              () => adoptThreadHandoff({ threadId }, environmentId),
              t("Could not adopt thread"),
            )
          }
        >
          {busy ? <Spinner /> : t("Adopt thread")}
        </Button>
      </div>
    );
  }

  if (!handoff) return null;

  if (
    handoff.state === "failed" &&
    dismissed.includes(handoffDismissKey(threadId, handoff.handoffId))
  ) {
    return null;
  }

  if (handoff.state === "pending") {
    return (
      <div
        role="region"
        aria-label={t("Pending thread move")}
        className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-border/70 bg-card px-3.5 py-2.5 text-sm"
      >
        <div className="min-w-0 flex-1 text-foreground">
          {t("Will move to {label} as soon as this turn finishes.", { label: handoff.label })}
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={busy}
          onClick={() =>
            void runAction(
              () => cancelThreadHandoff({ threadId, handoffId: handoff.handoffId }, environmentId),
              t("Could not cancel move"),
            )
          }
        >
          {t("Cancel move")}
        </Button>
      </div>
    );
  }

  if (handoff.state === "departing") {
    return (
      <div
        role="region"
        aria-label={t("Moving thread")}
        className="flex items-center gap-2.5 rounded-2xl border border-border/70 bg-card px-3.5 py-2.5 text-sm text-foreground"
      >
        <Spinner />
        <span>{t("Moving thread to {label}...", { label: handoff.label })}</span>
      </div>
    );
  }

  if (handoff.state === "departed") {
    return (
      <div
        role="region"
        aria-label={t("Thread moved")}
        className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-border/70 bg-card px-3.5 py-2.5 text-sm"
      >
        <div className="min-w-0 flex-1 text-foreground">
          {t("This thread moved to {label}.", { label: handoff.label })}
        </div>
        {onOpenMovedThread ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() =>
              onOpenMovedThread({
                environmentId: handoff.environmentId,
                threadId: handoff.threadId,
              })
            }
          >
            {t("Open there")}
          </Button>
        ) : null}
      </div>
    );
  }

  return (
    <div
      role="region"
      aria-label={t("Failed thread move")}
      className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-destructive/30 bg-destructive/5 px-3.5 py-2.5 text-sm"
    >
      <div className="min-w-0 flex-1 space-y-0.5">
        <div className="font-medium text-foreground">
          {t("Move to {label} failed", { label: handoff.label })}
        </div>
        <div className="text-xs text-muted-foreground">{handoff.lastError}</div>
      </div>
      <div className="flex items-center gap-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={busy}
          onClick={() =>
            openThreadHandoffDialog({
              threadId,
              environmentId: handoff.environmentId,
            })
          }
        >
          {t("Try again")}
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={busy}
          onClick={() => {
            dismissFailedThreadHandoff(threadId, handoff.handoffId);
            void cancelThreadHandoff(
              { threadId, handoffId: handoff.handoffId },
              environmentId,
            ).catch(() => undefined);
          }}
        >
          {t("Dismiss")}
        </Button>
      </div>
    </div>
  );
}
