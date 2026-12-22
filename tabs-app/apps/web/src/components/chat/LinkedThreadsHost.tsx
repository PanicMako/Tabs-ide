import { EnvironmentId } from "@tabs/contracts";
import type {
  OrchestrationV2ProjectedTurnItem,
  OrchestrationV2TurnItem,
  PeerThreadAction,
  PeerThreadManifest,
  PeerThreadSummary,
  PeerThreadRef,
  ProjectId,
  ProviderApprovalOption,
  RuntimeRequestId,
  ThreadId,
} from "@tabs/contracts";
import { useAtomValue } from "@effect/atom-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronRightIcon, Clock3Icon, ExternalLinkIcon, PlusIcon } from "lucide-react";
import { useEffect, useId, useRef, useState, useSyncExternalStore } from "react";
import { Link, useNavigate, useRouter } from "@tanstack/react-router";
import ReactMarkdown from "react-markdown";

import { isPersonalProfile, machineAllowed } from "~/connection/customerProfiles";
import {
  actOnPeerThread,
  connectLinkedPeer,
  getPeerThreadHistory,
  getPeerThreadItem,
  PeerThreadAccessError,
  type LinkedThreadOpenTarget,
  type ReadableThreadTarget,
  listPeerLinkNames,
  listPeerThreads,
  openLinkedThread,
  readLinkedThreadTarget,
  subscribeToLinkedThreadOpens,
  subscribeToPeerEnvironmentUnlinks,
} from "~/connection/peerLinks";
import {
  connectedEnvironmentIds,
  getPrimaryEnvironmentId,
  isPrimaryEnvironment,
} from "~/connection/environmentApiRegistry";
import { threadTagVisibilityAtom } from "~/state/threadVisibility";
import { useCustomerProfiles, useMachineQueryKey } from "~/state/customerProfiles";
import { cn, newCommandId } from "~/lib/utils";
import {
  hasLinkedCompanionHost,
  openLinkedThreadInCompanion,
  subscribeToLinkedCompanionHost,
} from "~/lib/openLinkedThreadInCompanion";
import type { LinkedCompanionTarget } from "~/stores/companionSurfaceStore";
import ChatMarkdown from "../ChatMarkdown";
import {
  loadingLinkedThread,
  readLinkedThread,
  type LinkedThreadReadState,
} from "./linkedThreadReader";
import { Button } from "../ui/button";
import { Details, Summary } from "../ui/disclosure";
import { groupMachineThreads, labelSharedProjects } from "../remoteMachines/agents/projectThreads";
import "../dialog-parts.css";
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

function canViewLinkedTarget({ environmentId, viaEnvironmentId }: LinkedThreadOpenTarget) {
  return (
    machineAllowed(environmentId) &&
    (!viaEnvironmentId ||
      isPrimaryEnvironment(viaEnvironmentId) ||
      machineAllowed(viaEnvironmentId))
  );
}

function useLinkedBrowserKey(target: LinkedThreadOpenTarget | null) {
  const { activeId } = useCustomerProfiles();
  return target && canViewLinkedTarget(target)
    ? JSON.stringify([activeId, target.viaEnvironmentId, target.environmentId])
    : null;
}

type WithoutCommand<T> = T extends PeerThreadAction ? Omit<T, "commandId"> : never;
type LinkedAction = WithoutCommand<PeerThreadAction>;

type LinkedDecision = Extract<LinkedAction, { type: "approve" }>["decision"];
const defaultApprovalChoices: readonly ProviderApprovalOption[] = [
  { decision: "accept", label: "Approve once" },
  { decision: "decline", label: "Decline" },
];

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

interface LinkedThreadAccess {
  readonly canReadMore: boolean;
  readonly onReadDenied: (error: PeerThreadAccessError) => void;
}

function LinkedCommand({
  item,
  target,
  access,
}: {
  readonly item: Extract<OrchestrationV2TurnItem, { type: "command_execution" }>;
  readonly target: ReadableThreadTarget;
  readonly access: LinkedThreadAccess;
}) {
  const [open, setOpen] = useState(false);
  const itemKey = [
    "peer-thread-item",
    target.viaEnvironmentId,
    target.environmentId,
    target.threadId,
    item.id,
    item.updatedAt.epochMilliseconds,
  ] as const;
  const machineItemKey = useMachineQueryKey(itemKey);
  const detail = useQuery({
    queryKey: "sharedPhone" in target ? itemKey : machineItemKey,
    queryFn: ({ signal }) => getPeerThreadItem(target, item.id, signal),
    enabled: access.canReadMore && open && item.outputOmitted === true,
    gcTime: 0,
    retry: 0,
  });
  const denied = detail.error instanceof PeerThreadAccessError ? detail.error : null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a refused item read invalidates its owning transcript
  useEffect(() => {
    if (denied) access.onReadDenied(denied);
  }, [access, denied]);
  if (denied) return null;
  const loaded = detail.data?.item;
  const output = loaded?.type === "command_execution" ? loaded.output : item.output;
  return (
    <Details className="text-sm" onOpenChange={setOpen}>
      <Summary className="cursor-pointer truncate font-mono text-xs">{item.input}</Summary>
      {detail.isFetching && <p role="status">Loading output…</p>}
      {detail.error && (
        <p role="alert" className="text-destructive-foreground">
          {failureText(detail.error)}
        </p>
      )}
      {output && (
        <pre className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap text-xs">{output}</pre>
      )}
    </Details>
  );
}

function ThreadMarkdown({
  target,
  text,
  streaming,
}: {
  readonly target: ReadableThreadTarget;
  readonly text: string;
  readonly streaming: boolean;
}) {
  if ("sharedPhone" in target) {
    // Phone messages must never fetch local files, resolve other conversations,
    // or load tracking images from a transcript.
    return (
      <div className="chat-markdown min-w-0 wrap-anywhere text-[15px] leading-relaxed [&_pre]:overflow-auto">
        <ReactMarkdown skipHtml disallowedElements={["img", "a"]} unwrapDisallowed>
          {text}
        </ReactMarkdown>
      </div>
    );
  }
  return (
    <ChatMarkdown
      text={text}
      cwd={undefined}
      environmentId={target.environmentId}
      linkedThreadSource={{ viaEnvironmentId: target.viaEnvironmentId }}
      isStreaming={streaming}
    />
  );
}

function LinkedTurnRow({
  row,
  target,
  busy,
  pending,
  onAct,
  access,
}: {
  readonly row: OrchestrationV2TurnItem;
  readonly target: ReadableThreadTarget;
  readonly busy: boolean;
  readonly pending: ReadonlySet<RuntimeRequestId>;
  readonly onAct: (action: LinkedAction) => void;
  readonly access: LinkedThreadAccess;
}) {
  switch (row.type) {
    case "user_message":
    case "assistant_message":
      return (
        <article
          className={cn(
            "space-y-1",
            row.type === "user_message" && "rounded-surface bg-muted/50 px-3 py-2",
          )}
        >
          <h3 className="text-xs font-medium text-muted-foreground">
            {row.type === "user_message" ? "User" : "Assistant"}
          </h3>
          <ThreadMarkdown
            target={target}
            text={row.text}
            streaming={row.type === "assistant_message" && row.streaming}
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
          <ThreadMarkdown target={target} text={row.markdown} streaming={row.streaming} />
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
      return <LinkedCommand item={row} target={target} access={access} />;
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
    case "approval_request": {
      // A remote reader may act on this request only. Never offer a persistent grant.
      const choices = (row.options ?? defaultApprovalChoices).filter(
        (option): option is ProviderApprovalOption & { decision: LinkedDecision } =>
          option.decision === "accept" ||
          option.decision === "decline" ||
          option.decision === "cancel",
      );
      return (
        <section className="space-y-2 wrap-anywhere text-sm">
          <h3 className="font-medium">
            {row.appName ? `Approval request from ${row.appName}` : "Approval request"}
          </h3>
          {row.prompt && <p className="whitespace-pre-wrap">{row.prompt}</p>}
          {pending.has(row.requestId) && (
            <div className="flex flex-wrap gap-2">
              {choices.length === 0 && <p>Respond to this request on the computer running Tabs.</p>}
              {choices.map(({ label, decision, warning }) => (
                <div key={decision} className="max-w-full space-y-2">
                  {warning && <p className="text-sm">{warning}</p>}
                  <Button
                    size={"sharedPhone" in target ? "lg" : "sm"}
                    className="h-auto max-w-full whitespace-normal py-2"
                    variant={decision === "accept" ? "default" : "outline"}
                    aria-description={warning}
                    disabled={busy}
                    onClick={() =>
                      onAct({
                        type: "approve",
                        threadId: target.threadId,
                        requestId: row.requestId,
                        decision,
                      })
                    }
                  >
                    {label}
                  </Button>
                </div>
              ))}
            </div>
          )}
        </section>
      );
    }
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

export function LinkedThreadView({
  target,
  canOperate,
  onAct,
  pendingAction,
  actionError,
}: {
  readonly target: ReadableThreadTarget;
  readonly canOperate: boolean;
  readonly onAct: (action: LinkedAction, complete?: () => void) => void;
  readonly pendingAction: boolean;
  readonly actionError: Error | null;
}) {
  const [draft, setDraft] = useState("");
  const [state, setState] = useState<LinkedThreadReadState>(loadingLinkedThread);
  const controller = useRef<ReturnType<typeof readLinkedThread> | null>(null);
  const history = useRef<AbortController | null>(null);
  const { environmentId, threadId, viaEnvironmentId } = target;
  const phone = environmentId === undefined;
  const transcript = useRef<HTMLDivElement>(null);
  const followLatest = useRef(true);
  const [previous, setPrevious] = useState<ReadonlyArray<OrchestrationV2ProjectedTurnItem>>([]);
  const [olderCursor, setOlderCursor] = useState<string | null | undefined>(undefined);
  const [historyBusy, setHistoryBusy] = useState(false);
  const [historyError, setHistoryError] = useState<string | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- owns the verified snapshot and one reconnect loop for this thread
  useEffect(() => {
    const source: ReadableThreadTarget = phone
      ? { sharedPhone: true, threadId }
      : { environmentId, threadId, viaEnvironmentId };
    const reader = readLinkedThread(source, (next) => {
      if (next.phase === "denied" || next.phase === "hidden" || (phone && !next.snapshot)) {
        history.current?.abort();
        history.current = null;
        setPrevious([]);
        setOlderCursor(undefined);
        setHistoryBusy(false);
        setHistoryError(null);
      }
      setState(next);
    });
    controller.current = reader;
    return () => {
      reader.dispose();
      controller.current = null;
      history.current?.abort();
    };
  }, [environmentId, threadId, viaEnvironmentId, phone]);

  const current = state.snapshot;
  const projection = current?.projection;
  const cursor = olderCursor === undefined ? current?.historyCursor : olderCursor;
  const access: LinkedThreadAccess = {
    canReadMore: state.phase === "live",
    onReadDenied: (error) => controller.current?.deny(error),
  };
  const canEdit = access.canReadMore && canOperate && current?.canOperate === true;
  const canRespond = canEdit && (!phone || projection?.thread.runtimeMode === "approval-required");
  const pending = new Set(
    canRespond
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
  useEffect(() => {
    const container = transcript.current;
    if (phone && container && followLatest.current) container.scrollTop = container.scrollHeight;
  }, [phone, projection]);
  const running = projection?.runs.some(
    (run) =>
      run.status === "running" ||
      run.status === "waiting" ||
      run.status === "starting" ||
      run.status === "preparing",
  );

  if (state.phase === "hidden") {
    return (
      <div className="flex flex-1 items-center justify-center p-4 text-sm text-muted-foreground">
        This thread is hidden by tag preferences.
      </div>
    );
  }

  return (
    <section
      aria-label={phone ? "Shared thread" : "Linked thread"}
      className="flex min-h-0 min-w-0 flex-1 flex-col"
    >
      <header className="flex min-h-9 shrink-0 items-center justify-between gap-2 border-b border-border/50 px-5 py-2.5">
        <h3 className="truncate text-sm font-medium">{projection?.thread.title ?? "Thread"}</h3>
        {current && !canEdit && <span className="text-xs text-muted-foreground">Read only</span>}
        {canEdit && running && (
          <Button
            size={phone ? "lg" : "xs"}
            variant="outline"
            disabled={pendingAction}
            onClick={() => onAct({ type: "stop", threadId: target.threadId })}
          >
            Stop
          </Button>
        )}
      </header>
      <div
        ref={transcript}
        onScroll={(event) => {
          const el = event.currentTarget;
          followLatest.current = el.scrollHeight - el.clientHeight - el.scrollTop <= 48;
        }}
        className="flex-1 space-y-4 overflow-y-auto px-4 py-3"
      >
        {state.phase === "loading" && (
          <p role="status" className="dlg-state-line">
            {phone ? "Loading shared thread…" : "Loading linked thread…"}
          </p>
        )}
        {state.phase !== "loading" && state.phase !== "live" && (
          <div className="dlg-conn" data-phase={state.phase}>
            {state.phase === "denied" ? (
              <p role="alert" className="dlg-conn-head">
                <span className="dlg-conn-dot" aria-hidden="true" />
                {phone ? "This thread is no longer shared with this phone." : state.error.message}
              </p>
            ) : (
              <p role="status" className="dlg-conn-head">
                <span className="dlg-conn-dot" aria-hidden="true" />
                {current
                  ? "Showing the last verified transcript while reconnecting."
                  : phone
                    ? "Checking access to this thread…"
                    : "Reconnecting to the linked thread…"}
              </p>
            )}
            {state.phase === "recovering" && (
              <p className="dlg-state-line">{failureText(state.error)}</p>
            )}
            <div className="dlg-conn-actions">
              <Button size="sm" variant="outline" onClick={() => controller.current?.retry()}>
                {phone ? "Retry" : "Retry linked thread"}
              </Button>
            </div>
          </div>
        )}
        {access.canReadMore && cursor && (
          <Button
            size="xs"
            variant="outline"
            disabled={historyBusy}
            onClick={() => {
              if (history.current) return;
              const attempt = new AbortController();
              history.current = attempt;
              setHistoryBusy(true);
              setHistoryError(null);
              void getPeerThreadHistory(target, cursor, attempt.signal)
                .then((page) => {
                  if (attempt.signal.aborted) return;
                  setPrevious((current) => [...page.items, ...current, ...latest]);
                  setOlderCursor(page.nextCursor);
                })
                .catch((error: unknown) => {
                  if (attempt.signal.aborted) return;
                  if (error instanceof PeerThreadAccessError) access.onReadDenied(error);
                  else setHistoryError(failureText(error));
                })
                .finally(() => {
                  if (history.current !== attempt) return;
                  history.current = null;
                  setHistoryBusy(false);
                });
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
        {projection &&
          rows.map((row) => (
            <LinkedTurnRow
              key={row.id}
              row={row}
              target={target}
              busy={pendingAction}
              pending={pending}
              onAct={onAct}
              access={access}
            />
          ))}
        {projection && rows.length === 0 && (
          <p className="text-sm text-muted-foreground">No messages yet.</p>
        )}
      </div>
      {actionError && (
        <p className="px-4 pb-2 text-sm text-destructive" role="alert">
          {failureText(actionError)}
        </p>
      )}
      {canEdit && !canRespond && (
        <p className="border-t px-4 py-3 text-sm text-muted-foreground">
          To reply or approve requests, switch this thread to Supervised on the computer.
        </p>
      )}
      {canRespond && projection && (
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
            className={phone ? "max-h-36 text-base" : undefined}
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
            <Button
              size={phone ? "lg" : "sm"}
              type="submit"
              disabled={pendingAction || !draft.trim()}
            >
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

function LinkedThreadHandoff({
  target,
  inDialog,
}: {
  readonly target: ThreadTarget;
  readonly inDialog: boolean;
}) {
  const navigate = useNavigate();
  const router = useRouter();
  const id = useId();
  const [pending, setPending] = useState(false);
  const [manual, setManual] = useState(false);
  const [host, setHost] = useState("");
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const direct = connectedEnvironmentIds().includes(target.environmentId);
  if (!direct && !window.desktopBridge) return null;

  async function handoff(manualPairing?: { host: string; pairingCode: string }) {
    if (pending || !canViewLinkedTarget(target)) return;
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
        !mounted.current ||
        !canViewLinkedTarget(target) ||
        (inDialog && readLinkedThreadTarget() !== startedTarget) ||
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
      if (inDialog && readLinkedThreadTarget() === startedTarget) openLinkedThread(null);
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
      {manual && isPersonalProfile() && (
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

/** Reusing the command ID on a retry prevents a lost response from sending a message twice. */
export function useThreadOperation(
  manifestKey: readonly unknown[],
  submit: (action: PeerThreadAction) => Promise<{ readonly threadId: ThreadId }>,
  onLaunch?: (threadId: ThreadId) => void,
) {
  const queryClient = useQueryClient();
  const previousAction = useRef<{
    readonly fingerprint: string;
    readonly action: PeerThreadAction;
  } | null>(null);
  const operation = useMutation({
    mutationFn: submit,
    retry: false,
    networkMode: "always",
    gcTime: 0,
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
      onError: (error) => {
        if (error instanceof PeerThreadAccessError) {
          void queryClient.invalidateQueries({ queryKey: manifestKey });
        }
      },
      onSuccess: ({ threadId }) => {
        previousAction.current = null;
        void queryClient.invalidateQueries({ queryKey: manifestKey });
        if (input.type === "launch") {
          onLaunch?.(threadId);
        }
        complete?.();
      },
    });
  }

  return { operation, onAct };
}

export function SharedThreadRows({
  visibleRows,
  filter,
  selectedId,
  select,
  busy,
  phone = false,
}: {
  readonly visibleRows: readonly PeerThreadSummary[];
  readonly filter: string;
  readonly selectedId?: ThreadId | undefined;
  readonly select: (threadId: ThreadId) => void;
  readonly busy: boolean;
  readonly phone?: boolean;
}) {
  const query = filter.trim().toLocaleLowerCase();
  const groups = groupMachineThreads(
    visibleRows.filter(
      (thread) =>
        !query ||
        [thread.title, thread.projectTitle, thread.status.replaceAll("_", " ")].some((text) =>
          text.toLocaleLowerCase().includes(query),
        ),
    ),
  );
  return (
    <>
      {visibleRows.length > 0 && groups.size === 0 && (
        <p role="status" className="dlg-state-line px-2">
          No matching threads
        </p>
      )}
      {Array.from(groups, ([projectId, threads]) => {
        const rows = threads.map((thread) => {
          const selected = thread.threadId === selectedId;
          return (
            <button
              key={thread.threadId}
              type="button"
              className={cn("dlg-pick", phone && "min-h-14")}
              disabled={busy}
              aria-pressed={selected}
              onClick={() => select(thread.threadId)}
            >
              <span className="dlg-pick-text">
                <span className="dlg-pick-name">{thread.title}</span>
                <span className="dlg-pick-sub">
                  {!projectId ? `${thread.projectTitle} · ` : ""}
                  {thread.status.replaceAll("_", " ")}
                </span>
              </span>
            </button>
          );
        });
        if (!projectId) return rows;
        return (
          <Details
            key={JSON.stringify([projectId, Boolean(query)])}
            defaultOpen
            className="group/project shrink-0"
          >
            <Summary
              className={cn(
                "flex min-h-9 items-center gap-1.5 rounded-control px-2 text-xs text-muted-foreground hover:bg-accent/50 focus-visible:outline-2 focus-visible:outline-ring",
                phone && "min-h-11 text-sm",
              )}
            >
              <ChevronRightIcon
                aria-hidden="true"
                className="size-3.5 shrink-0 group-data-[state=open]/project:rotate-90"
              />
              <span className="min-w-0 flex-1 truncate font-medium">
                {threads[0]!.projectTitle}
              </span>
              <span className="tabular-nums">{threads.length}</span>
            </Summary>
            <div className="flex flex-col">{rows}</div>
          </Details>
        );
      })}
    </>
  );
}

function LinkedThreadBrowser({
  target,
  inDialog,
  inCompanion = false,
  onOpen,
}: {
  readonly target: LinkedThreadOpenTarget;
  readonly inDialog: boolean;
  readonly inCompanion?: boolean;
  readonly onOpen?: (target: LinkedThreadOpenTarget) => void;
}) {
  const canOpenCompanion = useSyncExternalStore(
    subscribeToLinkedCompanionHost,
    hasLinkedCompanionHost,
    () => false,
  );
  const [creating, setCreating] = useState(false);
  const [filter, setFilter] = useState("");
  const visibility = useAtomValue(threadTagVisibilityAtom);
  const directoryKey = useMachineQueryKey(["linked-environment-names", target.viaEnvironmentId]);
  const directory = useQuery({
    queryKey: directoryKey,
    queryFn: () => listPeerLinkNames(target.viaEnvironmentId),
    enabled: !inCompanion,
    retry: 0,
    gcTime: 0,
  });
  const manifestKey = useMachineQueryKey([
    "peer-threads",
    target.viaEnvironmentId,
    target.environmentId,
  ]);
  const manifest = useQuery({
    queryKey: manifestKey,
    queryFn: ({ signal }) => listPeerThreads(target.environmentId, signal, target.viaEnvironmentId),
    refetchInterval: 12_000,
    retry: 0,
    gcTime: 0,
  });
  const manifestDenied = manifest.error instanceof PeerThreadAccessError;
  const previouslyListed = useRef(new Set<ThreadId>());
  const listed = manifest.data?.threads;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- remembers which threads a verified manifest listed
  useEffect(() => {
    if (!manifest.isSuccess || !listed) return;
    for (const thread of listed) previouslyListed.current.add(thread.threadId);
  }, [listed, manifest.isSuccess]);
  const selectedRow = listed?.find((thread) => thread.threadId === target.threadId);
  const missingThread =
    target.threadId !== undefined &&
    manifest.isSuccess &&
    selectedRow === undefined &&
    previouslyListed.current.has(target.threadId);
  const hiddenThread =
    target.threadId !== undefined &&
    (selectedRow?.isTagHidden === true ||
      !visibility.allowsLinkedRow(target.threadId, target.environmentId));
  const visibleRows = (manifestDenied ? undefined : listed)?.filter(
    (thread) =>
      thread.isSubagent !== true &&
      thread.isSideChat !== true &&
      thread.isTagHidden !== true &&
      visibility.allowsLinkedRow(thread.threadId, target.environmentId),
  );
  const { operation, onAct } = useThreadOperation(
    manifestKey,
    (action) => actOnPeerThread(target.environmentId, action, target.viaEnvironmentId),
    (threadId) => {
      setCreating(false);
      onOpen?.({ ...target, threadId });
    },
  );

  function select(threadId: ThreadId) {
    operation.reset();
    setCreating(false);
    onOpen?.({ ...target, threadId });
  }

  if (inCompanion && target.threadId) {
    const error = manifestDenied ? manifest.error : operation.error;
    if (error instanceof PeerThreadAccessError || missingThread) {
      return (
        <p role="alert" className="dlg-state-line p-4 text-destructive-foreground">
          {error instanceof PeerThreadAccessError
            ? failureText(error)
            : "This link does not have access to that thread."}
        </p>
      );
    }
    if (hiddenThread) {
      return <p className="dlg-state-line p-4">This thread is hidden by tag preferences.</p>;
    }
    return (
      <LinkedThreadView
        target={{ ...target, threadId: target.threadId }}
        pendingAction={operation.isPending}
        actionError={operation.error}
        canOperate={manifest.data?.canOperate === true && !manifest.error}
        onAct={onAct}
      />
    );
  }

  const links = directory.data?.filter((link) => machineAllowed(link.environmentId));
  const currentPeerLabel = links?.find(
    (link) => link.environmentId === target.environmentId,
  )?.label;
  const Head = inDialog ? DialogHeader : "header";
  const Panel = inDialog ? DialogPanel : "div";
  const primaryEnvironmentId = getPrimaryEnvironmentId();
  const viaEnvironmentId = target.viaEnvironmentId ?? primaryEnvironmentId;
  const companionSource = isPrimaryEnvironment(target.viaEnvironmentId)
    ? primaryEnvironmentId
      ? EnvironmentId.make(primaryEnvironmentId)
      : undefined
    : target.viaEnvironmentId;
  const fullViewThread =
    inDialog && !creating && !manifestDenied && !missingThread && !hiddenThread
      ? target.threadId
      : undefined;
  return (
    <>
      <Head className={inDialog ? undefined : "shrink-0 border-b border-border px-4 py-3"}>
        {inDialog ? (
          <>
            <DialogTitle>Linked threads</DialogTitle>
            <DialogDescription>
              <span className="sr-only">{currentPeerLabel ?? "Linked environment"}</span>
            </DialogDescription>
          </>
        ) : (
          <h1 className="text-sm font-semibold">Linked conversation</h1>
        )}
        {inDialog && (links?.length ?? 0) > 1 ? (
          <Select
            value={target.environmentId}
            disabled={operation.isPending}
            onValueChange={(environmentId: EnvironmentId | null) => {
              if (environmentId && machineAllowed(environmentId))
                onOpen?.({ environmentId, viaEnvironmentId: target.viaEnvironmentId });
            }}
          >
            <SelectTrigger aria-label="Linked environment" size="sm">
              {currentPeerLabel ?? "Linked environment"}
            </SelectTrigger>
            <SelectPopup>
              {links?.map((link) => (
                <SelectItem key={link.environmentId} value={link.environmentId}>
                  {link.label}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        ) : (
          <p className="dlg-state-line">{currentPeerLabel ?? "Linked environment"}</p>
        )}
        {fullViewThread && viaEnvironmentId && (
          <Link
            className="w-fit rounded-sm text-xs font-medium text-primary hover:underline focus-visible:outline-2 focus-visible:outline-ring"
            to="/linked/$viaEnvironmentId/$linkedEnvironmentId/$linkedThreadId"
            params={{
              viaEnvironmentId,
              linkedEnvironmentId: target.environmentId,
              linkedThreadId: fullViewThread,
            }}
            onClick={(event) => {
              if (!event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) {
                openLinkedThread(null);
              }
            }}
          >
            Open linked conversation in workspace
          </Link>
        )}
        {canOpenCompanion && fullViewThread && companionSource && (
          <Button
            size="xs"
            variant="outline"
            className="w-fit"
            onClick={() => {
              if (!canViewLinkedTarget(target)) return;
              if (
                openLinkedThreadInCompanion({
                  viaEnvironmentId: companionSource,
                  environmentId: target.environmentId,
                  threadId: fullViewThread,
                })
              )
                openLinkedThread(null);
            }}
          >
            Open in side panel
          </Button>
        )}
      </Head>
      <Panel className="flex min-h-0 flex-1 flex-col overflow-hidden p-0 sm:flex-row">
        <aside
          aria-label="Linked thread list"
          className="flex min-h-0 shrink-0 flex-col border-b border-border/50 sm:w-64 sm:border-b-0 sm:border-r"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
            <h3 className="dlg-label">Threads</h3>
            {!manifest.error && manifest.data?.canOperate && manifest.data.projects.length > 0 && (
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
          {visibleRows && (visibleRows.length > 5 || filter) ? (
            <div className="px-3 pb-2">
              <Input
                aria-label="Filter linked threads"
                placeholder="Filter by project or thread"
                value={filter}
                onChange={(event) => setFilter(event.currentTarget.value)}
              />
            </div>
          ) : null}
          <div className="flex max-h-40 flex-col overflow-y-auto px-2 pb-2 sm:max-h-none">
            {manifest.isPending && (
              <p className="dlg-state-line px-2" role="status">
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
              <div className="dlg-state border-t-0 px-2">
                <p className="dlg-state-title">No threads available</p>
                <p className="dlg-state-line">Threads shared by this environment appear here.</p>
              </div>
            )}
            {visibleRows && (
              <SharedThreadRows
                visibleRows={labelSharedProjects(visibleRows)}
                filter={filter}
                selectedId={creating ? undefined : target.threadId}
                select={select}
                busy={operation.isPending}
              />
            )}
          </div>
        </aside>
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          {!creating && target.threadId && !manifestDenied && !missingThread && !hiddenThread && (
            <LinkedThreadHandoff
              key={`handoff:${target.threadId}`}
              target={{ ...target, threadId: target.threadId }}
              inDialog={inDialog}
            />
          )}
          {manifestDenied || missingThread ? (
            <p role="alert" className="dlg-state-line p-5 text-destructive-foreground">
              {manifestDenied
                ? failureText(manifest.error)
                : "This link does not have access to that thread."}
            </p>
          ) : hiddenThread && !creating ? (
            <p className="dlg-state-line p-5">This thread is hidden by tag preferences.</p>
          ) : creating && manifest.data ? (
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
            <p className="dlg-state-line p-5">Select a thread.</p>
          )}
        </div>
      </Panel>
    </>
  );
}

function useLinkedEnvironmentUnlinked(target: ThreadTarget) {
  const [explicitlyUnlinked, setExplicitlyUnlinked] = useState(false);
  useEffect(
    () =>
      subscribeToPeerEnvironmentUnlinks((id) => {
        if (id === target.environmentId && isPrimaryEnvironment(target.viaEnvironmentId)) {
          setExplicitlyUnlinked(true);
        }
      }),
    [target.environmentId, target.viaEnvironmentId],
  );
  return explicitlyUnlinked;
}

function UnlinkedConversationNotice() {
  return (
    <p role="alert" className="dlg-state-line p-5 text-destructive-foreground">
      This linked environment was unlinked.
    </p>
  );
}

function ProfileUnavailableNotice() {
  return (
    <p role="status" className="dlg-state-line p-5">
      This machine is unavailable in the current profile.
    </p>
  );
}

export function LinkedCompanionThread({ target }: { readonly target: LinkedCompanionTarget }) {
  const unlinked = useLinkedEnvironmentUnlinked(target);
  const browserKey = useLinkedBrowserKey(target);
  if (browserKey === null) return <ProfileUnavailableNotice />;
  return (
    <section aria-label="Linked conversation" className="flex h-full min-h-0 flex-col">
      <div className="border-b border-border px-3 py-2">
        <Link
          className="rounded-sm text-xs font-medium text-primary hover:underline focus-visible:outline-2 focus-visible:outline-ring"
          to="/linked/$viaEnvironmentId/$linkedEnvironmentId/$linkedThreadId"
          params={{
            viaEnvironmentId: target.viaEnvironmentId,
            linkedEnvironmentId: target.environmentId,
            linkedThreadId: target.threadId,
          }}
        >
          Open linked conversation in workspace
        </Link>
      </div>
      {unlinked ? (
        <UnlinkedConversationNotice />
      ) : (
        <LinkedThreadBrowser key={browserKey} target={target} inDialog={false} inCompanion />
      )}
    </section>
  );
}

export function LinkedConversationPage({ target }: { readonly target: ThreadTarget }) {
  const navigate = useNavigate();
  const router = useRouter();
  const heading = useRef<HTMLElement | null>(null);
  const explicitlyUnlinked = useLinkedEnvironmentUnlinked(target);
  const browserKey = useLinkedBrowserKey(target);
  useEffect(() => {
    heading.current?.focus();
  }, []);
  return (
    <section
      ref={heading}
      tabIndex={-1}
      aria-label="Linked conversation"
      className="flex h-full min-h-0 flex-col"
    >
      <div className="border-b border-border px-3 py-2">
        <Button
          size="xs"
          variant="ghost"
          onClick={() => {
            if (router.history.canGoBack()) router.history.back();
            else void navigate({ to: "/" });
          }}
        >
          Back
        </Button>
      </div>
      {browserKey === null ? (
        <ProfileUnavailableNotice />
      ) : explicitlyUnlinked ? (
        <UnlinkedConversationNotice />
      ) : (
        <LinkedThreadBrowser
          key={browserKey}
          target={target}
          inDialog={false}
          onOpen={(next) => {
            if (!next.threadId || !next.viaEnvironmentId || !canViewLinkedTarget(next)) return;
            void navigate({
              to: "/linked/$viaEnvironmentId/$linkedEnvironmentId/$linkedThreadId",
              params: {
                viaEnvironmentId: next.viaEnvironmentId,
                linkedEnvironmentId: next.environmentId,
                linkedThreadId: next.threadId,
              },
            });
          }}
        />
      )}
    </section>
  );
}

export function LinkedThreadsHost() {
  const target = useSyncExternalStore(
    subscribeToLinkedThreadOpens,
    readLinkedThreadTarget,
    () => null,
  );
  const browserKey = useLinkedBrowserKey(target);
  return (
    <Dialog
      open={browserKey !== null}
      onOpenChange={(open) => {
        if (!open) openLinkedThread(null);
      }}
    >
      <DialogContent className="h-[min(720px,85dvh)] max-w-4xl" bottomStickOnMobile={false}>
        {target && browserKey !== null && (
          <LinkedThreadBrowser
            key={browserKey}
            target={target}
            inDialog
            onOpen={openLinkedThread}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}
