import { describe, expect, it } from "vitest";
import * as Schema from "effect/Schema";
import { HttpQuotaResponse } from "./providerUsageLimits.ts";

const decode = Schema.decodeUnknownSync(HttpQuotaResponse);
const quota = (usedPercent: unknown, kind = "monthly") => ({
  version: 1,
  accounts: [
    {
      id: "team",
      label: "Shared",
      providerInstanceId: "team_dev",
      windows: [{ id: "month", kind, label: "Monthly", usedPercent }],
    },
  ],
});

describe("HTTP quota response", () => {
  it("reads a scoped quota without a reset and accepts empty lists", () => {
    expect(decode(quota(0))).toEqual(quota(0));
    expect(decode(quota(100))).toEqual(quota(100));
    expect(decode({ version: 1, accounts: [] })).toEqual({ version: 1, accounts: [] });
  });
  it.each([quota(-1), quota(101), quota("0"), quota(0, "daily"), { ...quota(25), version: 2 }])(
    "rejects a malformed document instead of dropping a window",
    (payload) => {
      expect(() => decode(payload)).toThrow();
    },
  );
});
