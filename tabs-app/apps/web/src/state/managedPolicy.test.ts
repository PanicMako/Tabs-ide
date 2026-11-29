import { describe, expect, it } from "vitest";
import { managedPolicySupportUrl, policyForLockedSetting } from "./managedPolicy";

describe("policyForLockedSetting", () => {
  it("applies whole-setting locks to descendants without locking adjacent or parent settings", () => {
    const policy = {
      organization: "Example IT",
      lockedSettings: ["defaultModelSelection", "storageCleanup.logsAfterDays"],
    };
    expect(policyForLockedSetting(policy, "defaultModelSelection")).toBe(policy);
    expect(policyForLockedSetting(policy, "defaultModelSelection.model")).toBe(policy);
    expect(policyForLockedSetting(policy, "storageCleanup.logsAfterDays")).toBe(policy);
    expect(
      policyForLockedSetting(policy, "storageCleanup.browserArtifactsAfterDays"),
    ).toBeUndefined();
    expect(policyForLockedSetting(policy, "storageCleanup")).toBeUndefined();
    expect(policyForLockedSetting(policy, "defaultModelSelectionOther")).toBeUndefined();
  });

  it("leaves defaults and environments without a policy editable", () => {
    expect(policyForLockedSetting(undefined, "enableAgentBrowserAccess")).toBeUndefined();
    expect(
      policyForLockedSetting(
        { organization: "Example IT", lockedSettings: [] },
        "enableAgentBrowserAccess",
      ),
    ).toBeUndefined();
  });
});

describe("managedPolicySupportUrl", () => {
  it("accepts absolute HTTP(S) links and rejects unsafe or unusable links", () => {
    expect(managedPolicySupportUrl("https://help.example/tabs")).toBe("https://help.example/tabs");
    expect(managedPolicySupportUrl("http://help.example")).toBe("http://help.example/");
    for (const url of [
      undefined,
      "/help",
      "javascript:alert(1)",
      "file:///tmp/help",
      "https://",
      "https://admin@help.example",
    ]) {
      expect(managedPolicySupportUrl(url)).toBeUndefined();
    }
  });
});
