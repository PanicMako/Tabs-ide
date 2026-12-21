import type { runtimeModeTarget } from "@tabs/client-runtime/state/runtime-mode-limits";
import { useQuery } from "@tanstack/react-query";
import { environmentApi } from "../connection/environmentApiRegistry";

export function useProviderRuntimeModeLimits(target: ReturnType<typeof runtimeModeTarget>) {
  const query = useQuery({
    queryKey: target?.key ?? ["server", "runtime-mode-limits", "inactive"],
    enabled: target !== null,
    queryFn: async () => {
      if (!target) return [];
      const api = await environmentApi(target.environmentId);
      return (await api.server.getProviderRuntimeModeLimits?.(target.input))?.limits ?? [];
    },
    staleTime: 5_000,
    gcTime: 60_000,
    retry: false,
  });
  return {
    limits: target && !query.isError ? (query.data ?? []) : [],
    onOpen: () => {
      if (target && Date.now() - query.dataUpdatedAt >= 5_000)
        void query.refetch({ cancelRefetch: false });
    },
  };
}
