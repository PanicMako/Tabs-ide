import type {
  NativeApi,
  PullRequestRef,
  ReviewWorkflowAction,
  ReviewWorkflowRun,
  ReviewWorkflowStep,
} from "@tabs/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";
import { Check, ListChecks, Plus } from "lucide-react";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Textarea } from "../ui/textarea";

const initialSteps: readonly ReviewWorkflowStep[] = [
  { title: "Review the changes", kind: "work" },
  { title: "Verify the acceptance criteria", kind: "work" },
  { title: "Decide whether to accept the change", kind: "approval" },
];
const statusLabel = {
  scheduled: "Scheduled",
  active: "In progress",
  paused: "Paused",
  completed: "Completed",
  rejected: "Changes requested",
  cancelled: "Cancelled",
};
const actionLabel = {
  "scheduled-start": "Started on schedule",
  "complete-step": "Step completed",
  approve: "Approved",
  reject: "Changes requested",
  pause: "Paused",
  resume: "Resumed",
  cancel: "Cancelled",
};
type Decision = Extract<ReviewWorkflowAction, { _tag: "transition" }>["action"];

export function ReviewWorkflowPanel({
  api,
  reference,
  environmentId,
}: {
  environmentId: string | undefined;
  api: {
    readonly pullRequests: Pick<
      NativeApi["pullRequests"],
      "listReviewWorkflow" | "advanceReviewWorkflow"
    >;
  };
  reference: PullRequestRef;
}) {
  const queryClient = useQueryClient();
  const queryKey = ["review-workflow", environmentId, reference];
  const query = useQuery({
    queryKey,
    queryFn: () => api.pullRequests.listReviewWorkflow(reference),
    refetchInterval: ({ state }) =>
      state.data?.runs.some((run) => run.status === "scheduled") ? 5_000 : false,
  });
  const mutation = useMutation({
    mutationFn: (action: ReviewWorkflowAction) =>
      api.pullRequests.advanceReviewWorkflow({ ...reference, action }),
    onSuccess: (value) => {
      queryClient.setQueryData(queryKey, value);
    },
    onError: () => {
      void query.refetch();
    },
  });
  const [draft, setDraft] = useState(false);
  const setupId = useId();
  const [startsAt, setStartsAt] = useState("");
  const [formError, setFormError] = useState<string | null>(null);
  const [title, setTitle] = useState("Review and verify");
  const [steps, setSteps] = useState(initialSteps);
  const head = query.data?.currentHeadSha;
  return (
    <section
      aria-label="Review workflows"
      className="git-pr-workflows min-w-0 space-y-4 border-t border-border/60 pt-5"
    >
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <h3 className="git-pr-section-heading">Review workflows</h3>
          <p className="text-sm leading-relaxed text-muted-foreground">
            Define review steps and record decisions for this revision.
          </p>
        </div>
        <Button
          size="sm"
          variant="outline"
          disabled={!head || mutation.isPending}
          aria-expanded={draft}
          aria-controls={draft ? setupId : undefined}
          onClick={() => setDraft(!draft)}
        >
          {draft ? null : <Plus aria-hidden="true" />}
          {draft ? "Close setup" : "New workflow"}
        </Button>
      </header>
      {draft && head ? (
        <form
          id={setupId}
          aria-label="Set up a review workflow"
          onSubmit={(event) => {
            event.preventDefault();
            if (mutation.isPending || !title.trim() || steps.some((step) => !step.title.trim()))
              return;
            const startTime = startsAt ? new Date(startsAt) : null;
            if (startTime && !(startTime.getTime() > Date.now())) {
              setFormError("Choose a start time in the future.");
              return;
            }
            setFormError(null);
            mutation.mutate(
              {
                _tag: "start",
                id: crypto.randomUUID(),
                title: title.trim(),
                headSha: head,
                ...(startTime ? { startsAt: startTime.toISOString() } : {}),
                steps: steps.map((step) => ({ ...step, title: step.title.trim() })),
              },
              { onSuccess: () => setDraft(false) },
            );
          }}
          className="git-pr-review-list space-y-4 border border-border/70 bg-card p-4"
        >
          <label className="block space-y-1 text-xs">
            <span>Workflow name</span>
            <Input
              required
              value={title}
              maxLength={120}
              onChange={(event) => setTitle(event.target.value)}
            />
          </label>
          <label className="block space-y-1 text-xs">
            <span>Scheduled start (optional, local time)</span>
            <Input
              type="datetime-local"
              value={startsAt}
              onChange={(event) => {
                setStartsAt(event.target.value);
                setFormError(null);
              }}
            />
          </label>
          {formError ? (
            <p role="alert" className="text-xs text-destructive">
              {formError}
            </p>
          ) : null}
          <fieldset className="min-w-0 space-y-2">
            <legend className="mb-2 text-sm font-medium">Review steps</legend>
            {steps.map((step, index) => (
              <div key={index} className="git-pr-workflow-step">
                <span aria-hidden="true" className="text-xs text-muted-foreground tabular-nums">
                  {index + 1}
                </span>
                <Input
                  className="min-w-32 flex-1"
                  required
                  aria-label={`Step ${index + 1}`}
                  maxLength={120}
                  value={step.title}
                  onChange={(event) => {
                    const value = event.target.value;
                    setSteps((current) =>
                      current.map((entry, position) =>
                        position === index ? { ...entry, title: value } : entry,
                      ),
                    );
                  }}
                />
                <label className="flex items-center gap-1 text-xs">
                  <input
                    type="checkbox"
                    checked={step.kind === "approval"}
                    onChange={(event) => {
                      const kind = event.target.checked ? "approval" : "work";
                      setSteps((current) =>
                        current.map((entry, position) =>
                          position === index ? { ...entry, kind } : entry,
                        ),
                      );
                    }}
                  />
                  Approval
                </label>
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  aria-label={`Remove step ${index + 1}`}
                  disabled={steps.length === 1}
                  onClick={() =>
                    setSteps((current) => current.filter((_entry, position) => position !== index))
                  }
                >
                  Remove
                </Button>
              </div>
            ))}
          </fieldset>
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={steps.length >= 16}
              onClick={() => setSteps((current) => [...current, { title: "", kind: "work" }])}
            >
              Add step
            </Button>
            <Button type="submit" size="sm" disabled={mutation.isPending}>
              {startsAt ? "Schedule" : "Start"} at {head.slice(0, 8)}
            </Button>
          </div>
        </form>
      ) : null}
      {query.error || mutation.error ? (
        <p role="alert" className="text-xs text-destructive">
          {(mutation.error ?? query.error)?.message}
        </p>
      ) : null}
      {query.isPending ? (
        <p role="status" className="git-pr-empty">
          Loading workflows…
        </p>
      ) : null}
      {query.data?.runs.length === 0 && !draft ? (
        <div className="git-pr-empty">
          <ListChecks aria-hidden="true" className="size-5" />
          <p>No workflows started for this pull request.</p>
        </div>
      ) : null}
      {query.data?.runs.map((run, index) => (
        <WorkflowRun
          key={run.id}
          run={run}
          current={head === run.headSha}
          defaultOpen={index === 0}
          pending={mutation.isPending}
          onAction={(action, note) =>
            mutation.mutate({ _tag: "transition", id: run.id, version: run.version, action, note })
          }
        />
      ))}
    </section>
  );
}

function WorkflowRun({
  run,
  current,
  defaultOpen,
  pending,
  onAction,
}: {
  run: ReviewWorkflowRun;
  current: boolean;
  defaultOpen: boolean;
  pending: boolean;
  onAction: (action: Decision, note: string) => void;
}) {
  const [note, setNote] = useState("");
  const step = run.steps[run.nextStep];
  const open = run.status === "active" || run.status === "paused" || run.status === "scheduled";
  const submit = (action: Decision) => onAction(action, note.trim());
  return (
    <details
      className="git-pr-review-list border border-border bg-card p-3 text-xs"
      open={defaultOpen || undefined}
    >
      <summary className="cursor-pointer break-words text-sm">
        <strong>{run.title}</strong>
        <span className="ml-2 text-xs text-muted-foreground">{statusLabel[run.status]}</span>
        <code title={run.headSha} className="ml-2 text-xs text-muted-foreground">
          {run.headSha.slice(0, 8)}
        </code>
        {!current ? <span className="ml-2 text-xs text-warning">Earlier revision</span> : null}
      </summary>
      {run.status === "scheduled" && run.startsAt ? (
        <p className="mt-2 text-muted-foreground">
          Starts {new Date(run.startsAt).toLocaleString()}. Each step still needs a reviewer.
        </p>
      ) : null}
      <ol
        aria-label="Workflow steps"
        className="git-pr-workflow-progress mt-3 divide-y divide-border"
      >
        {run.steps.map((item, position) => {
          const done = position < run.nextStep;
          const active = position === run.nextStep && open;
          return (
            <li key={position} aria-current={active ? "step" : undefined}>
              <span aria-hidden="true" className="text-muted-foreground tabular-nums">
                {done ? <Check className="size-3.5 text-diff-addition" /> : position + 1}
              </span>
              <span>{item.title}</span>
              <span className="text-muted-foreground">
                {done ? "Done" : item.kind === "approval" ? "Approval" : "Work"}
              </span>
            </li>
          );
        })}
      </ol>
      {open && step ? (
        <div className="mt-3 space-y-2">
          <label className="block space-y-1">
            <span>Decision or verification notes</span>
            <Textarea
              value={note}
              maxLength={1000}
              onChange={(event) => setNote(event.target.value)}
            />
          </label>
          <div className="flex flex-wrap gap-2">
            {current && run.status === "active" ? (
              step.kind === "approval" ? (
                <>
                  <Button size="xs" disabled={pending} onClick={() => submit("approve")}>
                    Approve step
                  </Button>
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={pending}
                    onClick={() => submit("reject")}
                  >
                    Request changes
                  </Button>
                </>
              ) : (
                <Button size="xs" disabled={pending} onClick={() => submit("complete-step")}>
                  Complete step
                </Button>
              )
            ) : null}
            {current &&
            (run.status === "paused" || (run.status === "active" && run.activity.length < 30)) ? (
              <Button
                size="xs"
                variant="outline"
                disabled={pending}
                onClick={() => submit(run.status === "paused" ? "resume" : "pause")}
              >
                {run.status === "paused" ? "Resume workflow" : "Pause workflow"}
              </Button>
            ) : null}
            <Button size="xs" variant="ghost" disabled={pending} onClick={() => submit("cancel")}>
              Cancel workflow
            </Button>
          </div>
        </div>
      ) : null}
      {run.activity.length > 0 ? (
        <details className="mt-3">
          <summary className="cursor-pointer">Activity</summary>
          <ul className="mt-2 space-y-1">
            {run.activity.map((item, index) => (
              <li key={index} className="break-words">
                {actionLabel[item.action]} · {run.steps[item.step]?.title} ·{" "}
                {new Date(item.at).toLocaleString()}
                {item.note ? (
                  <p className="whitespace-pre-wrap text-muted-foreground">{item.note}</p>
                ) : null}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </details>
  );
}
