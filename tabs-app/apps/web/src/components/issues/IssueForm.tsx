import type { EnvironmentId, IssueScopeRef, NativeApi } from "@tabs/contracts";
import { useId, useState } from "react";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Textarea } from "../ui/textarea";
import { IssueCandidatePicker } from "./IssueCandidatePicker";
import { splitIssueNames } from "./issueLogic";

export interface IssueFields {
  title: string;
  body: string;
  labels: readonly string[];
  assignees: readonly string[];
}

export function IssueForm({
  api,
  environmentId,
  scope,
  initial,
  submitLabel,
  pending,
  onSave,
  onCancel,
}: {
  api: NativeApi["issues"];
  environmentId: EnvironmentId;
  scope: IssueScopeRef;
  initial?: IssueFields;
  submitLabel: string;
  pending: boolean;
  onSave: (fields: IssueFields) => void;
  onCancel: () => void;
}) {
  const id = useId();
  const [title, setTitle] = useState(initial?.title ?? "");
  const [body, setBody] = useState(initial?.body ?? "");
  const [labels, setLabels] = useState(() => ({
    input: initial?.labels.join(", ") ?? "",
    values: initial?.labels ?? [],
  }));
  const [assignees, setAssignees] = useState(() => ({
    input: initial?.assignees.join(", ") ?? "",
    values: initial?.assignees ?? [],
  }));

  return (
    <form
      className="grid gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (title.trim() && !pending) {
          onSave({
            title: title.trim(),
            body,
            labels: labels.values,
            assignees: assignees.values,
          });
        }
      }}
    >
      <label htmlFor={`${id}-title`} className="grid gap-1.5 text-sm">
        Title
        <Input
          id={`${id}-title`}
          autoFocus
          value={title}
          maxLength={1024}
          onChange={(event) => setTitle(event.target.value)}
          required
        />
      </label>
      <label htmlFor={`${id}-description`} className="grid gap-1.5 text-sm">
        Description
        <Textarea
          id={`${id}-description`}
          value={body}
          maxLength={65536}
          onChange={(event) => setBody(event.target.value)}
        />
      </label>
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="grid gap-1.5 text-sm">
          <label htmlFor={`${id}-labels`}>Labels</label>
          <div className="flex items-center gap-2">
            <Input
              id={`${id}-labels`}
              className="min-w-0"
              value={labels.input}
              placeholder="Comma-separated names"
              onChange={(event) => {
                const input = event.target.value;
                setLabels({
                  input,
                  values:
                    initial && input === initial.labels.join(", ")
                      ? initial.labels
                      : splitIssueNames(input),
                });
              }}
            />
            <IssueCandidatePicker
              api={api}
              environmentId={environmentId}
              scope={scope}
              kind="labels"
              label="Choose labels"
              value={labels.values}
              mode="write"
              disabled={pending}
              onChange={(values, displayNames) =>
                setLabels({ input: displayNames.join(", "), values })
              }
            />
          </div>
        </div>
        <div className="grid gap-1.5 text-sm">
          <label htmlFor={`${id}-assignees`}>Assignees</label>
          <div className="flex items-center gap-2">
            <Input
              id={`${id}-assignees`}
              className="min-w-0"
              value={assignees.input}
              placeholder={
                scope.tracker === "linear" || scope.tracker === "azure-devops"
                  ? "One name or email"
                  : "Comma-separated names"
              }
              onChange={(event) => {
                const input = event.target.value;
                setAssignees({
                  input,
                  values:
                    initial && input === initial.assignees.join(", ")
                      ? initial.assignees
                      : splitIssueNames(input),
                });
              }}
            />
            <IssueCandidatePicker
              api={api}
              environmentId={environmentId}
              scope={scope}
              kind="assignees"
              label="Choose assignees"
              value={assignees.values}
              mode="write"
              single={scope.tracker === "linear" || scope.tracker === "azure-devops"}
              disabled={pending}
              onChange={(values, displayNames) =>
                setAssignees({ input: displayNames.join(", "), values })
              }
            />
          </div>
        </div>
      </div>
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" onClick={onCancel} disabled={pending}>
          Cancel
        </Button>
        <Button type="submit" disabled={pending || !title.trim()}>
          {submitLabel}
        </Button>
      </div>
    </form>
  );
}
