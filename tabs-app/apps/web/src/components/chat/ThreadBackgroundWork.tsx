import type {
  EnvironmentId,
  OrchestrationV2PendingBackgroundTask,
  OrchestrationV2TurnItem,
  ThreadId,
} from "@tabs/contracts";
import { backgroundWorkHoldsCompletion } from "@tabs/shared/orchestrationV2PendingBackgroundWork";
import { TerminalIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { useGsapEnter } from "~/hooks/useGsapSurface";

import { environmentApi } from "~/connection/environmentApiRegistry";
import { useT } from "~/i18n/I18nProvider";
import { newCommandId } from "~/lib/utils";
import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  DialogTrigger,
} from "~/components/ui/dialog";
import { CommandOutputPanel } from "~/components/chat/CommandOutputPanel";
import "./conversation-cards.css";

const STOP_RETRY_MS = 5_000;

type BackgroundTask = OrchestrationV2PendingBackgroundTask;
type StopRequest = { readonly taskIds: ReadonlySet<string>; readonly accepted: boolean };

export function ThreadBackgroundWork({
  environmentId,
  threadId,
  tasks,
  turnItems,
  stopDisabled,
  onOpenThread,
}: {
  readonly environmentId?: EnvironmentId | undefined;
  readonly threadId: ThreadId;
  readonly tasks: ReadonlyArray<BackgroundTask>;
  readonly turnItems?: ReadonlyArray<OrchestrationV2TurnItem> | undefined;
  readonly stopDisabled: boolean;
  readonly onOpenThread: (threadId: ThreadId) => void;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [stopRequest, setStopRequest] = useState<StopRequest | null>(null);
  const [stopError, setStopError] = useState<{ detail?: string } | null>(null);
  const submitting = useRef(false);
  const enterRef = useGsapEnter<HTMLElement>("panel");
  const stopping =
    stopRequest !== null &&
    (!stopRequest.accepted || tasks.some((task) => stopRequest.taskIds.has(task.taskId)));

  useEffect(() => {
    if (!stopRequest?.accepted) return;
    const timer = window.setTimeout(() => setStopRequest(null), STOP_RETRY_MS);
    return () => window.clearTimeout(timer);
  }, [stopRequest]);

  const stop = async () => {
    if (stopDisabled || stopping || submitting.current || tasks.length === 0) return;
    const taskIds = new Set(tasks.map((task) => task.taskId));
    submitting.current = true;
    setStopRequest({ taskIds, accepted: false });
    setStopError(null);
    try {
      const api = await environmentApi(environmentId);
      await api.orchestration.dispatchCommand({
        type: "thread.stop",
        commandId: newCommandId(),
        threadId,
      });
      setStopRequest({ taskIds, accepted: true });
    } catch (error) {
      setStopRequest(null);
      setStopError(error instanceof Error && error.message ? { detail: error.message } : {});
    } finally {
      submitting.current = false;
    }
  };

  const kindLabel = (kind: BackgroundTask["kind"]) => {
    switch (kind) {
      case "command":
        return t("Command");
      case "monitor":
        return t("Monitor");
      case "subagent":
        return t("Subagent");
      case "background_task":
        return t("Background task");
    }
  };
  const statusLabel = (items: ReadonlyArray<BackgroundTask>) =>
    backgroundWorkHoldsCompletion(items) ? t("Waiting") : t("Running");
  if (tasks.length === 0 && !open) return null;

  const single = tasks.length === 1 ? tasks[0] : undefined;
  const title = single
    ? t("{status} · {task}", {
        status: statusLabel(tasks),
        task: single.description ?? kindLabel(single.kind),
      })
    : t("{status} · {count} tasks", { status: statusLabel(tasks), count: tasks.length });

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      {tasks.length > 0 && (
        <section ref={enterRef} aria-label={t("Background work")} className="conv-card mb-2">
          <div className="conv-card-head">
            <TerminalIcon aria-hidden="true" className="conv-card-glyph" />
            <div role="status" className="conv-card-title flex-1" title={title}>
              {title}
            </div>
            <div className="conv-card-actions">
              <DialogTrigger render={<Button type="button" size="xs" variant="ghost" />}>
                {t("Details")}
              </DialogTrigger>
              <Button
                type="button"
                variant="ghost"
                size="xs"
                aria-label={stopping ? t("Stopping background work") : t("Stop background work")}
                disabled={stopDisabled || stopping}
                onClick={() => void stop()}
              >
                {stopping ? t("Stopping…") : t("Stop")}
              </Button>
            </div>
          </div>
          {stopError && (
            <p role="alert" className="conv-card-error">
              {t("Could not stop background work. {error}", {
                error: stopError.detail ?? t("The environment rejected the request."),
              })}
            </p>
          )}
        </section>
      )}
      <DialogPopup className="max-w-xl" closeLabel={t("Close")}>
        <DialogHeader>
          <DialogTitle>{t("Background work")}</DialogTitle>
        </DialogHeader>
        <DialogPanel>
          {open &&
            (tasks.length === 0 ? (
              <p role="status" className="text-sm text-muted-foreground">
                {t("No background work is running.")}
              </p>
            ) : (
              <ul className="space-y-4">
                {tasks.map((task) => {
                  const matches =
                    task.kind === "command" && task.itemId === undefined
                      ? turnItems?.filter(
                          (candidate) =>
                            candidate.type === "command_execution" &&
                            candidate.threadId === threadId &&
                            candidate.status === "running" &&
                            (candidate.nativeItemRef?.nativeId || candidate.id) === task.taskId,
                        )
                      : undefined;
                  const commandItem =
                    matches?.length === 1 && matches[0]?.type === "command_execution"
                      ? matches[0]
                      : undefined;
                  const commandText =
                    task.kind === "command" ? (task.command ?? commandItem?.input) : undefined;
                  const outputTarget =
                    task.kind === "command" && task.itemId
                      ? { itemId: task.itemId, threadId: task.sourceThreadId ?? threadId }
                      : commandItem
                        ? { itemId: commandItem.id, threadId: commandItem.threadId }
                        : undefined;
                  const description = task.description?.trim();
                  const heading =
                    description && description !== commandText?.trim()
                      ? description
                      : kindLabel(task.kind);
                  const childThreadId = task.kind === "subagent" ? task.childThreadId : undefined;

                  return (
                    <li key={task.taskId} className="min-w-0 space-y-2 text-sm">
                      <div className="flex items-baseline justify-between gap-2">
                        <h3 className="break-words font-medium">{heading}</h3>
                        <span className="conv-card-meta shrink-0">
                          {statusLabel([task])}
                        </span>
                      </div>
                      {commandText && !outputTarget && (
                        <pre className="cmd-output-text rounded-surface border border-border/70 bg-muted/20 px-3 py-2">
                          <code>{commandText}</code>
                        </pre>
                      )}
                      {outputTarget && (
                        <CommandOutputPanel
                          key={JSON.stringify([outputTarget.threadId, outputTarget.itemId])}
                          environmentId={environmentId}
                          {...outputTarget}
                          command={commandText}
                          fallback={commandItem?.output}
                          active
                        />
                      )}
                      {childThreadId && (
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={() => {
                            setOpen(false);
                            onOpenThread(childThreadId);
                          }}
                        >
                          {t("Open subagent")}
                        </Button>
                      )}
                    </li>
                  );
                })}
              </ul>
            ))}
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}
