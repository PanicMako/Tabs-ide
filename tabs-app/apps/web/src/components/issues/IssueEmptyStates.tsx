import type { ReactNode } from "react";
import { useGsapEnter } from "../../hooks/useGsapSurface";
import { Button } from "../ui/button";
import { Kbd } from "../ui/kbd";
import { trackerName } from "./issueLogic";
import type { IssueWorkspaceModel } from "./useIssueWorkspace";
import "./issues.css";

const HOSTS = ["github", "gitlab", "forgejo", "azure-devops", "tanstack-source", "linear"] as const;

function Hint({ keys, label }: { keys: ReactNode; label: string }) {
  return (
    <span className="issue-hint">
      <span className="issue-hint-keys">{keys}</span>
      {label}
    </span>
  );
}

/** Right-pane composition when no issue is open: a big count, one line and keyboard hints. */
export function IssueNothingSelected({
  count,
  variant = "idle",
}: {
  count: string | null;
  variant?: "idle" | "empty" | "no-tracker";
}) {
  const enter = useGsapEnter<HTMLDivElement>("panel");
  const line =
    variant === "idle"
      ? "Pick an issue to read it here"
      : variant === "empty"
        ? "Nothing to read yet"
        : "Issues appear here once a tracker is connected";
  return (
    <div ref={enter} className="issue-nothing" data-slot="issue-nothing-selected">
      <span className="issue-nothing-count" aria-hidden="true">
        {variant === "no-tracker" ? "—" : (count ?? "…")}
      </span>
      <p className="issue-nothing-line">{line}</p>
      {variant !== "no-tracker" && (
        <div className="issue-hints">
          {variant === "idle" && (
            <>
              <Hint
                keys={
                  <>
                    <Kbd>↑</Kbd>
                    <Kbd>↓</Kbd>
                  </>
                }
                label="Move"
              />
              <Hint keys={<Kbd>↵</Kbd>} label="Open" />
            </>
          )}
          <Hint keys={<Kbd>N</Kbd>} label="New issue" />
          <Hint keys={<Kbd>/</Kbd>} label="Search" />
        </div>
      )}
    </div>
  );
}

/** The list is empty: say why, and offer the obvious next step. */
export function IssueListEmpty({ model }: { model: IssueWorkspaceModel }) {
  const enter = useGsapEnter<HTMLDivElement>("panel");
  const filtered = Boolean(model.query || model.labels.length || model.assignee);
  const title = filtered
    ? "No matches."
    : model.state === "open"
      ? "Nothing open."
      : model.state === "closed"
        ? "Nothing closed."
        : "No issues yet.";
  const detail = filtered
    ? "Nothing fits the current search and filters."
    : model.state === "open"
      ? "Every issue here is closed. Start something new, or look back through the closed ones."
      : model.state === "closed"
        ? "Closed issues will collect here once work is finished."
        : "This tracker has no issues. Create the first one.";
  return (
    <div ref={enter} role="status" className="issue-empty" data-slot="issue-list-empty">
      <h3 className="issue-empty-title">{title}</h3>
      <p className="issue-empty-line">{detail}</p>
      <div className="issue-empty-actions">
        {filtered ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="issue-text-button"
            onClick={() => {
              model.changeSearch("");
              model.setLabels([]);
              model.setAssignee(undefined);
            }}
          >
            Clear filters
          </Button>
        ) : (
          <>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="issue-text-button"
              disabled={model.create.isPending}
              onClick={model.startCreate}
            >
              Create an issue
            </Button>
            {model.state === "open" && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="issue-text-button"
                onClick={() => model.setState("closed")}
              >
                See closed issues
              </Button>
            )}
          </>
        )}
      </div>
      <p className="sr-only">No issues found.</p>
    </div>
  );
}

/** No tracker is connected yet. */
export function IssueNoTracker({ model }: { model: IssueWorkspaceModel }) {
  const enter = useGsapEnter<HTMLDivElement>("panel");
  return (
    <div ref={enter} className="issue-empty" data-slot="issue-no-tracker">
      <h3 className="issue-empty-title">Connect an issue tracker</h3>
      <p className="issue-empty-line">
        Add a GitHub, GitLab, Forgejo, Azure DevOps, or TanStack Source remote, or connect a Linear
        team.
      </p>
      <p className="issue-empty-hosts">{HOSTS.map(trackerName).join(" · ")}</p>
      <div className="issue-empty-actions">
        <Button type="button" size="sm" onClick={model.toggleTrackerSettings}>
          {model.managedTrackers ? "Issue tracker settings" : "Connect Linear"}
        </Button>
      </div>
    </div>
  );
}
