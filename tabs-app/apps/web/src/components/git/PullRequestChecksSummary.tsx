import { useMemo, useState } from "react";
import type { GitPullRequestCheck } from "@tabs/contracts";
import { CheckCircle2, XCircle, Clock, MinusCircle, ExternalLink } from "lucide-react";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";

export interface PullRequestChecksSummaryStats {
  readonly total: number;
  readonly passed: number;
  readonly failed: number;
  readonly pending: number;
  readonly skipped: number;
  readonly state: "success" | "failure" | "pending" | "none";
}

export function summarizePullRequestChecks(
  checks: ReadonlyArray<GitPullRequestCheck>,
): PullRequestChecksSummaryStats {
  if (checks.length === 0) {
    return { total: 0, passed: 0, failed: 0, pending: 0, skipped: 0, state: "none" };
  }

  const counts = { passed: 0, failed: 0, pending: 0, skipped: 0 };
  for (const check of checks) counts[checkResult(check)]++;
  const { passed, failed, pending, skipped } = counts;

  let state: PullRequestChecksSummaryStats["state"] = "none";
  if (failed > 0) {
    state = "failure";
  } else if (pending > 0) {
    state = "pending";
  } else if (passed > 0) {
    state = "success";
  }

  return {
    total: checks.length,
    passed,
    failed,
    pending,
    skipped,
    state,
  };
}

function checkResult(check: GitPullRequestCheck): "passed" | "failed" | "pending" | "skipped" {
  const status = check.status.toLowerCase();
  const conclusion = check.conclusion?.toLowerCase();
  if (
    ["queued", "in_progress"].includes(status) ||
    ["queued", "in_progress"].includes(conclusion ?? "")
  ) {
    return "pending";
  }
  if (["failure", "timed_out", "action_required", "cancelled"].includes(conclusion ?? "")) {
    return "failed";
  }
  if (conclusion === "skipped") return "skipped";
  if (conclusion === "success" || conclusion === "neutral" || status === "completed") {
    return "passed";
  }
  return "pending";
}

const checkPresentation = {
  passed: { icon: CheckCircle2, label: "Passed", className: "text-diff-addition" },
  failed: { icon: XCircle, label: "Failed", className: "text-destructive" },
  pending: { icon: Clock, label: "Pending", className: "text-warning" },
  skipped: { icon: MinusCircle, label: "Skipped", className: "text-muted-foreground" },
};

export function PullRequestCheckStatusIcon({
  check,
  className = "size-4",
}: {
  check: GitPullRequestCheck;
  className?: string;
}) {
  const presentation = checkPresentation[checkResult(check)];
  return (
    <presentation.icon
      aria-label={presentation.label}
      className={`${className} ${presentation.className} shrink-0`}
    />
  );
}

export function PullRequestChecksRollupBadge({
  checks,
  onClick,
}: {
  checks: ReadonlyArray<GitPullRequestCheck>;
  onClick?: () => void;
}) {
  const summary = useMemo(() => summarizePullRequestChecks(checks), [checks]);

  if (summary.total === 0) return null;

  let badgeVariant: "default" | "secondary" | "destructive" | "outline" = "outline";
  let label = "";
  let icon = null;

  if (summary.state === "failure") {
    badgeVariant = "destructive";
    label = `${summary.failed} failing`;
    icon = <XCircle className="size-3 shrink-0" />;
  } else if (summary.state === "pending") {
    label = `${summary.pending} pending`;
    icon = <Clock className="size-3 text-amber-500 shrink-0" />;
  } else if (summary.state === "success") {
    label = `${summary.passed}/${summary.total} passed`;
    icon = <CheckCircle2 className="size-3 text-emerald-500 shrink-0" />;
  } else {
    label = `${summary.skipped} skipped`;
    icon = <MinusCircle className="size-3 shrink-0" />;
  }

  return (
    <Badge
      variant={badgeVariant}
      className={`inline-flex items-center gap-1 text-xs cursor-pointer transition-colors ${
        onClick ? "hover:opacity-80" : ""
      }`}
      onClick={onClick}
      aria-label={`Checks: ${label}`}
    >
      {icon}
      <span>{label}</span>
    </Badge>
  );
}

export function PullRequestChecksView({ checks }: { checks: ReadonlyArray<GitPullRequestCheck> }) {
  const [filter, setFilter] = useState<"all" | ReturnType<typeof checkResult>>("all");
  const summary = useMemo(() => summarizePullRequestChecks(checks), [checks]);
  const activeFilter = filter === "all" || summary[filter] > 0 ? filter : "all";
  const filteredChecks =
    activeFilter === "all" ? checks : checks.filter((check) => checkResult(check) === activeFilter);
  const result = summary.failed
    ? "failed"
    : summary.pending
      ? "pending"
      : summary.passed
        ? "passed"
        : "skipped";
  const presentation = checkPresentation[result];
  const label =
    summary.state === "failure"
      ? `${summary.failed} of ${summary.total} checks failed`
      : summary.state === "pending"
        ? `${summary.pending} of ${summary.total} checks pending`
        : summary.passed === summary.total
          ? `All ${summary.total} checks passed`
          : `${summary.passed} passed · ${summary.skipped} skipped`;

  if (!checks.length) {
    return (
      <div className="git-pr-empty">
        <CheckCircle2 aria-hidden="true" className="size-5" />
        <p>No checks reported for this pull request.</p>
      </div>
    );
  }

  return (
    <section aria-label="Checks" className="min-w-0 space-y-3">
      <div className="flex items-center gap-2">
        <presentation.icon
          aria-hidden="true"
          className={`size-5 shrink-0 ${presentation.className}`}
        />
        <h3 className="git-pr-section-heading">{label}</h3>
      </div>
      <div role="group" aria-label="Filter checks" className="flex flex-wrap items-center gap-1">
        {(["all", "failed", "pending", "passed", "skipped"] as const).map((value) => {
          const count = value === "all" ? summary.total : summary[value];
          if (!count) return null;
          const name = value === "all" ? "All" : checkPresentation[value].label;
          return (
            <Button
              key={value}
              size="sm"
              variant={activeFilter === value ? "secondary" : "ghost"}
              aria-pressed={activeFilter === value}
              onClick={() => setFilter(value)}
            >
              {name} ({count})
            </Button>
          );
        })}
      </div>
      <ul
        aria-label="Check results"
        className="git-pr-review-list divide-y divide-border border border-border"
      >
        {filteredChecks.map((check, index) => (
          <li
            key={`${index}:${check.workflowName ?? ""}:${check.name}`}
            className="flex flex-wrap items-center justify-between gap-3 px-3 py-2.5"
          >
            <div className="flex min-w-0 flex-1 items-start gap-2.5">
              <PullRequestCheckStatusIcon check={check} className="mt-0.5 size-4" />
              <div className="min-w-0 [overflow-wrap:anywhere]">
                <p className="text-sm font-medium">{check.name}</p>
                {check.workflowName ? (
                  <p className="text-xs text-muted-foreground">{check.workflowName}</p>
                ) : null}
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs text-muted-foreground capitalize">
                {(check.conclusion ?? check.status).replaceAll("_", " ")}
              </span>
              {check.detailsUrl ? (
                <a
                  href={check.detailsUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 text-xs text-foreground hover:underline"
                  aria-label={`Details for ${check.name}`}
                >
                  Details <ExternalLink aria-hidden="true" className="size-3" />
                </a>
              ) : null}
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
