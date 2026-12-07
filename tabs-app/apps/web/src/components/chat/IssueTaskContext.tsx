import type { IssueIntake } from "./issueIntake";
import { openLink } from "../../browserLinkTarget";

export function IssueTaskContext({
  issue,
  hasPlan,
  reviewingPlan,
  hasChanges,
  onOpenPlan,
}: {
  issue: IssueIntake;
  hasPlan: boolean;
  reviewingPlan: boolean;
  hasChanges: boolean;
  onOpenPlan: () => void;
}) {
  const stage = reviewingPlan
    ? "Plan ready for review"
    : hasChanges
      ? "Review the change and verification"
      : hasPlan
        ? "Plan recorded"
        : "Planning";
  return (
    <details className="border-t border-border/60 px-3 py-2 text-xs">
      <summary className="cursor-pointer break-words font-medium">
        {issue.title} · {stage}
      </summary>
      <div className="mt-2 space-y-2">
        <a
          href={issue.url}
          className="underline underline-offset-2"
          onClick={(event) => {
            event.preventDefault();
            void openLink(issue.url);
          }}
        >
          Open source issue
        </a>
        <div>
          <p className="font-medium">Acceptance criteria</p>
          <p className="mt-1 whitespace-pre-wrap break-words text-muted-foreground">
            {issue.criteria}
          </p>
        </div>
        {hasPlan ? (
          <button type="button" className="underline underline-offset-2" onClick={onOpenPlan}>
            Open plan
          </button>
        ) : null}
      </div>
    </details>
  );
}
