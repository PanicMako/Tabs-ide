import {
  isProviderAvailable,
  type ServerProvider,
  type ServerProviderUsageWindow,
} from "@tabs/contracts";
import { formatResetsIn, limitsNotice, remainingPercent } from "@tabs/shared/usageLimits";

import { remainingTone, type ProviderUsageTone } from "../../lib/providerUsageDisplay";

export interface ProviderRailUsageWindow {
  readonly label: string;
  readonly remaining: number;
  readonly reset: string | null;
}

export interface ProviderRailUsage {
  readonly remaining: number;
  readonly tone: ProviderUsageTone;
  readonly windows: readonly ProviderRailUsageWindow[];
  readonly description: string;
}

function appliesToAccount(window: ServerProviderUsageWindow, provider: ServerProvider) {
  if (!window.modelIds && !window.providerIds) return true;
  // This rail compares accounts before a model is chosen. A scoped window
  // needs at least one model on this instance satisfying both restrictions.
  return provider.models.some(
    ({ slug }) =>
      (!window.modelIds || window.modelIds.includes(slug)) &&
      (!window.providerIds || window.providerIds.includes(slug.split("/")[0] ?? "")),
  );
}

/** Use only this instance's reported limits. Missing readings never imply an empty or full plan. */
export function providerRailUsage(
  provider: ServerProvider | undefined,
  now: number,
): ProviderRailUsage | null {
  if (
    !provider?.enabled ||
    !provider.installed ||
    !isProviderAvailable(provider) ||
    provider.status === "disabled" ||
    provider.auth.status === "unauthenticated" ||
    provider.auth.status === "authenticated_unentitled" ||
    provider.capabilities?.agentSessions === "unsupported" ||
    !provider.usageLimits ||
    limitsNotice(provider.usageLimits) !== null
  )
    return null;

  const current = provider.usageLimits.windows.filter(
    (window) =>
      Number.isFinite(window.usedPercent) &&
      window.usedPercent >= 0 &&
      window.usedPercent <= 100 &&
      (window.resetsAt === undefined || Date.parse(window.resetsAt) > now) &&
      appliesToAccount(window, provider),
  );
  // Match the plan selection in exhaustedUsageWindow. Codex's separate
  // individual credit pool does not limit an account with active plan windows.
  const hasPlan =
    provider.driver === "codex" && current.some(({ id }) => id === "primary" || id === "secondary");
  const windows = current
    .filter(({ id }) => !hasPlan || id !== "individual")
    .sort((left, right) => right.usedPercent - left.usedPercent)
    .map((window) => ({
      label:
        window.kind === "session" && window.windowDurationMins === 300 && window.label === "Session"
          ? "5 hours"
          : window.label,
      remaining: remainingPercent(window),
      reset: formatResetsIn(window, now),
    }));
  const tightest = windows[0];
  if (!tightest) return null;
  return {
    remaining: tightest.remaining,
    tone: remainingTone(tightest.remaining),
    windows,
    description: windows
      .map(
        ({ label, remaining, reset }) => `${label} ${remaining}% left${reset ? `, ${reset}` : ""}.`,
      )
      .join(" "),
  };
}
