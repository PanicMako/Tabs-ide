import { describe, expect, it } from "vitest";

import {
  planRestriction,
  draftSupportedRuntimeModes,
  resolveCompatibleRuntimeMode,
} from "./runtimeModeConfig";

describe("resolveCompatibleRuntimeMode", () => {
  it("uses the union of the models' choices in a multi-account send", () => {
    const batch = [{ instanceId: "one" }, { instanceId: "two" }];
    expect(
      draftSupportedRuntimeModes(["auto"], batch, [
        { instanceId: "one", supportedRuntimeModes: ["auto"] },
        { instanceId: "two", supportedRuntimeModes: ["approval-required"] },
      ]),
    ).toEqual(["approval-required", "auto"]);
    expect(
      draftSupportedRuntimeModes(["auto"], batch, [
        { instanceId: "one", supportedRuntimeModes: ["auto"] },
      ]),
    ).toBeUndefined();
    expect(draftSupportedRuntimeModes(["auto"], undefined, [])).toEqual(["auto"]);
  });

  it("does not silently select workspace writing when even read-only is forbidden", () => {
    expect(
      resolveCompatibleRuntimeMode("approval-required", ["auto-accept-edits", "auto"]),
    ).toEqual({
      mode: "approval-required",
      modes: ["auto-accept-edits", "auto"],
    });
  });

  it("offers every mode when the provider reports none", () => {
    expect(resolveCompatibleRuntimeMode("auto", undefined).modes).toHaveLength(4);
    expect(resolveCompatibleRuntimeMode("auto", []).modes).toHaveLength(4);
  });

  it("offers only permitted choices and keeps the persisted broad mode visible", () => {
    expect(resolveCompatibleRuntimeMode("full-access", undefined, "auto-accept-edits")).toEqual({
      modes: ["approval-required", "auto-accept-edits"],
      mode: "full-access",
    });
    expect(
      resolveCompatibleRuntimeMode("full-access", ["full-access"], "auto-accept-edits").modes,
    ).toEqual(["approval-required"]);
  });

  it("hides unsupported modes and shows the mode the thread really runs in", () => {
    const supported = ["approval-required", "auto-accept-edits", "full-access"] as const;
    expect(resolveCompatibleRuntimeMode("full-access", supported)).toEqual({
      modes: supported,
      mode: "full-access",
    });
    expect(resolveCompatibleRuntimeMode("auto", supported).mode).toBe("approval-required");
  });
});

describe("planRestriction", () => {
  it("checks actual drivers while keeping native ACP planning available", () => {
    expect(planRestriction("pi")).toContain("Pi");
    expect(planRestriction("muse")).toContain("Muse");
    for (const driver of ["codex", "opencode", "grok", "acpRegistry", undefined]) {
      expect(planRestriction(driver)).toBeUndefined();
    }
  });

  it("uses only selected accounts when checking a batch before creating worktrees", () => {
    const providers = [
      { instanceId: "pi", driver: "codex" },
      { instanceId: "Orchard", driver: "pi" },
    ];
    expect(planRestriction("pi", [providers[0]!], providers)).toBeUndefined();
    expect(planRestriction("codex", providers, providers)).toContain("Pi");
  });
});
