import { isTestChangedFile } from "@tabs/shared/changedFileKind";
import { useHideTestFilesStore } from "~/stores/hideTestFilesStore";
import { HideTestFilesToggle } from "../HideTestFilesToggle";
import { ReviewEvidencePanel } from "./ReviewEvidencePanel";
import { ReviewWorkflowPanel } from "./ReviewWorkflowPanel";
import type {
  NativeApi,
  ProjectId,
  PullRequestAction,
  PullRequestListEntry,
  PullRequestListInput,
  PullRequestMergeMethod,
  PullRequestReviewCommentDraft,
  PullRequestReviewThread,
  PullRequestReviewVerdict,
  PullRequestUpdateMethod,
} from "@tabs/contracts";
import { useTextFieldSpeech } from "../../speech/useTextFieldSpeech";
import { toastManager } from "../ui/toast";
import ChatMarkdown from "../ChatMarkdown";
import { PullRequestComposerTextarea } from "./PullRequestComposerTextarea";
import { PullRequestChangeBreakdownStat } from "./PullRequestChangeBreakdown";
import { PullRequestEditDialog } from "./PullRequestEditDialog";
import {
  PullRequestLabelsSection,
  PullRequestReviewersSection,
} from "./PullRequestMetadataControls";
import {
  parsePullRequestFilterSearch,
  PullRequestFilterSearch,
  type PullRequestFilterScope,
} from "./PullRequestFilterSearch";
import { SavedHostPullRequestViews } from "./SavedHostPullRequestViews";
import {
  HOST_PULL_REQUEST_SORTS,
  hostPullRequestViewsStorageKey,
  normalizeHostPullRequestViewFilters,
  sortHostPullRequestEntries,
  type HostPullRequestSort,
  type HostPullRequestStateFilter,
  type HostPullRequestViewFilters,
} from "./hostPullRequestSavedViews";
import { patchLineNumbers, splitPatchByFile, type PatchFile } from "./hostPatch";
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { useVirtualizer } from "@tanstack/react-virtual";
import { ExternalLinkIcon } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

import { Button } from "../ui/button";
import { SimpleSelect } from "../ui/simple-select";
import { Details, Summary } from "../ui/disclosure";

type StateFilter = HostPullRequestStateFilter;
const FILTERS: ReadonlyArray<{ value: StateFilter; label: string }> = [
  { value: "open", label: "Open" },
  { value: "merged", label: "Merged" },
  { value: "closed", label: "Closed" },
  { value: "all", label: "All" },
];

/** Hosts whose pull requests the git layer cannot read, and so are listed through the server. */
export const HOST_PULL_REQUEST_PROVIDERS: ReadonlySet<string> = new Set([
  "forgejo",
  "gitcafe",
  "tanstack-source",
  "cursor-origin",
]);

export function isHostPullRequestProvider(provider: string | null | undefined): boolean {
  return provider !== null && provider !== undefined && HOST_PULL_REQUEST_PROVIDERS.has(provider);
}

function hostLabel(provider: string): string {
  if (provider === "tanstack-source") return "TanStack Source";
  return provider === "gitcafe"
    ? "GitCafe"
    : provider === "cursor-origin"
      ? "Cursor Origin"
      : "Forgejo";
}

/**
 * The pull requests of a project on a host the git layer has no support for. Rows come from the
 * server's own pull-request service and drive host-supported actions, reviews, and metadata.
 */
export function HostPullRequestsPanel({
  api,
  projectId,
  provider,
  branchName,
  environmentId,
  filterScope,
}: {
  api: NativeApi | null;
  projectId: ProjectId | null;
  provider: string;
  branchName: string;
  environmentId?: string | undefined;
  filterScope?: PullRequestFilterScope | null;
}) {
  const [state, setState] = useState<StateFilter>("open");
  const [sort, setSort] = useState<HostPullRequestSort>("updated");
  const [openNumber, setOpenNumber] = useState<number | null>(null);
  const [searchInput, setSearchInput] = useState("");
  const [searchQuery, setSearchQuery] = useState("");
  const search = parsePullRequestFilterSearch(searchQuery);
  const submitSearch = (value: string) => {
    setSearchQuery(value.trim());
    setOpenNumber(null);
  };
  const queryClient = useQueryClient();
  const query = useInfiniteQuery({
    queryKey: [
      "host-pull-requests",
      environmentId,
      projectId,
      provider,
      state,
      search.filters,
      search.text,
    ],
    enabled: api !== null && projectId !== null,
    initialPageParam: undefined as PullRequestListInput["cursors"],
    queryFn: ({ pageParam }) =>
      api!.pullRequests.list({
        ...(pageParam === undefined ? {} : { cursors: pageParam }),
        state,
        projectId: projectId!,
        limit: 50,
        ...(search.filters ? { filters: search.filters } : {}),
        ...(search.text ? { query: search.text } : {}),
      }),
    getNextPageParam: (last, _pages, _lastParam, previous) => {
      const cursors = last.nextCursors ?? {};
      const keys = Object.keys(cursors);
      if (
        keys.length === 0 ||
        previous.some(
          (page) =>
            page &&
            Object.keys(page).length === keys.length &&
            keys.every((key) => page[key] === cursors[key]),
        )
      )
        return undefined;
      return cursors;
    },
    staleTime: 15_000,
  });

  const entriesById = new Map<string, PullRequestListEntry>();
  for (const page of query.data?.pages ?? []) {
    for (const entry of page.entries) {
      const key = `${entry.host}/${entry.repository}#${entry.number}`;
      if (!entriesById.has(key)) entriesById.set(key, entry);
    }
  }
  const listedEntries = sortHostPullRequestEntries([...entriesById.values()], sort);
  const first = listedEntries[0];
  const scope: PullRequestFilterScope | null = first
    ? { projectId: first.projectId, host: first.host, repository: first.repository }
    : (filterScope ?? (projectId ? { projectId } : null));
  const exact =
    search.reference && scope?.host && scope.repository
      ? {
          projectId: scope.projectId,
          host: scope.host,
          repository: scope.repository,
          number: search.reference,
        }
      : null;
  const entries =
    search.reference === undefined
      ? listedEntries
      : listedEntries.filter((entry) => entry.number === search.reference);
  const firstPage = query.data?.pages[0];
  const failure = firstPage?.errors[0]?.message ?? firstPage?.providers[0]?.detail ?? null;
  // A saved view names the exact list query, so applying one moves the query onto those controls.
  const viewFilters: HostPullRequestViewFilters = { state, query: searchQuery, sort };
  const applyViewFilters = (next: HostPullRequestViewFilters) => {
    const normalized = normalizeHostPullRequestViewFilters(next);
    setState(normalized.state);
    setSort(normalized.sort);
    setSearchQuery(normalized.query);
    setSearchInput(normalized.query);
    setOpenNumber(null);
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <div role="group" aria-label="Pull request state" className="flex items-center gap-1">
          {FILTERS.map((filter) => (
            <Button
              key={filter.value}
              size="sm"
              variant={state === filter.value ? "secondary" : "ghost"}
              aria-pressed={state === filter.value}
              onClick={() => setState(filter.value)}
            >
              {filter.label}
            </Button>
          ))}
        </div>
        <SimpleSelect
          aria-label="Sort pull requests"
          size="xs"
          value={sort}
          onValueChange={(next) => setSort(next as HostPullRequestSort)}
          options={HOST_PULL_REQUEST_SORTS.map((option) => ({
            value: option.value,
            label: option.label,
          }))}
        />
        <span className="text-xs text-muted-foreground">{hostLabel(provider)}</span>
        <div className="ms-auto">
          <SavedHostPullRequestViews
            storageKey={hostPullRequestViewsStorageKey({ environmentId, projectId, provider })}
            filters={api !== null && projectId !== null ? viewFilters : null}
            onApply={applyViewFilters}
          />
        </div>
      </div>
      <form
        role="search"
        aria-label="Search pull requests"
        className="flex items-center gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          submitSearch(searchInput);
        }}
      >
        <PullRequestFilterSearch
          api={api}
          environmentId={environmentId}
          scope={scope}
          value={searchInput}
          onValueChange={setSearchInput}
          onSelect={submitSearch}
          placeholder="Search title, author:, label:, or #number"
        />
        {searchQuery ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => {
              setSearchInput("");
              submitSearch("");
            }}
          >
            Clear
          </Button>
        ) : null}
      </form>

      {exact && api ? (
        <HostPullRequestDetail
          key={exact.number}
          api={api}
          projectId={exact.projectId}
          repository={exact.repository}
          host={exact.host}
          number={exact.number}
          environmentId={environmentId}
          showHeading
          onChanged={() => void queryClient.invalidateQueries({ queryKey: ["host-pull-requests"] })}
        />
      ) : query.isLoading ? (
        <p className="text-xs text-muted-foreground">Loading pull requests…</p>
      ) : query.isError && !firstPage ? (
        <p className="wrap-anywhere text-xs text-destructive-foreground">
          {query.error instanceof Error ? query.error.message : "Could not read pull requests."}
        </p>
      ) : entries.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          {failure ??
            (searchQuery
              ? "No matching pull requests in this repository."
              : `No ${state === "all" ? "" : `${state} `}pull requests in this repository.`)}
        </p>
      ) : (
        <ul aria-label="Pull requests">
          {entries.map((entry) => (
            <li
              key={`${entry.host}/${entry.repository}#${entry.number}`}
              className="flex flex-wrap items-start justify-between gap-3 rounded-lg border border-border/70 bg-card p-3"
            >
              <div className="min-w-0 flex-[1_1_12rem] space-y-0.5">
                <p className="wrap-anywhere text-sm font-medium text-foreground [font-family:var(--font-row,var(--font-sans))]">
                  <span className="text-muted-foreground [font-family:var(--font-ui-meta,var(--font-sans))]">
                    #{entry.number}
                  </span>{" "}
                  {entry.title}
                </p>
                <p className="truncate text-xs text-muted-foreground [font-family:var(--font-ui-meta,var(--font-sans))]">
                  {entry.headBranch} → {entry.baseBranch}
                  {entry.headBranch === branchName ? " · this branch" : ""}
                  {entry.author ? ` · @${entry.author.login}` : ""}
                  {entry.isDraft ? " · draft" : ""}
                </p>
              </div>
              <div className="ms-auto flex max-w-full flex-wrap items-center justify-end gap-2">
                <span className="text-xs capitalize text-muted-foreground">{entry.state}</span>
                {entry.additions || entry.deletions ? (
                  <PullRequestChangeBreakdownStat
                    api={api}
                    environmentId={environmentId}
                    reference={{
                      projectId: entry.projectId,
                      repository: entry.repository,
                      host: entry.host,
                      number: entry.number,
                    }}
                    additions={entry.additions}
                    deletions={entry.deletions}
                    className="text-xs"
                  />
                ) : null}
                <Button
                  size="sm"
                  variant="ghost"
                  aria-expanded={openNumber === entry.number}
                  onClick={() => setOpenNumber(openNumber === entry.number ? null : entry.number)}
                >
                  {openNumber === entry.number ? "Hide" : "Details"}
                </Button>
                <a
                  href={entry.url}
                  target="_blank"
                  rel="noreferrer"
                  data-link-target="system"
                  aria-label={`Open pull request ${entry.number} on ${hostLabel(provider)}`}
                  className="text-muted-foreground hover:text-foreground"
                >
                  <ExternalLinkIcon className="size-3.5" />
                </a>
              </div>
              {openNumber === entry.number && api !== null && projectId !== null ? (
                <div className="min-w-0 basis-full pt-2">
                  <HostPullRequestDetail
                    key={JSON.stringify([
                      environmentId,
                      projectId,
                      entry.host,
                      entry.repository,
                      entry.number,
                    ])}
                    api={api}
                    projectId={projectId}
                    repository={entry.repository}
                    host={entry.host}
                    number={entry.number}
                    environmentId={environmentId}
                    onChanged={() =>
                      void queryClient.invalidateQueries({ queryKey: ["host-pull-requests"] })
                    }
                  />
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {!exact && query.hasNextPage && (
        <div className="space-y-2">
          {query.isFetchNextPageError && (
            <p role="alert" className="text-xs text-destructive-foreground">
              Could not load more pull requests.
            </p>
          )}
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={query.isFetching}
            onClick={() => void query.fetchNextPage()}
          >
            {query.isFetchingNextPage ? "Loading more…" : "Load more pull requests"}
          </Button>
        </div>
      )}
    </div>
  );
}

const ACTION_LABELS: Partial<Record<PullRequestAction, string>> = {
  merge: "Merge",
  "enable-auto-merge": "Enable auto-merge",
  "disable-auto-merge": "Disable auto-merge",
  close: "Close",
  reopen: "Reopen",
  ready: "Mark ready",
  draft: "Convert to draft",
  "update-branch": "Update branch",
};

/** One pull request on a host the git layer cannot read: description, conversation and actions. */
export function HostPullRequestDetail({
  api,
  projectId,
  repository,
  host,
  number,
  environmentId,
  showHeading = false,
  onChanged,
}: {
  api: NativeApi;
  projectId: ProjectId;
  repository: string;
  host: string;
  number: number;
  environmentId?: string | undefined;
  showHeading?: boolean;
  onChanged: () => void;
}) {
  const ref = { projectId, repository, host, number };
  const detailQuery = useQuery({
    queryKey: ["host-pull-request", environmentId, projectId, host, repository, number],
    queryFn: () => api.pullRequests.detail(ref),
  });
  const activityQuery = useQuery({
    queryKey: ["host-pull-request-activity", environmentId, projectId, host, repository, number],
    queryFn: () => api.pullRequests.activity(ref),
  });
  const [body, setBody] = useState("");
  const [mergeMethod, setMergeMethod] = useState<PullRequestMergeMethod | null>(null);
  const [updateMethod, setUpdateMethod] = useState<PullRequestUpdateMethod | null>(null);
  const [busy, setBusy] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const [editing, setEditing] = useState<{ id: string; body: string } | null>(null);
  const [tab, setTab] = useState<"overview" | "files" | "checks" | "evidence">("overview");
  const [drafts, setDrafts] = useState<ReadonlyArray<PullRequestReviewCommentDraft>>([]);
  const [reviewedHead, setReviewedHead] = useState<string>();
  const [verdict, setVerdict] = useState<PullRequestReviewVerdict>("comment");
  const [reviewBody, setReviewBody] = useState("");
  const scope = JSON.stringify([environmentId, projectId, host, repository, number]);
  const detail = detailQuery.data;
  const github = detail?.provider === "github";
  const displayedHead = github ? detail.headSha : undefined;
  const reviewHeadChanged = reviewedHead !== undefined && reviewedHead !== displayedHead;
  const reviewHeadUnavailable = github && displayedHead === undefined;
  const rememberReviewHead = () => {
    if (displayedHead !== undefined) setReviewedHead((head) => head ?? displayedHead);
  };
  const updateReviewBody = (text: string) => {
    rememberReviewHead();
    setReviewBody(text);
  };
  const reviewSpeech = useTextFieldSpeech({
    scope,
    label: "review summary",
    text: reviewBody,
    onTextChange: updateReviewBody,
    disabled: busy,
    maxLength: 65_536,
  });
  const commentSpeech = useTextFieldSpeech({
    scope,
    label: "pull request comment",
    text: body,
    onTextChange: setBody,
    disabled: busy,
    maxLength: 65_536,
  });
  const [labelSuggestions, setLabelSuggestions] = useState<ReadonlyArray<string> | undefined>(
    undefined,
  );
  const [reviewerSuggestions, setReviewerSuggestions] = useState<ReadonlyArray<string> | undefined>(
    undefined,
  );

  const activity = activityQuery.data;
  const reloadReviewHead = async () => {
    await api.pullRequests.invalidate?.({ reference: ref }).catch(() => undefined);
    await detailQuery.refetch();
  };

  const attempt = async (title: string, work: () => Promise<void>) => {
    setBusy(true);
    try {
      await work();
      setLabelSuggestions(undefined);
      setReviewerSuggestions(undefined);
      await Promise.all([detailQuery.refetch(), activityQuery.refetch()]);
      onChanged();
      return true;
    } catch (error) {
      toastManager.add({
        type: "error",
        title,
        description: error instanceof Error ? error.message : String(error),
      });
      return false;
    } finally {
      setBusy(false);
    }
  };

  if (detailQuery.isLoading)
    return (
      <p role="status" className="text-xs text-muted-foreground">
        Loading pull request…
      </p>
    );
  if (detail === undefined)
    return (
      <p role="alert" className="text-xs text-destructive-foreground">
        {detailQuery.error instanceof Error
          ? detailQuery.error.message
          : "Could not read this pull request."}
      </p>
    );

  const permissions = detail.viewerPermissions;
  const methods = (["merge", "squash", "rebase"] as const).filter(
    (candidate) =>
      detail.capabilities.mergeMethods.includes(candidate) && detail.mergeCapabilities[candidate],
  );
  const fallbackMethods = (["merge", "squash", "rebase"] as const).filter((candidate) =>
    detail.capabilities.mergeMethods.includes(candidate),
  );
  const selectableMergeMethods = methods.length > 0 ? methods : fallbackMethods;
  const method = mergeMethod ?? selectableMergeMethods[0] ?? undefined;
  const updateMethods = permissions.updateMethods ?? detail.capabilities.updateMethods ?? [];
  const chosenUpdateMethod = updateMethod ?? updateMethods[0] ?? undefined;
  const actions = permissions.actions.filter((action) => ACTION_LABELS[action] !== undefined);
  const canEditPullRequest = detail.capabilities.edit?.changeRequest === true;
  const canEditLabels = detail.capabilities.labels === true && permissions.labels !== false;
  const canRequestReviewers = detail.capabilities.reviewers.request && permissions.requestReviewers;

  const loadLabelSuggestions = () => {
    if (!canEditLabels || labelSuggestions !== undefined) return;
    void api.pullRequests
      .labelCandidates(ref)
      .then((list) =>
        setLabelSuggestions(
          list.candidates.filter((candidate) => !candidate.isApplied).map((c) => c.name),
        ),
      )
      .catch(() => undefined);
  };

  const loadReviewerSuggestions = () => {
    if (
      !canRequestReviewers ||
      !detail.capabilities.reviewers.listCandidates ||
      reviewerSuggestions !== undefined
    ) {
      return;
    }
    void api.pullRequests
      .reviewerCandidates(ref)
      .then((list) =>
        setReviewerSuggestions(
          list.candidates.filter((candidate) => !candidate.isRequested).map((c) => c.login),
        ),
      )
      .catch(() => undefined);
  };

  const tabs = (
    <div className="space-y-2">
      {showHeading ? (
        <h3 className="wrap-anywhere text-sm font-medium text-foreground">
          <span className="text-muted-foreground">#{number}</span> {detail.title}
        </h3>
      ) : null}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <div
          role="tablist"
          aria-label="Pull request sections"
          className="flex flex-wrap items-center gap-1"
        >
          {(
            [
              ["overview", "Overview"],
              ["files", `Files (${detail.changedFiles})`],
              ["checks", `Checks (${detail.checks.length})`],
              ["evidence", "Evidence"],
            ] as const
          ).map(([value, label]) => (
            <Button
              key={value}
              role="tab"
              aria-selected={tab === value}
              size="sm"
              variant={tab === value ? "secondary" : "ghost"}
              onClick={() => setTab(value)}
            >
              {label}
            </Button>
          ))}
        </div>
        <PullRequestChangeBreakdownStat
          api={api}
          environmentId={environmentId}
          reference={ref}
          additions={detail.additions}
          deletions={detail.deletions}
          eager
        />
        {canEditPullRequest ? (
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => setEditOpen(true)}>
            Edit
          </Button>
        ) : null}
      </div>
    </div>
  );

  if (tab === "evidence") {
    return (
      <div className="space-y-4 border-t border-border/60 pt-3">
        {tabs}
        <ReviewEvidencePanel api={api} reference={ref} environmentId={environmentId} />
        <ReviewWorkflowPanel api={api} reference={ref} environmentId={environmentId} />
      </div>
    );
  }

  if (tab === "files")
    return (
      <div className="space-y-3 border-t border-border/60 pt-3 text-xs">
        {tabs}
        {detail.capabilities.diff ? (
          <HostPullRequestFiles
            key={displayedHead}
            api={api}
            refInput={{
              ...ref,
              ...(displayedHead === undefined ? {} : { expectedHeadSha: displayedHead }),
            }}
            canInline={
              detail.capabilities.review.inlineComment &&
              permissions.comment &&
              !reviewHeadChanged &&
              !reviewHeadUnavailable
            }
            drafts={drafts}
            onLoad={rememberReviewHead}
            onReadFailed={() => void reloadReviewHead()}
            onDraft={(draft) => {
              rememberReviewHead();
              setDrafts((current) => [...current, draft]);
            }}
            onRemoveDraft={(index) =>
              setDrafts((current) => current.filter((_, position) => position !== index))
            }
          />
        ) : (
          <p className="text-muted-foreground">This host does not provide a diff.</p>
        )}
      </div>
    );
  if (tab === "checks")
    return (
      <div className="space-y-3 border-t border-border/60 pt-3 text-xs">
        {tabs}
        {detail.checks.length === 0 ? (
          <p className="text-muted-foreground">No checks reported.</p>
        ) : (
          <ul className="space-y-1" aria-label="Checks">
            {detail.checks.map((check) => (
              <li
                key={check.name}
                className="flex items-center justify-between gap-3 rounded-md border border-border/70 px-2 py-1.5"
              >
                <span className="truncate font-medium">
                  {check.url ? (
                    <a
                      href={check.url}
                      target="_blank"
                      rel="noreferrer"
                      className="hover:underline"
                    >
                      {check.name}
                    </a>
                  ) : (
                    check.name
                  )}
                  {check.required ? (
                    <span className="ml-1.5 text-muted-foreground">required</span>
                  ) : null}
                </span>
                <span className="shrink-0 capitalize text-muted-foreground">
                  {check.status.replaceAll("-", " ")}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
    );

  return (
    <div className="space-y-3 border-t border-border/60 pt-3 text-xs">
      {tabs}
      {detail.body ? (
        <ChatMarkdown text={detail.body} cwd={detail.workspaceRoot} />
      ) : (
        <p className="text-muted-foreground">No description provided.</p>
      )}

      {detail.autoMergeEnabled === true || detail.baseComparison === "behind" ? (
        <p className="text-muted-foreground">
          {detail.autoMergeEnabled === true
            ? `Auto-merge enabled (${detail.autoMergeMethod ?? "merge"})`
            : null}
          {detail.autoMergeEnabled === true && detail.baseComparison === "behind" ? " · " : null}
          {detail.baseComparison === "behind" ? "Branch is behind base" : null}
        </p>
      ) : null}

      {canRequestReviewers || detail.reviewers.length > 0 ? (
        <PullRequestReviewersSection
          reviewers={detail.reviewers.map((reviewer) => ({
            login: reviewer.login,
            ...(reviewer.avatarUrl ? { avatarUrl: reviewer.avatarUrl } : {}),
          }))}
          isOpen={detail.state === "open"}
          isPending={busy}
          supportsAction={(action) =>
            (action === "add_reviewer" || action === "remove_reviewer") && canRequestReviewers
          }
          suggestions={reviewerSuggestions}
          onRequestSuggestions={loadReviewerSuggestions}
          onAddReviewer={(id) =>
            attempt("Could not request reviewer", () =>
              api.pullRequests.requestReviewers({
                ...ref,
                reviewers: [{ id, kind: "user" }],
                requested: true,
              }),
            )
          }
          onRemoveReviewer={(id) =>
            attempt("Could not remove reviewer", () =>
              api.pullRequests.requestReviewers({
                ...ref,
                reviewers: [{ id, kind: "user" }],
                requested: false,
              }),
            )
          }
        />
      ) : null}

      {canEditLabels || detail.labels.length > 0 ? (
        <PullRequestLabelsSection
          labels={detail.labels.map((label) => ({
            name: label.name,
            ...(label.color ? { color: label.color } : {}),
          }))}
          isOpen={canEditLabels}
          isPending={busy}
          supportsAction={(action) =>
            (action === "add_label" || action === "remove_label") && canEditLabels
          }
          suggestions={labelSuggestions}
          onRequestSuggestions={loadLabelSuggestions}
          onAddLabel={(name) =>
            attempt("Could not add label", () =>
              api.pullRequests.setLabels({ ...ref, labels: [name], applied: true }),
            )
          }
          onRemoveLabel={(name) =>
            attempt("Could not remove label", () =>
              api.pullRequests.setLabels({ ...ref, labels: [name], applied: false }),
            )
          }
        />
      ) : null}

      {actions.length > 0 ? (
        <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Actions">
          {selectableMergeMethods.length > 1 &&
          (actions.includes("merge") || actions.includes("enable-auto-merge")) ? (
            <SimpleSelect
              aria-label="Merge method"
              size="xs"
              value={method ?? ""}
              onValueChange={(next) => setMergeMethod(next as PullRequestMergeMethod)}
              options={selectableMergeMethods.map((candidate) => ({
                value: candidate,
                label: candidate,
              }))}
            />
          ) : null}
          {updateMethods.length > 1 && actions.includes("update-branch") ? (
            <SimpleSelect
              aria-label="Update branch method"
              size="xs"
              value={chosenUpdateMethod ?? ""}
              onValueChange={(next) => setUpdateMethod(next as PullRequestUpdateMethod)}
              options={updateMethods.map((candidate) => ({
                value: candidate,
                label: candidate,
              }))}
            />
          ) : null}
          {actions.map((action) => (
            <Button
              key={action}
              size="sm"
              variant={action === "merge" ? "secondary" : "outline"}
              disabled={busy}
              onClick={() =>
                void attempt(`Could not ${action.replaceAll("-", " ")}`, () =>
                  api.pullRequests.runAction({
                    ...ref,
                    action,
                    ...((action === "merge" || action === "enable-auto-merge") && method
                      ? { mergeMethod: method }
                      : {}),
                    ...(action === "update-branch" && chosenUpdateMethod
                      ? { updateMethod: chosenUpdateMethod }
                      : {}),
                  }),
                )
              }
            >
              {ACTION_LABELS[action]}
            </Button>
          ))}
        </div>
      ) : null}

      {(activity?.reviewThreads ?? []).length > 0 ? (
        <div className="space-y-2">
          <h4 className="font-semibold uppercase tracking-wider text-muted-foreground">
            Review threads ({activity?.reviewThreads.length})
          </h4>
          {(activity?.reviewThreads ?? []).map((thread) => (
            <HostReviewThread
              key={thread.id}
              thread={thread}
              canReply={detail.capabilities.review.reply && permissions.comment}
              canResolve={detail.capabilities.review.resolve && permissions.resolve}
              busy={busy}
              onReply={(text) =>
                attempt("Could not reply", () =>
                  api.pullRequests.replyToThread({ ...ref, threadId: thread.id, body: text }),
                )
              }
              onResolve={() =>
                void attempt("Could not change the thread", () =>
                  api.pullRequests.setThreadResolution({
                    ...ref,
                    threadId: thread.id,
                    resolved: !thread.isResolved,
                  }),
                )
              }
            />
          ))}
        </div>
      ) : null}

      <div className="space-y-2">
        <h4 className="font-semibold uppercase tracking-wider text-muted-foreground">
          Conversation ({activity?.commentCount ?? 0})
        </h4>
        {(activity?.comments ?? []).map((comment) => {
          const own =
            detail.viewer !== undefined &&
            comment.author?.login === detail.viewer &&
            comment.kind === "issue-comment" &&
            detail.capabilities.edit?.comment === true;
          return (
            <div key={comment.id} className="rounded-lg border border-border/70 bg-background p-2">
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold">@{comment.author?.login ?? "unknown"}</span>
                {own && editing?.id !== comment.id ? (
                  <button
                    type="button"
                    className="text-muted-foreground hover:text-foreground"
                    aria-label={`Edit comment by ${comment.author?.login}`}
                    onClick={() => setEditing({ id: comment.id, body: comment.body })}
                  >
                    Edit
                  </button>
                ) : null}
              </div>
              {editing?.id === comment.id ? (
                <div className="mt-1 space-y-1.5">
                  <textarea
                    aria-label="Edit comment"
                    value={editing.body}
                    onChange={(event) => setEditing({ id: comment.id, body: event.target.value })}
                    rows={4}
                    className="w-full rounded-md border border-border bg-background px-2 py-1.5"
                  />
                  <div className="flex gap-1.5">
                    <Button
                      size="sm"
                      disabled={busy || editing.body.trim().length === 0}
                      onClick={() =>
                        void attempt("Could not edit the comment", () =>
                          api.pullRequests.updateComment({
                            ...ref,
                            commentId: comment.id,
                            kind: "issue-comment",
                            body: editing.body,
                          }),
                        ).then((ok) => (ok ? setEditing(null) : undefined))
                      }
                    >
                      Save
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => setEditing(null)}>
                      Cancel
                    </Button>
                  </div>
                </div>
              ) : (
                <div className="mt-1 text-foreground/90">
                  <ChatMarkdown text={comment.body} cwd={detail.workspaceRoot} />
                </div>
              )}
            </div>
          );
        })}
      </div>

      {permissions.verdicts.length > 0 && detail.state === "open" ? (
        <div className="space-y-1.5 rounded-lg border border-border/70 p-2">
          <h4 className="font-semibold uppercase tracking-wider text-muted-foreground">
            Submit a review
          </h4>
          {reviewHeadChanged ? (
            <div className="flex flex-wrap items-center gap-2">
              <p role="status">
                The pull request changed. Review the new diff before submitting.
                {drafts.length > 0 && " Pending line comments belong to the previous revision."}
              </p>
              <Button
                size="sm"
                variant="ghost"
                disabled={busy || reviewHeadUnavailable}
                onClick={() => {
                  setReviewedHead(undefined);
                  setDrafts([]);
                  setTab("files");
                }}
              >
                {drafts.length > 0
                  ? "Clear line comments and review latest"
                  : "Review latest changes"}
              </Button>
            </div>
          ) : reviewHeadUnavailable ? (
            <p role="status">GitHub did not return the pull request revision. Reload to review.</p>
          ) : displayedHead === undefined ? null : (
            <p className="text-muted-foreground">
              Reviewing revision <code>{displayedHead.slice(0, 12)}</code>
            </p>
          )}
          {drafts.length > 0 && !reviewHeadChanged ? (
            <p className="text-muted-foreground">
              {drafts.length} pending line comment{drafts.length === 1 ? "" : "s"} from the Files
              tab will be sent with this review.
            </p>
          ) : null}
          <textarea
            ref={reviewSpeech.fieldRef}
            aria-label="Review summary"
            value={reviewBody}
            maxLength={65_536}
            readOnly={reviewSpeech.readOnly}
            disabled={busy}
            onFocus={rememberReviewHead}
            onChange={(event) => updateReviewBody(event.target.value)}
            rows={3}
            placeholder="Summary (optional for an approval)"
            className="w-full rounded-md border border-border bg-background px-2 py-1.5"
          />
          <div className="flex items-center gap-2">
            {reviewSpeech.controls}
            <SimpleSelect
              aria-label="Review verdict"
              size="xs"
              value={verdict}
              onValueChange={(next) => {
                rememberReviewHead();
                setVerdict(next as PullRequestReviewVerdict);
              }}
              options={permissions.verdicts.map((candidate) => ({
                value: candidate,
                label: candidate.replace("-", " "),
              }))}
            />
            <Button
              size="sm"
              disabled={
                busy ||
                reviewSpeech.preparing ||
                reviewHeadChanged ||
                reviewHeadUnavailable ||
                (verdict !== "approve" &&
                  !reviewSpeech.readOnly &&
                  !reviewBody.trim() &&
                  drafts.length === 0)
              }
              onClick={async () => {
                if (reviewHeadChanged || reviewHeadUnavailable) return;
                const expectedHeadSha = reviewedHead ?? displayedHead;
                rememberReviewHead();
                const summary = await reviewSpeech.finish();
                if (
                  summary === null ||
                  (verdict !== "approve" && !summary.trim() && drafts.length === 0)
                )
                  return;
                const saved = await attempt("Could not submit the review", () =>
                  api.pullRequests.submitReview({
                    ...ref,
                    ...(expectedHeadSha === undefined ? {} : { expectedHeadSha }),
                    verdict,
                    body: summary,
                    comments: drafts,
                  }),
                );
                if (saved) {
                  setReviewBody("");
                  setDrafts([]);
                  setReviewedHead(undefined);
                } else if (expectedHeadSha !== undefined) {
                  void reloadReviewHead();
                }
              }}
            >
              Submit review
            </Button>
          </div>
        </div>
      ) : null}

      {permissions.comment ? (
        <div className="space-y-1.5">
          <PullRequestComposerTextarea
            textareaRef={commentSpeech.fieldRef}
            value={body}
            onValueChange={setBody}
            maxLength={65_536}
            readOnly={commentSpeech.readOnly}
            disabled={busy}
            placeholder="Write a comment…"
            className="min-h-16 w-full rounded-lg border border-border bg-background p-2 text-xs"
            support={{
              mentions: detail.capabilities.mentions === true,
              referenceSigils: detail.capabilities.referenceSigils ?? [],
            }}
            searchMentions={(query) =>
              api.pullRequests
                .authorCandidates({ projectId, repository, host, query })
                .then((list) => list.candidates)
            }
            searchReferences={(query, sigil) =>
              api.pullRequests
                .referenceCandidates({ projectId, repository, host, query, sigil })
                .then((list) => list.candidates)
            }
          />
          <div className="flex items-center gap-2">
            {commentSpeech.controls}
            <Button
              size="sm"
              disabled={
                busy || commentSpeech.preparing || (!body.trim() && !commentSpeech.readOnly)
              }
              onClick={async () => {
                const text = await commentSpeech.finish();
                if (!text?.trim()) return;
                const saved = await attempt("Could not post the comment", () =>
                  api.pullRequests.comment({ ...ref, body: text }),
                );
                if (saved) setBody("");
              }}
            >
              Comment
            </Button>
          </div>
        </div>
      ) : null}

      {canEditPullRequest ? (
        <PullRequestEditDialog
          open={editOpen}
          onOpenChange={setEditOpen}
          prNumber={number}
          initialTitle={detail.title}
          initialBody={detail.body}
          isPending={busy}
          cwd={detail.workspaceRoot}
          onSave={async (nextTitle, nextBody) => {
            const titleChanged = nextTitle !== detail.title;
            const bodyChanged = nextBody !== detail.body;
            if (!titleChanged && !bodyChanged) {
              setEditOpen(false);
              return true;
            }
            const ok = await attempt("Could not update the pull request", () =>
              api.pullRequests.update({
                ...ref,
                ...(titleChanged ? { title: nextTitle } : {}),
                ...(bodyChanged ? { body: nextBody } : {}),
              }),
            );
            if (ok) setEditOpen(false);
            return ok;
          }}
        />
      ) : null}
    </div>
  );
}

/** The patch of one pull request, a slice at a time and a file at a time. */
function HostPullRequestFiles({
  api,
  refInput,
  canInline,
  drafts,
  onLoad,
  onReadFailed,
  onDraft,
  onRemoveDraft,
}: {
  api: NativeApi;
  refInput: Parameters<NativeApi["pullRequests"]["diff"]>[0];
  canInline: boolean;
  drafts: ReadonlyArray<PullRequestReviewCommentDraft>;
  onLoad: () => void;
  onReadFailed: () => void;
  onDraft: (draft: PullRequestReviewCommentDraft) => void;
  onRemoveDraft: (index: number) => void;
}) {
  const [files, setFiles] = useState<ReadonlyArray<PatchFile>>([]);
  const hideTestFiles = useHideTestFilesStore((state) => state.hidden);
  const [cursor, setCursor] = useState<string | null>(null);
  const [started, setStarted] = useState(false);
  const [loading, setLoading] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const loadVersion = useRef(0);
  useEffect(
    () => () => {
      loadVersion.current += 1;
    },
    [],
  );

  const load = async (from: string | null) => {
    const version = ++loadVersion.current;
    setLoading(true);
    setFailure(null);
    try {
      const slice = await api.pullRequests.diff({
        ...refInput,
        ...(from === null ? {} : { cursor: from }),
      });
      if (version !== loadVersion.current) return;
      setFiles((current) => [...current, ...splitPatchByFile(slice.patch)]);
      setCursor(slice.nextCursor);
      setStarted(true);
      onLoad();
    } catch (error) {
      if (version !== loadVersion.current) return;
      setFailure(error instanceof Error ? error.message : "Could not read the diff.");
      if (refInput.expectedHeadSha !== undefined) onReadFailed();
    } finally {
      if (version === loadVersion.current) setLoading(false);
    }
  };

  if (!started)
    return (
      <div className="space-y-1.5">
        {failure ? <p className="text-destructive-foreground">{failure}</p> : null}
        <Button size="sm" variant="outline" disabled={loading} onClick={() => void load(null)}>
          {loading ? "Loading…" : "Load changes"}
        </Button>
      </div>
    );

  const testFiles = new Set(
    files.filter((file) => isTestChangedFile(file.path)).map((file) => file.path),
  );
  const draftPaths = new Set(drafts.map((draft) => draft.path));
  const shownFiles = hideTestFiles
    ? files.filter((file) => draftPaths.has(file.path) || !testFiles.has(file.path))
    : files;

  return (
    <div className="space-y-2">
      <HideTestFilesToggle
        testFileCount={testFiles.size}
        hiddenFileCount={files.length - shownFiles.length}
      />
      {shownFiles.length === 0 ? (
        <p className="text-muted-foreground">
          {files.length > 0 ? "All loaded changes are hidden." : "No changes reported."}
        </p>
      ) : null}
      {shownFiles.map((file) => (
        <HostPullRequestFile
          key={file.path}
          file={file}
          canInline={canInline}
          drafts={drafts}
          onDraft={onDraft}
          onRemoveDraft={onRemoveDraft}
        />
      ))}
      {failure ? <p className="text-destructive-foreground">{failure}</p> : null}
      {cursor !== null ? (
        <Button size="sm" variant="outline" disabled={loading} onClick={() => void load(cursor)}>
          {loading ? "Loading…" : "Load more files"}
        </Button>
      ) : null}
    </div>
  );
}

function HostPullRequestFile({
  file,
  canInline,
  drafts,
  onDraft,
  onRemoveDraft,
}: {
  file: PatchFile;
  canInline: boolean;
  drafts: ReadonlyArray<PullRequestReviewCommentDraft>;
  onDraft: (draft: PullRequestReviewCommentDraft) => void;
  onRemoveDraft: (index: number) => void;
}) {
  const [open, setOpen] = useState(false);
  const [visited, setVisited] = useState(false);
  const shown = useMemo(
    () => (visited && canInline ? patchLineNumbers(file.text) : null),
    [canInline, file.text, visited],
  );

  return (
    <Details
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) setVisited(true);
      }}
      className="rounded-md border border-border/70"
    >
      <Summary className="flex cursor-pointer items-center justify-between gap-3 px-2 py-1.5">
        <span className="truncate font-mono">{file.path}</span>
        <span className="shrink-0 text-muted-foreground">
          +{file.additions} −{file.deletions}
        </span>
      </Summary>
      {open && <HostPatchLines file={file} />}
      {shown && (
        <InlineCommentForm
          path={file.path}
          shown={shown}
          onDraft={onDraft}
          drafts={drafts.filter((draft) => draft.path === file.path)}
          allDrafts={drafts}
          onRemoveDraft={onRemoveDraft}
        />
      )}
    </Details>
  );
}

const PATCH_ROW_HEIGHT = 16;
const MAX_RENDERED_PATCH_LINES = 200;

function HostPatchLines({ file }: { file: PatchFile }) {
  const viewport = useRef<HTMLDivElement>(null);
  const lines = useMemo(() => file.text.split("\n"), [file.text]);
  const virtual = lines.length > MAX_RENDERED_PATCH_LINES;
  const virtualizer = useVirtualizer({
    enabled: virtual,
    count: lines.length,
    getScrollElement: () => viewport.current,
    estimateSize: () => PATCH_ROW_HEIGHT,
    overscan: 10,
  });
  const row = (index: number) => {
    const line = lines[index]!;
    const tone =
      line.startsWith("+") && !line.startsWith("+++")
        ? "text-emerald-600 dark:text-emerald-400"
        : line.startsWith("-") && !line.startsWith("---")
          ? "text-red-600 dark:text-red-400"
          : line.startsWith("@@")
            ? "text-muted-foreground"
            : undefined;
    return <span className={tone}>{line || " "}</span>;
  };
  return (
    <div
      ref={viewport}
      role="region"
      aria-label={`Diff for ${file.path}`}
      tabIndex={0}
      className="max-h-96 overflow-auto border-t border-border/70 font-mono text-[11px] leading-4 focus-visible:outline-1 focus-visible:outline-ring"
    >
      <pre className="min-w-max p-2">
        {virtual ? (
          <span className="relative block" style={{ height: virtualizer.getTotalSize() }}>
            {virtualizer.getVirtualItems().map(({ index, key, start }) => (
              <span key={key} style={{ position: "absolute", top: start }}>
                {row(index)}
              </span>
            ))}
          </span>
        ) : (
          lines.map((_, index) => (
            <span key={index} className="block">
              {row(index)}
            </span>
          ))
        )}
      </pre>
    </div>
  );
}

/** A line comment held until the review is sent, so a half-written review is never visible. */
function InlineCommentForm({
  path,
  shown,
  onDraft,
  drafts,
  allDrafts,
  onRemoveDraft,
}: {
  path: string;
  shown: ReturnType<typeof patchLineNumbers>;
  onDraft: (draft: PullRequestReviewCommentDraft) => void;
  drafts: ReadonlyArray<PullRequestReviewCommentDraft>;
  allDrafts: ReadonlyArray<PullRequestReviewCommentDraft>;
  onRemoveDraft: (index: number) => void;
}) {
  const [line, setLine] = useState("");
  const [side, setSide] = useState<"new" | "old">("new");
  const [text, setText] = useState("");
  const lineNumber = Number(line);
  const lineSpeech = useTextFieldSpeech<HTMLInputElement>({
    scope: JSON.stringify([path, line, side]),
    label: "inline review comment",
    text,
    onTextChange: setText,
    maxLength: 65_536,
  });
  // A comment can only go on a line the patch shows, on the side it shows it.
  const onDiff =
    side === "new"
      ? shown.added.has(lineNumber) || shown.context.has(lineNumber)
      : shown.removed.has(lineNumber);
  const validLine = Number.isInteger(lineNumber) && lineNumber > 0 && onDiff;

  return (
    <div className="space-y-1.5 border-t border-border/70 p-2">
      {drafts.map((draft) => (
        <div
          key={`${draft.path}:${JSON.stringify(draft.position)}:${draft.body}`}
          className="flex gap-2"
        >
          <span className="text-muted-foreground">
            {draft.position.kind === "deleted"
              ? `old line ${draft.position.oldLine}`
              : draft.position.kind === "added"
                ? `line ${draft.position.newLine}`
                : `line ${draft.position.newLine}`}
          </span>
          <span className="min-w-0 flex-1 truncate">{draft.body}</span>
          <button
            type="button"
            className="text-muted-foreground hover:text-foreground"
            onClick={() => onRemoveDraft(allDrafts.indexOf(draft))}
          >
            Remove
          </button>
        </div>
      ))}
      <div className="flex flex-wrap items-center gap-1.5">
        <input
          aria-label={`Line number in ${path}`}
          inputMode="numeric"
          placeholder="Line"
          value={line}
          onChange={(event) => setLine(event.target.value)}
          className="h-7 w-16 rounded-md border border-border bg-background px-2"
        />
        <SimpleSelect
          aria-label="Side of the diff"
          size="xs"
          value={side}
          onValueChange={(next) => setSide(next as "new" | "old")}
          options={[
            { value: "new", label: "added / new" },
            { value: "old", label: "removed / old" },
          ]}
        />
        <input
          ref={lineSpeech.fieldRef}
          aria-label={`Comment on ${path}`}
          placeholder="Line comment"
          value={text}
          readOnly={lineSpeech.readOnly}
          maxLength={65_536}
          onChange={(event) => setText(event.target.value)}
          className="h-7 min-w-40 flex-1 rounded-md border border-border bg-background px-2"
        />
        {lineSpeech.controls}
        {line !== "" && !onDiff ? (
          <span className="basis-full text-destructive-foreground">
            That line is not in this diff.
          </span>
        ) : null}
        <Button
          size="sm"
          variant="outline"
          disabled={!validLine || lineSpeech.preparing || (!text.trim() && !lineSpeech.readOnly)}
          onClick={async () => {
            const body = await lineSpeech.finish();
            if (!body?.trim()) return;
            onDraft({
              path,
              position:
                side === "new"
                  ? shown.added.has(lineNumber)
                    ? { kind: "added", newLine: lineNumber }
                    : {
                        kind: "context",
                        oldLine: shown.context.get(lineNumber) ?? lineNumber,
                        newLine: lineNumber,
                        side: "right",
                      }
                  : { kind: "deleted", oldLine: lineNumber },
              body,
            });
            setLine("");
            setText("");
          }}
        >
          Add to review
        </Button>
      </div>
    </div>
  );
}

/** One review conversation: its comments, a reply box, and resolve where the host allows it. */
function HostReviewThread({
  thread,
  canReply,
  canResolve,
  busy,
  onReply,
  onResolve,
}: {
  thread: PullRequestReviewThread;
  canReply: boolean;
  canResolve: boolean;
  busy: boolean;
  onReply: (body: string) => Promise<boolean>;
  onResolve: () => void;
}) {
  const [reply, setReply] = useState("");
  const replySpeech = useTextFieldSpeech<HTMLInputElement>({
    scope: thread.id,
    label: "review thread reply",
    text: reply,
    onTextChange: setReply,
    disabled: busy || !canReply,
    maxLength: 65_536,
  });
  return (
    <div className="rounded-lg border border-border/70 bg-background p-2">
      <div className="flex items-center justify-between gap-2">
        <span className="truncate font-mono">
          {thread.path}
          {thread.line ? `:${thread.line}` : ""}
          {thread.isOutdated ? " · outdated" : ""}
          {thread.isResolved ? " · resolved" : ""}
        </span>
        {canResolve ? (
          <Button size="sm" variant="ghost" disabled={busy} onClick={onResolve}>
            {thread.isResolved ? "Unresolve" : "Resolve"}
          </Button>
        ) : null}
      </div>
      <div className="mt-1 space-y-1.5">
        {thread.comments.map((comment) => (
          <div key={comment.id}>
            <span className="font-semibold">@{comment.author?.login ?? "unknown"}</span>
            <span className="ml-2 text-foreground/90">{comment.body}</span>
          </div>
        ))}
      </div>
      {canReply ? (
        <div className="mt-1.5 flex gap-1.5">
          <input
            ref={replySpeech.fieldRef}
            aria-label={`Reply in ${thread.path}`}
            value={reply}
            readOnly={replySpeech.readOnly}
            maxLength={65_536}
            disabled={busy}
            onChange={(event) => setReply(event.target.value)}
            placeholder="Reply…"
            className="h-7 min-w-0 flex-1 rounded-md border border-border bg-background px-2"
          />
          {replySpeech.controls}
          <Button
            size="sm"
            variant="outline"
            disabled={busy || replySpeech.preparing || (!reply.trim() && !replySpeech.readOnly)}
            onClick={async () => {
              const body = await replySpeech.finish();
              if (body?.trim() && (await onReply(body))) setReply("");
            }}
          >
            Reply
          </Button>
        </div>
      ) : null}
    </div>
  );
}
