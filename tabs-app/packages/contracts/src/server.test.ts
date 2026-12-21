import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import { ServerProvider, ServerProviderUpdateInput } from "./server.ts";

const decodeServerProvider = Schema.decodeUnknownSync(ServerProvider);

describe("ServerProvider", () => {
  it("preserves an incomplete gateway inventory without requiring it on old snapshots", () => {
    const provider = {
      instanceId: "claude-gateway",
      driver: "claudeAgent",
      enabled: true,
      installed: true,
      version: "2.1.310",
      status: "ready",
      auth: { status: "unknown" },
      checkedAt: "2026-04-10T00:00:00.000Z",
      models: [],
    };
    expect(decodeServerProvider(provider).modelsIncomplete).toBeUndefined();
    expect(decodeServerProvider({ ...provider, modelsIncomplete: true }).modelsIncomplete).toBe(
      true,
    );
  });

  it("defaults capability arrays when decoding provider snapshots", () => {
    const parsed = decodeServerProvider({
      instanceId: "codex",
      driver: "codex",
      enabled: true,
      installed: true,
      version: "1.0.0",
      status: "ready",
      auth: {
        status: "authenticated",
      },
      checkedAt: "2026-04-10T00:00:00.000Z",
      models: [],
    });

    expect(parsed.slashCommands).toEqual([]);
    expect(parsed.skills).toEqual([]);
    expect(parsed.versionAdvisory).toBeUndefined();
    expect(parsed.updateState).toBeUndefined();
  });

  it("defaults one-click update support when decoding older advisory snapshots", () => {
    const parsed = decodeServerProvider({
      instanceId: "codex",
      driver: "codex",
      enabled: true,
      installed: true,
      version: "1.0.0",
      status: "ready",
      auth: {
        status: "authenticated",
      },
      checkedAt: "2026-04-10T00:00:00.000Z",
      models: [],
      versionAdvisory: {
        status: "behind_latest",
        currentVersion: "1.0.0",
        latestVersion: "1.0.1",
        updateCommand: "npm install -g @openai/codex@latest",
        checkedAt: "2026-04-10T00:00:00.000Z",
        message: "Update available.",
      },
    });

    expect(parsed.versionAdvisory?.canUpdate).toBe(false);
  });

  it("decodes continuation group metadata", () => {
    const parsed = decodeServerProvider({
      instanceId: "codex_personal",
      driver: "codex",
      continuation: { groupKey: "codex:home:/Users/julius/.codex" },
      enabled: true,
      installed: true,
      version: "1.0.0",
      status: "ready",
      auth: {
        status: "authenticated",
      },
      checkedAt: "2026-04-10T00:00:00.000Z",
      models: [],
    });

    expect(parsed.continuation?.groupKey).toBe("codex:home:/Users/julius/.codex");
  });
});

it("preserves checked provider updates and rejects incomplete review data", () => {
  const decode = Schema.decodeUnknownSync(ServerProviderUpdateInput);
  const legacy = { provider: "codex", instanceId: "team" };
  const expected = { accountVersion: "v1", installationId: "local", latestVersion: "1.2.0" };
  expect(decode(legacy)).toEqual(legacy);
  expect(decode({ ...legacy, expected, command: "other" })).toEqual({ ...legacy, expected });
  const shared = { ...expected, accountVersions: { team: "v1", personal: "v2" } };
  expect(decode({ ...legacy, expected: shared }).expected).toEqual(shared);
  for (const personal of ["", "x".repeat(129), 47]) {
    expect(() =>
      decode({ ...legacy, expected: { ...expected, accountVersions: { team: "v1", personal } } }),
    ).toThrow();
  }
  expect(() => decode({ ...legacy, expected: { ...expected, accountVersion: "" } })).toThrow();
  expect(() => decode({ ...legacy, expected: { installationId: "local" } })).toThrow();
});
