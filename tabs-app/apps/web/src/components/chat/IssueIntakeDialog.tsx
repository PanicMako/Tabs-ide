import type { EnvironmentId, ProjectId } from "@tabs/contracts";
import { ArrowRightIcon, FolderIcon } from "lucide-react";
import { useId, useRef, useState, type FormEvent } from "react";
import { useComposerDraftStore } from "../../composerDraftStore";
import { useHandleNewThread } from "../../hooks/useHandleNewThread";
import { composerDraftActions, scopedComposerThreadId } from "../../state/composerDrafts";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Textarea } from "../ui/textarea";
import { issueIntakePrompt } from "./issueIntake";

export interface IssueIntakeProject {
  readonly id: ProjectId;
  readonly environmentId: EnvironmentId;
  readonly name: string;
}

type IssueField = "url" | "title" | "criteria";

export function IssueIntakeDialog({
  project,
  onClose,
}: {
  project: IssueIntakeProject;
  onClose: () => void;
}) {
  const { handleNewThread } = useHandleNewThread();
  const formId = useId();
  const issueLinkRef = useRef<HTMLInputElement>(null);
  const [fieldError, setFieldError] = useState<{ field: IssueField; message: string } | null>(null);
  const [draftError, setDraftError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (creating) return;

    const form = event.currentTarget;
    const values = new FormData(form);
    const url = String(values.get("url") ?? "").trim();
    const title = String(values.get("title") ?? "").trim();
    const criteria = String(values.get("criteria") ?? "").trim();
    const markInvalid = (field: IssueField, message: string) => {
      setFieldError({ field, message });
      const control = form.elements.namedItem(field);
      if (control instanceof HTMLElement) control.focus();
    };

    setDraftError(null);
    if (!url) return markInvalid("url", "Enter the issue’s HTTPS link.");

    let prompt: string;
    try {
      prompt = issueIntakePrompt({ url, title, criteria });
    } catch {
      return markInvalid("url", "Enter a valid HTTPS link without embedded credentials.");
    }
    if (!title) return markInvalid("title", "Enter the issue title.");
    if (!criteria)
      return markInvalid("criteria", "Describe what needs to work when the issue is complete.");

    setFieldError(null);
    setCreating(true);
    try {
      const threadId = await handleNewThread(project.id, { environmentId: project.environmentId });
      if (threadId === null)
        throw new Error("Reconnect to the project’s environment and try again.");
      const key = scopedComposerThreadId(project.environmentId, threadId);
      const current = useComposerDraftStore.getState().draftsByThreadId[key]?.prompt;
      composerDraftActions.setPrompt(key, [current, prompt].filter(Boolean).join("\n\n"));
      composerDraftActions.setInteractionMode(key, "plan");
      onClose();
    } catch (cause) {
      setDraftError(
        cause instanceof Error ? cause.message : "Could not open the draft. Try again.",
      );
    } finally {
      setCreating(false);
    }
  };

  const fieldFeedback = (field: IssueField) =>
    fieldError?.field === field ? (
      <p id={`${formId}-${field}-error`} role="alert" className="text-sm text-destructive">
        {fieldError.message}
      </p>
    ) : null;

  const fieldProps = (field: IssueField, helpId?: string) => {
    const invalid = fieldError?.field === field;
    const errorId = invalid ? `${formId}-${field}-error` : undefined;
    return {
      id: `${formId}-${field}`,
      name: field,
      required: true,
      "aria-invalid": invalid || undefined,
      "aria-describedby": [helpId, errorId].filter(Boolean).join(" ") || undefined,
      onChange: () => {
        if (invalid) setFieldError(null);
        if (draftError) setDraftError(null);
      },
    };
  };

  return (
    <Dialog open onOpenChange={(open) => !open && !creating && onClose()}>
      <DialogPopup
        initialFocus={issueLinkRef}
        bottomStickOnMobile={false}
        className="max-w-lg overflow-hidden"
      >
        <DialogHeader className="shrink-0 gap-1.5 px-6 pt-6 pe-12 sm:px-8 sm:pt-7 sm:pe-14">
          <DialogTitle className="text-xl">Start from an issue</DialogTitle>
          <DialogDescription>
            Create a plan draft you can edit before sending it to an agent.
          </DialogDescription>
        </DialogHeader>
        <DialogPanel className="px-6 pt-4 pb-6 sm:px-8">
          <form id={formId} noValidate onSubmit={(event) => void submit(event)}>
            <fieldset
              className="grid min-w-0 gap-5 [--radius-surface:var(--radius-joined)]"
              disabled={creating}
            >
              <div className="grid gap-1.5">
                <label htmlFor={`${formId}-url`} className="text-sm font-medium">
                  Issue link
                </label>
                <Input
                  {...fieldProps("url")}
                  ref={issueLinkRef}
                  type="url"
                  size="lg"
                  className="h-10 sm:h-10"
                  placeholder="https://…/issues/123"
                />
                {fieldFeedback("url")}
              </div>
              <div className="grid gap-1.5">
                <label htmlFor={`${formId}-title`} className="text-sm font-medium">
                  Issue title
                </label>
                <Input
                  {...fieldProps("title")}
                  size="lg"
                  className="h-10 sm:h-10"
                  maxLength={300}
                  placeholder="e.g. Preserve sign-in"
                />
                {fieldFeedback("title")}
              </div>
              <div className="grid gap-1.5">
                <label htmlFor={`${formId}-criteria`} className="text-sm font-medium">
                  Acceptance criteria
                </label>
                <p id={`${formId}-criteria-help`} className="text-sm text-muted-foreground">
                  List what should work when the issue is complete, one outcome per line.
                </p>
                <Textarea
                  {...fieldProps("criteria", `${formId}-criteria-help`)}
                  size="lg"
                  className="max-h-48"
                  rows={3}
                  maxLength={12000}
                  placeholder="Users stay signed in after an update."
                />
                {fieldFeedback("criteria")}
              </div>
            </fieldset>
            {draftError && (
              <p role="alert" className="mt-4 text-sm text-destructive">
                {draftError}
              </p>
            )}
            <p role="status" className="sr-only">
              {creating ? "Opening plan draft…" : ""}
            </p>
          </form>
        </DialogPanel>
        <DialogFooter className="shrink-0 flex-col gap-3 px-6 py-4 sm:flex-row sm:items-center sm:justify-between sm:px-8">
          <div className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
            <FolderIcon aria-hidden="true" className="size-4 shrink-0" />
            <span className="shrink-0">Draft in</span>
            <span className="min-w-0 truncate font-medium text-foreground" title={project.name}>
              {project.name}
            </span>
          </div>
          <div className="flex shrink-0 flex-wrap items-center justify-end gap-2">
            <Button type="button" variant="ghost" disabled={creating} onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" form={formId} disabled={creating}>
              {creating ? "Opening draft…" : "Open plan draft"}
              {!creating && <ArrowRightIcon aria-hidden="true" />}
            </Button>
          </div>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
