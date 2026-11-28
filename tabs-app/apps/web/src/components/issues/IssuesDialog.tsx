import type {
  EnvironmentId,
  IssueListState,
  IssueRef,
  IssueScopeRef,
  IssueTemplate,
  IssueTrackerKind,
  NativeApi,
  ProjectId,
} from "@tabs/contracts";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowUpRightIcon, PlusIcon, RotateCwIcon } from "lucide-react";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { environmentApi, environmentConfig } from "../../connection/environmentApiRegistry";
import { Button } from "../ui/button";
import { Dialog, DialogDescription, DialogHeader, DialogPopup, DialogTitle } from "../ui/dialog";
import { Input } from "../ui/input";
import { toastManager } from "../ui/toast";
import { IssueCandidatePicker } from "./IssueCandidatePicker";
import { IssueForm, type IssueFields } from "./IssueForm";
import { Failure, TrackerSelect } from "./IssueControls";
import { IssueDetailView, type IssueThreadActions } from "./IssueDetailView";
import { SavedIssueViews, type IssueViewFilters } from "./SavedIssueViews";
import { ProjectIssueTrackerSettings } from "./ProjectIssueTrackerSettings";
import { issueTrackerFailureMessage, refreshIssueTrackerSettings } from "./issueTrackerSettings";
import { issueRef, sameIssue, trackerName } from "./issueLogic";

interface Props extends IssueThreadActions {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly projectName: string;
  readonly initialIssue: IssueRef | null;
  readonly onClose: () => void;
}

type IssueApi = NativeApi["issues"];
const ALL_LINEAR_TEAMS = "*";

function NewIssue({
  api,
  scope,
  environmentId,
  pending,
  error,
  onCancel,
  onCreate,
}: {
  api: NativeApi;
  scope: IssueScopeRef;
  environmentId: EnvironmentId;
  pending: boolean;
  error: unknown;
  onCancel: () => void;
  onCreate: (fields: IssueFields) => void;
}) {
  const titleId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const [draft, setDraft] = useState<{ template?: IssueTemplate } | null>(null);
  const choices = useQuery({
    queryKey: ["issue-templates", environmentId, scope],
    queryFn: () => api.issues.templates(scope),
    gcTime: 0,
    staleTime: Infinity,
    retry: false,
  });
  const openExternal = useMutation({
    mutationFn: (url: string) => api.shell.openExternal(url),
  });
  const options = choices.data;
  const hasTemplates =
    Boolean(options?.templates.length) || Boolean(options?.externalTemplates?.length);
  const showForm = draft !== null || (options?.blankIssuesEnabled === true && !hasTemplates);
  const canStartBlank =
    options?.blankIssuesEnabled === true || (scope.tracker === "gitlab" && choices.isError);
  useEffect(() => {
    if (!showForm) heading.current?.focus();
  }, [showForm]);

  return (
    <section aria-labelledby={titleId} className="overflow-y-auto p-5">
      <h3 id={titleId} ref={heading} tabIndex={-1} className="mb-4 font-semibold">
        {scope.tracker === "linear"
          ? `New issue in ${scope.scope}`
          : `New ${trackerName(scope.tracker)} issue`}
      </h3>
      {showForm ? (
        <div className="grid gap-3">
          {draft?.template && (
            <p className="text-sm text-muted-foreground">Template · {draft.template.name}</p>
          )}
          <Failure error={error} />
          <IssueForm
            api={api.issues}
            environmentId={environmentId}
            scope={scope}
            {...(draft?.template ? { initial: draft.template } : {})}
            submitLabel="Create issue"
            pending={pending}
            onCancel={onCancel}
            onSave={onCreate}
          />
        </div>
      ) : (
        <div className="grid gap-3">
          {choices.isPending && (
            <p role="status" className="text-sm text-muted-foreground">
              Loading issue templates…
            </p>
          )}
          <Failure error={choices.error} onRetry={() => void choices.refetch()} />
          <Failure error={openExternal.error} />
          {options && hasTemplates && (
            <>
              <h4 className="text-sm font-medium">Choose a template</h4>
              <ul className="grid gap-2">
                {options.templates.map((template) => (
                  <li key={template.key}>
                    <Button
                      type="button"
                      variant="outline"
                      className="h-auto w-full flex-col items-start gap-1 px-3 py-2 text-left whitespace-normal"
                      onClick={() => setDraft({ template })}
                    >
                      <span>{template.name}</span>
                      {template.about && (
                        <span className="text-xs font-normal text-muted-foreground">
                          {template.about}
                        </span>
                      )}
                    </Button>
                  </li>
                ))}
                {options.externalTemplates?.map((template) => (
                  <li key={template.url}>
                    <Button
                      type="button"
                      variant="outline"
                      className="h-auto w-full justify-between px-3 py-2 text-left whitespace-normal"
                      disabled={openExternal.isPending}
                      onClick={() => openExternal.mutate(template.url)}
                    >
                      <span className="grid gap-1">
                        <span>{template.name}</span>
                        <span className="text-xs font-normal text-muted-foreground">
                          {template.about ? `${template.about} · ` : ""}
                          Opens in {trackerName(scope.tracker)}
                        </span>
                      </span>
                      <ArrowUpRightIcon aria-hidden="true" />
                    </Button>
                  </li>
                ))}
              </ul>
            </>
          )}
          {options && !hasTemplates && (
            <p className="text-sm text-muted-foreground">
              This tracker requires a template to create an issue. No templates are available.
            </p>
          )}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={onCancel}>
              Cancel
            </Button>
            {canStartBlank && (
              <Button type="button" variant="outline" onClick={() => setDraft({})}>
                Blank issue
              </Button>
            )}
          </div>
        </div>
      )}
    </section>
  );
}

function ChooseIssueTeam({
  options,
  onChoose,
  onCancel,
}: {
  options: readonly { value: string; label: string }[];
  onChoose: (team: string) => void;
  onCancel: () => void;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  const titleId = useId();
  useEffect(() => heading.current?.focus(), []);
  return (
    <section aria-labelledby={titleId} className="grid content-start gap-3 overflow-y-auto p-5">
      <h3 id={titleId} ref={heading} tabIndex={-1} className="font-semibold">
        Choose a team for the new issue
      </h3>
      <TrackerSelect
        label="New issue team"
        value=""
        options={[{ value: "", label: "Select a team" }, ...options]}
        onChange={(team) => {
          if (team) onChoose(team);
        }}
      />
      <Button type="button" variant="ghost" className="justify-self-end" onClick={onCancel}>
        Cancel
      </Button>
    </section>
  );
}

function LinearSettings({
  api,
  projectId,
  connected,
  onSaved,
  onCancel,
}: {
  api: IssueApi;
  projectId: ProjectId;
  connected: IssueScopeRef | undefined;
  onSaved: () => void;
  onCancel: () => void;
}) {
  const id = useId();
  const [team, setTeam] = useState(connected?.scope ?? "");
  const [token, setToken] = useState("");
  const save = useMutation({
    gcTime: 0,
    mutationFn: (disconnect: boolean) =>
      api.connectLinear({
        projectId,
        connection: disconnect ? null : { token: token.trim(), team: team.trim() },
      }),
    onSuccess: () => {
      setToken("");
      onSaved();
    },
  });
  return (
    <form
      className="grid max-w-xl gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (team.trim() && token.trim() && !save.isPending) save.mutate(false);
      }}
    >
      <h3 className="font-semibold">{connected ? "Manage Linear connection" : "Connect Linear"}</h3>
      <label htmlFor={`${id}-team`} className="grid gap-1.5 text-sm">
        Team key
        <Input
          id={`${id}-team`}
          value={team}
          maxLength={64}
          onChange={(event) => setTeam(event.target.value)}
          required
        />
      </label>
      <label htmlFor={`${id}-key`} className="grid gap-1.5 text-sm">
        Linear API key
        <Input
          id={`${id}-key`}
          type="password"
          value={token}
          maxLength={4096}
          autoComplete="off"
          onChange={(event) => setToken(event.target.value)}
          required
        />
      </label>
      {save.error && (
        <p role="alert" className="text-sm text-destructive">
          {issueTrackerFailureMessage(
            save.error,
            "Could not update the project Linear connection.",
          )}
        </p>
      )}
      <div className="flex flex-wrap justify-end gap-2">
        {connected && (
          <Button
            type="button"
            variant="outline"
            onClick={() => save.mutate(true)}
            disabled={save.isPending}
          >
            Disconnect
          </Button>
        )}
        <Button type="button" variant="ghost" onClick={onCancel} disabled={save.isPending}>
          Cancel
        </Button>
        <Button type="submit" disabled={save.isPending || !token.trim() || !team.trim()}>
          Save connection
        </Button>
      </div>
    </form>
  );
}

function IssueWorkspace({ props, api }: { props: Props; api: NativeApi }) {
  const { projectId, environmentId } = props;
  const client = useQueryClient();
  const capabilities = environmentConfig(environmentId)?.environment.capabilities;
  const managedTrackers = capabilities?.issueTrackerAccounts === true;
  const queryKey = ["issues", environmentId, projectId] as const;
  const [tracker, setTracker] = useState<IssueTrackerKind>(props.initialIssue?.tracker ?? "github");
  const [selectedScope, setSelectedScope] = useState<string | null>(
    props.initialIssue?.scope ?? null,
  );
  const [creationTeam, setCreationTeam] = useState<string | null>(null);
  const [selected, setSelected] = useState<IssueRef | null>(props.initialIssue);
  const [state, setState] = useState<IssueListState>("open");
  const [sort, setSort] = useState<IssueViewFilters["sort"]>("updated");
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  const [labels, setLabels] = useState<readonly string[]>([]);
  const [assignee, setAssignee] = useState<string | undefined>();
  const [url, setUrl] = useState("");
  const [section, setSection] = useState<"create" | "linear" | "binding" | null>(null);
  const [showLink, setShowLink] = useState(false);
  const lastOpenedRow = useRef<HTMLButtonElement>(null);
  const backFocus = useRef<HTMLButtonElement>(null);
  const newIssueButton = useRef<HTMLButtonElement>(null);
  const trackerSettingsButton = useRef<HTMLButtonElement>(null);
  const focusBack = useRef(false);

  const trackers = useQuery({
    queryKey: [...queryKey, "trackers"],
    queryFn: () => api.issues.trackers({ projectId }),
    retry: false,
  });
  const scope =
    (selectedScope
      ? trackers.data?.find(
          (item) =>
            item.tracker === tracker && item.scope.toLowerCase() === selectedScope.toLowerCase(),
        )
      : undefined) ??
    trackers.data?.find((item) => item.tracker === tracker) ??
    trackers.data?.[0];
  const trackerOptions = trackers.data
    ? [...new Set(trackers.data.map((item) => item.tracker))]
    : [];
  const trackerScopes =
    trackers.data && scope ? trackers.data.filter((item) => item.tracker === scope.tracker) : [];
  const canBrowseAllTeams =
    capabilities?.linearAllTeams === true &&
    scope?.tracker === "linear" &&
    trackerScopes.length > 1;
  const allLinearTeams = canBrowseAllTeams && selectedScope === ALL_LINEAR_TEAMS;
  const teamOptions = trackerScopes.map((item) => ({ value: item.scope, label: item.scope }));
  const creationScope = allLinearTeams
    ? trackerScopes.find((item) => item.scope === creationTeam)
    : scope;
  const listSort = scope?.tracker === "tanstack-source" ? "created" : sort;
  const list = useInfiniteQuery({
    queryKey: [
      ...queryKey,
      "list",
      allLinearTeams ? trackerScopes : scope,
      state,
      query,
      labels,
      assignee,
      listSort,
    ],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      api.issues.list({
        projectId,
        ...(scope ? { tracker: scope.tracker } : {}),
        ...(allLinearTeams
          ? { allLinearTeams: true as const }
          : scope && trackerScopes.length > 1
            ? { scope: scope.scope }
            : {}),
        state,
        ...(listSort === "created" ? { sort: listSort } : {}),
        ...(query ? { query } : {}),
        ...(labels.length ? { labels } : {}),
        ...(assignee ? { assignee } : {}),
        ...(pageParam ? { cursor: pageParam } : {}),
      }),
    enabled: scope !== undefined,
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    retry: false,
  });
  const resolve = useMutation({
    mutationFn: (value: string) => api.issues.resolveUrl({ projectId, url: value }),
    onSuccess: (ref) => {
      setSelected(ref);
      if (
        ref.tracker !== scope?.tracker ||
        ref.scope.toLowerCase() !== scope?.scope.toLowerCase()
      ) {
        setLabels([]);
        setAssignee(undefined);
      }
      setTracker(ref.tracker);
      if (
        !allLinearTeams ||
        !trackerScopes.some((team) => team.tracker === ref.tracker && team.scope === ref.scope)
      ) {
        setSelectedScope(ref.scope);
      }
      setShowLink(false);
      setUrl("");
    },
  });
  const create = useMutation({
    mutationFn: (input: Parameters<IssueApi["create"]>[0]) => api.issues.create(input),
    onSuccess: (issue, input) => {
      if (issue.warning) {
        toastManager.add({
          type: "warning",
          title: `Issue ${issue.displayKey} created`,
          description: issue.warning,
        });
      }
      setSelected(issueRef({ ...input, key: issue.key }));
      setSection(null);
      void client.invalidateQueries({
        queryKey,
        predicate: (value) => value.queryKey[3] === "list",
      });
    },
  });
  useEffect(() => {
    if (focusBack.current) {
      (lastOpenedRow.current?.isConnected ? lastOpenedRow.current : backFocus.current)?.focus();
      focusBack.current = false;
    }
  }, [selected]);

  const entries = [
    ...new Map(
      list.data?.pages
        .flatMap((page) => page.entries)
        .map((item) => [`${item.tracker}:${item.host}:${item.scope}:${item.key}`, item]),
    ).values(),
  ];
  const linear = trackers.data?.find((item) => item.tracker === "linear");
  const closeTrackerSettings = () => {
    setSection(null);
    trackerSettingsButton.current?.focus();
  };
  const onTrackerChanged = () => {
    if (selected?.tracker === "linear") setSelected(null);
    if (scope?.tracker === "linear") {
      setLabels([]);
      setAssignee(undefined);
    }
  };
  const closeCreation = () => {
    setSection(null);
    newIssueButton.current?.focus();
  };
  let rightPane: ReactNode;
  if (section === "create" && creationScope) {
    rightPane = (
      <NewIssue
        key={`${creationScope.tracker}:${creationScope.host}:${creationScope.scope}`}
        api={api}
        scope={creationScope}
        environmentId={environmentId}
        pending={create.isPending}
        error={create.error}
        onCancel={closeCreation}
        onCreate={(fields) => create.mutate({ ...creationScope, ...fields })}
      />
    );
  } else if (section === "create" && allLinearTeams) {
    rightPane = (
      <ChooseIssueTeam options={teamOptions} onChoose={setCreationTeam} onCancel={closeCreation} />
    );
  } else if (section === "binding") {
    rightPane = (
      <ProjectIssueTrackerSettings
        api={api}
        environmentId={environmentId}
        projectId={projectId}
        onChanged={onTrackerChanged}
        onClose={closeTrackerSettings}
        onManageLegacy={linear ? () => setSection("linear") : undefined}
      />
    );
  } else if (section === "linear") {
    rightPane = (
      <section aria-label="Linear connection" className="overflow-y-auto p-5">
        <LinearSettings
          api={api.issues}
          projectId={projectId}
          connected={linear}
          onCancel={closeTrackerSettings}
          onSaved={() => {
            onTrackerChanged();
            closeTrackerSettings();
            void refreshIssueTrackerSettings(client, environmentId, projectId);
          }}
        />
      </section>
    );
  } else if (selected) {
    rightPane = (
      <IssueDetailView
        key={`${selected.tracker}:${selected.host}:${selected.scope}:${selected.key}`}
        selected={selected}
        queryKey={queryKey}
        api={api}
        props={props}
        onBack={() => {
          focusBack.current = true;
          setSelected(null);
        }}
      />
    );
  } else {
    rightPane = (
      <p className="hidden items-center justify-center p-5 text-sm text-muted-foreground md:flex">
        Select an issue to view details.
      </p>
    );
  }

  return (
    <>
      <div className="flex flex-wrap items-center gap-2 border-y border-border px-5 py-3">
        {scope && (
          <>
            {trackerOptions.length > 1 ? (
              <TrackerSelect
                label="Tracker"
                value={scope.tracker}
                options={trackerOptions.map((item) => ({
                  value: item,
                  label: trackerName(item),
                }))}
                onChange={(next) => {
                  setTracker(next);
                  setSelectedScope(null);
                  setSelected(null);
                  setSection(null);
                  setLabels([]);
                  setAssignee(undefined);
                }}
              />
            ) : (
              <span className="mr-1 text-sm text-muted-foreground">
                {trackerName(scope.tracker)}
              </span>
            )}
            {trackerScopes.length > 1 ? (
              <TrackerSelect
                label="Team"
                value={allLinearTeams ? ALL_LINEAR_TEAMS : scope.scope}
                options={
                  canBrowseAllTeams
                    ? [{ value: ALL_LINEAR_TEAMS, label: "All teams" }, ...teamOptions]
                    : teamOptions
                }
                onChange={(next) => {
                  setTracker(scope.tracker);
                  setSelectedScope(next);
                  setSelected(null);
                  setSection(null);
                  setLabels([]);
                  setAssignee(undefined);
                }}
              />
            ) : (
              <span className="font-mono text-xs text-muted-foreground">{scope.scope}</span>
            )}
          </>
        )}
        <div className="ml-auto flex flex-wrap items-center gap-1">
          <Button
            type="button"
            size="sm"
            variant="ghost"
            aria-expanded={showLink}
            disabled={!scope}
            onClick={() => {
              resolve.reset();
              setShowLink(!showLink);
            }}
          >
            Open by URL
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            ref={trackerSettingsButton}
            aria-expanded={section === "linear" || section === "binding"}
            onClick={() => {
              if (section === "linear" || section === "binding") closeTrackerSettings();
              else setSection(managedTrackers ? "binding" : "linear");
            }}
          >
            {managedTrackers
              ? "Issue tracker settings"
              : linear
                ? "Manage Linear"
                : "Connect Linear"}
          </Button>
          <Button
            ref={newIssueButton}
            type="button"
            size="sm"
            disabled={!scope || create.isPending}
            onClick={() => {
              create.reset();
              setCreationTeam(null);
              setSection("create");
            }}
          >
            <PlusIcon aria-hidden="true" /> New issue
          </Button>
        </div>
      </div>
      {showLink && (
        <form
          className="grid gap-2 border-b border-border px-5 py-3"
          onSubmit={(event) => {
            event.preventDefault();
            if (url.trim() && !resolve.isPending) {
              setSection(null);
              resolve.mutate(url.trim());
            }
          }}
        >
          <div className="flex gap-2">
            <Input
              autoFocus
              aria-label="Issue URL"
              inputMode="url"
              maxLength={4096}
              value={url}
              onChange={(event) => setUrl(event.target.value)}
            />
            <Button type="submit" disabled={!url.trim() || resolve.isPending}>
              Open issue
            </Button>
          </div>
          <Failure error={resolve.error} />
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
                setQuery(search.trim());
              }}
            >
              <Input
                aria-label="Search issues"
                placeholder="Search issues"
                type="search"
                maxLength={200}
                value={search}
                onChange={(event) => {
                  setSearch(event.target.value);
                  if (!event.target.value) setQuery("");
                }}
              />
              <Button ref={backFocus} type="submit" size="sm" variant="outline" disabled={!scope}>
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
                onChange={setState}
              />
              {scope?.tracker !== "tanstack-source" && (
                <TrackerSelect
                  label="Sort issues"
                  value={sort}
                  options={[
                    { value: "updated", label: "Recently updated" },
                    { value: "created", label: "Newest" },
                  ]}
                  onChange={setSort}
                />
              )}
              <Button
                type="button"
                size="icon-sm"
                variant="ghost"
                aria-label="Refresh issues"
                disabled={trackers.isFetching || list.isFetching}
                onClick={() => void client.invalidateQueries({ queryKey })}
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
                    environmentId={environmentId}
                    scope={scope}
                    kind="labels"
                    label={labels.length ? `Labels (${labels.length})` : "Labels"}
                    value={labels}
                    mode="filter"
                    onChange={setLabels}
                  />
                  <IssueCandidatePicker
                    key={`assignee:${scope.tracker}:${scope.host}:${scope.scope}`}
                    api={api.issues}
                    environmentId={environmentId}
                    scope={scope}
                    kind="assignees"
                    label={assignee ? `Assignee · ${assignee}` : "Assignee"}
                    value={assignee ? [assignee] : []}
                    mode="filter"
                    single
                    onChange={(values) => setAssignee(values[0])}
                  />
                </>
              )}
              <SavedIssueViews
                storageKey={`tabs.issues.savedViews:${JSON.stringify([environmentId, projectId])}`}
                filters={
                  scope
                    ? {
                        tracker: scope.tracker,
                        host: scope.host,
                        scope: allLinearTeams ? "" : scope.scope,
                        ...(allLinearTeams ? { allLinearTeams: true as const } : {}),
                        state,
                        query,
                        labels,
                        ...(assignee ? { assignee } : {}),
                        sort: listSort,
                      }
                    : null
                }
                scopes={trackers.data ?? []}
                canBrowseAllLinearTeams={
                  capabilities?.linearAllTeams === true &&
                  (trackers.data?.filter((item) => item.tracker === "linear").length ?? 0) > 1
                }
                onApply={(filters) => {
                  setTracker(filters.tracker);
                  setSelectedScope(filters.allLinearTeams ? ALL_LINEAR_TEAMS : filters.scope);
                  setSection(null);
                  setState(filters.state);
                  setQuery(filters.query);
                  setSearch(filters.query);
                  setLabels(filters.labels);
                  setAssignee(filters.assignee);
                  setSort(filters.sort);
                }}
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
                      onClick={(event) => {
                        lastOpenedRow.current = event.currentTarget;
                        setSection(null);
                        setSelected(issueRef(issue));
                      }}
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
                  onClick={() => void list.fetchNextPage()}
                >
                  More issues
                </Button>
              </div>
            )}
          </div>
        </section>
        {rightPane}
      </div>
    </>
  );
}

export function IssuesDialog(props: Props) {
  const connection = useQuery({
    queryKey: ["issue-environment", props.environmentId],
    queryFn: () => environmentApi(props.environmentId),
    retry: false,
  });

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
    >
      <DialogPopup className="h-[min(44rem,90dvh)] max-w-5xl overflow-hidden">
        <DialogHeader>
          <DialogTitle>Issues</DialogTitle>
          <DialogDescription>{props.projectName}</DialogDescription>
        </DialogHeader>
        <Failure error={connection.error} onRetry={() => void connection.refetch()} />
        {connection.isPending && (
          <p role="status" className="px-5 text-sm text-muted-foreground">
            Connecting to the project…
          </p>
        )}
        {connection.data && (
          <IssueWorkspace
            key={JSON.stringify([props.environmentId, props.projectId])}
            props={props}
            api={connection.data}
          />
        )}
      </DialogPopup>
    </Dialog>
  );
}
