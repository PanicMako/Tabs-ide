import { useEffect, useState } from "react";
import { useQueries } from "@tanstack/react-query";
import { useAtomValue } from "@effect/atom-react";
import {
  THREAD_SEARCH_QUERY_MAX_LENGTH,
  type EnvironmentId,
  type ProjectId,
} from "@tabs/contracts";
import {
  environmentApi,
  environmentTagPreferencesAtom,
} from "../connection/environmentApiRegistry";
import { hiddenThreadTags } from "../lib/threadVisibility";
import { serverConfigAtom } from "../state/settings";
import { threadTagVisibilityAtom } from "../state/threadVisibility";

export function useThreadHistorySearch(
  environmentIds: ReadonlyArray<EnvironmentId>,
  input: string,
  { projectId, archived }: { projectId?: ProjectId; archived?: boolean } = {},
) {
  const query = input.trim().slice(0, THREAD_SEARCH_QUERY_MAX_LENGTH).trim();
  const [debounced, setDebounced] = useState("");
  useEffect(() => {
    if (query.length < 2) return;
    const timeout = setTimeout(() => setDebounced(query), 160);
    return () => clearTimeout(timeout);
  }, [query]);
  const ready = query.length >= 2 && query === debounced;
  const results = useQueries({
    queries: ready
      ? environmentIds.map((environmentId) => ({
          queryKey: ["thread-history-search", environmentId, projectId, archived ?? false, query],
          queryFn: async ({ signal }: { signal: AbortSignal }) => {
            const api = await environmentApi(environmentId);
            signal.throwIfAborted();
            return api.orchestration.searchThreads(
              {
                query,
                includeTitles: true,
                ...(projectId ? { projectId } : {}),
                ...(archived === undefined ? {} : { archived }),
              },
              { signal },
            );
          },
          staleTime: 15_000,
          retry: false,
        }))
      : [],
  });
  const visibility = useAtomValue(threadTagVisibilityAtom);
  const tags = useAtomValue(environmentTagPreferencesAtom);
  const localConfig = useAtomValue(serverConfigAtom);
  const trusted = (environmentId: EnvironmentId, threadId: string) => {
    const filters =
      environmentId === (tags.primaryEnvironmentId ?? localConfig?.environment.environmentId)
        ? hiddenThreadTags(localConfig?.settings)
        : (tags.remoteTags.get(environmentId) ?? []);
    if (filters.length > 0) return visibility.allowsLinkedRow(threadId, environmentId);
    return !visibility.isHidden({ id: threadId, environmentId });
  };
  return {
    query,
    matches: results.flatMap((result, index) => {
      const environmentId = environmentIds[index]!;
      // Older servers only search active threads and do not return titleMatches.
      if (archived && !result.data?.titleMatches) return [];
      return (result.data?.matches ?? [])
        .filter(
          (match) =>
            (!projectId || match.projectId === projectId) && trusted(environmentId, match.threadId),
        )
        .map((match) => ({ environmentId, match }));
    }),
    titles: results.flatMap((result, index) => {
      const environmentId = environmentIds[index]!;
      return (result.data?.titleMatches ?? [])
        .filter(
          (match) =>
            (!projectId || match.projectId === projectId) && trusted(environmentId, match.threadId),
        )
        .map((match) => ({ environmentId, match }));
    }),
    pending:
      query.length >= 2 &&
      environmentIds.length > 0 &&
      (!ready || results.some((result) => result.isPending)),
    failed: results.length > 0 && results.every((result) => result.isError),
  };
}
