import type { DesktopUpdateState } from "@tabs/contracts";
import { expect, it } from "vitest";
import {
  lastWorkingReleaseUrl,
  parseStartupRecoveryAction,
  startupRecoveryPage,
  startupRecoveryUpdateVersion,
  TABS_RELEASES_URL,
} from "./startupRecovery";

const update: DesktopUpdateState = {
  enabled: true,
  currentVersion: "2.14.0",
  status: "available",
  availableVersion: "2.14.1",
  downloadedVersion: null,
  hostArch: "arm64",
  appArch: "arm64",
  runningUnderArm64Translation: false,
  checkedAt: null,
  downloadPercent: null,
  message: null,
  errorContext: null,
  canRetry: false,
};

it("offers a newer available or downloaded build and a known-good release", () => {
  expect(startupRecoveryUpdateVersion(update)).toBe("2.14.1");
  expect(
    startupRecoveryUpdateVersion({ ...update, status: "downloaded", downloadedVersion: "2.15.0" }),
  ).toBe("2.15.0");
  expect(startupRecoveryUpdateVersion({ ...update, availableVersion: "2.13.0" })).toBeNull();
  expect(startupRecoveryUpdateVersion({ ...update, enabled: false })).toBeNull();
  expect(lastWorkingReleaseUrl("2.13.0", "2.14.0")).toBe(`${TABS_RELEASES_URL}/tag/v2.13.0`);
  expect(lastWorkingReleaseUrl("2.14.0", "2.14.0")).toBeNull();
  expect(lastWorkingReleaseUrl("../malformed", "2.14.0")).toBeNull();
});

it("escapes startup diagnostics and accepts only its own built-in action links", () => {
  const page = startupRecoveryPage({
    details: "<script>alert('example')</script>",
    update,
    lastStartedVersion: "2.13.0",
    applyingUpdate: false,
  });
  expect(page).toContain("Update to 2.14.1");
  expect(page).toContain("Download 2.13.0");
  expect(page).toContain("&lt;script&gt;");
  expect(page).not.toContain("<script>");
  expect(parseStartupRecoveryAction("https://startup-recovery.invalid/copy")).toBe("copy");
  expect(parseStartupRecoveryAction("https://startup-recovery.invalid/copy?extra")).toBeUndefined();
  expect(parseStartupRecoveryAction("https://example.com/update")).toBeUndefined();
});
