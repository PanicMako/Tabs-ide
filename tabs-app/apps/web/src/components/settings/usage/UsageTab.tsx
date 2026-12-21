import "./usage.css";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import gsap from "gsap";
import { useAtomValue } from "@effect/atom-react";
import type { UsageProviderKind } from "@tabs/contracts";
import { formatCount, formatPercent, formatTokens, formatUsd } from "@tabs/shared/usageFormat";
import { isModelCostUnknown, mergeUsage, type ModelTotals } from "@tabs/shared/usageMerge";
import { AlertCircleIcon, DatabaseIcon, SlidersHorizontalIcon, XIcon } from "lucide-react";
import {
  usageMetricAtom,
  usageTimeWindowAtom,
  usageShownWindowAtom,
  usageSummaryStateAtom,
  fetchUsageSummary,
  type UsageWindowPreset,
} from "../../../state/usage";
import { appAtomRegistry } from "../../../state/atomRegistry";
import { ModelDetailModal } from "./ModelDetailModal";
import { Button } from "../../ui/button";
import { SettingsSection } from "../SettingsLayout";
import { SegmentedControl } from "../../ui/segmented-control";
import { UsagePriceOverrides } from "../../usage/UsagePriceOverrides";
import { PROVIDER_PRESENTATION } from "../../usage/usageProviders";
import { morphTarget, useInlineMorph, useReorderGlide } from "./useUsageMorph";
import { useSurfaceMotionSettings } from "../../../panelAnimations";
import { cn } from "../../../lib/utils";
import { ledgerPeriods, sliceSummary } from "./usageLedger";
import { ActivityChart } from "./UsageActivityChart";
import { UsageHistorySettings } from "./UsageHistorySettings";

type Metric = "cost" | "tokens";

const WINDOW_PRESETS: ReadonlyArray<{ id: UsageWindowPreset; label: string; phrase: string }> = [
  { id: "24h", label: "24h", phrase: "past 24 hours" },
  { id: "7d", label: "7 days", phrase: "past 7 days" },
  { id: "30d", label: "30 days", phrase: "past 30 days" },
  { id: "90d", label: "90 days", phrase: "past 90 days" },
  { id: "all", label: "All time", phrase: "all time" },
];

const MODEL_PREVIEW = 8;

const figure = (metric: Metric, value: { costUsd: number; totalTokens: number }) =>
  metric === "cost" ? formatUsd(value.costUsd) : formatTokens(value.totalTokens);

function providerOf(provider: UsageProviderKind) {
  return PROVIDER_PRESENTATION[provider] ?? PROVIDER_PRESENTATION.codex;
}

function counted(value: number, noun: string) {
  return `${formatCount(value)} ${noun}${value === 1 ? "" : "s"}`;
}

export function UsageTab() {
  const timeWindow = useAtomValue(usageTimeWindowAtom);
  const shownWindow = useAtomValue(usageShownWindowAtom);
  const summaryState = useAtomValue(usageSummaryStateAtom);
  const metric = useAtomValue(usageMetricAtom);
  const [hoverPeriod, setHoverPeriod] = useState<string | null>(null);
  const [pinnedPeriod, setPinnedPeriod] = useState<string | null>(null);
  const [focusProvider, setFocusProvider] = useState<UsageProviderKind | null>(null);
  const [hoverProvider, setHoverProvider] = useState<UsageProviderKind | null>(null);
  const [showAllModels, setShowAllModels] = useState(false);
  const [showPriceOverrides, setShowPriceOverrides] = useState(false);
  const [priceModelId, setPriceModelId] = useState<string | undefined>();
  const [inspectModel, setInspectModel] = useState<ModelTotals | null>(null);

  const summary = summaryState.data;
  const hourly = (shownWindow ?? timeWindow) === "24h";
  const merged = useMemo(() => mergeUsage(summary), [summary]);
  const periods = useMemo(
    () => (summary ? ledgerPeriods(summary, merged, hourly) : []),
    [summary, merged, hourly],
  );
  const activePeriodKey = hoverPeriod ?? pinnedPeriod;
  const activePeriod = periods.find((period) => period.key === activePeriodKey) ?? null;
  // The figures above the strip follow the scrubbed period and the focused provider.
  const slice = useMemo(
    () =>
      summary && (activePeriodKey || focusProvider)
        ? mergeUsage(
            sliceSummary(summary, { periodKey: activePeriodKey, hourly, provider: focusProvider }),
          )
        : merged,
    [summary, merged, activePeriodKey, hourly, focusProvider],
  );
  // Lists re-rank only on a deliberate choice (a pin or a filter), never while
  // the pointer sweeps the chart, so scrubbing stays calm.
  const committed = useMemo(
    () =>
      summary && (pinnedPeriod || focusProvider)
        ? mergeUsage(
            sliceSummary(summary, { periodKey: pinnedPeriod, hourly, provider: focusProvider }),
          )
        : merged,
    [summary, merged, pinnedPeriod, hourly, focusProvider],
  );
  // The provider split ignores the provider focus so every share stays visible.
  const periodSlice = useMemo(
    () =>
      summary && activePeriodKey
        ? mergeUsage(sliceSummary(summary, { periodKey: activePeriodKey, hourly }))
        : merged,
    [summary, merged, activePeriodKey, hourly],
  );

  const stale = summaryState.loading && shownWindow !== null && shownWindow !== timeWindow;
  const updating = summaryState.loading && summary !== null;
  const hasActivity = merged.totalTokens > 0 || merged.costUsd > 0;
  const windowPhrase =
    WINDOW_PRESETS.find((preset) => preset.id === (shownWindow ?? timeWindow))?.phrase ?? "";

  const selectWindow = (next: UsageWindowPreset) => {
    setPinnedPeriod(null);
    setHoverPeriod(null);
    appAtomRegistry.set(usageTimeWindowAtom, next);
    void fetchUsageSummary(next);
  };
  const setMetric = (next: Metric) => appAtomRegistry.set(usageMetricAtom, next);
  const openPrices = (modelId?: string) => {
    setPriceModelId(modelId);
    setShowPriceOverrides(true);
  };

  return (
    <div className="usage-stack" aria-busy={summaryState.loading}>
      <div className="usage-toolbar">
        <SegmentedControl
          value={timeWindow}
          onValueChange={selectWindow}
          options={WINDOW_PRESETS.map((preset) => ({ value: preset.id, label: preset.label }))}
          aria-label="Usage date range"
          size="sm"
        />
        <div className="usage-toolbar-end">
          <SegmentedControl
            value={metric}
            onValueChange={setMetric}
            options={[
              { value: "tokens", label: "Tokens" },
              { value: "cost", label: "API cost" },
            ]}
            aria-label="Usage metric"
            size="sm"
          />
          {committed.models.length === 0 ? (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => openPrices()}
              aria-label="Configure custom model prices"
            >
              <SlidersHorizontalIcon className="size-3.5" aria-hidden />
              Prices
            </Button>
          ) : null}
          <UsageHistorySettings
            onSaved={() => void fetchUsageSummary(undefined, { force: true })}
          />
        </div>
      </div>

      {showPriceOverrides ? (
        <UsagePriceOverrides
          usage={summary ? [{ summary }] : []}
          {...(priceModelId ? { initialModelId: priceModelId } : {})}
          onSaved={() => void fetchUsageSummary(undefined, { force: true })}
          onOpenChange={setShowPriceOverrides}
        />
      ) : null}
      {inspectModel ? (
        <ModelDetailModal
          model={inspectModel}
          summary={summary}
          timeWindow={shownWindow ?? timeWindow}
          parentDays={
            hourly ? merged.hourly.map((hour) => hour.hourStart) : merged.daily.map((d) => d.day)
          }
          onClose={() => setInspectModel(null)}
          onSetPrice={(modelId) => openPrices(modelId)}
        />
      ) : null}

      {summaryState.error && summary ? (
        <div role="alert" className="usage-banner">
          <span>Could not refresh usage. {summaryState.error}</span>
          <Button
            size="xs"
            variant="outline"
            onClick={() => void fetchUsageSummary(undefined, { force: true })}
          >
            Try again
          </Button>
        </div>
      ) : null}

      {!summary ? (
        summaryState.error && !summaryState.loading ? (
          <SettingsSection title="Usage">
            <div role="alert" className="usage-empty">
              <span className="usage-empty-mark">
                <AlertCircleIcon className="size-5" aria-hidden />
              </span>
              <h3>Could not read usage</h3>
              <p>Could not refresh usage. {summaryState.error}</p>
              <div className="usage-empty-actions">
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => void fetchUsageSummary(undefined, { force: true })}
                >
                  Try again
                </Button>
              </div>
            </div>
          </SettingsSection>
        ) : (
          <LedgerSkeleton />
        )
      ) : !hasActivity ? (
        <SettingsSection title="Usage">
          <div className={cn("usage-empty", stale && "is-stale")}>
            <span className="usage-empty-mark">
              <DatabaseIcon className="size-5" aria-hidden />
            </span>
            <h3>Nothing recorded for the {windowPhrase}</h3>
            <p>Usage appears here as your agents work. Try a longer range.</p>
            {(shownWindow ?? timeWindow) !== "all" ? (
              <div className="usage-empty-actions">
                <Button size="sm" variant="outline" onClick={() => selectWindow("all")}>
                  Show all time
                </Button>
              </div>
            ) : null}
          </div>
        </SettingsSection>
      ) : (
        <div className={cn("usage-stack", stale && "is-stale")}>
          <SettingsSection
            title="Summary"
            description={
              <>
                {activePeriod ? activePeriod.label : windowPhrase}
                {focusProvider ? ` · ${providerOf(focusProvider).label}` : ""}
                {updating ? <em> · updating</em> : null}
              </>
            }
          >
            <section className="usage-summary" aria-label="Usage overview">
              <div className="usage-summary-lead">
                <TweenedFigure
                  className="usage-hero-figure"
                  value={metric === "cost" ? slice.costUsd : slice.totalTokens}
                  format={metric === "cost" ? formatUsd : formatTokens}
                />
                <p className="usage-hero-sub">
                  {metric === "cost"
                    ? "API-equivalent value, not your subscription bill"
                    : "Input, output and cache tokens combined"}
                </p>
              </div>
              <dl className="usage-facts">
                <div>
                  <dt>{metric === "cost" ? "Tokens" : "API value"}</dt>
                  <dd>
                    {metric === "cost" ? formatTokens(slice.totalTokens) : formatUsd(slice.costUsd)}
                  </dd>
                </div>
                <div>
                  <dt>Sessions</dt>
                  <dd>{formatCount(slice.sessions)}</dd>
                  <small>{counted(slice.records, "request")}</small>
                </div>
                <div>
                  <dt>Served from cache</dt>
                  <dd>{formatPercent(cacheShare(slice))}</dd>
                </div>
                <div>
                  <dt>Cache saved</dt>
                  <dd>
                    {slice.costQuality.cacheSavingsStatus === "unavailable"
                      ? "Unavailable"
                      : formatUsd(slice.costQuality.cacheSavingsUsd)}
                  </dd>
                  {slice.costQuality.cacheSavingsStatus === "partial" && (
                    <small>Known rates only</small>
                  )}
                </div>
              </dl>
            </section>
          </SettingsSection>

          <SettingsSection
            title="Activity"
            description={`${hourly ? "Hourly" : "Daily"} ${metric === "cost" ? "API cost" : "tokens"}. Scrub to preview a period, click to pin it.`}
          >
            <ActivityChart
              periods={periods}
              metric={metric}
              hourly={hourly}
              activeKey={activePeriodKey}
              pinnedKey={pinnedPeriod}
              highlight={hoverProvider ?? focusProvider}
              onHover={setHoverPeriod}
              onPin={setPinnedPeriod}
            />
            {pinnedPeriod || focusProvider ? (
              <div className="usage-filters" aria-label="Active filters">
                <span>Filtered to</span>
                {pinnedPeriod ? (
                  <button
                    type="button"
                    onClick={() => setPinnedPeriod(null)}
                    aria-label="Clear period filter"
                  >
                    {periods.find((period) => period.key === pinnedPeriod)?.label ?? "Period"}
                    <XIcon className="size-3" aria-hidden />
                  </button>
                ) : null}
                {focusProvider ? (
                  <button
                    type="button"
                    onClick={() => setFocusProvider(null)}
                    aria-label={`Clear ${providerOf(focusProvider).label} provider filter`}
                  >
                    {providerOf(focusProvider).label}
                    <XIcon className="size-3" aria-hidden />
                  </button>
                ) : null}
              </div>
            ) : null}
          </SettingsSection>

          <ProviderSpectrum
            usage={periodSlice}
            metric={metric}
            focus={focusProvider}
            onHover={setHoverProvider}
            onFocus={(provider) =>
              setFocusProvider((current) => (current === provider ? null : provider))
            }
          />

          <ModelIndex
            models={committed.models}
            metric={metric}
            showAll={showAllModels}
            onToggleShowAll={() => setShowAllModels((value) => !value)}
            onInspect={setInspectModel}
            onSetPrice={openPrices}
            highlight={hoverProvider}
            unpricedShare={
              committed.totalTokens > 0
                ? committed.models.reduce((sum, model) => sum + model.unpricedTokens, 0) /
                  committed.totalTokens
                : 0
            }
            onOpenPrices={() => openPrices()}
          />

          <TokenAnatomy usage={committed} />

          <p className="usage-footnote">
            Read{" "}
            {counted(
              summary.sources.reduce((n, source) => n + source.scannedFiles, 0),
              "file",
            )}{" "}
            from {counted(summary.sources.filter((s) => s.scannedFiles > 0).length, "source")} in{" "}
            {(summary.scanDurationMs / 1000).toFixed(1)}s · prices{" "}
            {summary.pricing.status === "unavailable"
              ? "unavailable"
              : `via LiteLLM (${summary.pricing.status})`}
          </p>
        </div>
      )}
    </div>
  );
}

function cacheShare(usage: ReturnType<typeof mergeUsage>): number {
  const input = usage.uncachedInputTokens + usage.cachedInputTokens + usage.cacheCreationTokens;
  return input > 0 ? usage.cachedInputTokens / input : 0;
}

/** A figure that counts to its new value instead of snapping, on the app's motion pace. */
function TweenedFigure({
  value,
  format,
  className,
}: {
  readonly value: number;
  readonly format: (value: number) => string;
  readonly className?: string;
}) {
  const ref = useRef<HTMLElement>(null);
  const shown = useRef(value);
  const { active, seconds, profile } = useSurfaceMotionSettings();
  // Writes text directly so a count-up does not re-render the page every frame.
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node) return;
    if (!active || shown.current === value) {
      shown.current = value;
      node.textContent = format(value);
      return;
    }
    const state = { value: shown.current };
    const tween = gsap.to(state, {
      value,
      duration: seconds(0.32),
      ease: profile.ease,
      onUpdate: () => {
        shown.current = state.value;
        node.textContent = format(state.value);
      },
      onComplete: () => {
        shown.current = value;
        node.textContent = format(value);
      },
    });
    return () => {
      tween.kill();
    };
  }, [active, format, profile.ease, seconds, value]);
  return (
    <strong ref={ref} className={className}>
      {format(value)}
    </strong>
  );
}

/** One bar split by provider, with a legend that highlights on hover and filters on click. */
function ProviderSpectrum({
  usage,
  metric,
  focus,
  onHover,
  onFocus,
}: {
  readonly usage: ReturnType<typeof mergeUsage>;
  readonly metric: Metric;
  readonly focus: UsageProviderKind | null;
  readonly onHover: (provider: UsageProviderKind | null) => void;
  readonly onFocus: (provider: UsageProviderKind) => void;
}) {
  const barRef = useRef<HTMLDivElement>(null);
  useInlineMorph(barRef, "i[data-key]", "flexGrow", [usage, metric]);
  const providers = usage.providers.filter((p) => p.totalTokens > 0 || p.costUsd > 0);
  if (providers.length === 0) return null;
  const share = (p: (typeof providers)[number]) => (metric === "cost" ? p.costShare : p.tokenShare);
  return (
    <SettingsSection
      title="By provider"
      description="Select a provider to filter the whole page to it."
    >
      <section className="usage-spectrum" aria-label="Usage by provider">
        <div ref={barRef} className="usage-spectrum-bar" aria-hidden>
          {providers.map((p) => (
            <i
              key={p.provider}
              data-key={p.provider}
              {...morphTarget("flexGrow", Math.max(share(p), 0.004))}
              style={{
                flexGrow: Math.max(share(p), 0.004),
                background: providerOf(p.provider).color,
              }}
              data-dim={focus && focus !== p.provider ? "" : undefined}
            />
          ))}
        </div>
        <ul className="usage-spectrum-legend" onPointerLeave={() => onHover(null)}>
          {providers.map((p) => {
            const presentation = providerOf(p.provider);
            const Mark = presentation.mark;
            return (
              <li key={p.provider}>
                <button
                  type="button"
                  aria-pressed={focus === p.provider}
                  onPointerEnter={() => onHover(p.provider)}
                  onFocus={() => onHover(p.provider)}
                  onBlur={() => onHover(null)}
                  onClick={() => onFocus(p.provider)}
                  data-dim={focus && focus !== p.provider ? "" : undefined}
                >
                  <i style={{ background: presentation.color }} aria-hidden />
                  <Mark className="size-3.5" aria-hidden />
                  <span className="usage-spectrum-name">{presentation.label}</span>
                  <span className="usage-spectrum-share">{formatPercent(share(p))}</span>
                  <b>{figure(metric, p)}</b>
                </button>
              </li>
            );
          })}
        </ul>
      </section>
    </SettingsSection>
  );
}

/** Models as an editorial index: rank, name, provider, a bar against the leader, the figure. */
function ModelIndex({
  models,
  metric,
  showAll,
  onToggleShowAll,
  onInspect,
  onSetPrice,
  highlight,
  unpricedShare,
  onOpenPrices,
}: {
  readonly unpricedShare: number;
  readonly onOpenPrices: () => void;
  readonly models: readonly ModelTotals[];
  readonly metric: Metric;
  readonly showAll: boolean;
  readonly onToggleShowAll: () => void;
  readonly onInspect: (model: ModelTotals) => void;
  readonly onSetPrice: (modelId: string) => void;
  readonly highlight: UsageProviderKind | null;
}) {
  const listRef = useRef<HTMLOListElement>(null);
  const ranked = useMemo(
    () =>
      metric === "tokens"
        ? models.toSorted((a, b) => b.totalTokens - a.totalTokens)
        : models.toSorted((a, b) => b.costUsd - a.costUsd || b.totalTokens - a.totalTokens),
    [models, metric],
  );
  const shown = showAll ? ranked : ranked.slice(0, MODEL_PREVIEW);
  const lead = ranked[0] ? (metric === "cost" ? ranked[0].costUsd : ranked[0].totalTokens) : 0;

  // A new period or metric re-ranks the models: rows glide to their place and bars ease.
  const order = shown.map((model) => `${model.provider}:${model.model}`).join("|");
  useReorderGlide(listRef, ":scope > li", [order]);
  useInlineMorph(listRef, ".usage-model-bar > i", "width", [shown, metric]);

  if (ranked.length === 0) return null;
  return (
    <SettingsSection
      title="By model"
      description={`${ranked.length} in use, ranked by ${metric === "cost" ? "API cost" : "tokens"}. Select a row for details.`}
      headerAction={
        <Button
          variant="ghost"
          size="sm"
          onClick={onOpenPrices}
          aria-label="Configure custom model prices"
        >
          <SlidersHorizontalIcon className="size-3.5" aria-hidden />
          Prices
        </Button>
      }
    >
      <section className="usage-models usage-models-body" aria-label="Usage by model">
        {unpricedShare > 0 && metric === "cost" ? (
          <p role="status" className="usage-note usage-models-note">
            {formatPercent(unpricedShare)} of tokens have no known price, so they count toward usage
            but not cost.{" "}
            <button type="button" className="usage-link" onClick={onOpenPrices}>
              Set prices
            </button>
          </p>
        ) : null}
        <div className="usage-model-heads" aria-hidden>
          <div>
            <span />
            <span>Model</span>
            <span />
            <span>Share</span>
          </div>
          <span>{metric === "cost" ? "API cost" : "Tokens"}</span>
        </div>
        <ol ref={listRef}>
          {shown.map((model, index) => {
            const presentation = providerOf(model.provider);
            const Mark = presentation.mark;
            const unknownCost = isModelCostUnknown(model);
            const value = metric === "cost" ? model.costUsd : model.totalTokens;
            const barWidth = `${lead > 0 && !(metric === "cost" && unknownCost) ? (value / lead) * 100 : 0}%`;
            return (
              <li
                key={`${model.provider}:${model.model}`}
                data-key={`${model.provider}:${model.model}`}
                data-dim={highlight && highlight !== model.provider ? "" : undefined}
              >
                <button
                  type="button"
                  className="usage-model-row"
                  onClick={() => onInspect(model)}
                  aria-label={`Inspect ${model.model}`}
                >
                  <span className="usage-model-rank">{String(index + 1).padStart(2, "0")}</span>
                  <span className="usage-model-name">
                    <code>{model.model}</code>
                    <small>
                      <Mark className="size-3" aria-hidden />
                      {presentation.label}
                      {` · ${counted(model.records, "request")}`}
                    </small>
                  </span>
                  <span className="usage-model-bar" aria-hidden>
                    <i
                      data-key={`${model.provider}:${model.model}`}
                      {...morphTarget("width", barWidth)}
                      style={{
                        width: barWidth,
                        background: presentation.color,
                      }}
                    />
                  </span>
                  <span className="usage-model-share">
                    {metric === "cost" && unknownCost
                      ? "—"
                      : formatPercent(metric === "cost" ? model.costShare : model.tokenShare)}
                  </span>
                </button>
                <span className="usage-model-figure">
                  {metric === "tokens" ? (
                    formatTokens(model.totalTokens)
                  ) : unknownCost ? (
                    <button
                      type="button"
                      className="usage-link"
                      onClick={() => onSetPrice(model.model)}
                      aria-label={`Set prices for ${model.model}`}
                    >
                      Set price
                    </button>
                  ) : (
                    formatUsd(model.costUsd)
                  )}
                </span>
              </li>
            );
          })}
        </ol>
        {ranked.length > MODEL_PREVIEW ? (
          <button type="button" className="usage-link usage-models-more" onClick={onToggleShowAll}>
            {showAll ? "Show top models" : `Show all ${ranked.length} models`}
          </button>
        ) : null}
      </section>
    </SettingsSection>
  );
}

/** Where input and output tokens went, as one proportional bar with its legend. */
function TokenAnatomy({ usage }: { readonly usage: ReturnType<typeof mergeUsage> }) {
  const parts = [
    { label: "Cache read", value: usage.cachedInputTokens, tone: 26 },
    { label: "Uncached input", value: usage.uncachedInputTokens, tone: 52 },
    { label: "Cache write", value: usage.cacheCreationTokens, tone: 70 },
    { label: "Output", value: usage.outputTokens, tone: 90 },
  ];
  const total = parts.reduce((sum, part) => sum + part.value, 0);
  const barRef = useRef<HTMLDivElement>(null);
  useInlineMorph(barRef, "i[data-key]", "flexGrow", [usage]);
  if (total === 0) return null;
  return (
    <SettingsSection
      title="Token anatomy"
      description={`${formatTokens(usage.reasoningTokens)} of output was reasoning.`}
    >
      <section className="usage-anatomy" aria-label="Token details">
        <div ref={barRef} className="usage-anatomy-bar" aria-hidden>
          {parts.map((part) => (
            <i
              key={part.label}
              data-key={part.label}
              {...morphTarget("flexGrow", part.value / total)}
              style={{
                flexGrow: part.value / total,
                background: `color-mix(in oklab, var(--foreground) ${part.tone}%, var(--background))`,
              }}
            />
          ))}
        </div>
        <dl className="usage-anatomy-legend">
          {parts.map((part) => (
            <div key={part.label}>
              <dt>
                <i
                  style={{
                    background: `color-mix(in oklab, var(--foreground) ${part.tone}%, var(--background))`,
                  }}
                  aria-hidden
                />
                {part.label}
              </dt>
              <dd>
                {formatTokens(part.value)} <span>{formatPercent(part.value / total)}</span>
              </dd>
            </div>
          ))}
        </dl>
      </section>
    </SettingsSection>
  );
}

/** The ledger's shape while the first scan of a window runs; static, so it costs no frames. */
function LedgerSkeleton() {
  return (
    <div className="usage-stack" role="status" aria-label="Loading usage history">
      <SettingsSection title="Summary" description="Reading transcripts from your providers…">
        <div className="usage-skeleton">
          <div className="usage-skeleton-hero">
            <strong />
            <span />
          </div>
        </div>
      </SettingsSection>
      <SettingsSection title="Activity">
        <div className="usage-skeleton">
          <div className="usage-skeleton-strip">
            {Array.from({ length: 30 }, (_, index) => (
              <i key={index} style={{ height: `${18 + ((index * 37) % 70)}%` }} />
            ))}
          </div>
        </div>
      </SettingsSection>
      <SettingsSection title="By model">
        <div className="usage-skeleton">
          {Array.from({ length: 3 }, (_, index) => (
            <div key={index} className="usage-skeleton-row">
              <i style={{ width: `${70 - index * 15}%` }} />
              <i />
            </div>
          ))}
        </div>
      </SettingsSection>
    </div>
  );
}
