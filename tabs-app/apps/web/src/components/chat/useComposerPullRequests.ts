import type { EnvironmentId, ProjectId, PullRequestListEntry } from "@tabs/contracts";
import { useDebouncedValue } from "@tanstack/react-pacer";
import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { environmentApi } from "../../connection/environmentApiRegistry";

const RESULT_LIMIT = 12;
const RECENT_LIMIT = 60;
const EMPTY_MATCHES: ComposerPullRequest[] = [];
const DEBOUNCE_MS = 180;

export type ComposerPullRequest = Pick<PullRequestListEntry, "number" | "title" | "url" | "state">;

export function composerPullRequestLink(pullRequest: ComposerPullRequest): string | null {
  const url = URL.parse(pullRequest.url);
  if (!url || !["https:", "http:"].includes(url.protocol) || url.username || url.password) {
    return null;
  }
  const destination = url.href.replaceAll("(", "%28").replaceAll(")", "%29");
  return `[#${pullRequest.number}](${destination})`;
}

export function useComposerPullRequests(input: {
  readonly environmentId: EnvironmentId | undefined;
  readonly projectId: ProjectId | undefined;
  readonly repositoryKey: string | undefined;
  /** A null query means the composer is on a different trigger. */
  readonly query: string | null;
}) {
  const { environmentId, projectId, repositoryKey } = input;
  const query = input.query?.slice(0, 200) ?? null;
  const [settledQuery] = useDebouncedValue(query, { wait: DEBOUNCE_MS });
  const numeric = query !== null && /^\d+$/u.test(query);
  const textQuery = query && !numeric ? query : null;
  const requestQuery = textQuery && settledQuery === query ? textQuery : null;
  const enabled = projectId !== undefined && query !== null;
  const list = useQuery({
    queryKey: ["composer-pull-requests", environmentId, projectId, requestQuery],
    enabled: enabled && textQuery === requestQuery,
    queryFn: async () => {
      if (projectId === undefined) throw new Error("This conversation has no project.");
      const api = await environmentApi(environmentId);
      return api.pullRequests.list({
        projectId,
        state: "all",
        limit: RECENT_LIMIT,
        ...(requestQuery ? { query: requestQuery } : {}),
      });
    },
    staleTime: 30_000,
    retry: false,
  });

  const number = numeric && settledQuery === query ? Number(query) : null;
  const repositoryRow = list.data?.entries.find((row) => row.projectId === projectId);
  const repositorySeparator = repositoryKey?.indexOf("/") ?? -1;
  const repository =
    repositoryRow?.repository ??
    (repositorySeparator > 0 ? repositoryKey?.slice(repositorySeparator + 1) : undefined);
  const host =
    repositoryRow?.host ??
    (repositorySeparator > 0 ? repositoryKey?.slice(0, repositorySeparator) : undefined);
  const hasNumber = list.data?.entries.some(
    (row) => row.projectId === projectId && row.number === number,
  );
  const exactEnabled =
    enabled &&
    number !== null &&
    Number.isSafeInteger(number) &&
    number > 0 &&
    repository !== undefined &&
    repository.length > 0 &&
    list.isSuccess &&
    !hasNumber &&
    list.data.errors.length === 0;
  const exact = useQuery({
    queryKey: ["composer-pull-request-number", environmentId, projectId, host, repository, number],
    enabled: exactEnabled,
    queryFn: async () => {
      if (!projectId || !repository || number === null)
        throw new Error("Missing pull request address.");
      const api = await environmentApi(environmentId);
      return api.pullRequests.detail({ projectId, repository, number, ...(host ? { host } : {}) });
    },
    staleTime: 30_000,
    retry: false,
  });

  const matches = useMemo(() => {
    if (!enabled || textQuery !== requestQuery || query === null) return EMPTY_MATCHES;
    const rows = (list.data?.entries ?? []).filter((row) => {
      if (row.projectId !== projectId) return false;
      if (numeric) return row.number === Number(query) || String(row.number).startsWith(query);
      if (!requestQuery) return true;
      const searchedOnHost = list.data?.providers.some(
        (provider) => provider.host === row.host && provider.searchesOnHost,
      );
      return (
        searchedOnHost || row.title.toLocaleLowerCase().includes(requestQuery.toLocaleLowerCase())
      );
    });
    const ordered: ComposerPullRequest[] =
      exactEnabled && exact.data ? [exact.data, ...rows] : rows;
    if (numeric)
      ordered.sort(
        (left, right) =>
          Number(right.number === Number(query)) - Number(left.number === Number(query)),
      );
    return ordered.slice(0, RESULT_LIMIT);
  }, [
    enabled,
    exact.data,
    exactEnabled,
    list.data,
    numeric,
    projectId,
    query,
    requestQuery,
    textQuery,
  ]);
  return {
    matches,
    isLoading:
      enabled &&
      (textQuery !== requestQuery ||
        list.isFetching ||
        (numeric && settledQuery !== query) ||
        (exactEnabled && exact.isFetching)),
    error:
      list.data?.errors[0]?.message ?? (list.isError ? "Pull requests could not be loaded." : null),
  };
}
