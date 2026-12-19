import { statSync } from "node:fs";
import { join } from "node:path";
import { vsceSignBinary } from "./lib/code-oss-vsce-sign.ts";
import type { DesktopBuildPlatform } from "./lib/native-dependency-target.ts";
import { verifyCodeOssCopilot } from "./verify-code-oss-copilot.ts";

const containerWrapper = "out/vs/platform/agentHost/node/containerWrapper/containerWrapper.sh";
const verifier = (platform: DesktopBuildPlatform) =>
  `node_modules/@vscode/vsce-sign/bin/${vsceSignBinary(platform)}`;

export function codeOssRuntimePaths(platform: DesktopBuildPlatform): readonly string[] {
  return [
    "product.json",
    "out-build/nls.messages.json",
    "out/vs/code/electron-browser/workbench/workbench-dev.html",
    "out/vs/base/parts/sandbox/electron-browser/preload.js",
    "out/vs/platform/extensions/common/extensionLock.js",
    "out/vs/platform/extensions/electron-main/extensionLockMainService.js",
    "node_modules/@novnc/novnc/core/rfb.js",
    "node_modules/@novnc/novnc/LICENSE.txt",
    "node_modules/@vscode/vsce-sign/src/main.js",
    verifier(platform),
    ...(platform === "mac" ? [containerWrapper] : []),
  ];
}

export function verifyCodeOssRuntime(root: string, platform: DesktopBuildPlatform): void {
  for (const file of codeOssRuntimePaths(platform)) {
    const stat = statSync(join(root, file), { throwIfNoEntry: false });
    if (!stat?.isFile() || !stat.size) throw new Error(`Missing Code-OSS runtime file: ${file}`);
    if (
      platform !== "win" &&
      (file === verifier(platform) || file === containerWrapper) &&
      !(stat.mode & 0o100)
    ) {
      throw new Error(`Code-OSS runtime file is not executable: ${file}`);
    }
  }
}

if (import.meta.main) {
  const [root, platform, arch] = process.argv.slice(2);
  if (
    !root ||
    (platform !== "mac" && platform !== "linux" && platform !== "win") ||
    (arch !== "arm64" && arch !== "x64" && (platform !== "mac" || arch !== "universal"))
  ) {
    throw new Error("Usage: verify-code-oss-runtime.ts <runtime-root> <mac|linux|win> <arch>");
  }
  verifyCodeOssRuntime(root, platform);
  verifyCodeOssCopilot(root, platform, arch);
}
