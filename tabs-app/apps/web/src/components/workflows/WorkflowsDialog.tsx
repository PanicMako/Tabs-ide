import {
  applyWorkflowRunsUpdate,
  workflowQuestionKey,
  type EnvironmentApi,
  EnvironmentId,
  type NativeApi,
  type ManagedPolicySummary,
  type ThreadId,
  type WorkflowDefinitionFiles,
  type WorkflowQuestion,
  type WorkflowRunDetail,
  type WorkflowRunsSnapshot,
} from "@tabs/contracts";
import { useNavigate } from "@tanstack/react-router";
import * as Schema from "effect/Schema";
import { useEffect, useState, type FormEvent } from "react";
import { Button } from "~/components/ui/button";
import { ManagedPolicyNotice } from "~/components/settings/ManagedPolicyNotice";
import { policyForLockedSetting } from "~/state/managedPolicy";
import { Dialog, DialogHeader, DialogPopup, DialogTitle } from "~/components/ui/dialog";
import { Input } from "~/components/ui/input";
import { useConfirm } from "~/hooks/useConfirm";
import { environmentApi, getPrimaryEnvironmentId } from "~/connection/environmentApiRegistry";
import { openLinkedThread } from "~/connection/peerLinks";
import { cn, randomUUID } from "~/lib/utils";
import { useWorkflowsStore } from "./workflowsStore";

const questionSchema = Schema.Struct({
  title: Schema.String,
  choices: Schema.Array(
    Schema.Union([
      Schema.String,
      Schema.Struct({
        value: Schema.String,
        description: Schema.optional(Schema.String),
        requireReason: Schema.optional(Schema.Boolean),
      }),
    ]),
  ),
  links: Schema.optional(Schema.Array(Schema.Struct({ label: Schema.String, url: Schema.String }))),
});

const readQuestion = Schema.decodeUnknownOption(questionSchema);
const readJson = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Json));
const editorClasses =
  "min-h-24 w-full rounded-[var(--radius-control)] border border-border bg-background p-2 font-mono text-sm focus-visible:outline-2 focus-visible:outline-ring";

type WorkflowsApi = EnvironmentApi["workflows"];
type RunAction = (action: () => Promise<unknown>) => void;

function safeWebUrl(value: string): string | undefined {
  if (!URL.canParse(value)) return undefined;
  const url = new URL(value);
  return url.protocol === "https:" || url.protocol === "http:" ? url.href : undefined;
}

function prettyError(error: unknown): string {
  if (
    typeof error === "object" &&
    error !== null &&
    "message" in error &&
    typeof error.message === "string"
  ) {
    return error.message;
  }
  return String(error);
}

function QuestionAnswer(props: {
  question: WorkflowQuestion;
  api: WorkflowsApi;
  busy: boolean;
  act: RunAction;
}) {
  const [choice, setChoice] = useState("");
  const [reason, setReason] = useState("");
  const decoded = readQuestion(props.question.request);
  if (decoded._tag === "None") return null;
  const request = decoded.value;
  const choices = request.choices.map((entry) =>
    typeof entry === "string"
      ? { value: entry, description: undefined, requireReason: false }
      : entry,
  );
  const selected = choices.find((entry) => entry.value === choice);
  return (
    <form
      className="space-y-2 border-t border-border py-3"
      onSubmit={(event) => {
        event.preventDefault();
        props.act(() =>
          props.api.answer({
            runId: props.question.runId,
            name: props.question.name,
            choice,
            ...(reason.trim() ? { reason: reason.trim() } : {}),
          }),
        );
      }}
    >
      <p className="font-medium">{request.title}</p>
      <div className="flex flex-wrap gap-2">
        {request.links?.map(({ label, url }) => {
          const href = safeWebUrl(url);
          return href ? (
            <a key={url} className="underline" href={href} target="_blank" rel="noreferrer">
              {label}
            </a>
          ) : null;
        })}
      </div>
      <fieldset className="space-y-1" disabled={props.busy}>
        <legend className="sr-only">Answer options</legend>
        {choices.map((entry) => (
          <label key={entry.value} className="flex items-baseline gap-2">
            <input
              type="radio"
              name={workflowQuestionKey(props.question)}
              checked={choice === entry.value}
              onChange={() => setChoice(entry.value)}
            />
            <span>
              {entry.value}
              {entry.description ? (
                <span className="block text-muted-foreground">{entry.description}</span>
              ) : null}
            </span>
          </label>
        ))}
      </fieldset>
      {selected ? (
        <label className="block">
          {selected.requireReason ? "Reason" : "Reason (optional)"}
          <Input
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            required={selected.requireReason}
          />
        </label>
      ) : null}
      <Button
        size="sm"
        type="submit"
        disabled={props.busy || !selected || (selected.requireReason && !reason.trim())}
      >
        Send answer
      </Button>
    </form>
  );
}

const initialDefinition = `const { workflow, step, ask, stop } = T3;

export default workflow("example", { version: 1, payload: Schema.Json },
  Effect.fn(function* (input) {
    const result = yield* step("prepare", { returns: Schema.Json }, Effect.succeed(input));
    const answer = yield* ask("review", { title: "Continue?", choices: ["Continue", "Stop"] });
    if (Option.isNone(answer) || answer.value.choice !== "Continue") {
      return yield* stop("Stopped after review");
    }
    return result;
  }),
);
`;

function Definitions(props: {
  api: WorkflowsApi;
  revision: number | undefined;
  busy: boolean;
  act: RunAction;
}) {
  const [files, setFiles] = useState<WorkflowDefinitionFiles>();
  const [draft, setDraft] = useState<{ name: string; source: string; existing: boolean }>();
  const [problems, setProblems] = useState<ReadonlyArray<{ message: string }>>([]);
  const { confirm, confirmDialog } = useConfirm();
  const [loadError, setLoadError] = useState<string>();
  useEffect(() => {
    let active = true;
    void props.api.getDefinitions().then(
      (value) => {
        if (active) {
          setLoadError(undefined);
          setFiles(value);
        }
      },
      (error: unknown) => {
        if (active) setLoadError(prettyError(error));
      },
    );
    return () => {
      active = false;
    };
  }, [props.api, props.revision]);
  return (
    <section aria-label="Definition files" className="space-y-3">
      {loadError ? <p role="alert">{loadError}</p> : null}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="min-w-0 break-all text-xs text-muted-foreground">{files?.directory}</p>
        <Button
          size="sm"
          variant="outline"
          disabled={props.busy || !files || files.single}
          onClick={() => {
            setProblems([]);
            setDraft({ name: "", source: initialDefinition, existing: false });
          }}
        >
          New definition
        </Button>
      </div>
      <ul className="divide-y divide-border">
        {files?.files.map((file) => (
          <li key={file.name} className="py-2">
            <Button
              size="sm"
              variant="ghost"
              aria-pressed={draft?.name === file.name}
              onClick={() => {
                setProblems(file.problems);
                setDraft({ name: file.name, source: file.source, existing: true });
              }}
            >
              {file.name}
            </Button>
            <span className="text-xs text-muted-foreground">{file.workflows.join(", ")}</span>
          </li>
        ))}
      </ul>
      {files?.problems.map(({ message }) => (
        <p key={message} role="status">
          {message}
        </p>
      ))}
      {draft ? (
        <form
          className="space-y-2"
          onSubmit={(event) => {
            event.preventDefault();
            props.act(async () => {
              const result = await props.api.saveDefinition({
                name: draft.name,
                source: draft.source,
              });
              setProblems(result.problems);
              if (result.changed) setDraft({ ...draft, existing: true });
            });
          }}
        >
          <label className="block">
            File name
            <Input
              value={draft.name}
              onChange={(event) => setDraft({ ...draft, name: event.target.value })}
              readOnly={draft.existing}
              required
            />
          </label>
          <label className="block">
            TypeScript
            <textarea
              className={cn(editorClasses, "min-h-56")}
              value={draft.source}
              spellCheck={false}
              onChange={(event) => setDraft({ ...draft, source: event.target.value })}
              required
            />
          </label>
          {problems.map(({ message }) => (
            <p className="break-words text-sm text-destructive" key={message} role="alert">
              {message}
            </p>
          ))}
          <div className="flex flex-wrap gap-2">
            <Button type="submit" size="sm" disabled={props.busy || !draft.name.trim()}>
              Save definition
            </Button>
            {draft.existing && !files?.single ? (
              <Button
                size="sm"
                variant="destructive-outline"
                disabled={props.busy}
                onClick={() => {
                  props.act(async () => {
                    if (!(await confirm(`Delete ${draft.name}?`))) return;
                    const result = await props.api.deleteDefinition({ name: draft.name });
                    setProblems(result.problems);
                    if (result.changed) setDraft(undefined);
                  });
                }}
              >
                Delete definition
              </Button>
            ) : null}
          </div>
        </form>
      ) : null}
      {confirmDialog}
    </section>
  );
}

function WorkflowContent({
  api,
  environmentId,
  onDisable,
  policy,
}: {
  api: WorkflowsApi;
  environmentId: string | null;
  onDisable: () => Promise<void>;
  policy: ManagedPolicySummary | undefined;
}) {
  const navigate = useNavigate();
  const { confirm, confirmDialog } = useConfirm();
  const [snapshot, setSnapshot] = useState<WorkflowRunsSnapshot>();
  const [selectedId, setSelectedId] = useState<string>();
  const [detail, setDetail] = useState<WorkflowRunDetail>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [tab, setTab] = useState<"runs" | "definitions">("runs");
  const [filter, setFilter] = useState<"all" | "active" | "needs-you">("all");
  const [showSkipped, setShowSkipped] = useState(false);
  const [startOpen, setStartOpen] = useState(false);
  const [name, setName] = useState("");
  const [payload, setPayload] = useState("null");
  const [key, setKey] = useState("");
  const [hooks, setHooks] = useState<Awaited<ReturnType<WorkflowsApi["hooks"]>>>();
  useEffect(
    () =>
      api.subscribe(
        (update) => setSnapshot((previous) => applyWorkflowRunsUpdate(previous, update)),
        (cause) => setError(prettyError(cause)),
      ),
    [api],
  );

  const selectedRevision = snapshot?.runs.find((run) => run.runId === selectedId)?.updatedAt;
  useEffect(() => {
    if (!selectedId) return;
    let active = true;
    void api.get({ runId: selectedId }).then(
      (run) => {
        if (active) setDetail(run);
      },
      (cause: unknown) => {
        if (active) setError(prettyError(cause));
      },
    );
    return () => {
      active = false;
    };
  }, [api, selectedId, selectedRevision, snapshot?.questions]);

  const select = (runId: string) => {
    if (runId === selectedId) return;
    setDetail(undefined);
    setSelectedId(runId);
  };
  const act: RunAction = (action) => {
    setBusy(true);
    setError(undefined);
    void Promise.resolve()
      .then(action)
      .catch((cause: unknown) => setError(prettyError(cause)))
      .finally(() => setBusy(false));
  };
  const start = (event: FormEvent) => {
    event.preventDefault();
    act(async () => {
      const workflow =
        snapshot?.workflows.find((entry) => entry.name === name)?.name ??
        snapshot?.workflows[0]?.name;
      if (workflow === undefined) return;
      const input = readJson(payload);
      const { runId } = await api.start({ workflow, input, idempotencyKey: key.trim() });
      setStartOpen(false);
      select(runId);
    });
  };

  const questions = snapshot?.questions ?? [];
  const questionRuns = new Set(questions.map((question) => question.runId));
  const runs = (snapshot?.runs ?? []).filter((run) => {
    if (!showSkipped && run.status === "skipped") return false;
    if (filter === "active") return run.endedAt === null;
    if (filter === "needs-you") return run.status === "paused" || questionRuns.has(run.runId);
    return true;
  });
  const currentDetail = detail?.run.runId === selectedId ? detail : undefined;
  return (
    <div className="min-h-0 overflow-auto px-5 pb-5 text-sm">
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          variant={tab === "runs" ? "secondary" : "ghost"}
          aria-pressed={tab === "runs"}
          onClick={() => setTab("runs")}
        >
          Runs
        </Button>
        <Button
          size="sm"
          variant={tab === "definitions" ? "secondary" : "ghost"}
          aria-pressed={tab === "definitions"}
          onClick={() => setTab("definitions")}
        >
          Definitions
        </Button>
        <div className="grow" />
        {policy ? <ManagedPolicyNotice policy={policy} /> : null}
        <Button
          size="sm"
          variant="ghost"
          disabled={busy || Boolean(policy)}
          onClick={() =>
            act(async () => {
              if (
                await confirm(
                  "Disable workflows for this environment? Unfinished runs will pause until workflows are enabled again.",
                )
              )
                await onDisable();
            })
          }
        >
          Disable workflows
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={busy}
          aria-expanded={hooks !== undefined}
          onClick={() => {
            if (hooks !== undefined) setHooks(undefined);
            else act(async () => setHooks(await api.hooks()));
          }}
        >
          Webhooks
        </Button>
        <Button
          size="sm"
          disabled={busy || !snapshot?.workflows.length}
          aria-expanded={startOpen}
          onClick={() => {
            setTab("runs");
            if (!startOpen) setKey(randomUUID());
            setStartOpen(!startOpen);
          }}
        >
          Start workflow
        </Button>
      </div>
      {error ? (
        <p className="mb-3 break-words text-destructive" role="alert">
          {error}
        </p>
      ) : null}
      {snapshot?.definition?.problem ? (
        <p className="mb-3 space-y-1 text-destructive" role="alert">
          {snapshot.definition.problem}
        </p>
      ) : null}
      {hooks ? (
        <section className="mb-3 border-y border-border py-3" aria-label="Workflow webhooks">
          {hooks.length === 0 ? (
            <p>No workflow webhooks are registered.</p>
          ) : (
            <ul className="space-y-2">
              {hooks.map((hook) => (
                <li key={hook.path}>
                  <p>
                    {hook.workflow} · {hook.name}
                  </p>
                  <code className="break-all">{hook.path}</code>
                </li>
              ))}
            </ul>
          )}
        </section>
      ) : null}
      {tab === "definitions" ? (
        <Definitions api={api} revision={snapshot?.definition?.revision} busy={busy} act={act} />
      ) : (
        <>
          {startOpen ? (
            <form className="mb-3 space-y-2 border-y border-border py-3" onSubmit={start}>
              <label className="block">
                Workflow
                <select
                  className="ml-2 rounded-[var(--radius-control)] border border-border bg-background p-1"
                  value={name || snapshot?.workflows[0]?.name || ""}
                  onChange={(event) => setName(event.target.value)}
                >
                  {snapshot?.workflows.map((workflow) => (
                    <option key={workflow.name} value={workflow.name}>
                      {workflow.name} (v{workflow.version})
                    </option>
                  ))}
                </select>
              </label>
              <label className="block">
                Run key
                <Input value={key} onChange={(event) => setKey(event.target.value)} required />
              </label>
              <label className="block">
                Input (JSON)
                <textarea
                  className={editorClasses}
                  value={payload}
                  onChange={(event) => setPayload(event.target.value)}
                  spellCheck={false}
                  required
                />
              </label>
              <Button size="sm" type="submit" disabled={busy || !key.trim()}>
                Start
              </Button>
            </form>
          ) : null}
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-2">
            <div className="flex gap-1" role="group" aria-label="Filter runs">
              {(
                [
                  { id: "all", label: "All runs" },
                  { id: "active", label: "Running" },
                  { id: "needs-you", label: "Needs you" },
                ] as const
              ).map(({ id, label }) => (
                <Button
                  key={id}
                  size="sm"
                  variant={filter === id ? "secondary" : "ghost"}
                  aria-pressed={filter === id}
                  onClick={() => setFilter(id)}
                >
                  {label}
                </Button>
              ))}
            </div>
            <label className="flex items-center gap-1.5 text-muted-foreground">
              <input
                type="checkbox"
                checked={showSkipped}
                onChange={(event) => setShowSkipped(event.target.checked)}
              />
              Show skipped
            </label>
          </div>
          <div className="grid min-h-64 gap-4 sm:grid-cols-[minmax(12rem,1fr)_minmax(0,2fr)]">
            <section aria-label="Workflow runs">
              {!snapshot ? (
                <p className="py-3 text-muted-foreground" role="status">
                  Loading runs…
                </p>
              ) : null}
              {snapshot && runs.length === 0 ? (
                <p className="py-3 text-muted-foreground">No runs to show.</p>
              ) : null}
              <ul className="divide-y divide-border">
                {runs.map((run) => (
                  <li key={run.runId}>
                    <button
                      type="button"
                      aria-pressed={selectedId === run.runId}
                      onClick={() => select(run.runId)}
                      className="block w-full px-2 py-2.5 text-left hover:bg-muted/50 aria-pressed:bg-muted focus-visible:outline-2 focus-visible:outline-ring"
                    >
                      <span className="block break-words font-medium">{run.title}</span>
                      <span className="text-xs text-muted-foreground">
                        {run.status} · {new Date(run.startedAt).toLocaleString()}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </section>
            <section
              aria-label="Run details"
              className="min-w-0 border-border pt-3 sm:border-l sm:pl-4"
            >
              {selectedId && !currentDetail ? (
                <p className="text-muted-foreground" role="status">
                  Loading run details…
                </p>
              ) : null}
              {!selectedId ? (
                <p className="text-muted-foreground">Select a run to see its steps.</p>
              ) : null}
              {currentDetail ? (
                <>
                  <h3 className="break-words font-semibold">{currentDetail.run.title}</h3>
                  <p className="mb-2 text-muted-foreground">
                    {currentDetail.run.workflow} · v{currentDetail.run.version} ·{" "}
                    {currentDetail.run.status}
                  </p>
                  {currentDetail.run.detail ? (
                    <p className="mb-2 break-words">{currentDetail.run.detail}</p>
                  ) : null}
                  <div className="mb-3 flex flex-wrap gap-2">
                    {currentDetail.run.status === "paused" ? (
                      <Button
                        size="sm"
                        disabled={busy || currentDetail.run.retired}
                        onClick={() => act(() => api.resume({ runId: currentDetail.run.runId }))}
                      >
                        Resume
                      </Button>
                    ) : null}
                    {currentDetail.run.endedAt === null ? (
                      <Button
                        size="sm"
                        variant="destructive-outline"
                        disabled={busy}
                        onClick={() =>
                          act(async () => {
                            if (await confirm(`Cancel ${currentDetail.run.title}?`))
                              await api.cancel({ runId: currentDetail.run.runId });
                          })
                        }
                      >
                        Cancel run
                      </Button>
                    ) : null}
                    {currentDetail.run.parentRunId ? (
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => select(currentDetail.run.parentRunId!)}
                      >
                        Parent run
                      </Button>
                    ) : null}
                  </div>
                  {questions
                    .filter((question) => question.runId === currentDetail.run.runId)
                    .map((question) => (
                      <QuestionAnswer
                        key={workflowQuestionKey(question)}
                        question={question}
                        api={api}
                        act={act}
                        busy={busy}
                      />
                    ))}
                  {currentDetail.references.map((reference) => {
                    const href = reference.url ? safeWebUrl(reference.url) : undefined;
                    return href ? (
                      <a
                        key={reference.key}
                        className="mr-2 underline"
                        href={href}
                        target="_blank"
                        rel="noreferrer"
                      >
                        {reference.title || reference.kind}
                      </a>
                    ) : null;
                  })}
                  <ol className="mt-3 divide-y divide-border border-t border-border">
                    {currentDetail.steps.map((step) => (
                      <li key={step.name} className="space-y-1 py-2">
                        <p className="font-medium">{step.name}</p>
                        <p className="text-xs text-muted-foreground">
                          {step.kind} · {step.status}
                          {step.attempts > 1 ? ` · attempt ${step.attempts}` : ""}
                        </p>
                        {step.detail ? <p className="break-words">{step.detail}</p> : null}
                        {step.said ? (
                          <p className="whitespace-pre-wrap break-words">{step.said}</p>
                        ) : null}
                        {step.result !== null ? (
                          <details>
                            <summary>Result</summary>
                            <pre className="overflow-auto whitespace-pre-wrap break-all text-xs">
                              {JSON.stringify(step.result, null, 2)}
                            </pre>
                          </details>
                        ) : null}
                        {step.threadId ? (
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => {
                              useWorkflowsStore.setState({ open: false });
                              const threadId = step.threadId as ThreadId;
                              const viaEnvironmentId = environmentId ?? getPrimaryEnvironmentId();
                              if (step.environmentId !== null) {
                                openLinkedThread({
                                  environmentId: EnvironmentId.make(step.environmentId),
                                  ...(viaEnvironmentId
                                    ? { viaEnvironmentId: EnvironmentId.make(viaEnvironmentId) }
                                    : {}),
                                  threadId,
                                });
                                return;
                              }
                              const target = environmentId;
                              void navigate(
                                target
                                  ? {
                                      to: "/$environmentId/$threadId",
                                      params: { environmentId: target, threadId },
                                    }
                                  : { to: "/$threadId", params: { threadId } },
                              );
                            }}
                          >
                            Open thread
                          </Button>
                        ) : null}
                      </li>
                    ))}
                  </ol>
                  {currentDetail.run.result !== null ? (
                    <details className="border-t border-border pt-2">
                      <summary>Run result</summary>
                      <pre className="overflow-auto whitespace-pre-wrap break-all text-xs">
                        {JSON.stringify(currentDetail.run.result, null, 2)}
                      </pre>
                    </details>
                  ) : null}
                </>
              ) : null}
            </section>
          </div>
        </>
      )}
      {confirmDialog}
    </div>
  );
}

function EnvironmentWorkflows({ environmentId }: { environmentId: string | null }) {
  const [api, setApi] = useState<NativeApi>();
  const [enabled, setEnabled] = useState(false);
  const [policy, setPolicy] = useState<ManagedPolicySummary>();
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string>();
  useEffect(() => {
    let active = true;
    void environmentApi(environmentId)
      .then(async (connected) => {
        if (!connected.workflows)
          throw new Error("This environment does not support durable workflows.");
        const config = await connected.server.getConfig();
        if (active) {
          setEnabled(config.settings.workflowsEnabled);
          setPolicy(policyForLockedSetting(config.managedPolicy, "workflowsEnabled"));
          setApi(connected);
        }
      })
      .catch((cause: unknown) => {
        if (active) setError(prettyError(cause));
      });
    return () => {
      active = false;
    };
  }, [environmentId]);

  const setEnabledOnServer = async (connected: NativeApi, value: boolean) => {
    const settings = await connected.server.updateSettings({ workflowsEnabled: value });
    setEnabled(settings.workflowsEnabled);
  };

  if (api && enabled) {
    return (
      <WorkflowContent
        api={api.workflows}
        environmentId={environmentId}
        onDisable={() => setEnabledOnServer(api, false)}
        policy={policy}
      />
    );
  }
  return (
    <div className="space-y-3 px-5 pb-5 text-sm">
      {error ? (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      ) : null}
      {!api && !error ? (
        <p role="status" className="text-muted-foreground">
          Connecting to the environment…
        </p>
      ) : null}
      {api ? (
        <>
          <p>Workflows are disabled for this environment.</p>
          <p className="text-muted-foreground">
            Workflow definition files run as code with the server’s permissions.
          </p>
          {policy ? <ManagedPolicyNotice policy={policy} /> : null}
          <Button
            size="sm"
            disabled={working || Boolean(policy)}
            onClick={() => {
              setWorking(true);
              setError(undefined);
              void setEnabledOnServer(api, true)
                .catch((cause: unknown) => setError(prettyError(cause)))
                .finally(() => setWorking(false));
            }}
          >
            Enable workflows
          </Button>
        </>
      ) : null}
    </div>
  );
}

export function WorkflowsDialog() {
  const open = useWorkflowsStore((state) => state.open);
  const environmentId = useWorkflowsStore((state) => state.environmentId);
  return (
    <Dialog open={open} onOpenChange={(next) => useWorkflowsStore.setState({ open: next })}>
      <DialogPopup className="max-w-4xl">
        <DialogHeader>
          <DialogTitle>Workflows</DialogTitle>
        </DialogHeader>
        {open ? (
          <EnvironmentWorkflows key={environmentId ?? "primary"} environmentId={environmentId} />
        ) : null}
      </DialogPopup>
    </Dialog>
  );
}
