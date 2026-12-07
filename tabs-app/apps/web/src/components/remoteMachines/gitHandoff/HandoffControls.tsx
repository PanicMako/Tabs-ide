import {
  AlertTriangleIcon,
  CheckIcon,
  DownloadIcon,
  ExternalLinkIcon,
  GitPullRequestIcon,
  UploadIcon,
} from "lucide-react";
import { Button } from "../../ui/button";
import { Spinner } from "../../ui/spinner";
import type { HandoffAction, HandoffProblem } from "./handoffModel";
import { stepState } from "./handoffText";
import type { GitHandoff } from "./useGitHandoff";

export function ProblemNote({
  problem,
  onRetry,
}: {
  problem: HandoffProblem;
  onRetry?: (() => void) | undefined;
}) {
  return (
    <div
      role="alert"
      className="mt-2 flex gap-2.5 rounded-[var(--radius-joined,16px)] border bg-secondary px-3 py-2.5 text-xs"
    >
      <AlertTriangleIcon
        className="mt-0.5 size-3.5 shrink-0 text-destructive-foreground"
        aria-hidden="true"
      />
      <div className="min-w-0">
        <div className="font-medium text-foreground">{problem.title}</div>
        <p className="mt-0.5 leading-relaxed text-muted-foreground">{problem.fix}</p>
        {problem.command && (
          <code className="mt-1.5 inline-block max-w-full truncate rounded-md bg-background px-1.5 py-0.5 font-mono text-[11px] text-foreground">
            {problem.command}
          </code>
        )}
        {onRetry && (
          <div className="mt-2">
            <Button size="xs" variant="outline" onClick={onRetry}>
              Try again
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}

/** The real button for one action, in whatever state the real data says it is in. */
export function ActionButton({
  h,
  action,
  size = "xs",
  primary = false,
}: {
  h: GitHandoff;
  action: HandoffAction;
  size?: "xs" | "sm" | "lg";
  primary?: boolean;
}) {
  const state = stepState(h, action);
  const disabled = h.running || h.busy !== null || state === "locked";
  if (state === "busy")
    return (
      <Button size={size} variant="outline" disabled>
        <Spinner className="size-3.5" />
        Working
      </Button>
    );
  if (action === "pr" && h.pr)
    return (
      <Button size={size} variant="ghost" onClick={h.openPr}>
        <ExternalLinkIcon aria-hidden="true" />
        {h.pr.number ? `PR #${h.pr.number}` : "View PR"}
      </Button>
    );
  if (state === "done")
    return (
      <span className="inline-flex items-center gap-1 text-xs text-success-foreground">
        <CheckIcon className="size-3.5" aria-hidden="true" />
        {action === "push" ? "Pushed" : "On this Mac"}
      </span>
    );
  const Icon = action === "push" ? UploadIcon : action === "pr" ? GitPullRequestIcon : DownloadIcon;
  const label =
    action === "push"
      ? state === "error"
        ? "Retry push"
        : "Push branch"
      : action === "pr"
        ? state === "error"
          ? "Retry"
          : "Open pull request"
        : state === "error"
          ? "Retry fetch"
          : "Fetch to this Mac";
  return (
    <Button
      size={size}
      variant={primary ? "default" : "outline"}
      disabled={disabled}
      onClick={() => void h.start(action)}
    >
      <Icon aria-hidden="true" />
      {label}
    </Button>
  );
}
