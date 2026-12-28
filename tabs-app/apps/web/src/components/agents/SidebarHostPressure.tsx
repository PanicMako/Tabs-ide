import { useQuery } from "@tanstack/react-query";
import { TriangleAlertIcon } from "lucide-react";
import { useCallback, useSyncExternalStore } from "react";
import {
  connectedEnvironmentApi,
  onEnvironmentApiRegistryEvent,
} from "../../connection/environmentApiRegistry";
import { useT } from "../../i18n/I18nProvider";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { HostPressureWarning } from "./HostPressureWarning";
import { hostPressureWarningKinds } from "./hostPressure";
import { deriveHostPressureFromTelemetry } from "./hostPressureFromTelemetry";

const formatBytes = new Intl.NumberFormat(undefined, {
  style: "unit",
  unit: "gigabyte",
  maximumFractionDigits: 1,
}).format;

export function SidebarHostPressure({
  environmentId,
  label,
}: {
  environmentId: string;
  label: string;
}) {
  const t = useT();
  const subscribe = useCallback(
    (notify: () => void) =>
      onEnvironmentApiRegistryEvent((event) => {
        if (event.environmentId === environmentId) notify();
      }),
    [environmentId],
  );
  const api = useSyncExternalStore(
    subscribe,
    () => connectedEnvironmentApi(environmentId),
    () => null,
  );
  const { data } = useQuery({
    queryKey: ["sidebarHostResources", environmentId],
    queryFn: async () => (await api?.server.getHostResources?.()) ?? null,
    enabled: Boolean(api?.server.getHostResources),
    refetchInterval: 30_000,
    staleTime: 15_000,
    retry: false,
  });
  const pressure = deriveHostPressureFromTelemetry({
    snapshot: data ?? null,
    connected: api !== null,
    now: Date.now(),
  });
  if (!pressure) return null;
  const kinds = hostPressureWarningKinds(pressure);
  if (kinds.length === 0) return null;
  return (
    <div className="shrink-0 border-t border-border/50 px-2 py-1">
      <Popover>
        <PopoverTrigger className="flex h-8 w-full items-center gap-2 rounded-lg px-2.5 text-xs text-muted-foreground hover:bg-accent/40 hover:text-foreground">
          <TriangleAlertIcon aria-hidden="true" className="size-3.5 text-amber-500" />
          {t("Low memory on {machine}", { machine: label })}
        </PopoverTrigger>
        <PopoverPopup side="top" align="start" className="w-64 text-xs">
          <HostPressureWarning
            strained={[{ environmentId, label, pressure, kinds }]}
            formatBytes={(bytes) => formatBytes(bytes / 1e9)}
          />
        </PopoverPopup>
      </Popover>
    </div>
  );
}
