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
import {
  CircleCheckIcon,
  CircleDashedIcon,
  CircleIcon,
  CircleSlashIcon,
  CircleXIcon,
  PauseCircleIcon,
} from "lucide-react";
import * as Schema from "effect/Schema";
import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { Button } from "~/components/ui/button";
import { ManagedPolicyNotice } from "~/components/settings/ManagedPolicyNotice";
import { policyForLockedSetting } from "~/state/managedPolicy";
import {
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { Input } from "~/components/ui/input";
import { Checkbox } from "~/components/ui/checkbox";
import { Radio, RadioGroup } from "~/components/ui/radio-group";
import { Details, Summary } from "~/components/ui/disclosure";
import { SimpleSelect } from "~/components/ui/simple-select";
import { useConfirm } from "~/hooks/useConfirm";
import { environmentApi, getPrimaryEnvironmentId } from "~/connection/environmentApiRegistry";
import { openLinkedThread } from "~/connection/peerLinks";
import { cn, randomUUID } from "~/lib/utils";
import { useWorkflowsStore } from "./workflowsStore";
import { formatRelativeLong } from "~/components/issues/issueFormat";
import "./workflows.css";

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
const editorClasses = "wf-editor";

function statusLabel(status: string) {
  const text = status.replaceAll("_", " ").replaceAll("-", " ");
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** Run and step state as a quiet glyph; the status word stays in the text beside it. */
function StatusGlyph({ status }: { status: string }) {
  const key = status.toLowerCase();
  const Icon =
    key === "paused" || key === "waiting"
      ? PauseCircleIcon
      : key === "completed" || key === "succeeded" || key === "done"
        ? CircleCheckIcon
        : key === "failed" || key === "error"
          ? CircleXIcon
          : key === "cancelled" || key === "canceled" || key === "skipped"
            ? CircleSlashIcon
            : key === "pending" || key === "queued"
              ? CircleDashedIcon
              : CircleIcon;
  return <Icon aria-hidden="true" className="wf-glyph" data-status={key} />;
}

function WorkflowEmpty(props: {
  count?: string | undefined;
  title: string;
  line: string;
  children?: ReactNode;
}) {
  return (
    <div className="wf-empty">
      {props.count ? (
        <span className="wf-empty-count" aria-hidden="true">
          {props.count}
        </span>
      ) : null}
      <p className="wf-empty-title">{props.title}</p>
      <p className="wf-empty-line">{props.line}</p>
      {props.children}
    </div>
  );
}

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
      className="wf-question"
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
      <p className="wf-step-name">{request.title}</p>
      <div className="flex flex-wrap gap-2">
        {request.links?.map(({ label, url }) => {
          const href = safeWebUrl(url);
          return href ? (
            <a key={url} className="wf-link" href={href} target="_blank" rel="noreferrer">
              {label}
            </a>
          ) : null;
        })}
      </div>
      <fieldset disabled={props.busy}>
        <legend className="sr-only">Answer options</legend>
        <RadioGroup
          aria-label="Answer options"
          className="gap-1"
          name={workflowQuestionKey(props.question)}
          value={choice}
          onValueChange={(value) => setChoice(String(value))}
        >
          {choices.map((entry) => (
            <label key={entry.value} className="wf-choice">
              <Radio value={entry.value} />
              <span>
                {entry.value}
                {entry.description ? (
                  <span className="wf-run-meta block">{entry.description}</span>
                ) : null}
              </span>
            </label>
          ))}
        </RadioGroup>
      </fieldset>
      {selected ? (
        <label className="wf-field">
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
    <section aria-label="Definition files" className="wf-defs space-y-3">
      {loadError ? (
        <p role="alert" className="wf-detail-text text-destructive-foreground">
          {loadError}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="wf-mono min-w-0 text-muted-foreground">{files?.directory}</p>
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
      {files && files.files.length === 0 ? (
        <WorkflowEmpty
          title="No definitions yet"
          line="A definition is a TypeScript file that describes a workflow. Create one to get started."
        />
      ) : null}
      <ul>
        {files?.files.map((file) => (
          <li key={file.name} className="wf-def-row">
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
            <span className="wf-run-meta">{file.workflows.join(", ")}</span>
          </li>
        ))}
      </ul>
      {files?.problems.map(({ message }) => (
        <p key={message} role="status" className="wf-detail-text">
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
          <label className="wf-field">
            File name
            <Input
              value={draft.name}
              onChange={(event) => setDraft({ ...draft, name: event.target.value })}
              readOnly={draft.existing}
              required
            />
          </label>
          <label className="wf-field">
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
            <p className="wf-detail-text text-destructive-foreground" key={message} role="alert">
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
  const needsYouCount = (snapshot?.runs ?? []).filter(
    (run) => run.status === "paused" || questionRuns.has(run.runId),
  ).length;
  const openThread = (step: { threadId: string | null; environmentId: string | null }) => {
    useWorkflowsStore.setState({ open: false });
    const threadId = step.threadId as ThreadId;
    const viaEnvironmentId = environmentId ?? getPrimaryEnvironmentId();
    if (step.environmentId !== null) {
      openLinkedThread({
        environmentId: EnvironmentId.make(step.environmentId),
        ...(viaEnvironmentId ? { viaEnvironmentId: EnvironmentId.make(viaEnvironmentId) } : {}),
        threadId,
      });
      return;
    }
    const target = environmentId;
    void navigate(
      target
        ? { to: "/$environmentId/$threadId", params: { environmentId: target, threadId } }
        : { to: "/$threadId", params: { threadId } },
    );
  };
  const noWorkflows = snapshot !== undefined && snapshot.workflows.length === 0;
  return (
    <div className="wf-root min-h-0 overflow-auto">
      <div className="wf-bar">
        <div className="wf-tabs">
          <button
            type="button"
            className="wf-tab"
            aria-pressed={tab === "runs"}
            onClick={() => setTab("runs")}
          >
            Runs
          </button>
          <button
            type="button"
            className="wf-tab"
            aria-pressed={tab === "definitions"}
            onClick={() => setTab("definitions")}
          >
            Definitions
          </button>
        </div>
        <div className="wf-spacer" />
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
        <p className="wf-notice" role="alert">
          {error}
        </p>
      ) : null}
      {snapshot?.definition?.problem ? (
        <p className="wf-notice" role="alert">
          {snapshot.definition.problem}
        </p>
      ) : null}
      {hooks ? (
        <section className="wf-hooks" aria-label="Workflow webhooks">
          {hooks.length === 0 ? (
            <p className="wf-empty-line">No workflow webhooks are registered.</p>
          ) : (
            <ul className="space-y-2">
              {hooks.map((hook) => (
                <li key={hook.path}>
                  <p>
                    {hook.workflow} · {hook.name}
                  </p>
                  <code className="wf-mono">{hook.path}</code>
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
            <div className="wf-drawer">
              <form className="wf-form" onSubmit={start}>
                <div className="wf-field">
                  <span>Workflow</span>
                  <SimpleSelect
                    aria-label="Workflow"
                    className="w-full"
                    value={name || snapshot?.workflows[0]?.name || ""}
                    onValueChange={setName}
                    options={(snapshot?.workflows ?? []).map((workflow) => ({
                      value: workflow.name,
                      label: `${workflow.name} (v${workflow.version})`,
                    }))}
                  />
                </div>
                <label className="wf-field">
                  Run key
                  <Input value={key} onChange={(event) => setKey(event.target.value)} required />
                </label>
                <label className="wf-field">
                  Input (JSON)
                  <textarea
                    className={editorClasses}
                    value={payload}
                    onChange={(event) => setPayload(event.target.value)}
                    spellCheck={false}
                    required
                  />
                </label>
                <div>
                  <Button size="sm" type="submit" disabled={busy || !key.trim()}>
                    Start
                  </Button>
                </div>
              </form>
            </div>
          ) : null}
          {noWorkflows ? (
            <WorkflowEmpty
              count="0"
              title="No workflows defined"
              line="Workflows are durable, step-by-step runs that survive restarts and can pause to ask you a question. Add a definition file to create the first one."
            >
              <Button size="sm" variant="outline" onClick={() => setTab("definitions")}>
                Open definitions
              </Button>
            </WorkflowEmpty>
          ) : (
            <div className="wf-split">
              <section aria-label="Workflow runs" className="wf-master">
                <div className="wf-filters" role="group" aria-label="Filter runs">
                  {(
                    [
                      { id: "all", label: "All runs" },
                      { id: "active", label: "Running" },
                      { id: "needs-you", label: "Needs you" },
                    ] as const
                  ).map(({ id, label }) => (
                    <button
                      key={id}
                      type="button"
                      className="wf-filter"
                      aria-pressed={filter === id}
                      onClick={() => setFilter(id)}
                    >
                      {label}
                      {id === "needs-you" && needsYouCount > 0 ? ` ${needsYouCount}` : ""}
                    </button>
                  ))}
                  <label className="wf-skipped">
                    <Checkbox
                      checked={showSkipped}
                      onCheckedChange={(checked) => setShowSkipped(checked === true)}
                    />
                    Show skipped
                  </label>
                </div>
                {!snapshot ? (
                  <p className="wf-empty-line px-6 py-3" role="status">
                    Loading runs…
                  </p>
                ) : null}
                {snapshot && runs.length === 0 ? (
                  <WorkflowEmpty
                    title={filter === "all" ? "No runs yet" : "Nothing here"}
                    line={
                      filter === "all"
                        ? "Start a workflow and its runs will appear here."
                        : filter === "active"
                          ? "No run is in progress."
                          : "No run is waiting on you."
                    }
                  />
                ) : null}
                <ul className="wf-list">
                  {runs.map((run) => (
                    <li key={run.runId}>
                      <button
                        type="button"
                        aria-pressed={selectedId === run.runId}
                        onClick={() => select(run.runId)}
                        className="wf-run focus-visible:outline-2 focus-visible:outline-ring"
                      >
                        <StatusGlyph status={run.status} />
                        <span className="wf-run-text">
                          <span className="wf-run-title">{run.title}</span>
                          <span className="wf-run-meta">
                            {statusLabel(run.status)} ·{" "}
                            {formatRelativeLong(new Date(run.startedAt).toISOString()) ||
                              new Date(run.startedAt).toLocaleString()}
                          </span>
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              </section>
              <section aria-label="Run details" className="wf-detail">
                {selectedId && !currentDetail ? (
                  <p className="wf-empty-line" role="status">
                    Loading run details…
                  </p>
                ) : null}
                {!selectedId ? (
                  <WorkflowEmpty
                    count={snapshot ? String(runs.length) : undefined}
                    title="Select a run to see its steps"
                    line="Each step shows what ran, what it returned and any conversation it opened."
                  />
                ) : null}
                {currentDetail ? (
                  <>
                    <h3 className="wf-detail-title">{currentDetail.run.title}</h3>
                    <p className="wf-detail-meta">
                      {currentDetail.run.workflow} · v{currentDetail.run.version} ·{" "}
                      {statusLabel(currentDetail.run.status)}
                    </p>
                    {currentDetail.run.detail ? (
                      <p className="wf-detail-text">{currentDetail.run.detail}</p>
                    ) : null}
                    <div className="wf-actions">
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
                          className="wf-link mr-3"
                          href={href}
                          target="_blank"
                          rel="noreferrer"
                        >
                          {reference.title || reference.kind}
                        </a>
                      ) : null;
                    })}
                    <h4 className="wf-section-label">Steps</h4>
                    {currentDetail.steps.length === 0 ? (
                      <p className="wf-empty-line">This run has not started any steps yet.</p>
                    ) : (
                      <ol className="wf-steps">
                        {currentDetail.steps.map((step) => (
                          <li key={step.name} className="wf-step">
                            <StatusGlyph status={step.status} />
                            <div className="wf-step-body">
                              <p className="wf-step-name">{step.name}</p>
                              <p className="wf-run-meta">
                                {step.kind} · {statusLabel(step.status)}
                                {step.attempts > 1 ? ` · attempt ${step.attempts}` : ""}
                              </p>
                              {step.detail ? (
                                <p className="wf-detail-text mt-0">{step.detail}</p>
                              ) : null}
                              {step.said ? (
                                <p className="wf-detail-text mt-0 whitespace-pre-wrap">
                                  {step.said}
                                </p>
                              ) : null}
                              {step.result !== null ? (
                                <Details>
                                  <Summary className="wf-run-meta cursor-pointer">Result</Summary>
                                  <pre className="wf-pre mt-2">
                                    {JSON.stringify(step.result, null, 2)}
                                  </pre>
                                </Details>
                              ) : null}
                              {step.threadId ? (
                                <div className="pt-1">
                                  <Button
                                    size="sm"
                                    variant="outline"
                                    onClick={() => openThread(step)}
                                  >
                                    Open thread
                                  </Button>
                                </div>
                              ) : null}
                            </div>
                          </li>
                        ))}
                      </ol>
                    )}
                    {currentDetail.run.result !== null ? (
                      <Details className="mt-4">
                        <Summary className="wf-run-meta cursor-pointer">Run result</Summary>
                        <pre className="wf-pre mt-2">
                          {JSON.stringify(currentDetail.run.result, null, 2)}
                        </pre>
                      </Details>
                    ) : null}
                  </>
                ) : null}
              </section>
            </div>
          )}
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
    <div className="wf-root">
      {error ? (
        <p role="alert" className="wf-notice">
          {error}
        </p>
      ) : null}
      {!api && !error ? (
        <p role="status" className="wf-empty-line px-6 py-4">
          Connecting to the environment…
        </p>
      ) : null}
      {api ? (
        <WorkflowEmpty
          title="Workflows are disabled for this environment."
          line="Workflow definition files run as code with the server’s permissions."
        >
          {policy ? <ManagedPolicyNotice policy={policy} /> : null}
          <Button
            size="sm"
            className="mt-2"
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
        </WorkflowEmpty>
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
          <DialogDescription>
            Durable, step-by-step runs that can pause to ask you.
          </DialogDescription>
        </DialogHeader>
        {open ? (
          <EnvironmentWorkflows key={environmentId ?? "primary"} environmentId={environmentId} />
        ) : null}
      </DialogPopup>
    </Dialog>
  );
}
