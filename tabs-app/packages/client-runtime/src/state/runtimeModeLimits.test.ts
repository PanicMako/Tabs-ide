import { EnvironmentId, ProviderInstanceId } from "@tabs/contracts";
import { expect, it } from "vitest";
import { effectiveRuntimeMode, runtimeModeTarget } from "./runtimeModeLimits.ts";

const home = EnvironmentId.make("home");
const a = ProviderInstanceId.make("account-a");
const b = ProviderInstanceId.make("account-b");
it("isolates permission cache entries by machine, account and checkout", () => {
  const key = runtimeModeTarget(home, a, "/work")!.key;
  expect(runtimeModeTarget(EnvironmentId.make("office"), a, "/work")!.key).not.toEqual(key);
  expect(runtimeModeTarget(home, b, "/work")!.key).not.toEqual(key);
  expect(runtimeModeTarget(home, a, "/clone")!.key).not.toEqual(key);
  expect(runtimeModeTarget(home, a, "  ")).toBeNull();
  expect(runtimeModeTarget(home, undefined, "/work")).toBeNull();
  expect(runtimeModeTarget(home, a, "/work", [{ instanceId: a }, { instanceId: b }])).toBeNull();
  expect(runtimeModeTarget(home, a, "/work", [{ instanceId: a }, { instanceId: a }])?.key).toEqual(
    key,
  );
});

it("never enables a more permissive mode while a setting is in effect", () => {
  const full = { mode: "full-access", reason: "managed-settings" } as const;
  const auto = { mode: "auto", reason: "user-settings" } as const;
  expect(effectiveRuntimeMode("full-access", [full])).toBe("auto");
  expect(effectiveRuntimeMode("full-access", [full, auto])).toBe("approval-required");
  expect(effectiveRuntimeMode("auto", [auto])).toBe("approval-required");
  expect(effectiveRuntimeMode("auto-accept-edits", [auto])).toBe("auto-accept-edits");
  expect(effectiveRuntimeMode("full-access", [])).toBe("full-access");
});
