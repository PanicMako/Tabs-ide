import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { codeOssRuntimePaths, verifyCodeOssRuntime } from "./verify-code-oss-runtime.ts";
import type { DesktopBuildPlatform } from "./lib/native-dependency-target.ts";

const roots: string[] = [];

function fixture(platform: DesktopBuildPlatform) {
  const root = mkdtempSync(join(tmpdir(), "tabs-editor-payload-"));
  roots.push(root);
  for (const marker of codeOssRuntimePaths(platform)) {
    const file = join(root, marker);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, "payload", { mode: 0o755 });
  }
  return root;
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("embedded editor runtime verification", () => {
  it.each(["linux", "mac", "win"] as const)(
    "checks the %s verifier at its actual launch path",
    (platform) => {
      const root = fixture(platform);
      expect(() => verifyCodeOssRuntime(root, platform)).not.toThrow();
      const binary = platform === "win" ? "vsce-sign.exe" : "vsce-sign";
      writeFileSync(join(root, "node_modules/@vscode/vsce-sign/bin", binary), "");
      expect(() => verifyCodeOssRuntime(root, platform)).toThrow(binary);
    },
  );

  it.each([
    "node_modules/@novnc/novnc/core/rfb.js",
    "node_modules/@novnc/novnc/LICENSE.txt",
    "out/vs/platform/extensions/electron-main/extensionLockMainService.js",
  ])("rejects a runtime missing %s", (file) => {
    const root = fixture("win");
    rmSync(join(root, file));
    expect(() => verifyCodeOssRuntime(root, "win")).toThrow(file);
  });

  it.skipIf(process.platform === "win32")(
    "rejects lost execute permissions in a Mac bundle",
    () => {
      const root = fixture("mac");
      for (const file of [
        "out/vs/platform/agentHost/node/containerWrapper/containerWrapper.sh",
        "node_modules/@vscode/vsce-sign/bin/vsce-sign",
      ]) {
        chmodSync(join(root, file), 0o644);
        expect(() => verifyCodeOssRuntime(root, "mac")).toThrow(file);
        chmodSync(join(root, file), 0o755);
      }
    },
  );
});
