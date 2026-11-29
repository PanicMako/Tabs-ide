import type {
  EnvironmentId,
  IssueListState,
  IssueRef,
  IssueTrackerKind,
  NativeApi,
  ProjectId,
} from "@tabs/contracts";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { environmentConfig } from "../../connection/environmentApiRegistry";
import { toastManager } from "../ui/toast";
import type { IssueFields } from "./IssueForm";
import type { IssueThreadActions } from "./IssueDetailView";
import type { IssueViewFilters } from "./SavedIssueViews";
import { refreshIssueTrackerSettings } from "./issueTrackerSettings";
import { issueRef } from "./issueLogic";

export interface IssuesDialogProps extends IssueThreadActions {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly projectName: string;
  readonly initialIssue: IssueRef | null;
  readonly onClose: () => void;
}

export type IssueApi = NativeApi["issues"];
export type IssueSection = "create" | "linear" | "binding" | null;
export const ALL_LINEAR_TEAMS = "*";

export function useIssueWorkspace(props: IssuesDialogProps, api: NativeApi) {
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
  const [section, setSection] = useState<IssueSection>(null);
  const [showLink, setShowLink] = useState(false);
  const lastOpenedRow = useRef<HTMLButtonElement | null>(null);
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
  const resetFilters = () => {
    setLabels([]);
    setAssignee(undefined);
  };

  return {
    props,
    api,
    queryKey,
    // capabilities and tracker data
    capabilities,
    managedTrackers,
    trackers,
    scope,
    trackerOptions,
    trackerScopes,
    teamOptions,
    canBrowseAllTeams,
    allLinearTeams,
    creationScope,
    linear,
    canBrowseAllLinearTeams:
      capabilities?.linearAllTeams === true &&
      (trackers.data?.filter((item) => item.tracker === "linear").length ?? 0) > 1,
    // list state
    list,
    entries,
    listSort,
    state,
    sort,
    search,
    query,
    labels,
    assignee,
    selected,
    section,
    showLink,
    url,
    resolve,
    create,
    refs: { lastOpenedRow, backFocus, newIssueButton, trackerSettingsButton },
    // handlers
    changeTracker: (next: IssueTrackerKind) => {
      setTracker(next);
      setSelectedScope(null);
      setSelected(null);
      setSection(null);
      resetFilters();
    },
    changeTeam: (next: string) => {
      if (scope) setTracker(scope.tracker);
      setSelectedScope(next);
      setSelected(null);
      setSection(null);
      resetFilters();
    },
    setState,
    setSort,
    setLabels,
    setAssignee,
    changeSearch: (value: string) => {
      setSearch(value);
      if (!value) setQuery("");
    },
    submitSearch: () => setQuery(search.trim()),
    refresh: () => void client.invalidateQueries({ queryKey }),
    loadMore: () => void list.fetchNextPage(),
    applyView: (filters: IssueViewFilters) => {
      setTracker(filters.tracker);
      setSelectedScope(filters.allLinearTeams ? ALL_LINEAR_TEAMS : filters.scope);
      setSection(null);
      setState(filters.state);
      setQuery(filters.query);
      setSearch(filters.query);
      setLabels(filters.labels);
      setAssignee(filters.assignee);
      setSort(filters.sort);
    },
    selectIssue: (issue: (typeof entries)[number], row: HTMLButtonElement) => {
      lastOpenedRow.current = row;
      setSection(null);
      setSelected(issueRef(issue));
    },
    backFromDetail: () => {
      focusBack.current = true;
      setSelected(null);
    },
    toggleLink: () => {
      resolve.reset();
      setShowLink(!showLink);
    },
    changeUrl: setUrl,
    submitUrl: () => {
      if (url.trim() && !resolve.isPending) {
        setSection(null);
        resolve.mutate(url.trim());
      }
    },
    toggleTrackerSettings: () => {
      if (section === "linear" || section === "binding") closeTrackerSettings();
      else setSection(managedTrackers ? "binding" : "linear");
    },
    openLinearSettings: () => setSection("linear"),
    closeTrackerSettings,
    onTrackerChanged,
    onLinearSaved: () => {
      onTrackerChanged();
      closeTrackerSettings();
      void refreshIssueTrackerSettings(client, environmentId, projectId);
    },
    startCreate: () => {
      create.reset();
      setCreationTeam(null);
      setSection("create");
    },
    closeCreation,
    chooseCreationTeam: setCreationTeam,
    createIssue: (fields: IssueFields) => {
      if (creationScope) create.mutate({ ...creationScope, ...fields });
    },
  };
}

export type IssueWorkspaceModel = ReturnType<typeof useIssueWorkspace>;
