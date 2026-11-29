import { PlusIcon, RotateCwIcon } from "lucide-react";
import { Button } from "../../ui/button";
import { Input } from "../../ui/input";
import { IssueCandidatePicker } from "../IssueCandidatePicker";
import { Failure, TrackerSelect } from "../IssueControls";
import { IssueSidePanel } from "../IssueSidePanel";
import { SavedIssueViews } from "../SavedIssueViews";
import { sameIssue, trackerName } from "../issueLogic";
import { ALL_LINEAR_TEAMS, type IssueWorkspaceModel } from "../useIssueWorkspace";

/** The original Issues layout. Kept for the existing tests; people cannot select it. */
export function ClassicIssuesLayout({ model }: { model: IssueWorkspaceModel }) {
  const {
    props,
    api,
    scope,
    trackers,
    list,
    entries,
    selected,
    section,
    labels,
    assignee,
    state,
    sort,
    allLinearTeams,
  } = model;
  return (
    <>
      <div className="flex flex-wrap items-center gap-2 border-y border-border px-5 py-3">
        {scope && (
          <>
            {model.trackerOptions.length > 1 ? (
              <TrackerSelect
                label="Tracker"
                value={scope.tracker}
                options={model.trackerOptions.map((item) => ({
                  value: item,
                  label: trackerName(item),
                }))}
                onChange={model.changeTracker}
              />
            ) : (
              <span className="mr-1 text-sm text-muted-foreground">
                {trackerName(scope.tracker)}
              </span>
            )}
            {model.trackerScopes.length > 1 ? (
              <TrackerSelect
                label="Team"
                value={allLinearTeams ? ALL_LINEAR_TEAMS : scope.scope}
                options={
                  model.canBrowseAllTeams
                    ? [{ value: ALL_LINEAR_TEAMS, label: "All teams" }, ...model.teamOptions]
                    : model.teamOptions
                }
                onChange={model.changeTeam}
              />
            ) : (
              <span className="font-mono text-xs text-muted-foreground">{scope.scope}</span>
            )}
          </>
        )}
        <div className="ml-auto flex flex-wrap items-center gap-3">
          <div className="flex flex-wrap items-center gap-1">
            <Button
              type="button"
              size="sm"
              variant="ghost"
              aria-expanded={model.showLink}
              disabled={!scope}
              onClick={model.toggleLink}
            >
              Open by URL
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              ref={model.refs.trackerSettingsButton}
              aria-expanded={section === "linear" || section === "binding"}
              onClick={model.toggleTrackerSettings}
            >
              {model.managedTrackers
                ? "Issue tracker settings"
                : model.linear
                  ? "Manage Linear"
                  : "Connect Linear"}
            </Button>
            <Button
              ref={model.refs.newIssueButton}
              type="button"
              size="sm"
              disabled={!scope || model.create.isPending}
              onClick={model.startCreate}
            >
              <PlusIcon aria-hidden="true" /> New issue
            </Button>
          </div>
        </div>
      </div>
      {model.showLink && (
        <form
          className="grid gap-2 border-b border-border px-5 py-3"
          onSubmit={(event) => {
            event.preventDefault();
            model.submitUrl();
          }}
        >
          <div className="flex gap-2">
            <Input
              autoFocus
              aria-label="Issue URL"
              inputMode="url"
              maxLength={4096}
              value={model.url}
              onChange={(event) => model.changeUrl(event.target.value)}
            />
            <Button type="submit" disabled={!model.url.trim() || model.resolve.isPending}>
              Open issue
            </Button>
          </div>
          <Failure error={model.resolve.error} />
        </form>
      )}
      <div className="grid min-h-0 flex-1 grid-cols-1 md:grid-cols-[minmax(15rem,2fr)_minmax(0,3fr)]">
        <section
          aria-label="Issue list"
          className={`min-h-0 min-w-0 flex-col overflow-hidden md:flex md:border-r md:border-border ${selected || section ? "hidden" : "flex"}`}
        >
          <div className="grid gap-2 p-3">
            <form
              className="flex gap-2"
              onSubmit={(event) => {
                event.preventDefault();
                model.submitSearch();
              }}
            >
              <Input
                aria-label="Search issues"
                placeholder="Search issues"
                type="search"
                maxLength={200}
                value={model.search}
                onChange={(event) => model.changeSearch(event.target.value)}
              />
              <Button
                ref={model.refs.backFocus}
                type="submit"
                size="sm"
                variant="outline"
                disabled={!scope}
              >
                Search
              </Button>
            </form>
            <div className="flex flex-wrap items-center gap-2">
              <TrackerSelect
                label="Filter by status"
                value={state}
                options={[
                  { value: "open", label: "Open" },
                  { value: "closed", label: "Closed" },
                  { value: "all", label: "All statuses" },
                ]}
                onChange={model.setState}
              />
              {scope?.tracker !== "tanstack-source" && (
                <TrackerSelect
                  label="Sort issues"
                  value={sort}
                  options={[
                    { value: "updated", label: "Recently updated" },
                    { value: "created", label: "Newest" },
                  ]}
                  onChange={model.setSort}
                />
              )}
              <Button
                type="button"
                size="icon-sm"
                variant="ghost"
                aria-label="Refresh issues"
                disabled={trackers.isFetching || list.isFetching}
                onClick={model.refresh}
              >
                <RotateCwIcon aria-hidden="true" />
              </Button>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {scope && !allLinearTeams && (
                <>
                  <IssueCandidatePicker
                    key={`labels:${scope.tracker}:${scope.host}:${scope.scope}`}
                    api={api.issues}
                    environmentId={props.environmentId}
                    scope={scope}
                    kind="labels"
                    label={labels.length ? `Labels (${labels.length})` : "Labels"}
                    value={labels}
                    mode="filter"
                    onChange={model.setLabels}
                  />
                  <IssueCandidatePicker
                    key={`assignee:${scope.tracker}:${scope.host}:${scope.scope}`}
                    api={api.issues}
                    environmentId={props.environmentId}
                    scope={scope}
                    kind="assignees"
                    label={assignee ? `Assignee · ${assignee}` : "Assignee"}
                    value={assignee ? [assignee] : []}
                    mode="filter"
                    single
                    onChange={(values) => model.setAssignee(values[0])}
                  />
                </>
              )}
              <SavedIssueViews
                storageKey={`tabs.issues.savedViews:${JSON.stringify([props.environmentId, props.projectId])}`}
                filters={
                  scope
                    ? {
                        tracker: scope.tracker,
                        host: scope.host,
                        scope: allLinearTeams ? "" : scope.scope,
                        ...(allLinearTeams ? { allLinearTeams: true as const } : {}),
                        state,
                        query: model.query,
                        labels,
                        ...(assignee ? { assignee } : {}),
                        sort: model.listSort,
                      }
                    : null
                }
                scopes={trackers.data ?? []}
                canBrowseAllLinearTeams={model.canBrowseAllLinearTeams}
                onApply={model.applyView}
              />
            </div>
            <Failure error={trackers.error} onRetry={() => void trackers.refetch()} />
            <Failure error={list.error} onRetry={() => void list.refetch()} />
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto border-t border-border">
            {trackers.isPending || (scope && list.isPending) ? (
              <p role="status" className="p-4 text-sm text-muted-foreground">
                Loading issues…
              </p>
            ) : !scope && !trackers.error ? (
              <p className="p-4 text-sm text-muted-foreground">
                Add a GitHub, GitLab, Forgejo, Azure DevOps, or TanStack Source remote, or connect a
                Linear team.
              </p>
            ) : !list.error && entries.length === 0 ? (
              <p role="status" className="p-4 text-sm text-muted-foreground">
                No issues found.
              </p>
            ) : null}
            {list.data?.pages
              .flatMap((page) => page.errors)
              .map((error) => (
                <p key={error.message} role="alert" className="p-4 text-sm text-destructive">
                  {error.message}
                </p>
              ))}
            <ul className="divide-y divide-border">
              {entries.map((issue) => {
                const current = sameIssue(selected, issue);
                return (
                  <li
                    key={`${issue.tracker}:${issue.host}:${issue.scope}:${issue.key}`}
                    className="hover:bg-muted/60 has-aria-pressed:bg-muted"
                  >
                    <button
                      type="button"
                      aria-pressed={current}
                      className="grid min-h-14 w-full cursor-pointer gap-1 p-3 text-left focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-ring"
                      onClick={(event) => model.selectIssue(issue, event.currentTarget)}
                    >
                      <span className="truncate text-sm font-medium">{issue.title}</span>
                      <span className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
                        <span className="font-mono">{issue.displayKey}</span>
                        <span className="truncate">{issue.state.name}</span>
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
            {list.hasNextPage && (
              <div className="p-3">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={list.isFetching}
                  onClick={model.loadMore}
                >
                  More issues
                </Button>
              </div>
            )}
          </div>
        </section>
        <IssueSidePanel model={model} />
      </div>
    </>
  );
}
