import { describe, expect, it } from "vitest";
import {
  vendorCliBinary,
  vendorCliInstallCommand,
  vendorCliInstallDirectories,
} from "./vendorCliInstall";

describe("vendor CLI installation", () => {
  it.each([
    ["codex", "codex", "chatgpt.com/codex"],
    ["claudeAgent", "claude", "claude.ai"],
    ["antigravity", "agy", "antigravity.google/cli"],
  ] as const)("shows the official %s installer for the target machine", (driver, binary, host) => {
    expect(vendorCliBinary(driver)).toBe(binary);
    const posix = vendorCliInstallCommand(driver, "linux");
    expect(posix).toContain("https://" + host + "/install.sh");
    expect(vendorCliInstallCommand(driver, "darwin")).toEqual(posix);
    expect(vendorCliInstallCommand(driver, "windows")).toContain(
      "https://" + host + "/install.ps1",
    );
  });

  it("uses one POSIX location and respects Windows profile and app data overrides", () => {
    expect(
      vendorCliInstallDirectories({ platform: "darwin", home: "/u", env: { HOME: "/test" } }),
    ).toEqual(["/test/.local/bin"]);
    expect(
      vendorCliInstallDirectories({
        platform: "win32",
        home: "C:\\old",
        env: { UserProfile: "C:\\Example", LocalAppData: "D:\\Local" },
      }),
    ).toEqual([
      "C:\\Example\\.local\\bin",
      "D:\\Local\\Programs\\OpenAI\\Codex\\bin",
      "D:\\Local\\agy\\bin",
    ]);
  });
});
