import { useAtomValue } from "@effect/atom-react";
import { projectScopeAtom } from "../state/customerProfiles";
import type { ProjectId, ThreadId } from "@tabs/contracts";
import { useQuery } from "@tanstack/react-query";
import { useSyncExternalStore } from "react";
import {
  environmentApi,
  environmentConfig,
  onEnvironmentApiRegistryEvent,
} from "../connection/environmentApiRegistry";

export function useThreadEnvironmentConnected(environmentId: string | undefined): boolean {
  return useSyncExternalStore(
    onEnvironmentApiRegistryEvent,
    () => environmentId !== undefined && environmentConfig(environmentId) !== null,
    () => false,
  );
}

/** Queries are keyed by the owning environment and the bounded set of missing shell IDs. */
export function useThreadTitleLookup(
  environmentId: string | undefined,
  connected: boolean,
  missing: readonly ThreadId[],
) {
  const scope = useAtomValue(projectScopeAtom);
  const localSelection = scope.isLocal(environmentId) ? scope.profile.localProjectIds : null;
  const allowed = scope.allowsEnvironment(environmentId);
  return useQuery({
    queryKey: ["thread-titles", environmentId, missing, localSelection, allowed],
    enabled: connected && missing.length > 0 && allowed,
    retry: false,
    staleTime: 30_000,
    queryFn: async () => {
      if (environmentId === undefined || environmentConfig(environmentId) === null) return {};
      const api = await environmentApi(environmentId);
      if (!localSelection) return api.orchestration.getThreadTitles({ threadIds: missing });
      if (!environmentConfig(environmentId)?.environment.capabilities.threadLinkMetadata) return {};
      const metadata = await api.orchestration.getThreadLinkMetadata({ threadIds: missing });
      return Object.fromEntries(
        Object.entries(metadata)
          .filter(([, item]) => scope.allows(environmentId, item.projectId))
          .map(([id, item]) => [id, item.title]),
      );
    },
  });
}

export function useThreadLinkLookup(
  environmentId: string | undefined,
  connected: boolean,
  missing: readonly ThreadId[],
) {
  const supportsMetadata = useSyncExternalStore(
    onEnvironmentApiRegistryEvent,
    () =>
      environmentId !== undefined &&
      environmentConfig(environmentId)?.environment?.capabilities.threadLinkMetadata === true,
    () => false,
  );
  const scope = useAtomValue(projectScopeAtom);
  const localSelection = scope.isLocal(environmentId) ? scope.profile.localProjectIds : null;
  const allowed = scope.allowsEnvironment(environmentId);
  return useQuery({
    queryKey: [
      "thread-link-metadata",
      environmentId,
      supportsMetadata,
      missing,
      localSelection,
      allowed,
    ],
    enabled: connected && missing.length > 0 && allowed,
    retry: false,
    staleTime: 30_000,
    queryFn: async (): Promise<
      Readonly<Record<ThreadId, { readonly title: string; readonly projectId?: ProjectId }>>
    > => {
      if (environmentId === undefined || environmentConfig(environmentId) === null) return {};
      const api = await environmentApi(environmentId);
      if (supportsMetadata) {
        const metadata = await api.orchestration.getThreadLinkMetadata({ threadIds: missing });
        if (!localSelection) return metadata;
        return Object.fromEntries(
          Object.entries(metadata).filter(([, item]) =>
            scope.allows(environmentId, item.projectId),
          ),
        );
      }
      if (localSelection) return {};
      const titles = await api.orchestration.getThreadTitles({ threadIds: missing });
      return Object.fromEntries(Object.entries(titles).map(([id, title]) => [id, { title }]));
    },
  });
}
