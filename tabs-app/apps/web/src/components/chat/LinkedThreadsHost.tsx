import { applyOrchestrationV2ProjectionEvent } from "@tabs/client-runtime/state/orchestrationV2Projection";
import type {
  EnvironmentId,
  OrchestrationV2ProjectedTurnItem,
  OrchestrationV2TurnItem,
  PeerThreadSnapshot,
  PeerThreadAction,
  PeerThreadManifest,
  PeerThreadRef,
  ProjectId,
  RuntimeRequestId,
  ThreadId,
} from "@tabs/contracts";
import { useAtomValue } from "@effect/atom-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Clock3Icon, ExternalLinkIcon, PlusIcon } from "lucide-react";
import { useEffect, useId, useRef, useState, useSyncExternalStore } from "react";
import { useNavigate, useRouter } from "@tanstack/react-router";

import {
  actOnPeerThread,
  connectLinkedPeer,
  getPeerThreadHistory,
  getPeerThreadItem,
  getPeerThreadSnapshot,
  type LinkedThreadOpenTarget,
  listPeerLinkNames,
  listPeerThreads,
  openLinkedThread,
  readLinkedThreadTarget,
  streamPeerThread,
  subscribeToLinkedThreadOpens,
} from "~/connection/peerLinks";
import { connectedEnvironmentIds } from "~/connection/environmentApiRegistry";
import { threadTagVisibilityAtom } from "~/state/threadVisibility";
import { cn, newCommandId } from "~/lib/utils";
import ChatMarkdown from "../ChatMarkdown";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogPanel,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger } from "../ui/select";
import { Textarea } from "../ui/textarea";

type ThreadTarget = PeerThreadRef & Pick<LinkedThreadOpenTarget, "viaEnvironmentId">;

type WithoutCommand<T> = T extends PeerThreadAction ? Omit<T, "commandId"> : never;
type LinkedAction = WithoutCommand<PeerThreadAction>;

function itemRows(rows: ReadonlyArray<OrchestrationV2ProjectedTurnItem>) {
  return Array.from(new Map(rows.map(({ item }) => [item.id, item])).values());
}

function failureText(error: unknown) {
  return error instanceof Error ? error.message : "Try again.";
}

function LinkedQuestion({
  item,
  busy,
  answer,
}: {
  readonly item: Extract<OrchestrationV2TurnItem, { type: "user_input_request" }>;
  readonly busy: boolean;
  readonly answer: (answers: Record<string, string | string[]>) => void;
}) {
  const prefix = useId();
  const [answers, setAnswers] = useState<Record<string, string | string[]>>({});
  const complete = item.questions.every((question) => {
    const value = answers[question.id];
    return (
      question.required === false ||
      (Array.isArray(value) ? value.length > 0 : Boolean(value?.trim()))
    );
  });
  return (
    <form
      className="space-y-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (complete && !busy) answer(answers);
      }}
    >
      {item.questions.map((question, index) => {
        const group = `${prefix}-${index}`;
        const selected = answers[question.id];
        const custom =
          typeof selected === "string" &&
          !question.options.some((option) => (option.value ?? option.label) === selected)
            ? selected
            : "";
        return (
          <fieldset key={question.id} disabled={busy}>
            <legend className="mb-1.5 text-sm font-medium">{question.question}</legend>
            <div className="space-y-1">
              {question.options.map((option, index) => {
                const value = option.value ?? option.label;
                const checked = Array.isArray(selected)
                  ? selected.includes(value)
                  : value === selected;
                return (
                  <label className="flex items-start gap-2 text-sm" key={`${value}-${index}`}>
                    <input
                      type={question.multiSelect ? "checkbox" : "radio"}
                      name={group}
                      checked={checked}
                      onChange={() =>
                        setAnswers((current) => {
                          if (!question.multiSelect) return { ...current, [question.id]: value };
                          const previous = current[question.id];
                          const groupValues = Array.isArray(previous) ? previous : [];
                          return {
                            ...current,
                            [question.id]: checked
                              ? groupValues.filter((entry) => entry !== value)
                              : [...groupValues, value],
                          };
                        })
                      }
                    />
                    <span>
                      {option.label}
                      <small className="block text-muted-foreground">{option.description}</small>
                    </span>
                  </label>
                );
              })}
              {(question.allowCustomAnswer === true || question.options.length === 0) && (
                <Input
                  aria-label={`Custom answer for ${question.header}`}
                  placeholder="Type an answer"
                  value={custom}
                  onChange={(event) =>
                    setAnswers((current) => ({ ...current, [question.id]: event.target.value }))
                  }
                />
              )}
            </div>
          </fieldset>
        );
      })}
      <Button size="sm" type="submit" disabled={!complete || busy}>
        {busy ? "Sending…" : "Send answers"}
      </Button>
    </form>
  );
}

function LinkedCommand({
  item,
  target,
}: {
  readonly item: Extract<OrchestrationV2TurnItem, { type: "command_execution" }>;
  readonly target: ThreadTarget;
}) {
  const [open, setOpen] = useState(false);
  const detail = useQuery({
    queryKey: [
      "peer-thread-item",
      target.viaEnvironmentId,
      target.environmentId,
      target.threadId,
      item.id,
      item.updatedAt.epochMilliseconds,
    ],
    queryFn: () => getPeerThreadItem(target, item.id),
    enabled: open && item.outputOmitted === true,
  });
  const loaded = detail.data?.item;
  const output = loaded?.type === "command_execution" ? loaded.output : item.output;
  return (
    <details className="text-sm" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary className="cursor-pointer truncate font-mono">{item.input}</summary>
      {detail.isFetching && <p role="status">Loading output…</p>}
      {detail.error && (
        <p role="alert" className="text-destructive">
          {failureText(detail.error)}
        </p>
      )}
      {output && (
        <pre className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap text-xs">{output}</pre>
      )}
    </details>
  );
}

function LinkedTurnRow({
  row,
  target,
  busy,
  pending,
  onAct,
}: {
  readonly row: OrchestrationV2TurnItem;
  readonly target: ThreadTarget;
  readonly busy: boolean;
  readonly pending: ReadonlySet<RuntimeRequestId>;
  readonly onAct: (action: LinkedAction) => void;
}) {
  switch (row.type) {
    case "user_message":
    case "assistant_message":
      return (
        <article
          className={cn(
            "space-y-1",
            row.type === "user_message" && "rounded-[var(--radius-surface)] bg-muted/50 px-3 py-2",
          )}
        >
          <h3 className="text-xs font-medium text-muted-foreground">
            {row.type === "user_message" ? "User" : "Assistant"}
          </h3>
          <ChatMarkdown
            text={row.text}
            cwd={undefined}
            environmentId={target.environmentId}
            linkedThreadSource={{ viaEnvironmentId: target.viaEnvironmentId }}
            isStreaming={row.type === "assistant_message" && row.streaming}
          />
          {(row.attachments?.length ?? 0) > 0 && (
            <p className="text-xs text-muted-foreground">{row.attachments?.length} attached</p>
          )}
        </article>
      );
    case "proposed_plan":
      return (
        <article className="space-y-1 border-t border-border pt-2">
          <h3 className="text-xs font-medium text-muted-foreground">Proposed plan</h3>
          <ChatMarkdown
            text={row.markdown}
            cwd={undefined}
            environmentId={target.environmentId}
            linkedThreadSource={{ viaEnvironmentId: target.viaEnvironmentId }}
            isStreaming={row.streaming}
          />
        </article>
      );
    case "todo_list":
      return (
        <ul className="list-disc pl-5 text-sm">
          {row.steps.map((step, index) => (
            <li key={index}>
              {step.text} · {step.status}
            </li>
          ))}
        </ul>
      );
    case "command_execution":
      return <LinkedCommand item={row} target={target} />;
    case "user_input_request":
      return pending.has(row.requestId) ? (
        <LinkedQuestion
          item={row}
          busy={busy}
          answer={(answers) =>
            onAct({
              type: "answer",
              threadId: target.threadId,
              requestId: row.requestId,
              answers,
            })
          }
        />
      ) : (
        <p className="text-sm text-muted-foreground">
          {row.questions.map((question) => question.question).join(" · ")}
        </p>
      );
    case "approval_request":
      return (
        <section className="space-y-2 text-sm">
          <h3 className="font-medium">Approval request</h3>
          {row.prompt && <p className="whitespace-pre-wrap">{row.prompt}</p>}
          {pending.has(row.requestId) && (
            <div className="flex flex-wrap gap-2">
              <Button
                size="sm"
                disabled={busy}
                onClick={() =>
                  onAct({
                    type: "approve",
                    threadId: target.threadId,
                    requestId: row.requestId,
                    decision: "accept",
                  })
                }
              >
                Approve once
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() =>
                  onAct({
                    type: "approve",
                    threadId: target.threadId,
                    requestId: row.requestId,
                    decision: "decline",
                  })
                }
              >
                Decline
              </Button>
            </div>
          )}
        </section>
      );
    case "file_change":
      return <p className="break-all font-mono text-xs text-muted-foreground">{row.fileName}</p>;
    case "run_interrupt_request":
    case "run_interrupt_result":
    case "system_notice":
      return <p className="text-sm text-muted-foreground">{row.message}</p>;
    case "error":
      return <p className="text-sm text-destructive">{row.failure.message}</p>;
    default:
      return null;
  }
}

function LinkedThreadView({
  target,
  canOperate,
  onAct,
  pendingAction,
  actionError,
}: {
  readonly target: ThreadTarget;
  readonly canOperate: boolean;
  readonly onAct: (action: LinkedAction, complete?: () => void) => void;
  readonly pendingAction: boolean;
  readonly actionError: Error | null;
}) {
  const [draft, setDraft] = useState("");
  const [live, setLive] = useState<typeof PeerThreadSnapshot.Type | null>(null);
  const [reconnecting, setReconnecting] = useState(false);
  const { environmentId, threadId, viaEnvironmentId } = target;
  const [previous, setPrevious] = useState<ReadonlyArray<OrchestrationV2ProjectedTurnItem>>([]);
  const [olderCursor, setOlderCursor] = useState<string | null | undefined>(undefined);
  const [historyBusy, setHistoryBusy] = useState(false);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const visibility = useAtomValue(threadTagVisibilityAtom);
  const snapshot = useQuery({
    queryKey: ["peer-thread", target.viaEnvironmentId, target.environmentId, target.threadId],
    queryFn: ({ signal }) => getPeerThreadSnapshot(target, signal),
    refetchInterval: reconnecting ? 4_000 : false,
    retry: 0,
  });

  const refreshSnapshot = snapshot.refetch;
  const isHidden =
    snapshot.data?.isTagHidden === true ||
    !visibility.allowsLinkedRow(target.threadId, target.environmentId);
  const shouldStream = snapshot.data !== undefined && !isHidden;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- live updates come from a server stream, with one reconnect timer for the open thread
  useEffect(() => {
    if (!shouldStream) return;
    const controller = new AbortController();
    let retry: ReturnType<typeof setTimeout> | undefined;
    let backoff = 750;
    function connect() {
      void streamPeerThread(
        { environmentId, threadId, viaEnvironmentId },
        controller.signal,
        (update) => {
          if (controller.signal.aborted || update.type !== "thread") return;
          const { item } = update;
          if (item.kind === "snapshot") {
            backoff = 750;
            setReconnecting(false);
            setLive({
              snapshotSequence: item.snapshotSequence,
              projection: item.projection,
              historyCursor: item.historyCursor ?? null,
              latestLocalTurnOrdinal: item.latestLocalTurnOrdinal ?? null,
              hasMoreHistory: item.hasMoreHistory ?? false,
              ...(item.payloadBudgetExceeded === undefined
                ? {}
                : { payloadBudgetExceeded: item.payloadBudgetExceeded }),
              canOperate: update.canOperate,
            });
          } else if (item.kind === "event") {
            setLive((current) => {
              if (!current || item.sequence <= current.snapshotSequence) return current;
              const projection = applyOrchestrationV2ProjectionEvent(
                current.projection,
                item.event,
              );
              return projection
                ? { ...current, projection, snapshotSequence: item.sequence }
                : current;
            });
          }
        },
      )
        .catch(() => undefined)
        .finally(() => {
          if (controller.signal.aborted) return;
          setLive(null);
          setReconnecting(true);
          void refreshSnapshot();
          retry = setTimeout(connect, backoff);
          backoff = Math.min(backoff * 2, 15_000);
        });
    }
    connect();
    return () => {
      controller.abort();
      if (retry !== undefined) clearTimeout(retry);
    };
  }, [environmentId, threadId, viaEnvironmentId, refreshSnapshot, shouldStream]);

  const current = live ?? snapshot.data;
  const projection = current?.projection;
  const cursor = olderCursor === undefined ? current?.historyCursor : olderCursor;
  const loadingError = live ? null : snapshot.error;
  const canEdit = canOperate && current?.canOperate === true && !loadingError;
  const pending = new Set(
    canEdit
      ? projection?.runtimeRequests
          .filter(
            (request) =>
              request.status === "pending" && request.responseCapability.type !== "not_resumable",
          )
          .map((request) => request.id)
      : [],
  );
  const latest = projection?.visibleTurnItems ?? [];
  const rows = itemRows([...previous, ...latest]);
  const running = projection?.runs.some(
    (run) =>
      run.status === "running" ||
      run.status === "waiting" ||
      run.status === "starting" ||
      run.status === "preparing",
  );

  if (isHidden && !snapshot.isPending) {
    return (
      <div className="flex flex-1 items-center justify-center p-4 text-sm text-muted-foreground">
        This thread is hidden by tag preferences.
      </div>
    );
  }

  return (
    <section aria-label="Linked thread" className="flex min-h-0 min-w-0 flex-1 flex-col">
      <header className="flex min-h-9 shrink-0 items-center justify-between gap-2 border-b border-border px-4 py-2">
        <h3 className="truncate text-sm font-medium">{projection?.thread.title ?? "Thread"}</h3>
        {current && !current.canOperate && (
          <span className="text-xs text-muted-foreground">Read only</span>
        )}
        {canEdit && running && (
          <Button
            size="xs"
            variant="outline"
            disabled={pendingAction}
            onClick={() => onAct({ type: "stop", threadId: target.threadId })}
          >
            Stop
          </Button>
        )}
      </header>
      <div className="flex-1 space-y-4 overflow-y-auto px-4 py-3">
        {reconnecting && !loadingError && (
          <p role="status" className="text-xs text-muted-foreground">
            Reconnecting live updates…
          </p>
        )}
        {snapshot.isPending && !current && (
          <p role="status" className="text-sm text-muted-foreground">
            Loading linked thread…
          </p>
        )}
        {loadingError && (
          <div className="space-y-2 text-sm" role="alert">
            <p>{failureText(loadingError)}</p>
            <Button size="sm" variant="outline" onClick={() => void snapshot.refetch()}>
              Retry
            </Button>
          </div>
        )}
        {!loadingError && cursor && (
          <Button
            size="xs"
            variant="outline"
            disabled={historyBusy}
            onClick={() => {
              setHistoryBusy(true);
              setHistoryError(null);
              void getPeerThreadHistory(target, cursor)
                .then((page) => {
                  setPrevious((current) => [...page.items, ...current, ...latest]);
                  setOlderCursor(page.nextCursor);
                })
                .catch((error: unknown) => setHistoryError(failureText(error)))
                .finally(() => setHistoryBusy(false));
            }}
          >
            <Clock3Icon className="size-3.5" aria-hidden="true" />
            {historyBusy ? "Loading history…" : "Load earlier turns"}
          </Button>
        )}
        {historyError && (
          <p role="alert" className="text-sm text-destructive">
            {historyError}
          </p>
        )}
        {!loadingError &&
          rows.map((row) => (
            <LinkedTurnRow
              key={row.id}
              row={row}
              target={target}
              busy={pendingAction}
              pending={pending}
              onAct={onAct}
            />
          ))}
        {!loadingError && projection && rows.length === 0 && (
          <p className="text-sm text-muted-foreground">No messages yet.</p>
        )}
      </div>
      {actionError && (
        <p className="px-4 pb-2 text-sm text-destructive" role="alert">
          {failureText(actionError)}
        </p>
      )}
      {canEdit && projection && (
        <form
          className="shrink-0 space-y-2 border-t border-border p-3"
          onSubmit={(event) => {
            event.preventDefault();
            if (draft.trim() && !pendingAction)
              onAct({ type: "send", threadId: target.threadId, text: draft.trim() }, () =>
                setDraft(""),
              );
          }}
        >
          <Textarea
            aria-label="Message"
            placeholder="Send a follow-up"
            value={draft}
            maxLength={100_000}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                event.preventDefault();
                event.currentTarget.form?.requestSubmit();
              }
            }}
          />
          <div className="flex justify-end">
            <Button size="sm" type="submit" disabled={pendingAction || !draft.trim()}>
              {pendingAction ? "Sending…" : "Send"}
            </Button>
          </div>
        </form>
      )}
    </section>
  );
}

function StartLinkedThread({
  projects,
  onAct,
  pending,
  error,
}: {
  readonly projects: PeerThreadManifest["projects"];
  readonly onAct: (action: LinkedAction) => void;
  readonly pending: boolean;
  readonly error: Error | null;
}) {
  const [projectId, setProjectId] = useState<ProjectId | null>(projects[0]?.projectId ?? null);
  const [title, setTitle] = useState("");
  const [prompt, setPrompt] = useState("");
  const id = useId();
  return (
    <form
      className="flex-1 space-y-3 overflow-y-auto p-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (projectId && prompt.trim() && !pending) {
          onAct({
            type: "launch",
            projectId,
            title: title.trim() || prompt.trim().split("\n")[0]!.slice(0, 100),
            text: prompt.trim(),
          });
        }
      }}
    >
      <h3 className="text-sm font-medium">Start a linked thread</h3>
      <label id={`${id}-project`} className="block text-xs font-medium">
        Project
      </label>
      <Select value={projectId} onValueChange={setProjectId} disabled={pending}>
        <SelectTrigger aria-labelledby={`${id}-project`}>
          {projects.find((project) => project.projectId === projectId)?.title ?? "Choose a project"}
        </SelectTrigger>
        <SelectPopup>
          {projects.map((project) => (
            <SelectItem key={project.projectId} value={project.projectId}>
              {project.title}
            </SelectItem>
          ))}
        </SelectPopup>
      </Select>
      <label htmlFor={`${id}-title`} className="block text-xs font-medium">
        Thread title
      </label>
      <Input
        id={`${id}-title`}
        value={title}
        onChange={(event) => setTitle(event.target.value)}
        maxLength={200}
        disabled={pending}
      />
      <label htmlFor={`${id}-prompt`} className="block text-xs font-medium">
        Prompt
      </label>
      <Textarea
        id={`${id}-prompt`}
        value={prompt}
        onChange={(event) => setPrompt(event.target.value)}
        maxLength={100_000}
        disabled={pending}
      />
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {failureText(error)}
        </p>
      )}
      <Button size="sm" type="submit" disabled={pending || !projectId || !prompt.trim()}>
        {pending ? "Starting…" : "Start thread"}
      </Button>
    </form>
  );
}

function LinkedThreadHandoff({ target }: { readonly target: ThreadTarget }) {
  const navigate = useNavigate();
  const router = useRouter();
  const id = useId();
  const [pending, setPending] = useState(false);
  const [manual, setManual] = useState(false);
  const [host, setHost] = useState("");
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const direct = connectedEnvironmentIds().includes(target.environmentId);
  if (!direct && !window.desktopBridge) return null;

  async function handoff(manualPairing?: { host: string; pairingCode: string }) {
    if (pending) return;
    const startedTarget = readLinkedThreadTarget();
    const startedLocation = router.state.location.href;
    setPending(true);
    setError(null);
    setCode("");
    try {
      const outcome = direct
        ? ({ type: "connected" } as const)
        : await connectLinkedPeer(target, manualPairing);
      if (
        readLinkedThreadTarget() !== startedTarget ||
        router.state.location.href !== startedLocation
      ) {
        return;
      }
      if (outcome.type === "manual") {
        setManual(true);
        setHost(outcome.urls[0] ?? "");
        setError(outcome.message);
        return;
      }
      await navigate({
        to: "/$environmentId/$threadId",
        params: { environmentId: target.environmentId, threadId: target.threadId },
      });
      if (readLinkedThreadTarget() === startedTarget) openLinkedThread(null);
    } catch (failure) {
      setError(failureText(failure));
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="shrink-0 space-y-2 border-b border-border px-3 py-2">
      <div className="flex items-center justify-end gap-2">
        {pending && (
          <span role="status" className="text-xs text-muted-foreground">
            Connecting…
          </span>
        )}
        <Button size="xs" variant="ghost" disabled={pending} onClick={() => void handoff()}>
          <ExternalLinkIcon className="size-3.5" aria-hidden="true" />
          Open in environment
        </Button>
      </div>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      {manual && (
        <form
          className="grid gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (host.trim() && code.trim()) void handoff({ host, pairingCode: code });
          }}
        >
          <p id={`${id}-help`} className="text-xs text-muted-foreground">
            Enter a desktop pairing code from Connections on the owning environment.
          </p>
          <label htmlFor={`${id}-host`} className="text-xs font-medium">
            Environment address
          </label>
          <Input
            id={`${id}-host`}
            placeholder="https://environment.example"
            required
            value={host}
            disabled={pending}
            onChange={(event) => setHost(event.currentTarget.value)}
          />
          <label htmlFor={`${id}-code`} className="text-xs font-medium">
            Desktop pairing code
          </label>
          <Input
            id={`${id}-code`}
            type="password"
            autoComplete="off"
            aria-describedby={`${id}-help`}
            required
            value={code}
            disabled={pending}
            onChange={(event) => setCode(event.currentTarget.value)}
          />
          <Button
            size="xs"
            type="submit"
            className="justify-self-start"
            disabled={pending || !host.trim() || !code.trim()}
          >
            Pair and open
          </Button>
        </form>
      )}
    </div>
  );
}

function LinkedThreadBrowser({ target }: { readonly target: LinkedThreadOpenTarget }) {
  const queryClient = useQueryClient();
  const [creating, setCreating] = useState(false);
  const visibility = useAtomValue(threadTagVisibilityAtom);
  const directory = useQuery({
    queryKey: ["linked-environment-names", target.viaEnvironmentId],
    queryFn: () => listPeerLinkNames(target.viaEnvironmentId),
  });
  const manifestKey = ["peer-threads", target.viaEnvironmentId, target.environmentId] as const;
  const manifest = useQuery({
    queryKey: manifestKey,
    queryFn: ({ signal }) => listPeerThreads(target.environmentId, signal, target.viaEnvironmentId),
    refetchInterval: 12_000,
    retry: 0,
  });
  const visibleRows = manifest.data?.threads.filter(
    (thread) =>
      thread.isSubagent !== true &&
      thread.isSideChat !== true &&
      thread.isTagHidden !== true &&
      visibility.allowsLinkedRow(thread.threadId, target.environmentId),
  );
  const previousAction = useRef<{
    readonly fingerprint: string;
    readonly action: PeerThreadAction;
  } | null>(null);
  const operation = useMutation({
    mutationFn: (action: PeerThreadAction) =>
      actOnPeerThread(target.environmentId, action, target.viaEnvironmentId),
  });

  function onAct(input: LinkedAction, complete?: () => void) {
    if (operation.isPending) return;
    const fingerprint = JSON.stringify(input);
    const action =
      previousAction.current?.fingerprint === fingerprint
        ? previousAction.current.action
        : { ...input, commandId: newCommandId() };
    previousAction.current = { fingerprint, action };
    operation.mutate(action, {
      onSuccess: ({ threadId }) => {
        previousAction.current = null;
        void queryClient.invalidateQueries({ queryKey: manifestKey });
        void queryClient.invalidateQueries({
          queryKey: ["peer-thread", target.viaEnvironmentId, target.environmentId, threadId],
        });
        if (input.type === "launch") {
          setCreating(false);
          openLinkedThread({ ...target, threadId });
        }
        complete?.();
      },
    });
  }

  function select(threadId: ThreadId) {
    operation.reset();
    setCreating(false);
    openLinkedThread({ ...target, threadId });
  }

  const currentPeerLabel = directory.data?.find(
    (link) => link.environmentId === target.environmentId,
  )?.label;
  return (
    <>
      <DialogHeader>
        <DialogTitle>Linked threads</DialogTitle>
        <DialogDescription>
          <span className="sr-only">{currentPeerLabel ?? "Linked environment"}</span>
        </DialogDescription>
        {(directory.data?.length ?? 0) > 1 ? (
          <Select
            value={target.environmentId}
            disabled={operation.isPending}
            onValueChange={(environmentId: EnvironmentId | null) => {
              if (environmentId)
                openLinkedThread({ environmentId, viaEnvironmentId: target.viaEnvironmentId });
            }}
          >
            <SelectTrigger aria-label="Linked environment" size="sm">
              {currentPeerLabel ?? "Linked environment"}
            </SelectTrigger>
            <SelectPopup>
              {directory.data?.map((link) => (
                <SelectItem key={link.environmentId} value={link.environmentId}>
                  {link.label}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        ) : (
          <p className="text-sm text-muted-foreground">
            {currentPeerLabel ?? "Linked environment"}
          </p>
        )}
      </DialogHeader>
      <DialogPanel className="flex min-h-0 flex-1 flex-col overflow-hidden p-0 sm:flex-row">
        <aside
          aria-label="Linked thread list"
          className="flex min-h-0 shrink-0 flex-col border-b border-border sm:w-56 sm:border-b-0 sm:border-r"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
            <h3 className="text-sm font-medium">Threads</h3>
            {manifest.data?.canOperate && manifest.data.projects.length > 0 && (
              <Button
                size="xs"
                variant="outline"
                disabled={operation.isPending}
                onClick={() => {
                  operation.reset();
                  setCreating(true);
                }}
              >
                <PlusIcon className="size-3.5" aria-hidden="true" />
                New
              </Button>
            )}
          </div>
          <div className="max-h-40 space-y-1 overflow-y-auto px-2 pb-2 sm:max-h-none">
            {manifest.isPending && (
              <p className="px-2 text-xs text-muted-foreground" role="status">
                Loading threads…
              </p>
            )}
            {manifest.error && (
              <div className="space-y-2 px-2 text-xs" role="alert">
                <p>{failureText(manifest.error)}</p>
                <Button size="xs" variant="outline" onClick={() => void manifest.refetch()}>
                  Retry
                </Button>
              </div>
            )}
            {visibleRows?.length === 0 && (
              <p className="px-2 text-xs text-muted-foreground">No threads available.</p>
            )}
            {visibleRows?.map((thread) => {
              const selected = !creating && thread.threadId === target.threadId;
              return (
                <Button
                  key={thread.threadId}
                  className="grid h-auto w-full justify-start py-2 text-left"
                  variant={selected ? "secondary" : "ghost"}
                  disabled={operation.isPending}
                  aria-pressed={selected}
                  onClick={() => select(thread.threadId)}
                >
                  <span className="max-w-40 truncate">{thread.title}</span>
                  <span className="max-w-40 truncate text-xs text-muted-foreground">
                    {thread.projectTitle} · {thread.status.replaceAll("_", " ")}
                  </span>
                </Button>
              );
            })}
          </div>
        </aside>
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          {!creating && target.threadId && (
            <LinkedThreadHandoff
              key={target.threadId}
              target={{ ...target, threadId: target.threadId }}
            />
          )}
          {creating && manifest.data ? (
            <StartLinkedThread
              projects={manifest.data.projects}
              onAct={onAct}
              pending={operation.isPending}
              error={operation.error}
            />
          ) : target.threadId ? (
            <LinkedThreadView
              key={target.threadId}
              target={{ ...target, threadId: target.threadId }}
              pendingAction={operation.isPending}
              actionError={operation.error}
              canOperate={manifest.data?.canOperate === true && !manifest.error}
              onAct={onAct}
            />
          ) : (
            <p className="p-4 text-sm text-muted-foreground">Select a thread.</p>
          )}
        </div>
      </DialogPanel>
    </>
  );
}

export function LinkedThreadsHost() {
  const target = useSyncExternalStore(
    subscribeToLinkedThreadOpens,
    readLinkedThreadTarget,
    () => null,
  );
  return (
    <Dialog
      open={target !== null}
      onOpenChange={(open) => {
        if (!open) openLinkedThread(null);
      }}
    >
      <DialogContent className="h-[min(720px,85dvh)] max-w-4xl" bottomStickOnMobile={false}>
        {target && (
          <LinkedThreadBrowser
            key={`${target.viaEnvironmentId ?? ""}/${target.environmentId}`}
            target={target}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}
