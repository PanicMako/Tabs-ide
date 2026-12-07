import type {
  BrowserWorkflowResultRef,
  BrowserWorkflowSavedResult,
  EnvironmentId,
  ThreadId,
} from "@tabs/contracts";
import { useEffect, useMemo, useRef, useState } from "react";
import { Button } from "~/components/ui/button";
import { toastManager } from "~/components/ui/toast";
import { environmentApi } from "~/connection/environmentApiRegistry";
import { browserWorkflowStatusLine } from "./MessagesTimeline.logic";

function recordedAnswer(
  action: BrowserWorkflowResultRef["pendingAction"],
  attemptId: string | undefined,
  saved: BrowserWorkflowSavedResult | null | undefined,
) {
  const answer = saved?.resolution;
  return answer && answer.action === action && answer.attemptId === attemptId
    ? answer.kind
    : undefined;
}

export function BrowserWorkflowPendingRelease({
  environmentId,
  threadId,
  result,
}: {
  environmentId: EnvironmentId;
  threadId: ThreadId;
  result: BrowserWorkflowResultRef;
}) {
  const { workflowId, stage, pendingAttemptId, pendingAction } = result;
  const input = useMemo(() => ({ threadId, workflowId, stage }), [threadId, workflowId, stage]);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState<BrowserWorkflowSavedResult | null>();
  const [answeredAttemptId, setAnsweredAttemptId] = useState<string>();
  const active = useRef<symbol | undefined>(undefined);
  useEffect(() => {
    const token = Symbol();
    active.current = token;
    setSaved(undefined);
    setAnsweredAttemptId(undefined);
    setBusy(false);
    void environmentApi(environmentId)
      .then((api) => api.preview.getWorkflowResult(input))
      .then(
        (snapshot) => {
          if (active.current === token) setSaved(snapshot);
        },
        () => {
          if (active.current === token) setSaved(null);
        },
      );
    return () => {
      active.current = undefined;
    };
  }, [environmentId, input, pendingAction, pendingAttemptId]);

  const currentAttemptId =
    saved?.stage === stage && saved.pendingAction === pendingAction
      ? saved.pendingAttemptId
      : undefined;
  const done = recordedAnswer(pendingAction, answeredAttemptId ?? pendingAttemptId, saved);
  if (done || (saved && !currentAttemptId)) {
    const status = done
      ? done === "confirmSent"
        ? "You confirmed it sent"
        : "You confirmed it did not send"
      : saved?.pendingAction
        ? "A newer attempt is pending"
        : saved?.resolution
          ? "Another attempt was resolved"
          : browserWorkflowStatusLine(saved ? { ...saved, workflowId } : result);
    return (
      <span role="status" className="text-xs text-muted-foreground">
        {status}
      </span>
    );
  }
  const resolve = async (resolvePending: "confirmNotSent" | "confirmSent") => {
    const token = active.current;
    const attemptId = currentAttemptId;
    if (!token || !attemptId || busy) return;
    setBusy(true);
    try {
      const api = await environmentApi(environmentId);
      if (active.current !== token) return;
      let snapshot: BrowserWorkflowSavedResult;
      try {
        snapshot = await api.preview.getWorkflowResult({
          ...input,
          pendingAttemptId: attemptId,
          resolvePending,
        });
      } catch (error) {
        if (active.current !== token) return;
        // A lost reply can follow a committed answer. Read the journal before reporting failure.
        const recovered = await api.preview.getWorkflowResult(input).catch(() => null);
        if (active.current === token) setSaved(recovered);
        if (!recovered || recordedAnswer(pendingAction, attemptId, recovered) !== resolvePending)
          throw error;
        snapshot = recovered;
      }
      if (active.current === token) {
        setAnsweredAttemptId(attemptId);
        setSaved(snapshot);
      }
    } catch (error) {
      if (active.current !== token) return;
      toastManager.add({
        type: "error",
        title: "Could not record your answer",
        description: error instanceof Error ? error.message : "Nothing is waiting for your answer.",
      });
    } finally {
      if (active.current === token) setBusy(false);
    }
  };
  const newerAttempt =
    pendingAttemptId && currentAttemptId && pendingAttemptId !== currentAttemptId;
  return (
    <>
      {newerAttempt ? (
        <span role="status" className="text-xs text-muted-foreground">
          {pendingAction === "upload"
            ? "A newer Upload attempt is pending"
            : "A newer Submit attempt is pending"}
        </span>
      ) : (
        <span className="text-xs text-muted-foreground">{browserWorkflowStatusLine(result)}</span>
      )}
      {(pendingAttemptId || currentAttemptId) && (
        <>
          <Button
            type="button"
            size="xs"
            variant="outline"
            disabled={busy || !currentAttemptId}
            onClick={() => void resolve("confirmNotSent")}
          >
            It didn&apos;t send
          </Button>
          <Button
            type="button"
            size="xs"
            variant="outline"
            disabled={busy || !currentAttemptId}
            onClick={() => void resolve("confirmSent")}
          >
            It sent
          </Button>
        </>
      )}
    </>
  );
}
