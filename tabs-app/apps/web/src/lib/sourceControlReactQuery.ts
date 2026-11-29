import { useAtomValue } from "@effect/atom-react";
import type { ServerConfig } from "@tabs/contracts";
import { useQuery } from "@tanstack/react-query";
import { environmentApi, remoteEnvironmentConfigsAtom } from "~/connection/environmentApiRegistry";
import { ensureNativeApi } from "~/nativeApi";

export function useSourceControlDiscovery(environmentId?: string | null, enabled = true) {
  return useQuery({
    queryKey: ["source-control-discovery", environmentId ?? null],
    queryFn: async () => {
      const api = environmentId == null ? ensureNativeApi() : await environmentApi(environmentId);
      return api.server.discoverSourceControl();
    },
    enabled,
    staleTime: 30_000,
  });
}

export function useSourceControlEnvironmentConfig(
  environmentId: string | null,
  primaryConfig: ServerConfig | null,
): ServerConfig | null {
  return useAtomValue(remoteEnvironmentConfigsAtom, (configs) =>
    environmentId === null || environmentId === primaryConfig?.environment.environmentId
      ? primaryConfig
      : (configs.get(environmentId) ?? null),
  );
}
