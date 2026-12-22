import type { ServerProvider } from "@tabs/contracts";
import { useEffect, useState } from "react";
import { remainingTone } from "../../lib/providerUsageDisplay";
import type { ProviderRailUsage } from "./providerRailUsage";
import "./providerUsageRing.css";

// The menu can stay open across a reset. Use one clock for all accounts and
// stop it when the picker closes or there are no more countdowns.
export function useProviderUsageClock(open: boolean, providers: readonly ServerProvider[]) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!open) return;
    let timer: number | undefined;
    function refresh() {
      const current = Date.now();
      setNow(current);
      let nextReset = Infinity;
      for (const provider of providers) {
        for (const { resetsAt } of provider.usageLimits?.windows ?? []) {
          if (!resetsAt) continue;
          const reset = Date.parse(resetsAt);
          if (reset > current) nextReset = Math.min(reset, nextReset);
        }
      }
      if (Number.isFinite(nextReset)) {
        timer = window.setTimeout(refresh, Math.min(60_000, nextReset - current));
      }
    }
    refresh();
    return () => window.clearTimeout(timer);
  }, [open, providers]);
  return now;
}

/** One ring per account. The most restrictive window determines the arc. */
export function ProviderUsageRing({
  usage,
}: {
  usage: Pick<ProviderRailUsage, "remaining" | "tone">;
}) {
  return (
    <span aria-hidden="true" data-provider-meter="ring" data-usage-tone={usage.tone}>
      <svg viewBox="0 0 44 44" fill="none" className="size-full" strokeWidth="2">
        <circle cx="22" cy="22" r="20" stroke="var(--usage-track)" />
        {usage.remaining > 0 && (
          <circle
            cx="22"
            cy="22"
            r="20"
            stroke="currentColor"
            pathLength="100"
            transform="rotate(-90 22 22)"
            strokeLinecap="round"
            strokeDasharray={`${usage.remaining} 100`}
          />
        )}
      </svg>
    </span>
  );
}

export function ProviderUsageDetails({
  title,
  usage,
}: {
  title: string;
  usage: ProviderRailUsage;
}) {
  return (
    <div className="provider-usage-details">
      <div className="flex items-center justify-between gap-2">
        <strong className="min-w-0 text-[13px] font-semibold wrap-anywhere">{title}</strong>
        <span className="text-[11.5px] text-muted-foreground">Remaining</span>
      </div>
      {usage.windows.map(({ label, remaining, reset }, index) => (
        <div key={index} data-usage-tone={remainingTone(remaining)}>
          <div className="flex justify-between gap-2 font-medium">
            <span className="min-w-0 wrap-anywhere">{label}</span>
            <span className="font-semibold text-(--usage-ink)">{remaining}%</span>
          </div>
          <div className="provider-usage-track" aria-hidden="true">
            <div style={{ width: `${remaining}%` }} />
          </div>
          {reset && (
            <div className="mt-0.5 text-[11px] text-muted-foreground first-letter:uppercase">
              {reset}
            </div>
          )}
        </div>
      ))}
    </div>
  );
}
