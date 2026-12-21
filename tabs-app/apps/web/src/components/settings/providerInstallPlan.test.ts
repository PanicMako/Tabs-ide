import {
  DEFAULT_SERVER_SETTINGS,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerConfig,
} from "@tabs/contracts";
import { expect, it } from "vitest";
import { providerInstallPlan, sameInstallPlan } from "./providerInstallPlan";

const id = ProviderInstanceId.make("studio");
function target(driverName: string, config: object = {}, supported = true, os = "linux") {
  const driver = ProviderDriverKind.make(driverName);
  const selected = { driver, instanceId: id };
  const snapshot = {
    environment: {
      label: "Studio server",
      platform: { os },
      capabilities: { vendorCliInstall: supported },
    },
    settings: {
      ...DEFAULT_SERVER_SETTINGS,
      providerInstances: { [id]: { driver, config, displayName: "Work" } },
    },
    providers: [{ ...selected, installed: false }],
    canManageProviders: true,
    providerAccountVersions: { [id]: "current" },
  } as unknown as ServerConfig;
  return { snapshot, selected, plan: providerInstallPlan(snapshot, selected) };
}

it("binds the install source to the account mode and target OS", () => {
  const codex = target("codex", { setupMode: "managed" });
  expect(codex.plan?.command).toBeNull();
  expect(codex.plan?.request?.installer).toBe("managed");
  expect(target("codex", { setupMode: "existing" }).plan?.request?.installer).toBe("vendor");
  expect(target("claudeAgent", {}, true, "windows").plan?.command).toContain("install.ps1");
  const agy = target("antigravity");
  expect(agy.plan?.command).toContain("antigravity.google");
  expect(agy.plan?.request).toEqual({
    instanceId: id,
    installer: "vendorWithFallback",
    accountVersion: "current",
  });
});

it("leaves custom binaries, private search paths, older hosts and unknown platforms manual", () => {
  const custom = target("codex", { binaryPath: "/opt/pinned" });
  expect(custom.plan?.request).toBeNull();
  expect(custom.plan?.command).toBeNull();
  const { snapshot, selected, plan } = target("claudeAgent", {}, false);
  expect(plan?.request).toBeNull();
  expect(plan?.command).toContain("claude.ai");
  const privateAccount = {
    driver: selected.driver,
    environment: [{ name: "HOME", value: "", sensitive: true }],
  };
  expect(
    providerInstallPlan(
      {
        ...snapshot,
        settings: { ...snapshot.settings, providerInstances: { [id]: privateAccount } },
      },
      selected,
    )?.reason,
  ).toContain("private");
  expect(target("claudeAgent", {}, true, "unknown").plan?.command).toBeNull();
});

it("rejects a different driver, permission, vendor, revision or platform", () => {
  const { selected, snapshot, plan } = target("codex");
  expect(providerInstallPlan({ ...snapshot, canManageProviders: false }, selected)).toBeNull();
  expect(
    providerInstallPlan(snapshot, { ...selected, driver: ProviderDriverKind.make("claudeAgent") }),
  ).toBeNull();
  expect(sameInstallPlan(plan!, target("codex", { setupMode: "managed" }).plan)).toBe(false);
  expect(sameInstallPlan(plan!, target("codex", {}, true, "windows").plan)).toBe(false);
  expect(
    sameInstallPlan(
      plan!,
      providerInstallPlan({ ...snapshot, providerAccountVersions: { [id]: "changed" } }, selected),
    ),
  ).toBe(false);
  expect(sameInstallPlan(plan!, target("codex").plan)).toBe(true);
  expect(target("unknown").plan).toBeNull();
});
