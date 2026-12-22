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
import { projectScopeAtom } from "../state/customerProfiles";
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
  const scope = useAtomValue(projectScopeAtom);
  const targets = environmentIds.flatMap((environmentId) => {
    if (!scope.allowsEnvironment(environmentId)) return [];
    if (projectId && !scope.allows(environmentId, projectId)) return [];
    // A global search would return snippets from other local projects and let
    // those matches crowd this customer's results out of the server's page.
    if (!projectId && scope.isLocal(environmentId) && scope.profile.localProjectIds) {
      return scope.profile.localProjectIds.map((id) => ({
        environmentId,
        projectId: id as ProjectId,
      }));
    }
    return [{ environmentId, projectId }];
  });
  const results = useQueries({
    queries: ready
      ? targets.map(({ environmentId, projectId }) => ({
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
      const { environmentId, projectId } = targets[index]!;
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
      const { environmentId, projectId } = targets[index]!;
      return (result.data?.titleMatches ?? [])
        .filter(
          (match) =>
            (!projectId || match.projectId === projectId) && trusted(environmentId, match.threadId),
        )
        .map((match) => ({ environmentId, match }));
    }),
    pending:
      query.length >= 2 &&
      targets.length > 0 &&
      (!ready || results.some((result) => result.isPending)),
    failed: results.length > 0 && results.every((result) => result.isError),
  };
}
