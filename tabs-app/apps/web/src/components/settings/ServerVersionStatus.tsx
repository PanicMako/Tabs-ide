import { useSyncExternalStore } from "react";
import {
  environmentConfig,
  getPrimaryEnvironmentId,
  onEnvironmentApiRegistryEvent,
} from "~/connection/environmentApiRegistry";
import { useT } from "~/i18n/I18nProvider";

export function ServerVersionStatus({ environmentId }: { readonly environmentId?: string } = {}) {
  const t = useT();
  const version = useSyncExternalStore(
    onEnvironmentApiRegistryEvent,
    () => {
      const id = environmentId ?? getPrimaryEnvironmentId();
      return id === null ? null : (environmentConfig(id)?.environment.serverVersion ?? null);
    },
    () => null,
  );

  return (
    <div
      className="text-xs text-muted-foreground/80 tabular-nums"
      style={{ fontFamily: "var(--font-supporting, var(--font-sans))" }}
      role="status"
    >
      {version
        ? t("Last reported server version {version}", { version })
        : t("Server version unavailable")}
    </div>
  );
}
