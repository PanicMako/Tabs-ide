import { describe, expect, it } from "@effect/vitest";
import { providerRateModel } from "./providerRateModel.ts";
import { UsageAggregator } from "./usageAggregation.ts";
import { parseRateTable } from "./usagePricing.ts";

describe("provider-specific billing IDs", () => {
  it("leaves the displayed model alone and preserves priced non-Gemini suffixes", () => {
    for (const [id, rate] of [
      ["gemini-pro-orchestrator-argon", "gemini-4-argon"],
      ["gemini-pro-orchestrator", "gemini-4-carbon"],
      ["gemini-pro-orchestrator-neon", "gemini-4-neon"],
      ["gemini-3.8-flash-high", "gemini-3.8-flash"],
      ["gemini-3-flash-agent-a", "gemini-3.5-flash"],
      ["gemini-3-flash", "gemini-3-flash-preview"],
      ["gemini-4-neon-h", "gemini-4-neon"],
      ["glm-4.7-h", "glm-4.7-h"],
    ] as const)
      expect(providerRateModel("antigravity", id)).toBe(rate);
  });
  it("looks up mapped models by target, then falls back to a provider naming rule", () => {
    const rates = parseRateTable({
      cedar: { input_cost_per_token: 1, output_cost_per_token: 2 },
      "exact/cedar": { input_cost_per_token: 4, output_cost_per_token: 5 },
    });
    for (const [provider, model, costUsd] of [
      ["pi", "vendor/cedar", 1],
      ["pi", "exact/cedar", 4],
      ["cursor", "cursor-cedar-high", 1],
      ["antigravity", "cedar-medium", 1],
    ] as const) {
      const a = new UsageAggregator({
        timeZone: "UTC",
        sinceDay: "2026-01-01",
        untilDay: "2026-12-31",
        rates,
        modelAliases: new Map([["other", model]]),
      });
      a.add({
        provider,
        timestampMs: 1780000000000,
        sessionId: "a",
        model: "other",
        rateModel: "invalid",
        totals: {
          uncachedInputTokens: 1,
          cachedInputTokens: 0,
          cacheCreationTokens: 0,
          outputTokens: 0,
          reasoningTokens: 0,
        },
        speed: "standard",
        dedupeKey: null,
        reportedCostUsd: null,
      });
      expect(a.finish().buckets).toMatchObject([{ model, costUsd }]);
    }
  });
});
