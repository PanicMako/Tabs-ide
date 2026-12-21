import * as Schema from "effect/Schema";
import { describe, expect, it } from "vitest";
import { UsageBucket, UsageSourceFingerprint } from "./usage.ts";

describe("usage pricing coverage", () => {
  const decode = Schema.decodeUnknownSync(UsageBucket);
  const legacy = {
    day: "2026-08-31",
    provider: "claude",
    model: "cedar",
    costUsd: 0,
    cacheSavingsUsd: 0,
    costSource: "unpriced",
    records: 1,
    unpricedRecords: 1,
    sessions: 1,
    totals: {
      uncachedInputTokens: 0,
      cachedInputTokens: 35,
      cacheCreationTokens: 0,
      outputTokens: 10,
      reasoningTokens: 4,
    },
  };
  it("reads summaries from older machines and preserves precise counts including zero", () => {
    expect(decode(legacy)).toEqual(legacy);
    const current = { ...legacy, unpricedTokens: 45, pricedCachedInputTokens: 0 };
    expect(decode(current)).toEqual(current);
  });
  it("keeps exact source directory identity across the wire", () => {
    const sourcePath = "/var/local/history ";
    const bucket = decode({ ...legacy, sourcePath });
    expect(Schema.encodeSync(UsageBucket)(bucket).sourcePath).toBe(sourcePath);
    const source = Schema.decodeUnknownSync(UsageSourceFingerprint)({
      provider: "claude",
      hostId: "host",
      volumeId: "1:2",
      resolvedHomePath: sourcePath,
    });
    expect(Schema.encodeSync(UsageSourceFingerprint)(source).resolvedHomePath).toBe(sourcePath);
    expect(() => decode({ ...legacy, sourcePath: "  " })).toThrow();
  });
  it("rejects negative or fractional coverage", () => {
    for (const key of ["pricedCachedInputTokens", "unpricedTokens"])
      for (const invalid of [-1, 0.5])
        expect(() => decode({ ...legacy, [key]: invalid })).toThrow();
  });
});
