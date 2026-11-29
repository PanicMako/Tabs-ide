import type { IssueListEntry } from "@tabs/contracts";
import { assigneeInitials, formatRelativeShort } from "./issueFormat";
import "./issues.css";

/**
 * One quiet line under an issue title: key, up to two labels, relative time and assignee initials.
 * A label shows a 6px dot only when the tracker supplied a colour for it.
 */
export function IssueRowMeta({
  issue,
  now,
  labelColors,
  maxLabels = 2,
}: {
  issue: Pick<IssueListEntry, "displayKey" | "labels" | "assignees" | "updatedAt">;
  now?: number;
  labelColors?: Readonly<Record<string, string>>;
  maxLabels?: number;
}) {
  const shown = issue.labels.slice(0, maxLabels);
  const extra = issue.labels.length - shown.length;
  const assignee = issue.assignees[0];
  const relative = formatRelativeShort(issue.updatedAt, now);
  return (
    <span className="issue-row-meta" data-slot="issue-row-meta">
      <span className="issue-row-key">{issue.displayKey}</span>
      {shown.map((label) => {
        const color = labelColors?.[label];
        return (
          <span key={label} className="issue-row-label">
            {color && (
              <i aria-hidden="true" className="issue-row-dot" style={{ background: color }} />
            )}
            {label}
          </span>
        );
      })}
      {extra > 0 && <span className="issue-row-label">+{extra}</span>}
      {relative && (
        <time dateTime={issue.updatedAt} className="issue-row-time">
          {relative}
        </time>
      )}
      {assignee && (
        <span className="issue-row-avatar" title={issue.assignees.join(", ")}>
          <span aria-hidden="true">{assigneeInitials(assignee)}</span>
          <span className="sr-only">Assigned to {issue.assignees.join(", ")}</span>
        </span>
      )}
    </span>
  );
}
