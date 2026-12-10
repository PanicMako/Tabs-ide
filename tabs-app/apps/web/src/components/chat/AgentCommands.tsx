import type { EnvironmentId, ProjectId, ThreadId } from "@tabs/contracts";
import { isOrchestrationV2WorkActive } from "@tabs/contracts";
import { useAtomValue } from "@effect/atom-react";
import { ActivityIcon } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { environmentApi } from "~/connection/environmentApiRegistry";
import { useT } from "~/i18n/I18nProvider";
import { threadsAtom } from "~/state/threads";
import { useWorkspaceAppearanceStore } from "~/stores/workspaceAppearanceStore";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  DialogTrigger,
} from "../ui/dialog";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { CommandOutputPanel } from "./CommandOutputPanel";
import {
  agentCommandRows,
  projectCommandThreads,
  retainAgentCommands,
  type AgentCommandItem,
} from "./agentCommandRows";

type StreamState =
  | { phase: "loading" }
  | { phase: "ready"; items: readonly AgentCommandItem[] }
  | { phase: "error"; detail?: string };

const NO_COMMANDS: readonly AgentCommandItem[] = [];

function useThreadCommands(threadId: ThreadId, environmentId: EnvironmentId | undefined) {
  const [stream, setStream] = useState<StreamState>({ phase: "loading" });
  const [attempt, setAttempt] = useState(0);

  // Only the visible thread is subscribed. Command output uses a separate stream per selected item.
  useEffect(() => {
    let disposed = false;
    let unsubscribe: (() => void) | undefined;
    setStream({ phase: "loading" });
    const loadingTimer = window.setTimeout(() => {
      setStream((previous) => (previous.phase === "loading" ? { phase: "error" } : previous));
    }, 15_000);

    void environmentApi(environmentId)
      .then((api) => {
        if (disposed) return;
        unsubscribe = api.orchestration.subscribeThread(
          { threadId, acceptBoundedSnapshot: true },
          (frame) => {
            if (disposed) return;
            if (frame.kind === "snapshot" && frame.projection.thread.id === threadId) {
              window.clearTimeout(loadingTimer);
              setStream({
                phase: "ready",
                items: retainAgentCommands(threadId, frame.projection.turnItems),
              });
            } else if (frame.kind === "event" && frame.event.type === "turn-item.updated") {
              const item = frame.event.payload;
              if (item.threadId !== threadId || item.type !== "command_execution") return;
              window.clearTimeout(loadingTimer);
              setStream((previous) => ({
                phase: "ready",
                items: retainAgentCommands(threadId, [
                  ...(previous.phase === "ready"
                    ? previous.items.filter((before) => before.id !== item.id)
                    : NO_COMMANDS),
                  item,
                ]),
              }));
            }
          },
        );
      })
      .catch((error: unknown) => {
        if (!disposed)
          setStream({ phase: "error", ...(error instanceof Error && { detail: error.message }) });
      });

    return () => {
      disposed = true;
      window.clearTimeout(loadingTimer);
      unsubscribe?.();
    };
  }, [attempt, environmentId, threadId]);

  return { stream, retry: () => setAttempt((n) => n + 1) };
}

function ThreadCommands({
  threadId,
  environmentId,
}: {
  threadId: ThreadId;
  environmentId: EnvironmentId | undefined;
}) {
  const t = useT();
  const threads = useAtomValue(threadsAtom);
  const background = threads.find(
    (thread) => thread.id === threadId && thread.environmentId === environmentId,
  )?.pendingBackgroundTasks;
  const { stream, retry } = useThreadCommands(threadId, environmentId);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const items = stream.phase === "ready" ? stream.items : NO_COMMANDS;
  const rows = useMemo(
    () => agentCommandRows(threadId, items, background),
    [threadId, items, background],
  );
  const selected = rows.find(({ key }) => key === selectedKey) ?? rows[0];
  const statuses = {
    idle: t("Idle"),
    pending: t("Pending"),
    running: t("Running"),
    waiting: t("Waiting"),
    completed: t("Finished"),
    failed: t("Failed"),
    cancelled: t("Stopped"),
    interrupted: t("Stopped"),
  };

  return (
    <div className="min-w-0 space-y-2.5">
      {stream.phase === "error" && (
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <span role="status" className="min-w-0 wrap-anywhere">
            {stream.detail || t("Could not load commands for this conversation.")}
          </span>
          <Button size="xs" variant="outline" onClick={retry}>
            {t("Retry")}
          </Button>
        </div>
      )}
      {!selected ? (
        stream.phase !== "error" && (
          <p className="py-2 text-sm text-muted-foreground" role="status">
            {stream.phase === "loading"
              ? t("Loading commands…")
              : t("This conversation has no reported commands yet.")}
          </p>
        )
      ) : (
        <>
          <ul
            aria-label={t("Commands in this conversation")}
            className="max-h-40 space-y-0.5 overflow-auto rounded-xl border border-border/70 p-1"
          >
            {rows.map((row) => {
              const label = row.command?.trim() || row.title || t("Background command");
              return (
                <li key={row.key} className="min-w-0">
                  <Button
                    variant="ghost"
                    size="sm"
                    aria-pressed={selected.key === row.key}
                    className="w-full min-w-0 justify-start rounded-lg px-2.5 text-left aria-pressed:bg-muted"
                    onClick={() => setSelectedKey(row.key)}
                  >
                    <span className="min-w-0 flex-1 truncate font-mono text-xs" title={label}>
                      {label}
                    </span>
                    <span className="shrink-0 text-xs text-muted-foreground">
                      {statuses[row.status]}
                    </span>
                  </Button>
                </li>
              );
            })}
          </ul>
          {selected.target ? (
            <CommandOutputPanel
              key={selected.key}
              {...selected.target}
              environmentId={environmentId}
              command={selected.command}
              fallback={selected.output}
              active={isOrchestrationV2WorkActive(selected.status)}
            />
          ) : (
            <p className="break-words text-xs text-muted-foreground">
              {t("The provider has not made output available for this command.")}
            </p>
          )}
        </>
      )}
    </div>
  );
}

export function AgentCommandsPanel({
  threadId,
  environmentId,
}: {
  threadId: ThreadId;
  environmentId: EnvironmentId | undefined;
}) {
  const t = useT();
  return (
    <section aria-label={t("Agent commands")} className="min-h-0 flex-1 overflow-auto px-3 py-3">
      <h2 className="mb-2.5 text-sm font-medium">{t("Agent commands")}</h2>
      <ThreadCommands
        key={JSON.stringify([environmentId, threadId])}
        threadId={threadId}
        environmentId={environmentId}
      />
    </section>
  );
}

export interface DockCommandProject {
  id: ProjectId;
  environmentId?: EnvironmentId | undefined;
}

function ProjectCommands({ project }: { project: DockCommandProject }) {
  const t = useT();
  const threads = useAtomValue(threadsAtom);
  const projectThreads = useMemo(
    () => projectCommandThreads(threads, project.id, project.environmentId),
    [threads, project.id, project.environmentId],
  );
  const [threadId, setThreadId] = useState<ThreadId | undefined>(() => projectThreads[0]?.id);
  const thread = projectThreads.find(({ id }) => id === threadId) ?? projectThreads[0];
  if (!thread) {
    return (
      <p className="text-sm text-muted-foreground" role="status">
        {t("This project has no conversations yet.")}
      </p>
    );
  }

  return (
    <div className="space-y-3">
      <Select value={thread.id} onValueChange={(id) => id && setThreadId(id)}>
        <SelectTrigger aria-label={t("Conversation")} size="sm">
          <SelectValue>{thread.title}</SelectValue>
        </SelectTrigger>
        <SelectPopup>
          {projectThreads.map(({ id, title }) => (
            <SelectItem key={id} value={id}>
              {title}
            </SelectItem>
          ))}
        </SelectPopup>
      </Select>
      <ThreadCommands key={thread.id} threadId={thread.id} environmentId={project.environmentId} />
    </div>
  );
}

export function DockAgentCommands({ project }: { project: DockCommandProject }) {
  const t = useT();
  const location = useWorkspaceAppearanceStore((state) => state.agentCommandLocation);
  const [open, setOpen] = useState(false);
  const title = t("Agent commands");
  if (location === "agents") return null;
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger
        render={<Button variant="ghost" size="sm" className="px-2 @min-[900px]/dock:px-3" />}
        aria-label={title}
        title={title}
      >
        <ActivityIcon aria-hidden="true" className="size-4" />
        <span className="hidden @min-[900px]/dock:inline">{title}</span>
      </DialogTrigger>
      <DialogPopup className="max-w-xl">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
        </DialogHeader>
        <DialogPanel className="pt-0">{open && <ProjectCommands project={project} />}</DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}
