import { EraserIcon, Minimize2Icon } from "lucide-react";

import { formatContextWindowTokens, type ContextWindowSnapshot } from "~/lib/contextWindow";
import "./composer-menu.css";
import "./workspace-actions.css";
import { formatContextWindowCompactionMessage } from "./ContextWindowMeter.logic";

/** How full this conversation's context window is, with Compact, at the top of the Agents pane. */
export function WorkspaceContextUsage({
  context,
  onCompact,
  onFreshSession,
  compactDisabled,
  compactDisabledReason,
}: {
  readonly context: ContextWindowSnapshot | null | undefined;
  readonly onCompact?: (() => void) | undefined;
  readonly onFreshSession?: (() => void) | undefined;
  readonly compactDisabled?: boolean | undefined;
  readonly compactDisabledReason?: string | null | undefined;
}) {
  const percent = Math.max(0, Math.min(100, context?.usedPercentage ?? 0));
  const reported = context !== null && context !== undefined;
  return (
    <section role="group" aria-label="Context window" className="space-y-2 pb-3">
      <div className="flex items-baseline justify-between gap-2 text-xs">
        <span className="ws-heading p-0">Context</span>
        <span className="flex items-baseline gap-2 font-[family-name:var(--font-ui-meta)] tabular-nums text-muted-foreground">
          {reported
            ? `${Math.round(percent)}% · ${formatContextWindowTokens(context.usedTokens)}${
                context.maxTokens ? ` / ${formatContextWindowTokens(context.maxTokens)}` : ""
              }`
            : "Not reported"}
          {onFreshSession && (
            <button
              type="button"
              onClick={onFreshSession}
              className="ws-text-action inline-flex items-center gap-1"
            >
              <EraserIcon aria-hidden="true" className="size-3" />
              Fresh session
            </button>
          )}
          {onCompact ? (
            <button
              type="button"
              disabled={compactDisabled}
              title={compactDisabled ? (compactDisabledReason ?? undefined) : "Compact the context"}
              onClick={onCompact}
              className="ws-text-action inline-flex items-center gap-1"
            >
              <Minimize2Icon aria-hidden="true" className="size-3" />
              Compact
            </button>
          ) : null}
        </span>
      </div>
      {reported ? (
        <div
          role="progressbar"
          aria-label="Context used"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(percent)}
          className="ws-usage-bar"
        >
          <div className="ws-usage-fill" style={{ width: `${percent}%` }} />
        </div>
      ) : (
        <p className="cm-item-support">
          This provider does not report context use for this thread.
        </p>
      )}
      {reported && (
        <p className="cm-item-support">
          {formatContextWindowCompactionMessage(null, context.autoCompactThreshold)}
        </p>
      )}
    </section>
  );
}
