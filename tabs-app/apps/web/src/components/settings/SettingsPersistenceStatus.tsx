import { useSettingsPersistence } from "../../hooks/useSettings";
import { useDirtyDraftSources } from "../../state/settingsDraftRegistry";
import { useT } from "../../i18n/I18nProvider";
import { Button } from "../ui/button";
import { cn } from "~/lib/utils";

export function SettingsPersistenceStatus({ className }: { readonly className?: string }) {
  const t = useT();
  const persistence = useSettingsPersistence();
  const dirtySources = useDirtyDraftSources();
  const isAnyDraftDirty = dirtySources.length > 0;

  // Failed persistence takes precedence over everything and exposes Retry
  if (persistence.status === "failed") {
    return (
      <div
        aria-live="polite"
        aria-atomic="true"
        role="status"
        className={cn("flex items-center gap-2 text-xs", className)}
      >
        <div className="flex min-w-0 items-center gap-1.5 text-destructive font-medium">
          <span className="wrap-anywhere">{t("Failed to save")}</span>
          {persistence.retry && (
            <Button
              size="xs"
              variant="outline"
              className="h-6 px-2 text-xs text-foreground border-destructive/40 hover:bg-destructive/10"
              onClick={() => {
                void persistence.retry?.();
              }}
            >
              {t("Retry")}
            </Button>
          )}
        </div>
      </div>
    );
  }

  // Active persistence activity
  if (persistence.status === "saving") {
    return (
      <div
        aria-live="polite"
        aria-atomic="true"
        role="status"
        className={cn("flex items-center gap-2 text-xs", className)}
      >
        <span className="text-muted-foreground">{t("Saving...")}</span>
      </div>
    );
  }

  // Auto-save debounce pending
  if (persistence.status === "pending") {
    return (
      <div
        aria-live="polite"
        aria-atomic="true"
        role="status"
        className={cn("flex items-center gap-2 text-xs", className)}
      >
        <span className="text-muted-foreground">{t("Auto-save pending...")}</span>
      </div>
    );
  }

  // If any registered draft is dirty, display contextual section names and never an unqualified "Saved"
  if (isAnyDraftDirty) {
    const labels = dirtySources.map((s) => s.label || s.sourceId).join(", ");
    const message = labels ? t("Unsaved changes ({labels})", { labels }) : t("Unsaved changes");
    return (
      <div
        aria-live="polite"
        aria-atomic="true"
        role="status"
        className={cn("min-w-0 max-w-[min(14rem,100%)] text-xs", className)}
      >
        <span className="block truncate text-amber-500 font-medium" title={message}>
          {message}
        </span>
      </div>
    );
  }

  // Clean auto-save state
  if (persistence.status === "saved") {
    return (
      <div
        aria-live="polite"
        aria-atomic="true"
        role="status"
        className={cn("flex items-center gap-2 text-xs", className)}
      >
        <span className="text-muted-foreground">{t("Saved")}</span>
      </div>
    );
  }

  return null;
}
