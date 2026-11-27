import type { AgentFeedbackCard as Feedback, ThreadId } from "@tabs/contracts";
import { useId, useRef, useState } from "react";

import { environmentApi, isPrimaryEnvironment } from "../../connection/environmentApiRegistry";
import { useT } from "../../i18n/I18nProvider";
import { Button } from "../ui/button";

export function AgentFeedbackCard({
  feedback,
  environmentId,
  threadId,
}: {
  feedback: Feedback;
  environmentId?: string | undefined;
  threadId?: ThreadId | undefined;
}) {
  const t = useT();
  const summaryRef = useRef<HTMLElement>(null);
  const descriptionId = useId();
  const inFlight = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [includeConversation, setIncludeConversation] = useState(false);
  const [answered, setAnswered] = useState<"sent" | "declined">();
  const [open, setOpen] = useState(feedback.feedbackStatus === "pending");
  const status = answered ?? feedback.feedbackStatus;

  const canAnswer =
    status === "pending" &&
    threadId === feedback.threadId &&
    environmentId !== undefined &&
    isPrimaryEnvironment(environmentId);
  const statusText = {
    pending: canAnswer ? t("Ready for your review") : t("Awaiting review in its original thread"),
    submitting: busy ? t("Sending") : t("Delivery unconfirmed"),
    sent: t("Sent"),
    declined: t("Declined"),
    cancelled: t("Delivery unconfirmed"),
  }[status];
  const category = {
    bug: t("Bug"),
    confusing: t("Confusing behavior"),
    missing_capability: t("Missing capability"),
    wrong_docs: t("Incorrect documentation"),
    other: t("Other"),
  }[feedback.report.kind];
  const fields = [
    [t("Category"), category],
    [t("Subject"), feedback.report.subject],
    [t("Expected"), feedback.report.expected],
    [t("Actual"), feedback.report.actual],
    [t("Workaround"), feedback.report.workaround],
  ];

  const close = () => {
    setOpen(false);
    setIncludeConversation(false);
    summaryRef.current?.focus();
  };

  const answer = async (choice: "send" | "decline") => {
    if (!canAnswer || inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError(undefined);
    try {
      const api = await environmentApi(environmentId);
      await api.server.answerAgentFeedbackRequest({
        threadId: feedback.threadId,
        turnItemId: feedback.turnItemId,
        answer: choice,
        ...(choice === "send" && includeConversation ? { includeConversation: true } : {}),
      });
      setAnswered(choice === "send" ? "sent" : "declined");
      close();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("Could not answer feedback request."));
      summaryRef.current?.focus();
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };

  return (
    <details
      open={open}
      onToggle={(event) => setOpen(event.currentTarget.open)}
      className="rounded-[var(--radius-surface)] border border-border bg-card p-3"
    >
      <summary ref={summaryRef} className="cursor-pointer text-sm font-medium">
        {t("Feedback for Tabs")} <span role="status">· {statusText}</span>
      </summary>
      <div
        className="mt-3 grid gap-3 text-sm"
        aria-describedby={status === "pending" ? descriptionId : undefined}
      >
        {status === "pending" && (
          <p id={descriptionId} className="text-muted-foreground">
            {t("Review the report and choose whether to send it to the Tabs team.")}
          </p>
        )}
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1">
          {fields
            .filter(([, value]) => value !== "")
            .map(([label, value]) => (
              <div key={label} className="contents">
                <dt className="text-muted-foreground">{label}</dt>
                <dd className="whitespace-pre-wrap wrap-anywhere">{value}</dd>
              </div>
            ))}
        </dl>
        {canAnswer && feedback.conversation && (
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={includeConversation}
              disabled={busy}
              onChange={(event) => setIncludeConversation(event.currentTarget.checked)}
            />
            {t("Include the conversation preview")}
          </label>
        )}
        {feedback.conversation && (includeConversation || feedback.feedbackStatus === "sent") && (
          <ol
            className="grid max-h-64 gap-2 overflow-y-auto text-xs"
            aria-label={t("Conversation preview")}
          >
            {feedback.conversation.map(({ role, text }, index) => (
              // oxlint-disable-next-line react/no-array-index-key -- This preview is a fixed snapshot.
              <li key={index} className="whitespace-pre-wrap wrap-anywhere">
                <strong>{role === "user" ? t("User") : t("Agent")}</strong> {text}
              </li>
            ))}
          </ol>
        )}
        {error && (
          <p role="alert" className="text-destructive">
            {error}
          </p>
        )}
        {canAnswer && (
          <div className="flex flex-wrap justify-end gap-2">
            <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={close}>
              {t("Later")}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={() => void answer("decline")}
            >
              {t("Don't send")}
            </Button>
            <Button type="button" size="sm" disabled={busy} onClick={() => void answer("send")}>
              {t("Send")}
            </Button>
          </div>
        )}
      </div>
    </details>
  );
}
