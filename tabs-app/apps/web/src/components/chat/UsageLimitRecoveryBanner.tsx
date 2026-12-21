import { useEffect, useState } from "react";
import { ArrowRightIcon, GaugeIcon } from "lucide-react";
import type { OrchestrationV2LimitRecoveryUpdate, ServerProvider } from "@tabs/contracts";
import type { TimestampFormat } from "@tabs/contracts/settings";
import {
  usageLimitActions,
  type ThreadUsageLimit,
} from "@tabs/client-runtime/state/usage-limit-recovery";
import {
  humanizeProviderSlug,
  resolveProviderInstanceDisplayName,
} from "@tabs/client-runtime/state/provider-instance-display";
import { useT } from "~/i18n/I18nProvider";
import { formatUpcomingTimestamp } from "../../timestampFormat";
import { Alert, AlertDescription, AlertTitle } from "../ui/alert";
import { Button } from "../ui/button";
import { MotionEnter } from "../ui/motion-enter";
import { toastManager } from "../ui/toast";

type Action = "continue" | "resume" | "snooze";

export function availableForContinuation(provider: ServerProvider) {
  return (
    provider.enabled &&
    provider.installed &&
    provider.availability !== "unavailable" &&
    provider.capabilities?.agentSessions !== "unsupported" &&
    provider.auth.status !== "unauthenticated" &&
    provider.auth.status !== "authenticated_unentitled"
  );
}

export function UsageLimitRecoveryBanner({
  limit,
  providers,
  selected,
  timestampFormat,
  busy,
  onSwitch,
  onContinue,
  onChange,
}: {
  limit: ThreadUsageLimit;
  providers: readonly ServerProvider[];
  selected: ServerProvider | null;
  timestampFormat: TimestampFormat;
  busy: boolean;
  onSwitch: () => void;
  onContinue: () => Promise<void>;
  onChange: (choice: OrchestrationV2LimitRecoveryUpdate) => Promise<void>;
}) {
  const t = useT();
  const [pending, setPending] = useState<Action | null>(null);
  const [now, setNow] = useState(Date.now);
  const state = usageLimitActions(limit, now);
  const { nextDeadlineMs, displayAt, resetAt, resumes, snoozed } = state;
  useEffect(() => {
    if (nextDeadlineMs === null) return;
    // Long monthly windows can exceed the platform's signed 32-bit timer range.
    const refresh = () => setNow(Date.now());
    const timer = window.setTimeout(
      refresh,
      Math.min(2_147_483_647, Math.max(0, nextDeadlineMs - Date.now()) + 1),
    );
    window.addEventListener("focus", refresh);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("focus", refresh);
    };
  }, [nextDeadlineMs, now]);

  const source = providers.find((row) => row.instanceId === limit.instanceId);
  const name = source
    ? resolveProviderInstanceDisplayName(source)
    : humanizeProviderSlug(limit.instanceId);
  const alternate =
    selected && selected.instanceId !== limit.instanceId && availableForContinuation(selected);
  const hasAlternate = providers.some(
    (entry) => entry.instanceId !== limit.instanceId && availableForContinuation(entry),
  );
  const disabled = busy || pending !== null || limit.blocked;
  const time = displayAt ? formatUpcomingTimestamp(displayAt, timestampFormat, now) : "";
  const zone = displayAt
    ? new Intl.DateTimeFormat(undefined, { timeZoneName: "short" })
        .formatToParts(new Date(displayAt))
        .find((part) => part.type === "timeZoneName")?.value
    : "";
  const when = [time, zone].filter(Boolean).join(" ");
  const description = !displayAt
    ? t("No reset time available")
    : resumes && Date.parse(displayAt) <= now
      ? t("Waiting to retry")
      : resumes
        ? t("Resumes {when}", { when })
        : state.resetPassed
          ? t("Reset time passed")
          : state.retry
            ? t("Retry {when}", { when })
            : t("Resets {when}", { when });

  async function run(action: Action) {
    if (disabled) return;
    setPending(action);
    try {
      if (action === "continue") return await onContinue();
      if (!resetAt) return;
      if (action === "snooze" && !snoozed && Date.parse(resetAt) <= Date.now()) {
        setNow(Date.now());
        throw new Error(t("The reset time has passed."));
      }
      await onChange({
        runId: limit.runId,
        resetAt,
        ...(action === "resume" ? { autoResume: !resumes } : { snooze: !snoozed }),
      });
    } catch (error) {
      toastManager.add({
        type: "error",
        title:
          action === "continue"
            ? t("Could not continue this thread")
            : t("Could not update recovery"),
        description: error instanceof Error ? error.message : t("Try again."),
      });
    } finally {
      setPending(null);
    }
  }

  return (
    <MotionEnter className="pt-3">
      <Alert
        variant="warning"
        role="status"
        data-usage-limit-recovery=""
        className="items-start gap-2.5 bg-popover px-4 py-3 shadow-sm"
      >
        <GaugeIcon aria-hidden="true" className="mt-0.5" />
        <AlertTitle className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
          <span className="min-w-0 truncate" title={limit.error ?? undefined}>
            {t("{name} usage limit reached", { name })}
          </span>
          <span className="text-xs font-normal text-foreground/80">
            {displayAt ? <time dateTime={displayAt}>{description}</time> : description}
          </span>
        </AlertTitle>
        {!limit.blocked && (
          <AlertDescription className="mt-1.5">
            <div className="-ml-1 flex min-w-0 flex-wrap items-center gap-1">
              {alternate ||
              ((!displayAt || state.resetPassed) &&
                !resumes &&
                selected &&
                availableForContinuation(selected)) ? (
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  className="max-w-full"
                  disabled={disabled}
                  onClick={() => void run("continue")}
                >
                  <span className="truncate">
                    {pending === "continue"
                      ? t("Continuing…")
                      : alternate && selected
                        ? t("Continue with {name}", {
                            name: resolveProviderInstanceDisplayName(selected),
                          })
                        : t("Retry now")}
                  </span>
                  <ArrowRightIcon aria-hidden="true" />
                </Button>
              ) : null}
              {hasAlternate && (
                <Button
                  type="button"
                  size="xs"
                  variant={alternate ? "ghost" : "outline"}
                  disabled={disabled}
                  onClick={onSwitch}
                >
                  {t("Switch account")}
                </Button>
              )}
              {state.canSchedule && (!state.resetPassed || resumes) && (
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  disabled={disabled}
                  onClick={() => void run("resume")}
                >
                  {pending === "resume"
                    ? t("Saving…")
                    : resumes
                      ? t("Cancel auto-resume")
                      : t("Resume at reset")}
                </Button>
              )}
              {state.canSchedule && !state.otherSnooze && !state.resetPassed && (
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  disabled={disabled}
                  onClick={() => void run("snooze")}
                >
                  {pending === "snooze"
                    ? t("Saving…")
                    : snoozed
                      ? t("Wake now")
                      : t("Snooze until reset")}
                </Button>
              )}
            </div>
          </AlertDescription>
        )}
      </Alert>
    </MotionEnter>
  );
}
