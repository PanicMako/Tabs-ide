import * as Schema from "effect/Schema";

/**
 * The list controls a saved view of a host's pull requests remembers: which state list is open,
 * the submitted search (qualifiers included), and the order the rows are drawn in.
 */
export const HostPullRequestViewFilters = Schema.Struct({
  state: Schema.Literals(["open", "merged", "closed", "all"]),
  query: Schema.String,
  sort: Schema.Literals(["updated", "newest", "oldest"]),
});
export type HostPullRequestViewFilters = typeof HostPullRequestViewFilters.Type;

export type HostPullRequestStateFilter = HostPullRequestViewFilters["state"];
export type HostPullRequestSort = HostPullRequestViewFilters["sort"];

export const HOST_PULL_REQUEST_SORTS: ReadonlyArray<{
  value: HostPullRequestSort;
  label: string;
}> = [
  { value: "updated", label: "Recently updated" },
  { value: "newest", label: "Newest" },
  { value: "oldest", label: "Oldest" },
];

export const HOST_PULL_REQUEST_VIEW_NAME_MAX_LENGTH = 80;
const QUERY_MAX_LENGTH = 200;

const HostPullRequestView = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  filters: HostPullRequestViewFilters,
});
export type HostPullRequestView = typeof HostPullRequestView.Type;
export const HostPullRequestViews = Schema.Array(HostPullRequestView);
export type HostPullRequestViews = typeof HostPullRequestViews.Type;
export const EMPTY_HOST_PULL_REQUEST_VIEWS: HostPullRequestViews = [];

/**
 * Views belong to one project on one host, mirroring the isolation of the panel's own list
 * query: a project never reads or overwrites another project's saved views.
 */
export function hostPullRequestViewsStorageKey(scope: {
  environmentId?: string | undefined;
  projectId?: string | null | undefined;
  provider: string;
}): string {
  return `tabs.pullRequests.savedViews:${JSON.stringify([
    scope.environmentId ?? null,
    scope.projectId ?? null,
    scope.provider,
  ])}`;
}

/**
 * Coerces a stored or applied view into the canonical filters, so an older or hand-edited entry
 * can never carry a state or sort the panel does not offer.
 */
export function normalizeHostPullRequestViewFilters(
  value:
    | {
        readonly state?: unknown;
        readonly query?: unknown;
        readonly sort?: unknown;
      }
    | null
    | undefined,
): HostPullRequestViewFilters {
  const state = value?.state;
  const sort = value?.sort;
  return {
    state: state === "merged" || state === "closed" || state === "all" ? state : "open",
    query: typeof value?.query === "string" ? value.query.trim().slice(0, QUERY_MAX_LENGTH) : "",
    sort: sort === "newest" || sort === "oldest" ? sort : "updated",
  };
}

export function hostPullRequestViewMatches(
  view: Pick<HostPullRequestView, "filters">,
  filters: HostPullRequestViewFilters,
): boolean {
  return (
    JSON.stringify(normalizeHostPullRequestViewFilters(view.filters)) ===
    JSON.stringify(normalizeHostPullRequestViewFilters(filters))
  );
}

/** The view the list shows as chosen: the one picked or last matched, else the first match. */
export function selectHostPullRequestView(
  views: HostPullRequestViews,
  selectedId: string | null,
  matches: (view: HostPullRequestView) => boolean,
): { readonly view: HostPullRequestView | undefined; readonly modified: boolean } {
  const selected = views.find((view) => view.id === selectedId);
  if (selected) return { view: selected, modified: !matches(selected) };
  return { view: views.find(matches), modified: false };
}

export function hostPullRequestViewNameError(
  name: string,
  views: HostPullRequestViews,
  editingId?: string,
): string | null {
  const trimmed = name.trim();
  if (!trimmed) return "Enter a name for this view.";
  if (trimmed.length > HOST_PULL_REQUEST_VIEW_NAME_MAX_LENGTH)
    return `Use ${HOST_PULL_REQUEST_VIEW_NAME_MAX_LENGTH} characters or fewer.`;
  return views.some(
    (view) =>
      view.id !== editingId && view.name.toLocaleLowerCase() === trimmed.toLocaleLowerCase(),
  )
    ? "A view with this name already exists."
    : null;
}

/**
 * Orders the rows the loaded pages already hold. Hosts page by state and search, never by sort,
 * so the choice applies to what has been fetched rather than to one page at a time.
 */
export function sortHostPullRequestEntries<
  T extends { readonly createdAt: string; readonly updatedAt: string },
>(entries: readonly T[], sort: HostPullRequestSort): T[] {
  const compare =
    sort === "newest"
      ? (a: T, b: T) => b.createdAt.localeCompare(a.createdAt)
      : sort === "oldest"
        ? (a: T, b: T) => a.createdAt.localeCompare(b.createdAt)
        : (a: T, b: T) => b.updatedAt.localeCompare(a.updatedAt);
  return entries.toSorted(compare);
}
