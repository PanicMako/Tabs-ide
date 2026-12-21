import { describe, expect, it } from "vitest";
import {
  DEFAULT_SERVER_SETTINGS,
  SecretProviderId,
  PROVIDER_SECRET_REDACTED,
  UsageLimitSourceId,
  type ServerSettings,
  type UsageLimitSourceSnapshots,
} from "@tabs/contracts";
import { usageSourceProtocol } from "./usageSourceProtocol.ts";

const hub = UsageLimitSourceId.make("work");
const team = UsageLimitSourceId.make("team");
const settings: ServerSettings = {
  ...DEFAULT_SERVER_SETTINGS,
  usageLimitSources: {
    [hub]: {
      kind: "cliproxy",
      enabled: true,
      url: "https://hub.test",
      managementKey: {
        provider: SecretProviderId.make("work"),
        reference: "op://work/item/password",
      },
    },
    [team]: { kind: "http", enabled: true, url: "https://team.test/quotas", managementKey: "" },
  },
};
const sources: UsageLimitSourceSnapshots = [
  { id: hub, kind: "cliproxy", label: "Work", accounts: [], checkedAt: "2026-12-01T00:00:00.000Z" },
  { id: team, kind: "http", label: "Team", accounts: [], checkedAt: "2026-12-01T00:00:00.000Z" },
];
describe("usage source protocol negotiation", () => {
  it("keeps new kinds and references on explicitly compatible connections", () => {
    const api = usageSourceProtocol(
      new URL("ws://local/ws?clientCapabilities=foo,httpUsageLimitSources,bar"),
    );
    expect(api.settings(settings)).toBe(settings);
    expect(api.snapshots(sources)).toBe(sources);
  });
  it.each(["", "?clientCapabilities=httpUsageLimitSourcesNext", "?clientCapabilities=other"])(
    "projects legacy strings without mutating modern settings (%s)",
    (query) => {
      const api = usageSourceProtocol(new URL("ws://local/ws" + query));
      expect(api.settings(settings).usageLimitSources).toEqual({
        [hub]: { ...settings.usageLimitSources[hub], managementKey: PROVIDER_SECRET_REDACTED },
      });
      expect(api.snapshots(sources)).toEqual(sources.slice(0, 1));
      expect(settings.usageLimitSources[team]).toBeDefined();
      expect(settings.usageLimitSources[hub]?.managementKey).toMatchObject({ provider: "work" });
    },
  );
});
