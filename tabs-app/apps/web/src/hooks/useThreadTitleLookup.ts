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
  return useQuery({
    queryKey: ["thread-titles", environmentId, missing],
    enabled: connected && missing.length > 0,
    retry: false,
    staleTime: 30_000,
    queryFn: async () => {
      if (environmentId === undefined || environmentConfig(environmentId) === null) return {};
      const api = await environmentApi(environmentId);
      return api.orchestration.getThreadTitles({ threadIds: missing });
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
  return useQuery({
    queryKey: ["thread-link-metadata", environmentId, supportsMetadata, missing],
    enabled: connected && missing.length > 0,
    retry: false,
    staleTime: 30_000,
    queryFn: async (): Promise<
      Readonly<Record<ThreadId, { readonly title: string; readonly projectId?: ProjectId }>>
    > => {
      if (environmentId === undefined || environmentConfig(environmentId) === null) return {};
      const api = await environmentApi(environmentId);
      if (supportsMetadata) {
        return api.orchestration.getThreadLinkMetadata({ threadIds: missing });
      }
      const titles = await api.orchestration.getThreadTitles({ threadIds: missing });
      return Object.fromEntries(Object.entries(titles).map(([id, title]) => [id, { title }]));
    },
  });
}
